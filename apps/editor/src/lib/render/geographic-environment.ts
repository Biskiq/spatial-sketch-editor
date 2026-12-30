/**
 * The geographic effective state (LF4 bodies and exposure, E1 atmosphere).
 *
 * One accepted `SceneGeographicSky` and the World's presentation intent are
 * resolved here into every term the renderer consumes: topocentric bodies,
 * spectral direct light, the disc-free Earth-intersected field, diffuse sky
 * and ground irradiance, the open ground's radiance, the camera-independent
 * aerial-perspective table and the one photometric view gain. The stylized
 * preset evaluator is separate and unchanged.
 *
 * The atmosphere is the E1 spectral Earth (`atmosphere/spectral`): the bounded
 * recipe resolves to recipe-level tables reused across instants, and each
 * instant integrates the field, irradiances and aerial table from the same
 * effective bodies. A physical change reaches every consumer through this one
 * product; the display grade never alters it.
 *
 * Establish the baseline gain from the **effective open-sky horizontal
 * illuminance** (bodies plus diffuse sky) as `π / max(E_meter, π)`, then apply
 * the optional held baseline. Held-versus-metered is persisted presentation
 * intent, not an optical input.
 *
 * Products are cached by their immutable source and not mutated; the gain is
 * applied by consumers (shader uniform, light intensity, hemisphere colour).
 */

import { bodyAt, cloudyWorld } from './weather/field';
import {
	geographicSkyFrom,
	isGeographicSky,
	type SceneArtisticSky,
	type SceneExposureHold,
	type SceneGeographicSky,
	type SceneSkySource,
} from '@portfolio/project-model/units';
import {
	atmosphereValidity,
	finishAtmosphere,
	horizontalDirection,
	illuminatedFraction,
	normalize,
	rec709Luminance,
	resolveCelestialBody,
	siteFrame,
	worldAtmosphereSteps,
	worldColumnOptics,
	worldDirectional,
	worldRecipeTables,
	worldTransmittance,
	type AerialTable,
	type AtmosphereSteps,
	type AtmosphereValidity,
	type CelestialBodyState,
	type EarthRecipe,
	type LocalFrame,
	type ResolvedCelestialBody,
	type Rgb,
	type SkyRadianceMap,
	type Vec3,
	type WorldAtmosphereQuality,
} from '$lib/render/atmosphere';
import { SPECTRAL_DATA_VERSION } from '$lib/render/atmosphere/spectral/data';
import { topocentricEphemeris } from '$lib/render/environment/ephemeris';

export type GeographicSkyQuality = WorldAtmosphereQuality;

/** The site a World gets when its Sky first becomes geographic (Toronto). */
export const DEFAULT_SKY_SITE = {
	latitude: 43.6532,
	longitude: -79.3832,
	elevation: 76,
	northBearing: 0,
} as const;

/** Half-float maximum finite value (IEEE 754 binary16). */
const HALF_FLOAT_SAFE_MAX = 60_000;

function peakOf(data: Float32Array, start: number): number {
	let peak = start;
	for (let index = 0; index < data.length; index += 1) {
		const value = data[index]!;
		if (value > peak) peak = value;
	}
	return peak;
}

function storageExponentFor(field: SkyRadianceMap, aerial: AerialTable, ground: Rgb): number {
	const peak = peakOf(
		aerial.data,
		peakOf(field.data, Math.max(ground[0], ground[1], ground[2], 0)),
	);
	if (!(peak > HALF_FLOAT_SAFE_MAX)) return 0;
	return -Math.ceil(Math.log2(peak / HALF_FLOAT_SAFE_MAX));
}

/** The World's bounded Earth recipe: Natural physics plus any explicit artistic medium scale.
 * Plain values only (albedo copied), so it can be posted to a worker from reactive state. */
export function earthRecipeOf(sky: SceneGeographicSky): EarthRecipe {
	const atmosphere = sky.atmosphere;
	const albedo = sky.ground.albedo;
	return {
		siteElevationMeters: sky.site.elevation,
		molecularScaleHeightMeters: atmosphere.molecularScaleHeight,
		aerosolScaleHeightMeters: atmosphere.aerosolScaleHeight,
		aerosolOpticalDepth: atmosphere.aerosolOpticalDepth,
		angstromExponent: atmosphere.angstromExponent,
		aerosolAlbedo: atmosphere.aerosolAlbedo,
		aerosolAsymmetry: atmosphere.aerosolAsymmetry,
		ozoneColumnDobson: atmosphere.ozoneColumn,
		groundAlbedo: [albedo[0], albedo[1], albedo[2]],
		scatteringScale: sky.artistic?.scatteringScale ?? 1,
		absorptionScale: sky.artistic?.absorptionScale ?? 1,
	};
}

/** The recipe of a Sky that nobody has edited yet; the app ships the table for this one. */
export function defaultSkyRecipe(): EarthRecipe {
	return earthRecipeOf(
		geographicSkyFrom({ site: DEFAULT_SKY_SITE, instant: { utcSeconds: 0, offsetMinutes: 0 } }),
	);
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
	/**
	 * Transport, resolution and recipe envelope of every atmospheric term, whether
	 * it is physically based, and the accuracy the reference supports for this
	 * recipe at this instant's Sun elevation.
	 */
	readonly validity: AtmosphereValidity;
	readonly artistic: boolean;
	readonly frame: LocalFrame;
	/** The resolved Earth recipe every atmospheric term was integrated from. */
	readonly recipe: EarthRecipe;
	/** Height of the World's sky observer above the site ground, metres. */
	readonly observerHeightMeters: number;
	readonly sun: GeographicBodyReading;
	readonly moon: GeographicBodyReading;
	/** Disc-free, Earth-intersected sky radiance in cd/m² before any view gain. */
	readonly field: SkyRadianceMap;
	/** Camera-independent aerial perspective (transmittance and phase-free in-scatter tiles). */
	readonly aerial: AerialTable;
	/** Effective open-sky horizontal illuminance before any view gain, lux in Rec.709 Y. */
	readonly meterIlluminance: number;
	readonly meteredGain: number;
	/** Diffuse sky irradiance on the local up direction, before any view gain (lux). */
	readonly skyIrradiance: Rgb;
	/** Diffuse irradiance on a downward receiver from the Earth-intersected lower field (lux). */
	readonly groundIrradiance: Rgb;
	/** Open ground's outgoing radiance at the observer's foot point, before any view gain (cd/m²). */
	readonly groundRadiance: Rgb;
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

/**
 * Optical products resident per realm (main thread and evaluation worker each
 * hold one cache): at most 16, and at most 48 MiB of field and aerial data, so
 * a burst of full products (~14 MiB each: 12 aerial levels) cannot accumulate past the budget.
 */
const PRODUCT_CACHE_MAX = 16;
export const PRODUCT_CACHE_BYTES = 48 * 1024 * 1024;
const productCache = new Map<string, GeographicOpticalProduct>();
let productCacheBytes = 0;

function productBytes(product: GeographicOpticalProduct): number {
	return (
		(product.field.weather?.clear.byteLength ?? 0) +
		product.field.data.byteLength +
		product.aerial.data.byteLength
	);
}

function cacheProduct(cacheKey: string, product: GeographicOpticalProduct): void {
	const previous = productCache.get(cacheKey);
	if (previous !== undefined) {
		productCache.delete(cacheKey);
		productCacheBytes -= productBytes(previous);
	}
	const bytes = productBytes(product);
	while (
		productCache.size > 0 &&
		(productCache.size >= PRODUCT_CACHE_MAX || productCacheBytes + bytes > PRODUCT_CACHE_BYTES)
	) {
		const oldest = productCache.keys().next().value as string;
		productCacheBytes -= productBytes(productCache.get(oldest)!);
		productCache.delete(oldest);
	}
	productCache.set(cacheKey, product);
	productCacheBytes += bytes;
}

/** Resident optical products in this realm and their field and aerial bytes. */
export function geographicProductResidency(): {
	readonly products: number;
	readonly bytes: number;
} {
	return { products: productCache.size, bytes: productCacheBytes };
}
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
	const cacheKey = opticalCacheKeyOf(product.source, product.quality, product.validity.transport);
	cacheProduct(cacheKey, product);
	if (product.quality === 'full' && productInstalledListeners !== null) {
		for (const listener of productInstalledListeners) listener(product);
	}
}

type ResolvedBodies = {
	readonly sun: ResolvedCelestialBody;
	readonly moon: ResolvedCelestialBody;
	readonly sunDistanceMeters: number;
	readonly moonDistanceMeters: number;
};

/**
 * Both effective bodies from the one LF4 ephemeris. An artistic Sun direction
 * replaces the Sun's geometric direction (and so every consumer's), keeping its
 * ephemeris distance; the Sun gain scales its above-atmosphere flux.
 */
function openGroundRadiance(
	albedo: readonly [number, number, number],
	skyIrradiance: Rgb,
	sun: GeographicBodyReading,
	moon: GeographicBodyReading,
): Rgb {
	const sunCos = Math.max(0, sun.direction[1]);
	const moonCos = Math.max(0, moon.direction[1]);
	const channel = (c: 0 | 1 | 2) =>
		(albedo[c] / Math.PI) *
		(skyIrradiance[c] +
			sun.directNormalIlluminance[c] * sunCos +
			moon.directNormalIlluminance[c] * moonCos);
	return [channel(0), channel(1), channel(2)];
}

function resolveBodies(sky: SceneGeographicSky, frame: LocalFrame): ResolvedBodies {
	const optics = worldColumnOptics(earthRecipeOf(sky));
	// The one direct-light calculation (visible-disc transmittance); every reading
	// of the bodies, full product or body-only, comes from here.
	const transmittance = (direction: Vec3, angularRadiusRadians: number) =>
		worldTransmittance(optics, direction, angularRadiusRadians);
	const ephemeris = topocentricEphemeris(sky.site, sky.instant.utcSeconds);
	const sunDirection = artisticDirection(sky.artistic);
	const sunState: CelestialBodyState =
		sunDirection === undefined
			? ephemeris.sun.state
			: {
					...ephemeris.sun.state,
					azimuthDegrees: directionAngles(sunDirection, frame).azimuth,
					geometricAltitudeDegrees: directionAngles(sunDirection, frame).altitude,
				};
	const sunGain = sky.artistic?.sunGain ?? 1;
	const sunResolved = resolveCelestialBody(sunState, frame, { transmittance });
	const sun: ResolvedCelestialBody = {
		...sunResolved,
		aboveAtmosphereNormalIlluminance: scaleRgbLocal(
			sunResolved.aboveAtmosphereNormalIlluminance,
			sunGain,
		),
		directNormalIlluminance: scaleRgbLocal(sunResolved.directNormalIlluminance, sunGain),
		discRadiance: scaleRgbLocal(sunResolved.discRadiance, sunGain),
		observedDiscRadiance: scaleRgbLocal(sunResolved.observedDiscRadiance, sunGain),
		litDiscRadiance: scaleRgbLocal(sunResolved.litDiscRadiance, sunGain),
	};
	const moon = resolveCelestialBody(ephemeris.moon.state, frame, {
		sunGeometricDirection: sun.geometricDirection,
		transmittance,
	});
	return {
		sun,
		moon,
		sunDistanceMeters: ephemeris.sun.state.distanceMeters,
		moonDistanceMeters: ephemeris.moon.state.distanceMeters,
	};
}

/**
 * Lightweight body-only resolution: ephemeris, photometry and spectral direct
 * transmittance, with no field, aerial table or scattering tables. Used by
 * shadow-key and panel readouts so Stage consumers never trigger a synchronous
 * full build during scrub.
 */
export function resolveGeographicBodies(sky: SceneGeographicSky): {
	readonly frame: LocalFrame;
	readonly sun: GeographicBodyReading;
	readonly moon: GeographicBodyReading;
} {
	const frame = siteFrame(sky.site.northBearing);
	const bodies = resolveBodies(sky, frame);
	return {
		frame,
		sun: bodyAt(readingOfResolved(bodies.sun, frame), sky.clouds),
		moon: bodyAt(readingOfResolved(bodies.moon, frame), sky.clouds),
	};
}

function artisticDirection(artistic: SceneArtisticSky | undefined): Vec3 | undefined {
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

/** Semantic identity of a geographic sky source (safe across Web Worker structuredClone). */
export function geographicSkySourceKey(sky: SceneGeographicSky): string {
	return JSON.stringify({
		site: sky.site,
		instant: sky.instant,
		atmosphere: sky.atmosphere,
		clouds: sky.clouds,
		ground: sky.ground,
		artistic: sky.artistic ?? null,
	});
}

type Transport = AtmosphereValidity['transport'];

function opticalCacheKeyOf(
	sky: SceneGeographicSky,
	quality: GeographicSkyQuality,
	transport: Transport,
): string {
	return JSON.stringify([geographicSkySourceKey(sky), SPECTRAL_DATA_VERSION, quality, transport]);
}

/**
 * Read an already-cached optical product without triggering evaluation: the
 * directional product when one is cached, else the preview.
 */
export function cachedGeographicOpticalProduct(
	sky: SceneGeographicSky,
	quality: GeographicSkyQuality = 'full',
	transport?: Transport,
): GeographicOpticalProduct | undefined {
	if (transport !== undefined) return productCache.get(opticalCacheKeyOf(sky, quality, transport));
	return (
		productCache.get(opticalCacheKeyOf(sky, quality, 'directional')) ??
		productCache.get(opticalCacheKeyOf(sky, quality, 'preview'))
	);
}

/**
 * Resolve the pure physical/optical product for one geographic Sky source.
 * Exposure-only edits never call into this or miss its cache.
 */
export function resolveGeographicOpticalProduct(
	sky: SceneGeographicSky,
	quality: GeographicSkyQuality = 'full',
): GeographicOpticalProduct {
	return finishAtmosphere(geographicOpticalSteps(sky, quality));
}

/** The same in steps, for whoever has the aerial table built elsewhere meanwhile. */
export function* geographicOpticalSteps(
	sky: SceneGeographicSky,
	quality: GeographicSkyQuality,
): AtmosphereSteps<GeographicOpticalProduct> {
	const recipe = earthRecipeOf(sky);
	const transport: Transport = worldDirectional(recipe) !== null ? 'directional' : 'preview';
	const cacheKey = opticalCacheKeyOf(sky, quality, transport);
	const cached = productCache.get(cacheKey);
	if (cached !== undefined) {
		producerCacheHits += 1;
		return cached;
	}
	if (quality === 'coarse') producerCoarseBuilds += 1;
	else producerFullBuilds += 1;

	const frame = siteFrame(sky.site.northBearing);
	const bodies = resolveBodies(sky, frame);
	const sunAboveLux = rec709Luminance(bodies.sun.aboveAtmosphereNormalIlluminance);
	const moonAboveLux = rec709Luminance(bodies.moon.aboveAtmosphereNormalIlluminance);
	const sourcesKey = [
		...bodies.sun.geometricDirection,
		sunAboveLux,
		bodies.sun.geometricVisibleDiscFraction,
		...bodies.moon.geometricDirection,
		moonAboveLux,
		bodies.moon.geometricVisibleDiscFraction,
	]
		.map((value) => value.toPrecision(9))
		.join(',');
	const clear = yield* worldAtmosphereSteps(
		worldRecipeTables(recipe, quality),
		frame,
		{ direction: bodies.sun.geometricDirection, aboveLux: sunAboveLux },
		{ direction: bodies.moon.geometricDirection, aboveLux: moonAboveLux },
		{ quality, tint: sky.artistic?.skyTint, sourcesKey },
	);
	const unshaded = [
		readingOfResolved(bodies.sun, frame),
		readingOfResolved(bodies.moon, frame),
	] as const;
	const world = cloudyWorld(clear, sky.clouds, unshaded);
	const sun = bodyAt(unshaded[0], sky.clouds);
	const moon = bodyAt(unshaded[1], sky.clouds);

	// Metered gain: effective open-sky horizontal illuminance from both bodies'
	// spectral direct light and the disc-free field's upper hemisphere.
	const meterIlluminance =
		rec709Luminance(world.skyIrradiance) +
		rec709Luminance(sun.horizontalIlluminance) +
		rec709Luminance(moon.horizontalIlluminance);
	const meteredGain = Math.PI / Math.max(meterIlluminance, Math.PI);
	// Open ground radiance is what the lit ground reflects: ρ/π times the open
	// sky and the bodies' direct light, the same terms the receiver and lights
	// carry. The transport's own ground (the field's lower hemisphere and the
	// aerial ground hits) agrees within its quadrature (QA record).
	const groundRadiance = openGroundRadiance(sky.ground.albedo, world.skyIrradiance, sun, moon);
	const storageExponent = storageExponentFor(world.field, world.aerial, groundRadiance);

	const opticalKey = [
		world.field.recipeKey,
		world.field.sourcesKey,
		world.aerial.key,
		bodies.sunDistanceMeters.toPrecision(12),
		bodies.moonDistanceMeters.toPrecision(12),
		bodies.moon.phaseAngleDegrees.toPrecision(12),
		`exp:${storageExponent}`,
	].join('|');

	const product: GeographicOpticalProduct = {
		source: sky,
		quality,
		validity: atmosphereValidity(
			world.transport,
			quality,
			recipe,
			sky.artistic?.skyTint !== undefined,
			sun.altitudeDegrees,
		),
		artistic: sky.artistic !== undefined && Object.keys(sky.artistic).length > 0,
		frame,
		recipe,
		observerHeightMeters: world.observerHeightMeters,
		sun,
		moon,
		field: world.field,
		aerial: world.aerial,
		meterIlluminance,
		meteredGain,
		skyIrradiance: world.skyIrradiance,
		groundIrradiance: world.groundIrradiance,
		groundRadiance,
		storageExponent,
		opticalKey,
	};
	cacheProduct(cacheKey, product);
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
	const zenith = look.field.sample(look.frame.up);
	const horizon = look.field.sample(horizontalDirection(0, 0, look.frame));
	return { zenith, horizon, ground: look.groundRadiance };
}

export { illuminatedFraction };
