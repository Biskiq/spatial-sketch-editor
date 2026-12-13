import {
	isGeographicSky,
	SCENE_SKY_PRESETS,
	type SceneExposureHold,
	type SceneSky,
	type SceneSkyPreset,
	type SceneSkySource,
} from '@portfolio/project-model/units';
import {
	dominantGeographicBody,
	geographicSkylightReading,
	resolveGeographicBodies,
	resolveGeographicEnvironment,
	type GeographicBodyReading,
	type GeographicEnvironmentLook,
} from './geographic-environment';
import { resolveSkyLook, srgbByte } from './sky-atmosphere';
import type { SkyBody } from './sky-time';
import type { MoonLightDescriptor, SunLightDescriptor } from './resources/light-descriptor';

export const WORLD_ENVIRONMENT_GROUND_RADIUS_METERS = 400;

export const WORLD_ENVIRONMENT_PRESENTATIONS = {
	studio: {
		label: 'Studio',
		short: 'Studio',
		plate: '#e9ebe6',
		swatch: ['#f4f2ec', '#e4dfd0'],
		glyph: null,
	},
	daylight: {
		label: 'Daylight',
		short: 'Daylight',
		plate: '#e9ebe6',
		swatch: ['#5aa6ef', '#dcecf8'],
		glyph: 'sun',
	},
	'golden-hour': {
		label: 'Golden hour',
		short: 'Golden',
		plate: '#efe5d3',
		swatch: ['#f2a35e', '#fbe1b0'],
		glyph: 'low',
	},
	dusk: {
		label: 'Dusk',
		short: 'Dusk',
		plate: '#9a9c96',
		swatch: ['#3b3d6e', '#d58a74'],
		glyph: 'twilight',
	},
	overcast: {
		label: 'Overcast',
		short: 'Overcast',
		plate: '#daddd9',
		swatch: ['#a8b0b4', '#e3e6e6'],
		glyph: 'overcast',
	},
	moonlit: {
		label: 'Moonlit',
		short: 'Moonlit',
		plate: '#464957',
		swatch: ['#0f1633', '#3a4b82'],
		glyph: 'moon',
	},
} as const satisfies Record<SceneSkyPreset, object>;

export type StylizedWorldEnvironmentLook = ReturnType<typeof resolveSkyLook> & {
	readonly kind: 'stylized';
};

/**
 * The geographic look keeps the legacy fields its consumers already read and
 * adds the effective bodies, field and photometric gain. `hemisphere` colours
 * are linear irradiance/π, so a physical hemisphere light with intensity π
 * delivers the metered irradiance without a second ambient term.
 *
 * Every colour here is scene-linear and un-graded: `ground` is the open ground's
 * outgoing radiance (cd/m²), `albedo` its reflectance. `gain` is presentation
 * exposure and is applied once, by the frame presenter; nothing in the look is
 * pre-multiplied by it.
 */
export type GeographicWorldEnvironmentLook = GeographicEnvironmentLook & {
	readonly body: SkyBody;
	readonly direction: readonly [number, number, number];
	readonly lightColor: string;
	readonly lightIntensity: number;
	readonly castShadow: boolean;
	readonly shadowRadius: number;
	readonly zenith: readonly [number, number, number];
	readonly horizon: readonly [number, number, number];
	readonly glow: null;
	/** Open-ground outgoing radiance, cd/m² (the product's `groundRadiance`). */
	readonly ground: readonly [number, number, number];
	readonly groundFar: readonly [number, number, number];
	/** Ground reflectance from the source (`sky.ground.albedo`), linear. */
	readonly albedo: readonly [number, number, number];
	readonly hemisphere: {
		readonly skyColor: readonly [number, number, number];
		readonly groundColor: readonly [number, number, number];
		readonly intensity: number;
	};
	readonly ambient: number;
	readonly fog: { readonly color: readonly [number, number, number]; readonly density: number };
};

export type WorldEnvironmentLook = StylizedWorldEnvironmentLook | GeographicWorldEnvironmentLook;

const stylizedLooks = new WeakMap<SceneSky, StylizedWorldEnvironmentLook>();
const geographicLooks = new WeakMap<GeographicEnvironmentLook, GeographicWorldEnvironmentLook>();

/**
 * A body's direct light as Three's colour × intensity: the colour's peak channel
 * is 1 and the peak is the intensity, so the product reproduces the direct
 * illuminance per channel. (Normalizing by luminance pushed a warm Sun's red
 * channel above 1, where the hex colour clipped it.)
 */
function directLight(reading: GeographicBodyReading): {
	readonly color: string;
	readonly intensity: number;
} {
	const direct = reading.directNormalIlluminance;
	const peak = Math.max(direct[0], direct[1], direct[2]);
	if (!(peak > 0)) return { color: '#ffffff', intensity: 0 };
	return {
		color: colorHex([direct[0] / peak, direct[1] / peak, direct[2] / peak]),
		intensity: peak,
	};
}

function bodyOf(look: GeographicEnvironmentLook): SkyBody {
	if (look.sun.altitudeDegrees >= -0.5) {
		return {
			phase: 'day',
			body: 'sun',
			u: 0,
			az: look.sun.azimuthDegrees,
			el: look.sun.altitudeDegrees,
		};
	}
	if (look.moon.altitudeDegrees >= -0.5) {
		return {
			phase: 'night',
			body: 'moon',
			u: 0,
			az: look.moon.azimuthDegrees,
			el: look.moon.altitudeDegrees,
		};
	}
	return {
		phase: 'dusk',
		body: 'none',
		u: null,
		az: look.sun.azimuthDegrees,
		el: look.sun.altitudeDegrees,
	};
}

export function decorateGeographicLook(
	look: GeographicEnvironmentLook,
): GeographicWorldEnvironmentLook {
	const cached = geographicLooks.get(look);
	if (cached) return cached;
	const dominant = dominantGeographicBody(look);
	const sky = geographicSkylightReading(look);
	const decorated: GeographicWorldEnvironmentLook = {
		...look,
		body: bodyOf(look),
		direction: dominant.direction,
		lightColor: directLight(dominant).color,
		lightIntensity: directLight(dominant).intensity,
		castShadow: true,
		shadowRadius: 2,
		zenith: sky.zenith,
		horizon: sky.horizon,
		glow: null,
		// Uniform open-ground radiance out to the rim, as the background's lower
		// hemisphere: fading toward horizon sky radiance (several times brighter
		// under a low Sun) saturated the Stage ground once it was graded once.
		ground: look.groundRadiance,
		groundFar: look.groundRadiance,
		albedo: look.source.ground.albedo,
		hemisphere: {
			skyColor: [
				look.skyIrradiance[0] / Math.PI,
				look.skyIrradiance[1] / Math.PI,
				look.skyIrradiance[2] / Math.PI,
			],
			groundColor: [
				look.groundIrradiance[0] / Math.PI,
				look.groundIrradiance[1] / Math.PI,
				look.groundIrradiance[2] / Math.PI,
			],
			intensity: Math.PI,
		},
		ambient: 0,
		// E1 aerial perspective replaces exponential fog for a geographic World.
		fog: { color: [0, 0, 0], density: 0 },
	};
	geographicLooks.set(look, decorated);
	return decorated;
}

/**
 * The World's effective environment. A stylized preset keeps its existing
 * evaluator exactly; a geographic source resolves one place and instant into
 * bodies, field, photometry and presentation gain.
 */
export function worldEnvironmentLook(
	sky: SceneSkySource | null | undefined,
	hold?: SceneExposureHold,
): WorldEnvironmentLook | null {
	if (!sky) return null;
	if (isGeographicSky(sky)) {
		return decorateGeographicLook(resolveGeographicEnvironment(sky, hold));
	}
	if (sky.preset === 'studio') return null;
	const cached = stylizedLooks.get(sky);
	if (cached) return cached;
	const resolved = resolveSkyLook(sky);
	const look = {
		...resolved,
		kind: 'stylized' as const,
	};
	stylizedLooks.set(sky, look);
	return look;
}

export const WORLD_ENVIRONMENT_CHOICES = SCENE_SKY_PRESETS.map((preset) => ({
	preset,
	...WORLD_ENVIRONMENT_PRESENTATIONS[preset],
}));

/** An axis-aligned World extent in metres. */
export type WorldEnvironmentBounds = {
	readonly min: readonly [number, number, number];
	readonly max: readonly [number, number, number];
};

/** Where a Sky's light lands: the World it shines on and the ground datum. */
export type WorldEnvironmentFrame = {
	readonly bounds: WorldEnvironmentBounds | null;
	/** The caster extent the Sun's shadow camera must cover; the World bounds when absent. */
	readonly shadowBounds: WorldEnvironmentBounds | null;
	readonly groundY: number;
	/** The editor Stage's unlit ground: a larger normal bias against acne on its plate. */
	readonly flatGround: boolean;
};

/** The ground disc's centre: the World's plan centre at the datum. */
export function worldEnvironmentCenter(
	frame: Pick<WorldEnvironmentFrame, 'bounds' | 'groundY'>,
): [number, number, number] {
	const { bounds, groundY } = frame;
	if (bounds === null) return [0, groundY, 0];
	return [(bounds.min[0] + bounds.max[0]) / 2, groundY, (bounds.min[2] + bounds.max[2]) / 2];
}

type LightFrame = {
	readonly reach: number;
	readonly target: [number, number, number];
	readonly distance: number;
	readonly flatGround: boolean;
};

function lightFrame(frame: WorldEnvironmentFrame): LightFrame {
	const { bounds, shadowBounds } = frame;
	const center = worldEnvironmentCenter(frame);
	const target: [number, number, number] =
		shadowBounds === null
			? center
			: [
					(shadowBounds.min[0] + shadowBounds.max[0]) / 2,
					(shadowBounds.min[1] + shadowBounds.max[1]) / 2,
					(shadowBounds.min[2] + shadowBounds.max[2]) / 2,
				];
	const extent = shadowBounds ?? bounds;
	const reach =
		extent === null
			? 12
			: Math.max(
					4,
					Math.hypot(
						extent.max[0] - extent.min[0],
						shadowBounds === null ? 0 : extent.max[1] - extent.min[1],
						extent.max[2] - extent.min[2],
					) /
						2 +
						2,
				);
	return { reach, target, distance: reach * 2.5, flatGround: frame.flatGround };
}

function bodyLight(
	reading: GeographicBodyReading,
	kind: 'sun' | 'moon',
	frame: WorldEnvironmentFrame,
	castShadow: boolean,
	shadowRadius: number,
	weather?: GeographicEnvironmentLook['field']['weather'],
): SunLightDescriptor | MoonLightDescriptor | null {
	const raw = weather?.bodies[kind === 'sun' ? 0 : 1];
	const { color, intensity } = directLight(
		raw ? { ...reading, directNormalIlluminance: raw.directNormalIlluminance } : reading,
	);
	// A body whose disc is fully below the astronomical horizon contributes no
	// direct light. A partially visible disc keeps its continuous flux.
	if (!(intensity > 0)) return null;
	const { reach, target, distance, flatGround } = lightFrame(frame);
	const [x, y, z] = reading.direction;
	const position: [number, number, number] = [
		target[0] + x * distance,
		target[1] + y * distance,
		target[2] + z * distance,
	];
	return {
		kind,

		color,
		intensity,
		castShadow,
		position,
		target,
		shadow: {
			mapSize: 2048,
			bias: -0.0004,
			normalBias: flatGround ? 0.05 : 0.02,
			radius: shadowRadius,
			camera: { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.5, far: reach * 6 },
		},
	};
}

/**
 * The Sky's Sun, resolved: a pure descriptor the Canvas light store realizes.
 * The Sun aims at the caster centre, sits 2.5 reaches back along its direction,
 * and its orthographic shadow camera is a square of half-size `reach` (half the
 * extent's diagonal plus 2 m, at least 4 m) reaching 6 reaches deep.
 */
export function resolveSkySun(
	look: WorldEnvironmentLook | null,
	frame: WorldEnvironmentFrame,
): SunLightDescriptor | null {
	if (look === null) return null;
	if (look.kind === 'geographic') {
		return bodyLight(
			look.sun,
			'sun',
			frame,
			look.castShadow,
			look.shadowRadius,
			look.field.weather,
		) as SunLightDescriptor | null;
	}
	const { reach, target, distance } = lightFrame(frame);
	const [x, y, z] = look.direction;
	const length = Math.hypot(x, y, z) || 1;
	return {
		kind: 'sun',
		color: colorHex(look.lightColor),
		intensity: look.lightIntensity,
		castShadow: look.castShadow,
		position: [
			target[0] + (x / length) * distance,
			target[1] + (y / length) * distance,
			target[2] + (z / length) * distance,
		],
		target,
		shadow: {
			mapSize: 2048,
			bias: -0.0004,
			normalBias: frame.flatGround ? 0.05 : 0.02,
			radius: look.shadowRadius,
			camera: { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.5, far: reach * 6 },
		},
	};
}

/** The geographic Sky's Moon, or null for a stylized preset (which has no Moon light). */
export function resolveSkyMoon(
	look: WorldEnvironmentLook | null,
	frame: WorldEnvironmentFrame,
): MoonLightDescriptor | null {
	if (look === null || look.kind !== 'geographic') return null;
	return bodyLight(
		look.moon,
		'moon',
		frame,
		look.castShadow,
		look.shadowRadius,
		look.field.weather,
	) as MoonLightDescriptor | null;
}

export function colorHex(color: readonly [number, number, number]): string {
	return '#' + color.map((channel) => srgbByte(channel).toString(16).padStart(2, '0')).join('');
}

export const sunMarkAnchor = worldEnvironmentCenter;

/**
 * The Stage workspace plate's colour: the resolved look's open-ground radiance,
 * scene-linear and un-graded, for an unlit surface the presenter grades with the
 * rest of the World. A stylized look's ground is already display-referred (its
 * gain is 1), so the same read serves both.
 */
export function worldEnvironmentPlateRadiance(
	look: WorldEnvironmentLook | null,
): readonly [number, number, number] | null {
	return look === null ? null : look.ground;
}

/**
 * Whether the look mounts a shadow-casting Sun or Moon in this frame. A shadow
 * catcher with no such light reads every fragment as shadowed (three's node
 * `ShadowMaterial`), so the Stage plate catches shadows only while one exists:
 * with both bodies below the horizon there is nothing to catch.
 */
export function worldEnvironmentCastsShadow(
	look: WorldEnvironmentLook | null,
	frame: WorldEnvironmentFrame,
): boolean {
	return !!resolveSkySun(look, frame)?.castShadow || !!resolveSkyMoon(look, frame)?.castShadow;
}

/** The Stage plate under a World environment: its radiance, and whether it catches shadows. */
export function worldEnvironmentPlate(
	look: WorldEnvironmentLook | null,
	frame: WorldEnvironmentFrame,
): { readonly radiance: readonly [number, number, number]; readonly catchShadows: boolean } | null {
	const radiance = worldEnvironmentPlateRadiance(look);
	return radiance === null
		? null
		: { radiance, catchShadows: worldEnvironmentCastsShadow(look, frame) };
}

/**
 * Lightweight shadow key for a Sky source: for geographic skies, resolves only
 * body directions/photometry (zero sky radiance map or diffuse quadrature).
 */
export function skySourceShadowKey(
	sky: SceneSkySource | null | undefined,
	frame: WorldEnvironmentFrame,
): string {
	if (!sky) return sunShadowKey(null, frame);
	if (isGeographicSky(sky)) {
		const { sun, moon } = resolveGeographicBodies(sky);
		const sunLight = bodyLight(sun, 'sun', frame, true, 2) as SunLightDescriptor | null;
		const moonLight = bodyLight(moon, 'moon', frame, true, 2) as MoonLightDescriptor | null;
		const shadow = (light: SunLightDescriptor | MoonLightDescriptor | null) => {
			if (!light?.castShadow) return 'off';
			const { camera, bias, normalBias, mapSize } = light.shadow;
			return [
				light.kind,
				...light.position,
				...light.target,
				mapSize,
				bias,
				normalBias,
				camera.left,
				camera.right,
				camera.top,
				camera.bottom,
				camera.near,
				camera.far,
			].join('|');
		};
		return `${shadow(sunLight)};${shadow(moonLight)}`;
	}
	return sunShadowKey(worldEnvironmentLook(sky), frame);
}

export function sunShadowKey(
	look: WorldEnvironmentLook | null,
	frame: WorldEnvironmentFrame,
): string {
	const sun = resolveSkySun(look, frame);
	const moon = resolveSkyMoon(look, frame);
	const shadow = (light: SunLightDescriptor | MoonLightDescriptor | null) => {
		if (!light?.castShadow) return 'off';
		const { camera, bias, normalBias, mapSize } = light.shadow;
		return [
			light.kind,
			...light.position,
			...light.target,
			mapSize,
			bias,
			normalBias,
			camera.left,
			camera.right,
			camera.top,
			camera.bottom,
			camera.near,
			camera.far,
		].join('|');
	};
	return `${shadow(sun)};${shadow(moon)}`;
}
