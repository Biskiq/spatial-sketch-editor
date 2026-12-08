/**
 * One explicit geographic Sky variant. The stylized presets above keep their own
 * evaluator; this source names a site, a UTC instant and the atmosphere the
 * ephemeris and radiance model evaluate. Nothing evaluated is stored.
 */
export const SCENE_GEOGRAPHIC_SKY_KIND = 'geographic' as const;

/** Gregorian dates 1900-01-01T00:00:00Z through 2100-12-31T23:59:59Z. */
export const SCENE_GEOGRAPHIC_UTC_MIN = -2208988800 as const;
export const SCENE_GEOGRAPHIC_UTC_MAX = 4133980799 as const;

/** Civil display offset bounds, in whole minutes (UTC−12:00…UTC+14:00). */
export const SCENE_GEOGRAPHIC_OFFSET_MINUTES_MIN = -720 as const;
export const SCENE_GEOGRAPHIC_OFFSET_MINUTES_MAX = 840 as const;

/** The clear-to-hazy aerosol range, an authored optical-depth multiplier. */
export const SCENE_GEOGRAPHIC_HAZE_MIN = 0 as const;
export const SCENE_GEOGRAPHIC_HAZE_MAX = 1 as const;

/** Initial geographic defaults for a site with no authored ground or haze. */
export const SCENE_GEOGRAPHIC_DEFAULT_HAZE = 0.15 as const;
export const SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO = [0.2, 0.2, 0.2] as const;

/** A world-space direction or linear RGB triple: finite numbers, never encoded. */
export type SceneSkyTriple = readonly [number, number, number];

/** Geographic observer. Longitude is east-positive; northBearing is clockwise from world −Z. */
export type SceneGeographicSite = {
	/** Degrees in [−90, 90]. */
	readonly latitude: number;
	/** Degrees in [−180, 180). */
	readonly longitude: number;
	/** Metres above the reference ellipsoid, in [−400, 8000]. */
	readonly elevation: number;
	/** Site north in degrees clockwise from world −Z, in [0, 360). */
	readonly northBearing: number;
};

/**
 * Canonical UTC instant plus the fixed civil offset used to label it. The offset
 * is explicit so repeated and skipped local hours stay unambiguous, and so the
 * stored instant does not change with the device zone or its DST rules.
 */
export type SceneGeographicInstant = {
	/** Integer Unix seconds, Gregorian 1900–2100. */
	readonly utcSeconds: number;
	/** Whole minutes in [−720, 840]; the displayed clock is UTC + offset. */
	readonly offsetMinutes: number;
};

/** Authored clear-to-hazy state; the three-channel atmosphere table is pinned code. */
export type SceneGeographicAtmosphere = {
	readonly haze: number;
};

/** Actual horizon ground: linear Lambertian albedo, one channel each. */
export type SceneGeographicGround = {
	readonly albedo: SceneSkyTriple;
};

/**
 * Sparse Artistic overrides of the Natural base state. Presence is Artistic;
 * absence is Natural. The first model admits only body direction, direct-source
 * gain and sky tint. `sunDirection` is a unit world vector.
 */
export type SceneArtisticSky = {
	readonly sunDirection?: SceneSkyTriple;
	/** Linear multiplier on the direct solar source, in [0, 8]. */
	readonly sunGain?: number;
	/** Linear multiplier on the disc-free sky, channels in [0, 4]. */
	readonly skyTint?: SceneSkyTriple;
};

/** The geographic Sky source. `kind` is the only discriminant; presets have none. */
export type SceneGeographicSky = {
	readonly kind: typeof SCENE_GEOGRAPHIC_SKY_KIND;
	readonly site: SceneGeographicSite;
	readonly instant: SceneGeographicInstant;
	readonly atmosphere: SceneGeographicAtmosphere;
	readonly ground: SceneGeographicGround;
	readonly artistic?: SceneArtisticSky;
};

/** Held meter-baseline bounds, in stops, inclusive. */
export const SCENE_EXPOSURE_BASELINE_EV_MIN = -40 as const;
export const SCENE_EXPOSURE_BASELINE_EV_MAX = 0 as const;

/**
 * A held view baseline. Absence is **metered**: the geographic recipe derives
 * `π / max(E_meter, π)` from the effective open-sky horizontal illuminance and
 * freezes nothing. A hold stores that baseline in stops so a day-to-night
 * sequence keeps one display gain. It is not user exposure compensation, which
 * stays in `SceneReproduction.exposureEV`.
 */
export type SceneExposureHold = {
	readonly mode: 'held';
	/** Finite stops in [−40, 0]; `0` is the gain of a night sky. */
	readonly baselineEV: number;
};
