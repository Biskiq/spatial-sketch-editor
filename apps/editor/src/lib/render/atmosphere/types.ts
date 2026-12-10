/**
 * Shared value types for the LF4 clear-sky atmosphere evaluator.
 *
 * Everything here is plain data. Directions are unit vectors in the World
 * frame, radii and distances are metres, illuminances are lux, and radiances
 * are candela per square metre. RGB triples are linear-sRGB quantities whose
 * Rec.709 luminance is the photometric quantity named in the function that
 * returns them.
 */

/** A three-component vector. Callers must not mutate a value typed readonly. */
export type Vec3 = readonly [number, number, number];

/** A scene-linear sRGB triple. */
export type Rgb = readonly [number, number, number];

/**
 * A local horizontal frame for one geographic site.
 *
 * `up` is the outward planet radial, `north` is site north in the World frame
 * and `east` completes a right-handed horizontal frame. At a north bearing of
 * zero, north is World −Z and east is World +X, matching the Stage's existing
 * azimuth convention. At bearing +90° north turns to World +X.
 */
export type LocalFrame = {
	readonly up: Vec3;
	readonly north: Vec3;
	readonly east: Vec3;
};

/** An observer or receiver at a height above the planet's mean ground sphere. */
export type AtmosphereObserver = {
	/** Height above the ground sphere in metres, within `[0, top − ground]`. */
	readonly heightMeters: number;
	/** Outward planet radial. Defaults to World +Y. */
	readonly up?: Vec3;
};

/**
 * One fixed-sphere Earth-like atmosphere.
 *
 * Densities are normalised at the ground: the Rayleigh and Mie components are
 * `exp(-h / scaleHeight)`. Ozone uses a symmetric tent of half-width
 * `ozoneHalfWidthMeters` around `ozonePeakHeightMeters`, matching the pinned
 * Hillaire/Bruneton Earth table. All coefficients are inverse metres.
 *
 * A measured profile is identified by `atmosphereProfileKey`; reusing a table
 * or radiance map with another profile is refused.
 */
export type AtmosphereProfile = {
	readonly groundRadiusMeters: number;
	readonly topRadiusMeters: number;
	readonly rayleighScatteringPerMeter: Rgb;
	readonly rayleighScaleHeightMeters: number;
	readonly mieScatteringPerMeter: Rgb;
	readonly mieExtinctionPerMeter: Rgb;
	readonly mieScaleHeightMeters: number;
	/** Henyey–Greenstein asymmetry, in `(-1, 1)`. */
	readonly mieAsymmetry: number;
	readonly ozoneAbsorptionPerMeter: Rgb;
	readonly ozonePeakHeightMeters: number;
	readonly ozoneHalfWidthMeters: number;
	/** Linear Lambertian albedo of the local ground plane. */
	readonly groundAlbedo: Rgb;
};

/**
 * A directional celestial source above the atmosphere.
 *
 * `direction` is the geometric direction toward the body. It is not the
 * refracted display direction. `aboveAtmosphereNormalIlluminance` is the
 * RGB normal illuminance at the top of the atmosphere, with Rec.709
 * luminance in lux. The radiance integral applies extinction itself; do not
 * pass an already-extincted illuminance here.
 */
export type AtmosphereSource = {
	readonly direction: Vec3;
	readonly aboveAtmosphereNormalIlluminance: Rgb;
	/**
	 * Fraction of the disc above the astronomical horizon. Direct illumination
	 * uses it; the disc-free atmosphere integral does not.
	 */
	readonly visibleDiscFraction?: number;
};

/** A topocentric body position supplied by the ephemeris boundary. */
export type CelestialBodyState = {
	readonly kind: 'sun' | 'moon';
	/** Azimuth clockwise from site north, degrees. */
	readonly azimuthDegrees: number;
	/** Geometric topocentric altitude of the disc centre, degrees. */
	readonly geometricAltitudeDegrees: number;
	/** Topocentric distance in metres. */
	readonly distanceMeters: number;
	/** Lunar phase angle: 0° at full, 180° at new. Required for the Moon; ignored for the Sun. */
	readonly phaseAngleDegrees?: number;
};

/**
 * The effective body after atmospheric, photometric and disc geometry has
 * been resolved from one topocentric state.
 *
 * Geometric and apparent directions are kept distinct. Scattering,
 * transmittance and Earth-shadow tests use the geometric direction;
 * refraction lifts only the displayed disc. `blockedByPlanet` means the
 * observer-to-body ray meets the ground sphere, not that the Moon is inside
 * the Earth's umbra.
 */
export type ResolvedCelestialBody = {
	readonly kind: 'sun' | 'moon';
	readonly geometricDirection: Vec3;
	readonly apparentDirection: Vec3;
	readonly geometricAltitudeDegrees: number;
	readonly apparentAltitudeDegrees: number;
	readonly angularRadiusDegrees: number;
	readonly angularRadiusRadians: number;
	readonly phaseAngleDegrees: number;
	readonly illuminatedFraction: number;
	/** Disc fraction using the geometric centre; used by direct photometry. */
	readonly geometricVisibleDiscFraction: number;
	/** Disc fraction after bounded display refraction; used by the visible disc. */
	readonly apparentVisibleDiscFraction: number;
	/** RGB normal illuminance at the top of the atmosphere, Y in lux. */
	readonly aboveAtmosphereNormalIlluminance: Rgb;
	/** Geometric transmittance toward the body; zero when the planet blocks it. */
	readonly transmittance: Rgb;
	/** Above-atmosphere RGB times transmittance and the geometric disc fraction. */
	readonly directNormalIlluminance: Rgb;
	readonly discSolidAngleSteradians: number;
	/** Full-disc average radiance above the atmosphere, cd/m². */
	readonly discRadiance: Rgb;
	/** Full-disc average radiance after extinction, cd/m². */
	readonly observedDiscRadiance: Rgb;
	/** Radiance of the illuminated lunar surface, or zero for a sub-pixel crescent. */
	readonly litDiscRadiance: Rgb;
	/** Unit sky-plane direction toward the illuminating Sun, or null. */
	readonly brightLimbDirection: Vec3 | null;
	readonly blockedByPlanet: boolean;
};
