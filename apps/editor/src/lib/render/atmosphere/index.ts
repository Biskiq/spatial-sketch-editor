/**
 * The World atmosphere.
 *
 * `photometry` owns LF4 body geometry and photometric calibration (the
 * ephemeris boundary supplies topocentric states). `spectral/` is the E1
 * spectral Earth atmosphere: recipe, medium, transport, multiple scattering,
 * the disc-free Earth-intersected sky field and aerial perspective. This
 * module has no renderer, Scene, UI or dependency edge.
 *
 * Public units:
 * - radii, heights and distances: metres
 * - optical depth: dimensionless
 * - illuminance: lux (Rec.709 luminance of a linear-sRGB triple)
 * - radiance: cd/m² (Rec.709 luminance of a linear-sRGB triple)
 * - phase angles: degrees, 0° full Moon and 180° new Moon
 */

export * from './types';
export * from './photometry';
export { clamp, dot, normalize, rec709Luminance } from './math';
export {
	SKY_FIELD_LAYOUT,
	fieldIrradiance,
	rehydrateSkyRadianceMap,
	sampleSkyField,
	type SkyRadianceMap,
	type SkyRadianceMapData,
} from './spectral/field';
export {
	AERIAL_TILES,
	aerialDistanceCoordinate,
	aerialHeightQualified,
	sampleAerialTable,
	type AerialTable,
} from './spectral/aerial';
export { NATURAL_EARTH_RECIPE, type EarthRecipe } from './spectral/medium';
export {
	WORLD_ATMOSPHERE_QUALITY,
	WORLD_OBSERVER_HEIGHT_METERS,
	buildWorldAtmosphere,
	finishAtmosphere,
	installWorldDirectional,
	prepareWorldDirectional,
	worldDirectional,
	worldDirectionalResidency,
	worldRecipeBuilds,
	worldRecipeTables,
	worldAtmosphereSteps,
	worldColumnOptics,
	worldTransmittance,
	type AtmosphereSteps,
	type WorldAtmosphere,
	type WorldAtmosphereQuality,
} from './spectral/world';
export {
	atmosphereAccuracy,
	atmosphereValidity,
	atmosphereValidityLabel,
	recipeEnvelope,
	QUALIFIED_RECIPE_SPAN,
	type AtmosphereAccuracy,
	type AtmosphereEnvelope,
	type AtmosphereValidity,
} from './spectral/validity';
