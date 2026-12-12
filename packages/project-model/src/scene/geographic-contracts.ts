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

/**
 * Inclusive bounds of the physical Earth atmosphere (E1). Optical depth is at
 * 550 nm; scale heights are metres; ozone is the vertical column in Dobson units.
 */
export const SCENE_GEOGRAPHIC_ATMOSPHERE_BOUNDS = {
	aerosolOpticalDepth: [0, 3],
	angstromExponent: [-0.5, 3],
	aerosolAlbedo: [0, 1],
	aerosolAsymmetry: [-0.95, 0.95],
	aerosolScaleHeight: [200, 8000],
	molecularScaleHeight: [6000, 10000],
	ozoneColumn: [0, 600],
} as const;

/**
 * The Natural Earth atmosphere: the pinned Hillaire/Bruneton clear-sky table
 * (aerosol extinction 4.44e-6 m⁻¹ at 1.2 km scale height, albedo 0.9, g 0.8,
 * wavelength-flat) at LF4's default haze multiplier 1.45, a 300 DU ozone layer
 * and the 8 km molecular scale height.
 */
export const SCENE_GEOGRAPHIC_NATURAL_ATMOSPHERE = {
	aerosolOpticalDepth: 0.0077,
	angstromExponent: 0,
	aerosolAlbedo: 0.9,
	aerosolAsymmetry: 0.8,
	aerosolScaleHeight: 1200,
	molecularScaleHeight: 8000,
	ozoneColumn: 300,
} as const;

/** Initial geographic ground for a site with no authored ground. */
export const SCENE_GEOGRAPHIC_DEFAULT_GROUND_ALBEDO = [0.2, 0.2, 0.2] as const;

/** Bounds of the Artistic scattering and absorption scales. */
export const SCENE_ARTISTIC_MEDIUM_SCALE_MAX = 8 as const;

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

/**
 * The physical Earth atmosphere evaluated spectrally (E1). The molecular,
 * aerosol and ozone layers are spherical shells over the site's ground; the
 * cross-section tables are pinned code. Every member is required.
 */
export type SceneGeographicAtmosphere = {
	/** Aerosol vertical optical depth at 550 nm above the site, in [0, 3]. */
	readonly aerosolOpticalDepth: number;
	/** Ångström exponent of aerosol extinction, in [−0.5, 3]. */
	readonly angstromExponent: number;
	/** Aerosol single-scattering albedo, in [0, 1]. */
	readonly aerosolAlbedo: number;
	/** Henyey–Greenstein asymmetry of the aerosol phase, in [−0.95, 0.95]. */
	readonly aerosolAsymmetry: number;
	/** Aerosol scale height above the site ground, metres in [200, 8000]. */
	readonly aerosolScaleHeight: number;
	/** Molecular scale height above sea level, metres in [6000, 10000]. */
	readonly molecularScaleHeight: number;
	/** Vertical ozone column, Dobson units in [0, 600]. */
	readonly ozoneColumn: number;
};

/** Actual horizon ground: linear Lambertian albedo, one channel each. */
export type SceneGeographicGround = {
	readonly albedo: SceneSkyTriple;
};

/**
 * Sparse Artistic overrides of the Natural base state. Presence is Artistic;
 * absence is Natural. `sunDirection` is a unit world vector. Every override is
 * an input to the one physical evaluation, so it reaches every consumer.
 */
export type SceneArtisticSky = {
	readonly sunDirection?: SceneSkyTriple;
	/** Linear multiplier on the direct solar source, in [0, 8]. */
	readonly sunGain?: number;
	/** Linear multiplier on the disc-free sky, channels in [0, 4]. */
	readonly skyTint?: SceneSkyTriple;
	/** Multiplier on every scattering coefficient, in [0, 8]. */
	readonly scatteringScale?: number;
	/** Multiplier on every absorption coefficient, in [0, 8]. */
	readonly absorptionScale?: number;
};

/** The geographic Sky source. `kind` is the only discriminant; presets have none. */
export type SceneGeographicSky = {
	readonly clouds?: import('../units/weather').CloudLayer;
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
