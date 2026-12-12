/**
 * The E1 Earth recipe and its spectral medium.
 *
 * A recipe is the bounded physical atmosphere of one geographic World. It is
 * resolved once per spectral basis into per-sample coefficients. Densities are
 * dimensionless profiles:
 *
 * - molecular `exp(−z / H_R)`, `z` altitude above sea level, with the column
 *   held at the admitted surface pressure (`8000 / H_R` scaling);
 * - aerosol `exp(−z′ / H_a)`, `z′` height above the site ground, normalized so
 *   the vertical column above the site at 550 nm is the authored AOD;
 * - ozone, the admitted 10–40 km tent peaking at 25 km above sea level.
 *
 * The ground is the Lambertian sphere at the site elevation. The atmosphere
 * top is 100 km above sea level.
 *
 * Two identities matter for reuse: `geometryKey` (radii and scale heights)
 * fixes the column table, and `opticalKey` (every coefficient and the ground)
 * fixes every recipe-level spectral table. Neither contains an instant, a body
 * direction, a camera or a display exposure.
 */

import {
	DOBSON_UNIT_PER_SQUARE_METER,
	OZONE_HALF_WIDTH_METERS,
	OZONE_PEAK_ALTITUDE_METERS,
	REFERENCE_RAYLEIGH_SCALE_HEIGHT_METERS,
	SPECTRAL_DATA_VERSION,
	ozoneCrossSection,
	rayleighSeaLevel,
} from './data';
import { reflectanceSpectrum, type SpectralBasis } from './basis';

export const SEA_LEVEL_RADIUS_METERS = 6_360_000;
export const ATMOSPHERE_TOP_RADIUS_METERS = 6_460_000;

/** Admitted bounds of the E1 Earth recipe; the Scene reader enforces the same ranges. */
export const EARTH_RECIPE_BOUNDS = {
	siteElevationMeters: [-400, 8_000],
	molecularScaleHeightMeters: [6_000, 10_000],
	aerosolScaleHeightMeters: [200, 8_000],
	aerosolOpticalDepth: [0, 3],
	angstromExponent: [-0.5, 3],
	aerosolAlbedo: [0, 1],
	aerosolAsymmetry: [-0.95, 0.95],
	ozoneColumnDobson: [0, 600],
	scatteringScale: [0, 8],
	absorptionScale: [0, 8],
} as const;

export type EarthRecipe = {
	readonly siteElevationMeters: number;
	readonly molecularScaleHeightMeters: number;
	readonly aerosolScaleHeightMeters: number;
	/** Vertical aerosol optical depth above the site at 550 nm. */
	readonly aerosolOpticalDepth: number;
	readonly angstromExponent: number;
	/** Aerosol single-scattering albedo. */
	readonly aerosolAlbedo: number;
	/** Henyey–Greenstein asymmetry of the aerosol. */
	readonly aerosolAsymmetry: number;
	readonly ozoneColumnDobson: number;
	/** Linear Lambertian ground reflectance, Rec.709 channels. */
	readonly groundAlbedo: readonly [number, number, number];
	/** Artistic: multiplies every scattering coefficient (1 is Natural). */
	readonly scatteringScale: number;
	/** Artistic: multiplies aerosol and ozone absorption (1 is Natural). */
	readonly absorptionScale: number;
};

/** LF4's pinned Hillaire/Bruneton Earth at its default haze (1.45 × the table's Mie column). */
export const NATURAL_EARTH_RECIPE: EarthRecipe = {
	siteElevationMeters: 0,
	molecularScaleHeightMeters: 8_000,
	aerosolScaleHeightMeters: 1_200,
	aerosolOpticalDepth: 0.0077,
	angstromExponent: 0,
	aerosolAlbedo: 0.9,
	aerosolAsymmetry: 0.8,
	ozoneColumnDobson: 300,
	groundAlbedo: [0.2, 0.2, 0.2],
	scatteringScale: 1,
	absorptionScale: 1,
};

export function validateEarthRecipe(recipe: EarthRecipe): void {
	for (const [name, [min, max]] of Object.entries(EARTH_RECIPE_BOUNDS)) {
		const value = recipe[name as keyof typeof EARTH_RECIPE_BOUNDS];
		if (!Number.isFinite(value) || value < min || value > max) {
			throw new RangeError(`${name} must be within [${min}, ${max}]`);
		}
	}
	if (!recipe.groundAlbedo.every((c) => Number.isFinite(c) && c >= 0 && c <= 1)) {
		throw new RangeError('groundAlbedo channels must be within [0, 1]');
	}
}

export type SpectralMedium = {
	readonly recipe: EarthRecipe;
	readonly basis: SpectralBasis;
	readonly seaLevelRadius: number;
	readonly groundRadius: number;
	readonly topRadius: number;
	readonly rayleighScaleHeight: number;
	readonly aerosolScaleHeight: number;
	/** Molecular scattering at unit density, per sample, m⁻¹. */
	readonly rayleigh: Float64Array;
	/** Aerosol scattering and absorption at unit density, per sample, m⁻¹. */
	readonly aerosolScattering: Float64Array;
	readonly aerosolAbsorption: Float64Array;
	/** Ozone absorption at unit (peak) density, per sample, m⁻¹. */
	readonly ozone: Float64Array;
	readonly aerosolAsymmetry: number;
	readonly groundAlbedo: Float64Array;
	/** Radii and scale heights: the identity of the wavelength-free column table. */
	readonly geometryKey: string;
	/** Every physical coefficient and the basis: the identity of recipe-level tables. */
	readonly opticalKey: string;
	/** `opticalKey` plus the ground reflectance. */
	readonly recipeKey: string;
};

function key(values: readonly (number | string)[]): string {
	return values.map((v) => (typeof v === 'number' ? v.toPrecision(12) : v)).join('|');
}

export function earthGeometryKey(recipe: EarthRecipe): string {
	return key([
		'e1-geometry/1',
		SEA_LEVEL_RADIUS_METERS,
		ATMOSPHERE_TOP_RADIUS_METERS,
		recipe.siteElevationMeters,
		recipe.molecularScaleHeightMeters,
		recipe.aerosolScaleHeightMeters,
	]);
}

export function createSpectralMedium(recipe: EarthRecipe, basis: SpectralBasis): SpectralMedium {
	validateEarthRecipe(recipe);
	const n = basis.wavelengths.length;
	const groundRadius = SEA_LEVEL_RADIUS_METERS + recipe.siteElevationMeters;
	const topRadius = ATMOSPHERE_TOP_RADIUS_METERS;
	const ha = recipe.aerosolScaleHeightMeters;
	const aerosolColumn = ha * (1 - Math.exp(-(topRadius - groundRadius) / ha));
	const aerosol550 = recipe.aerosolOpticalDepth / aerosolColumn;
	const ozonePeak =
		(recipe.ozoneColumnDobson * DOBSON_UNIT_PER_SQUARE_METER) / OZONE_HALF_WIDTH_METERS;
	const rayleighColumnScale =
		REFERENCE_RAYLEIGH_SCALE_HEIGHT_METERS / recipe.molecularScaleHeightMeters;
	const rayleigh = new Float64Array(n);
	const aerosolScattering = new Float64Array(n);
	const aerosolAbsorption = new Float64Array(n);
	const ozone = new Float64Array(n);
	for (let i = 0; i < n; i += 1) {
		const lambda = basis.wavelengths[i]!;
		const extinction = aerosol550 * (lambda / 550) ** -recipe.angstromExponent;
		rayleigh[i] = rayleighSeaLevel(lambda) * rayleighColumnScale * recipe.scatteringScale;
		aerosolScattering[i] = extinction * recipe.aerosolAlbedo * recipe.scatteringScale;
		aerosolAbsorption[i] = extinction * (1 - recipe.aerosolAlbedo) * recipe.absorptionScale;
		ozone[i] = ozonePeak * ozoneCrossSection(lambda) * recipe.absorptionScale;
	}
	const opticalKey = key([
		'e1-medium/1',
		SPECTRAL_DATA_VERSION,
		basis.key,
		earthGeometryKey(recipe),
		recipe.aerosolOpticalDepth,
		recipe.angstromExponent,
		recipe.aerosolAlbedo,
		recipe.aerosolAsymmetry,
		recipe.ozoneColumnDobson,
		recipe.scatteringScale,
		recipe.absorptionScale,
	]);
	return {
		recipe,
		basis,
		seaLevelRadius: SEA_LEVEL_RADIUS_METERS,
		groundRadius,
		topRadius,
		rayleighScaleHeight: recipe.molecularScaleHeightMeters,
		aerosolScaleHeight: ha,
		rayleigh,
		aerosolScattering,
		aerosolAbsorption,
		ozone,
		aerosolAsymmetry: recipe.aerosolAsymmetry,
		groundAlbedo: reflectanceSpectrum(basis, recipe.groundAlbedo),
		geometryKey: earthGeometryKey(recipe),
		opticalKey,
		recipeKey: key([opticalKey, ...recipe.groundAlbedo]),
	};
}

export type Densities = { rayleigh: number; aerosol: number; ozone: number };

/** Dimensionless densities at radius `r`. Below the ground the ground value holds. */
export function densitiesAt(
	medium: Pick<
		SpectralMedium,
		'seaLevelRadius' | 'groundRadius' | 'rayleighScaleHeight' | 'aerosolScaleHeight'
	>,
	r: number,
	out: Densities,
): Densities {
	const radius = Math.max(r, medium.groundRadius);
	const z = radius - medium.seaLevelRadius;
	out.rayleigh = Math.exp(-z / medium.rayleighScaleHeight);
	out.aerosol = Math.exp(-(radius - medium.groundRadius) / medium.aerosolScaleHeight);
	out.ozone = Math.max(0, 1 - Math.abs(z - OZONE_PEAK_ALTITUDE_METERS) / OZONE_HALF_WIDTH_METERS);
	return out;
}

/** Per-sample extinction coefficient at the given densities, written to `out`. */
export function extinctionAt(
	medium: SpectralMedium,
	d: Densities,
	out: Float64Array,
): Float64Array {
	const n = out.length;
	for (let i = 0; i < n; i += 1) {
		out[i] =
			medium.rayleigh[i]! * d.rayleigh +
			(medium.aerosolScattering[i]! + medium.aerosolAbsorption[i]!) * d.aerosol +
			medium.ozone[i]! * d.ozone;
	}
	return out;
}
