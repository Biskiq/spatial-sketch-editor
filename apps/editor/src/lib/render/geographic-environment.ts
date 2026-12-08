/**
 * The LF4 geographic effective state.
 *
 * One accepted `SceneGeographicSky` and the World's presentation intent are
 * resolved here into every term the renderer consumes: topocentric bodies,
 * atmospheric radiance, direct illuminances, diffuse sky irradiance, the
 * disc-free field and the one photometric view gain. The stylized preset
 * evaluator is separate and unchanged.
 *
 * Establish the baseline gain from the **effective open-sky horizontal
 * illuminance** (bodies plus diffuse sky) as `π / max(E_meter, π)`, then apply
 * the optional held baseline. This is presentation-adjacent by design: the
 * field, transmittance and direct photometry are computed before the gain, and
 * held-versus-metered is persisted presentation intent, not an optical input.
 *
 * The sky field is cached by its immutable source and not mutated; the gain is
 * applied by consumers (shader uniform, light intensity, hemisphere colour).
 */

import {
	isGeographicSky,
	type SceneArtisticSky,
	type SceneExposureHold,
	type SceneGeographicSky,
	type SceneSkySource,
} from '@portfolio/project-model/units';
import {
	buildSkyRadianceMap,
	buildTransmittanceTable,
	diffuseSkyIrradiance,
	directNormalIlluminance,
	horizontalDirection,
	illuminatedFraction,
	makeEarthAtmosphere,
	normalize,
	rec709Luminance,
	resolveCelestialBody,
	siteFrame,
	atmosphereSourceOf,
	atmosphereProfileKey,
	type AtmosphereObserver,
	type AtmosphereProfile,
	type AtmosphereSource,
	type LocalFrame,
	type ResolvedCelestialBody,
	type Rgb,
	type SkyRadianceMap,
	type TransmittanceTable,
	type Vec3,
} from '$lib/render/atmosphere';
import { topocentricEphemeris } from '$lib/render/environment/ephemeris';

/** LF4's clear-to-hazy mapping: authored 0 is the pinned clear table, 1 is 4× Mie. */
export function hazeMultiplier(haze: number): number {
	return 1 + 3 * Math.min(1, Math.max(0, haze));
}

const TRANSMITTANCE_WIDTH = 256;
const TRANSMITTANCE_HEIGHT = 64;
const SKY_WIDTH = 128;
const SKY_HEIGHT = 64;
const SKY_VIEW_STEPS = 16;

const tableCache = new Map<string, TransmittanceTable>();

function transmittanceTableFor(profile: AtmosphereProfile): TransmittanceTable {
	const key = atmosphereProfileKey(profile);
	const cached = tableCache.get(key);
	if (cached) return cached;
	if (tableCache.size >= 8) tableCache.delete(tableCache.keys().next().value as string);
	const table = buildTransmittanceTable(profile, {
		width: TRANSMITTANCE_WIDTH,
		height: TRANSMITTANCE_HEIGHT,
	});
	tableCache.set(key, table);
	return table;
}

export type GeographicBodyReading = {
	readonly resolved: ResolvedCelestialBody;
	/** Direction toward the effective body in the World frame, geometric. */
	readonly direction: Vec3;
	readonly apparentDirection: Vec3;
	readonly azimuthDegrees: number;
	readonly altitudeDegrees: number;
	readonly apparentAltitudeDegrees: number;
	/** Direct normal illuminance before the view gain, lux in Rec.709 Y. */
	readonly directNormalIlluminance: Rgb;
	/** Direct horizontal irradiance before the view gain, lux. */
	readonly horizontalIlluminance: Rgb;
	readonly phaseAngleDegrees: number;
	readonly illuminatedFraction: number;
};

export type GeographicEnvironmentLook = {
	readonly kind: 'geographic';
	readonly source: SceneGeographicSky;
	readonly artistic: boolean;
	readonly frame: LocalFrame;
	readonly profile: AtmosphereProfile;
	readonly observer: AtmosphereObserver;
	readonly sun: GeographicBodyReading;
	readonly moon: GeographicBodyReading;
	readonly sources: readonly AtmosphereSource[];
	/** Disc-free sky radiance in cd/m² before the view gain. */
	readonly field: SkyRadianceMap;
	/** Effective open-sky horizontal illuminance before the gain, lux in Rec.709 Y. */
	readonly meterIlluminance: number;
	readonly meteredGain: number;
	readonly gain: number;
	readonly held: boolean;
	readonly baselineEV: number;
	/** Diffuse sky irradiance on the local up direction, before the gain. */
	readonly skyIrradiance: Rgb;
	readonly groundIrradiance: Rgb;
	readonly groundRadiance: Rgb;
	readonly fogColor: Rgb;
	readonly fogDensity: number;
	readonly recipeKey: string;
};

const lookCache = new WeakMap<SceneGeographicSky, Map<string, GeographicEnvironmentLook>>();

function artisticDirection(
	artistic: SceneArtisticSky | undefined,
	frame: LocalFrame,
): Vec3 | undefined {
	const value = artistic?.sunDirection;
	if (value === undefined) return undefined;
	return normalize(value);
}

function directionAngles(
	direction: Vec3,
	frame: LocalFrame,
): { azimuth: number; altitude: number } {
	const altitude = Math.asin(Math.min(1, Math.max(-1, direction[1]))) * (180 / Math.PI);
	const north =
		direction[0] * frame.north[0] + direction[1] * frame.north[1] + direction[2] * frame.north[2];
	const east =
		direction[0] * frame.east[0] + direction[1] * frame.east[1] + direction[2] * frame.east[2];
	let azimuth = Math.atan2(east, north) * (180 / Math.PI);
	if (azimuth < 0) azimuth += 360;
	return { azimuth, altitude };
}

function scaleRgbLocal(value: Rgb, scale: number): Rgb {
	return [value[0] * scale, value[1] * scale, value[2] * scale];
}

function readingOfResolved(
	resolved: ResolvedCelestialBody,
	frame: LocalFrame,
): GeographicBodyReading {
	const direct = resolved.directNormalIlluminance;
	const up = frame.up;
	const cosine = Math.max(
		0,
		resolved.geometricDirection[0] * up[0] +
			resolved.geometricDirection[1] * up[1] +
			resolved.geometricDirection[2] * up[2],
	);
	const angles = directionAngles(resolved.geometricDirection, frame);
	return {
		resolved,
		direction: resolved.geometricDirection,
		apparentDirection: resolved.apparentDirection,
		azimuthDegrees: angles.azimuth,
		altitudeDegrees: angles.altitude,
		apparentAltitudeDegrees: resolved.apparentAltitudeDegrees,
		directNormalIlluminance: direct,
		horizontalIlluminance: scaleRgbLocal(direct, cosine),
		phaseAngleDegrees: resolved.phaseAngleDegrees,
		illuminatedFraction: resolved.illuminatedFraction,
	};
}

function sampleField(map: SkyRadianceMap, direction: Vec3): Rgb {
	return map.sample(direction);
}

function keyOf(sky: SceneGeographicSky, hold: SceneExposureHold | undefined): string {
	return JSON.stringify({
		site: sky.site,
		instant: sky.instant,
		atmosphere: sky.atmosphere,
		ground: sky.ground,
		artistic: sky.artistic ?? null,
		hold: hold ?? null,
		versions: [TRANSMITTANCE_WIDTH, TRANSMITTANCE_HEIGHT, SKY_WIDTH, SKY_HEIGHT, SKY_VIEW_STEPS],
	});
}

/**
 * Resolve one geographic Sky source. `hold` is the World's persisted
 * presentation intent; absence is metered.
 */
export function resolveGeographicEnvironment(
	sky: SceneSkySource,
	hold: SceneExposureHold | undefined,
): GeographicEnvironmentLook {
	if (!isGeographicSky(sky)) throw new TypeError('a geographic Sky source is required');
	const cacheKey = keyOf(sky, hold);
	let entries = lookCache.get(sky);
	if (entries === undefined) {
		entries = new Map();
		lookCache.set(sky, entries);
	}
	const cached = entries.get(cacheKey);
	if (cached !== undefined) return cached;

	const frame = siteFrame(sky.site.northBearing);
	const profile = makeEarthAtmosphere({
		hazeMultiplier: hazeMultiplier(sky.atmosphere.haze),
		groundAlbedo: sky.ground.albedo,
		siteElevationMeters: sky.site.elevation,
	});
	const observer: AtmosphereObserver = { heightMeters: 0, up: frame.up };
	const ephemeris = topocentricEphemeris(sky.site, sky.instant.utcSeconds);
	const sunDirection = artisticDirection(sky.artistic, frame);
	const sunGain = sky.artistic?.sunGain ?? 1;

	// The Sun's above-atmosphere flux is scaled before the atmosphere integral so
	// the direct source, sky in-scattering and derivative Moon geometry all see
	// the same effective Sun.
	const sunResolved = resolveCelestialBody(profile, observer, ephemeris.sun.state, frame, {
		sunGeometricDirection: sunDirection,
	});
	const sunAbove = scaleRgbLocal(sunResolved.aboveAtmosphereNormalIlluminance, sunGain);
	const sunResolvedScaled: ResolvedCelestialBody = {
		...sunResolved,
		aboveAtmosphereNormalIlluminance: sunAbove,
		directNormalIlluminance: scaleRgbLocal(sunResolved.directNormalIlluminance, sunGain),
		discRadiance: scaleRgbLocal(sunResolved.discRadiance, sunGain),
		observedDiscRadiance: scaleRgbLocal(sunResolved.observedDiscRadiance, sunGain),
		litDiscRadiance: scaleRgbLocal(sunResolved.litDiscRadiance, sunGain),
	};
	const moonResolved = resolveCelestialBody(profile, observer, ephemeris.moon.state, frame, {
		sunGeometricDirection: sunDirection ?? sunResolved.geometricDirection,
	});
	const sources: AtmosphereSource[] = [
		atmosphereSourceOf(sunResolvedScaled),
		atmosphereSourceOf(moonResolved),
	];

	const table = transmittanceTableFor(profile);
	const field = buildSkyRadianceMap(profile, observer, frame, sources, {
		width: SKY_WIDTH,
		height: SKY_HEIGHT,
		viewSteps: SKY_VIEW_STEPS,
		transmittanceTable: table,
		skyTint: sky.artistic?.skyTint,
		multipleScattering: {
			solarAltitudeDegrees: sunResolvedScaled.geometricAltitudeDegrees,
			solarNormalIlluminance: rec709Luminance(sunAbove),
		},
	});

	// Metered gain: effective open-sky horizontal illuminance from both bodies and
	// the disc-free field, including the local ground bounce.
	const diffuse = diffuseSkyIrradiance(profile, observer, frame.up, sources, {
		radianceMap: field,
		includeGround: true,
		groundAlbedo: sky.ground.albedo,
	});
	const sunDirect = directNormalIlluminance(
		profile,
		observer,
		atmosphereSourceOf(sunResolvedScaled),
	);
	const moonDirect = directNormalIlluminance(profile, observer, atmosphereSourceOf(moonResolved));
	const sunHorizontalLux =
		rec709Luminance(sunDirect) * Math.max(0, sunResolvedScaled.geometricDirection[1]);
	const moonHorizontalLux =
		rec709Luminance(moonDirect) * Math.max(0, moonResolved.geometricDirection[1]);
	const meterIlluminance =
		rec709Luminance(diffuse.irradiance) + sunHorizontalLux + moonHorizontalLux;
	const meteredGain = Math.PI / Math.max(meterIlluminance, Math.PI);
	const baselineEV = hold?.baselineEV ?? Math.log2(meteredGain);
	const gain = hold === undefined ? meteredGain : 2 ** baselineEV;

	const sun = readingOfResolved(sunResolvedScaled, frame);
	const moon = readingOfResolved(moonResolved, frame);

	const horizonDirection = horizontalDirection(0, 0, frame);
	const zenithDirection = frame.up;
	const fieldHorizon = sampleField(field, horizonDirection);
	const fieldZenith = sampleField(field, zenithDirection);
	const groundRadiance = scaleRgbLocal(diffuse.groundRadiance, gain);
	const skyIrradiance = scaleRgbLocal(diffuse.atmosphere, gain);
	const groundIrradiance = scaleRgbLocal(diffuse.ground, gain);
	const fogColor = scaleRgbLocal(fieldHorizon, gain);
	const visibility = 20000 * (60 / 20000) ** sky.atmosphere.haze;
	const fogDensity = sky.atmosphere.haze === 0 ? 0 : Math.sqrt(Math.log(50)) / visibility;

	const look: GeographicEnvironmentLook = {
		kind: 'geographic',
		source: sky,
		artistic: sky.artistic !== undefined && Object.keys(sky.artistic).length > 0,
		frame,
		profile,
		observer,
		sun,
		moon,
		sources,
		field,
		meterIlluminance,
		meteredGain,
		gain,
		held: hold !== undefined,
		baselineEV,
		skyIrradiance,
		groundIrradiance,
		groundRadiance,
		fogColor,
		fogDensity,
		recipeKey: [
			field.recipeKey,
			field.sourcesKey,
			ephemeris.sun.state.distanceMeters.toPrecision(12),
			ephemeris.moon.state.distanceMeters.toPrecision(12),
			ephemeris.moon.state.phaseAngleDegrees?.toPrecision(12) ?? '0',
			`gain:${gain.toPrecision(12)}`,
			`hold:${hold?.baselineEV ?? 'metered'}`,
		].join('|'),
	};
	entries.set(cacheKey, look);
	return look;
}

/** The dominant body for legacy single-light consumers. */
export function dominantGeographicBody(look: GeographicEnvironmentLook): GeographicBodyReading {
	return look.sun.altitudeDegrees >= look.moon.altitudeDegrees ? look.sun : look.moon;
}

export function geographicSkylightReading(look: GeographicEnvironmentLook): {
	readonly zenith: Rgb;
	readonly horizon: Rgb;
	readonly ground: Rgb;
} {
	const zenith = scaleRgbLocal(sampleField(look.field, look.frame.up), look.gain);
	const horizon = scaleRgbLocal(
		sampleField(look.field, horizontalDirection(0, 0, look.frame)),
		look.gain,
	);
	return { zenith, horizon, ground: scaleRgbLocal(look.groundRadiance, 1) };
}

export { illuminatedFraction };
