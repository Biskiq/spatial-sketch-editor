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
export const FULL_SKY_WIDTH = 128;
export const FULL_SKY_HEIGHT = 64;
export const FULL_SKY_VIEW_STEPS = 16;
export const COARSE_SKY_WIDTH = 48;
export const COARSE_SKY_HEIGHT = 24;
export const COARSE_SKY_VIEW_STEPS = 8;

export type GeographicSkyQuality = 'full' | 'coarse';

/** Half-float maximum finite value (IEEE 754 binary16). */
const HALF_FLOAT_SAFE_MAX = 60_000;

function qualityDims(quality: GeographicSkyQuality): {
	readonly width: number;
	readonly height: number;
	readonly viewSteps: number;
} {
	return quality === 'coarse'
		? { width: COARSE_SKY_WIDTH, height: COARSE_SKY_HEIGHT, viewSteps: COARSE_SKY_VIEW_STEPS }
		: { width: FULL_SKY_WIDTH, height: FULL_SKY_HEIGHT, viewSteps: FULL_SKY_VIEW_STEPS };
}

function storageExponentFor(field: SkyRadianceMap, groundRadiance: Rgb): number {
	let peak = Math.max(groundRadiance[0], groundRadiance[1], groundRadiance[2], 0);
	const data = field.data;
	for (let index = 0; index < data.length; index += 1) {
		const value = data[index]!;
		if (value > peak) peak = value;
	}
	if (!(peak > HALF_FLOAT_SAFE_MAX)) return 0;
	return -Math.ceil(Math.log2(peak / HALF_FLOAT_SAFE_MAX));
}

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

/**
 * Pure physical/optical geographic sky product.
 *
 * Depends ONLY on the accepted `SceneGeographicSky` and evaluation quality.
 * Presentation exposure (`SceneExposureHold` / display EV) is never an input
 * here and never enters `opticalKey`.
 */
export type GeographicOpticalProduct = {
	readonly source: SceneGeographicSky;
	readonly quality: GeographicSkyQuality;
	readonly artistic: boolean;
	readonly frame: LocalFrame;
	readonly profile: AtmosphereProfile;
	readonly observer: AtmosphereObserver;
	readonly sun: GeographicBodyReading;
	readonly moon: GeographicBodyReading;
	readonly sources: readonly AtmosphereSource[];
	/** Disc-free sky radiance in cd/m² before any view gain. */
	readonly field: SkyRadianceMap;
	/** Effective open-sky horizontal illuminance before any view gain, lux in Rec.709 Y. */
	readonly meterIlluminance: number;
	readonly meteredGain: number;
	/** Diffuse sky irradiance on the local up direction, before any view gain (lux). */
	readonly skyIrradiance: Rgb;
	/** Diffuse ground-bounce irradiance on the local up direction, before any view gain (lux). */
	readonly groundIrradiance: Rgb;
	/** Lambertian ground radiance, before any view gain (cd/m²). */
	readonly groundRadiance: Rgb;
	/** Horizon in-scatter fog colour, before any view gain (cd/m²). */
	readonly fogColor: Rgb;
	readonly fogDensity: number;
	/** Power-of-two storage exponent (<= 0) when half-float storage would overflow; 0 otherwise. */
	readonly storageExponent: number;
	/** Pure optical product identity; independent of display exposure and hold. */
	readonly opticalKey: string;
};

export type GeographicEnvironmentLook = GeographicOpticalProduct & {
	readonly kind: 'geographic';
	readonly gain: number;
	readonly held: boolean;
	readonly baselineEV: number;
	/** Alias of `opticalKey`: pure optical product identity, never includes exposure/hold. */
	readonly recipeKey: string;
};

const PRODUCT_CACHE_MAX = 16;
const productCache = new Map<string, GeographicOpticalProduct>();
let producerFullBuilds = 0;
let producerCoarseBuilds = 0;
let producerCacheHits = 0;

/** Runtime producer counters for verifying zero optical rebuilds on exposure-only edits. */
export function getGeographicProducerStats(): {
	readonly fullBuilds: number;
	readonly coarseBuilds: number;
	readonly cacheHits: number;
} {
	return {
		fullBuilds: producerFullBuilds,
		coarseBuilds: producerCoarseBuilds,
		cacheHits: producerCacheHits,
	};
}

let productInstalledListeners: Set<(product: GeographicOpticalProduct) => void> | null = null;

/** Subscribe to worker-installed full geographic optical products (for reactive reflection coordination). */
export function onGeographicProductInstalled(
	listener: (product: GeographicOpticalProduct) => void,
): () => void {
	if (productInstalledListeners === null) productInstalledListeners = new Set();
	productInstalledListeners.add(listener);
	return () => {
		productInstalledListeners?.delete(listener);
	};
}

/** Install a worker-evaluated optical product into the main-thread cache. */
export function installGeographicOpticalProduct(product: GeographicOpticalProduct): void {
	const cacheKey = opticalCacheKeyOf(product.source, product.quality);
	if (productCache.size >= PRODUCT_CACHE_MAX && !productCache.has(cacheKey)) {
		productCache.delete(productCache.keys().next().value as string);
	}
	productCache.set(cacheKey, product);
	if (product.quality === 'full' && productInstalledListeners !== null) {
		for (const listener of productInstalledListeners) listener(product);
	}
}

/**
 * Lightweight body-only ephemeris & photometry resolution (zero sky radiance
 * map or diffuse quadrature). Used by shadow-key and panel readouts so Stage
 * consumers never trigger a synchronous full-field build during scrub.
 */
export function resolveGeographicBodies(sky: SceneGeographicSky): {
	readonly frame: LocalFrame;
	readonly sun: GeographicBodyReading;
	readonly moon: GeographicBodyReading;
} {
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
	return {
		frame,
		sun: readingOfResolved(sunResolvedScaled, frame),
		moon: readingOfResolved(moonResolved, frame),
	};
}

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

/** Semantic identity of a geographic sky source (safe across Web Worker structuredClone). */
export function geographicSkySourceKey(sky: SceneGeographicSky): string {
	return JSON.stringify({
		site: sky.site,
		instant: sky.instant,
		atmosphere: sky.atmosphere,
		ground: sky.ground,
		artistic: sky.artistic ?? null,
	});
}

function opticalCacheKeyOf(sky: SceneGeographicSky, quality: GeographicSkyQuality): string {
	const dims = qualityDims(quality);
	return JSON.stringify({
		site: sky.site,
		instant: sky.instant,
		atmosphere: sky.atmosphere,
		ground: sky.ground,
		artistic: sky.artistic ?? null,
		versions: [TRANSMITTANCE_WIDTH, TRANSMITTANCE_HEIGHT, dims.width, dims.height, dims.viewSteps],
	});
}

/** Read an already-cached optical product without triggering evaluation. */
export function cachedGeographicOpticalProduct(
	sky: SceneGeographicSky,
	quality: GeographicSkyQuality = 'full',
): GeographicOpticalProduct | undefined {
	return productCache.get(opticalCacheKeyOf(sky, quality));
}

/**
 * Resolve the pure physical/optical product for one geographic Sky source.
 * Exposure-only edits never call into this or miss its cache.
 */
export function resolveGeographicOpticalProduct(
	sky: SceneGeographicSky,
	quality: GeographicSkyQuality = 'full',
): GeographicOpticalProduct {
	const cacheKey = opticalCacheKeyOf(sky, quality);
	const cached = productCache.get(cacheKey);
	if (cached !== undefined) {
		producerCacheHits += 1;
		return cached;
	}
	if (quality === 'coarse') producerCoarseBuilds += 1;
	else producerFullBuilds += 1;

	const dims = qualityDims(quality);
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
		width: dims.width,
		height: dims.height,
		viewSteps: dims.viewSteps,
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
	const sunCos = Math.max(0, sunResolvedScaled.geometricDirection[1]);
	const moonCos = Math.max(0, moonResolved.geometricDirection[1]);
	const sunHorizontalLux = rec709Luminance(sunDirect) * sunCos;
	const moonHorizontalLux = rec709Luminance(moonDirect) * moonCos;
	const meterIlluminance =
		rec709Luminance(diffuse.irradiance) + sunHorizontalLux + moonHorizontalLux;
	const meteredGain = Math.PI / Math.max(meterIlluminance, Math.PI);

	const sun = readingOfResolved(sunResolvedScaled, frame);
	const moon = readingOfResolved(moonResolved, frame);

	const horizonDirection = horizontalDirection(0, 0, frame);
	const fieldHorizon = sampleField(field, horizonDirection);
	// Lambertian ground radiance L_g = (albedo / π) * (E_sky + E_sun_horiz + E_moon_horiz).
	const albedo = sky.ground.albedo;
	const groundRadiance: Rgb = [
		(albedo[0] / Math.PI) *
			(diffuse.atmosphere[0] + sunDirect[0] * sunCos + moonDirect[0] * moonCos),
		(albedo[1] / Math.PI) *
			(diffuse.atmosphere[1] + sunDirect[1] * sunCos + moonDirect[1] * moonCos),
		(albedo[2] / Math.PI) *
			(diffuse.atmosphere[2] + sunDirect[2] * sunCos + moonDirect[2] * moonCos),
	];
	const skyIrradiance = diffuse.atmosphere;
	// Upward diffuse ground-bounce irradiance on a downward-facing receiver: π * L_g.
	const groundIrradiance: Rgb = [
		groundRadiance[0] * Math.PI,
		groundRadiance[1] * Math.PI,
		groundRadiance[2] * Math.PI,
	];
	const fogColor = fieldHorizon;
	const visibility = 20000 * (60 / 20000) ** sky.atmosphere.haze;
	const fogDensity = sky.atmosphere.haze === 0 ? 0 : Math.sqrt(Math.log(50)) / visibility;
	const storageExponent = storageExponentFor(field, groundRadiance);

	const opticalKey = [
		field.recipeKey,
		field.sourcesKey,
		ephemeris.sun.state.distanceMeters.toPrecision(12),
		ephemeris.moon.state.distanceMeters.toPrecision(12),
		ephemeris.moon.state.phaseAngleDegrees?.toPrecision(12) ?? '0',
		`exp:${storageExponent}`,
	].join('|');

	const product: GeographicOpticalProduct = {
		source: sky,
		quality,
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
		skyIrradiance,
		groundIrradiance,
		groundRadiance,
		fogColor,
		fogDensity,
		storageExponent,
		opticalKey,
	};
	if (productCache.size >= PRODUCT_CACHE_MAX) {
		productCache.delete(productCache.keys().next().value as string);
	}
	productCache.set(cacheKey, product);
	return product;
}

const lookWrapperCache = new WeakMap<
	GeographicOpticalProduct,
	Map<string, GeographicEnvironmentLook>
>();

/**
 * Attach presentation exposure intent to an already-resolved optical product.
 * O(1) pure arithmetic: zero optical rebuilds.
 */
export function attachGeographicPresentation(
	product: GeographicOpticalProduct,
	hold: SceneExposureHold | undefined,
): GeographicEnvironmentLook {
	const holdKey = hold === undefined ? 'metered' : `${hold.mode}:${hold.baselineEV}`;
	let entries = lookWrapperCache.get(product);
	if (entries === undefined) {
		entries = new Map();
		lookWrapperCache.set(product, entries);
	}
	const cached = entries.get(holdKey);
	if (cached !== undefined) return cached;
	const baselineEV = hold?.baselineEV ?? Math.log2(product.meteredGain);
	const gain = hold === undefined ? product.meteredGain : 2 ** baselineEV;
	const look: GeographicEnvironmentLook = {
		...product,
		kind: 'geographic',
		gain,
		held: hold !== undefined,
		baselineEV,
		recipeKey: product.opticalKey,
	};
	entries.set(holdKey, look);
	return look;
}

/**
 * Resolve one geographic Sky source. `hold` is the World's persisted
 * presentation intent; absence is metered.
 */
export function resolveGeographicEnvironment(
	sky: SceneSkySource,
	hold: SceneExposureHold | undefined,
	options?: { readonly quality?: GeographicSkyQuality },
): GeographicEnvironmentLook {
	if (!isGeographicSky(sky)) throw new TypeError('a geographic Sky source is required');
	const product = resolveGeographicOpticalProduct(sky, options?.quality ?? 'full');
	return attachGeographicPresentation(product, hold);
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
	const zenith = sampleField(look.field, look.frame.up);
	const horizon = sampleField(look.field, horizontalDirection(0, 0, look.frame));
	return { zenith, horizon, ground: look.groundRadiance };
}

export { illuminatedFraction };
