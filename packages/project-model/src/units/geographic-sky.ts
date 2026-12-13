import {
	SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO,
	SCENE_GEOGRAPHIC_ATMOSPHERE_BOUNDS,
	SCENE_GEOGRAPHIC_NATURAL_ATMOSPHERE,
	SCENE_GEOGRAPHIC_SKY_KIND,
	type SceneArtisticSky,
	type SceneGeographicAtmosphere,
	type SceneGeographicGround,
	type SceneGeographicInstant,
	type SceneGeographicSite,
	type SceneGeographicSky,
	type SceneSkySource,
	type SceneSkyTriple,
} from '../scene';
import { sameSky } from './sky-presets';

export function isGeographicSky(sky: SceneSkySource | null | undefined): sky is SceneGeographicSky {
	return (
		sky !== null && sky !== undefined && 'kind' in sky && sky.kind === SCENE_GEOGRAPHIC_SKY_KIND
	);
}

/** The source members a caller supplies; atmosphere and ground have pinned defaults. */
export type SceneGeographicSkyStart = {
	readonly clouds?: SceneGeographicSky['clouds'];
	readonly site: SceneGeographicSite;
	readonly instant: SceneGeographicInstant;
	readonly atmosphere?: SceneGeographicAtmosphere;
	readonly ground?: SceneGeographicGround;
	readonly artistic?: SceneArtisticSky;
};

/**
 * Build a geographic source from a site and instant. The builder does not
 * validate or clamp: the owning Scene reader is the only admission boundary.
 */
export function geographicSkyFrom(start: SceneGeographicSkyStart): SceneGeographicSky {
	return {
		kind: SCENE_GEOGRAPHIC_SKY_KIND,
		...(start.clouds ? { clouds: { ...start.clouds } } : {}),
		site: {
			latitude: start.site.latitude,
			longitude: start.site.longitude,
			elevation: start.site.elevation,
			northBearing: start.site.northBearing,
		},
		instant: {
			utcSeconds: start.instant.utcSeconds,
			offsetMinutes: start.instant.offsetMinutes,
		},
		atmosphere: copyAtmosphere(start.atmosphere ?? SCENE_GEOGRAPHIC_NATURAL_ATMOSPHERE),
		ground: {
			albedo: [
				start.ground?.albedo[0] ?? SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO[0],
				start.ground?.albedo[1] ?? SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO[1],
				start.ground?.albedo[2] ?? SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO[2],
			],
		},
		...(start.artistic === undefined || Object.keys(start.artistic).length === 0
			? {}
			: { artistic: copyArtistic(start.artistic) }),
	};
}

export function copyAtmosphere(atmosphere: SceneGeographicAtmosphere): SceneGeographicAtmosphere {
	return {
		aerosolOpticalDepth: atmosphere.aerosolOpticalDepth,
		angstromExponent: atmosphere.angstromExponent,
		aerosolAlbedo: atmosphere.aerosolAlbedo,
		aerosolAsymmetry: atmosphere.aerosolAsymmetry,
		aerosolScaleHeight: atmosphere.aerosolScaleHeight,
		molecularScaleHeight: atmosphere.molecularScaleHeight,
		ozoneColumn: atmosphere.ozoneColumn,
	};
}

export const SCENE_GEOGRAPHIC_ATMOSPHERE_KEYS = [
	'aerosolOpticalDepth',
	'angstromExponent',
	'aerosolAlbedo',
	'aerosolAsymmetry',
	'aerosolScaleHeight',
	'molecularScaleHeight',
	'ozoneColumn',
] as const satisfies readonly (keyof SceneGeographicAtmosphere)[];

export function sameAtmosphere(
	a: SceneGeographicAtmosphere,
	b: SceneGeographicAtmosphere,
): boolean {
	return SCENE_GEOGRAPHIC_ATMOSPHERE_KEYS.every((key) => a[key] === b[key]);
}

/**
 * The Haze control's position for an aerosol optical depth. The control is a
 * logarithmic view of `aerosolOpticalDepth` from 0.005 (position 0) to the
 * 3.0 bound (position 1); it stores nothing of its own.
 */
const HAZE_AOD_LOW = 0.005;
const HAZE_AOD_HIGH = SCENE_GEOGRAPHIC_ATMOSPHERE_BOUNDS.aerosolOpticalDepth[1];

export function hazeOfAerosolOpticalDepth(aod: number): number {
	if (!(aod > HAZE_AOD_LOW)) return 0;
	return Math.min(1, Math.log(aod / HAZE_AOD_LOW) / Math.log(HAZE_AOD_HIGH / HAZE_AOD_LOW));
}

/** The aerosol optical depth the Haze control writes for a position in [0, 1]. */
export function aerosolOpticalDepthOfHaze(haze: number): number {
	const h = Math.min(1, Math.max(0, haze));
	return Number((HAZE_AOD_LOW * (HAZE_AOD_HIGH / HAZE_AOD_LOW) ** h).toPrecision(4));
}

export function copyArtistic(artistic: SceneArtisticSky): SceneArtisticSky {
	return {
		...(artistic.sunDirection === undefined ? {} : { sunDirection: triple(artistic.sunDirection) }),
		...(artistic.sunGain === undefined ? {} : { sunGain: artistic.sunGain + 0 }),
		...(artistic.skyTint === undefined ? {} : { skyTint: triple(artistic.skyTint) }),
		...(artistic.scatteringScale === undefined
			? {}
			: { scatteringScale: artistic.scatteringScale + 0 }),
		...(artistic.absorptionScale === undefined
			? {}
			: { absorptionScale: artistic.absorptionScale + 0 }),
	};
}

function triple(value: SceneSkyTriple): SceneSkyTriple {
	return [value[0], value[1], value[2]];
}

/** The unit vector for a finite non-zero direction, or `null`. */
export function normalizeSkyDirection(
	direction: readonly [number, number, number],
): SceneSkyTriple | null {
	const [x, y, z] = direction;
	const length = Math.hypot(x, y, z);
	if (!Number.isFinite(length) || length === 0) return null;
	return [x / length + 0, y / length + 0, z / length + 0];
}

function sameTriple(a: SceneSkyTriple, b: SceneSkyTriple): boolean {
	return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

export function sameArtisticSky(
	a: SceneArtisticSky | undefined,
	b: SceneArtisticSky | undefined,
): boolean {
	if (a === undefined || b === undefined) return a === b;
	if (a.sunDirection === undefined || b.sunDirection === undefined) {
		if (a.sunDirection !== b.sunDirection) return false;
	} else if (!sameTriple(a.sunDirection, b.sunDirection)) return false;
	if (a.sunGain !== b.sunGain) return false;
	if (a.skyTint === undefined || b.skyTint === undefined) {
		if (a.skyTint !== b.skyTint) return false;
	} else if (!sameTriple(a.skyTint, b.skyTint)) return false;
	return a.scatteringScale === b.scatteringScale && a.absorptionScale === b.absorptionScale;
}

export function sameGeographicSky(a: SceneGeographicSky, b: SceneGeographicSky): boolean {
	return (
		a.site.latitude === b.site.latitude &&
		a.site.longitude === b.site.longitude &&
		a.site.elevation === b.site.elevation &&
		a.site.northBearing === b.site.northBearing &&
		a.instant.utcSeconds === b.instant.utcSeconds &&
		a.instant.offsetMinutes === b.instant.offsetMinutes &&
		JSON.stringify(a.clouds) === JSON.stringify(b.clouds) &&
		sameAtmosphere(a.atmosphere, b.atmosphere) &&
		sameTriple(a.ground.albedo, b.ground.albedo) &&
		sameArtisticSky(a.artistic, b.artistic)
	);
}

/** Equality across the whole Sky-source family. */
export function sameSkySource(
	a: SceneSkySource | null | undefined,
	b: SceneSkySource | null | undefined,
): boolean {
	if (a === null || a === undefined || b === null || b === undefined) return a === b;
	const aGeographic = isGeographicSky(a);
	const bGeographic = isGeographicSky(b);
	if (aGeographic || bGeographic) {
		return aGeographic && bGeographic && sameGeographicSky(a, b);
	}
	return sameSky(a, b);
}
