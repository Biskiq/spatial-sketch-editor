/**
 * Declared validity of an E1 atmospheric product.
 *
 * Three independent axes, never folded into one "quality", and two derived
 * statements that are never confused with each other: whether the product is
 * physically based (`physicallyBased`), and what accuracy the independent
 * reference supports for it (`accuracy`).
 *
 * Axes:
 * - transport: `directional` is the qualified multiple-scattering model;
 *   `preview` is Hillaire's isotropic Ψ, shown while the directional table is
 *   prepared and never claimed as physical (QA record: up to −95 % in twilight
 *   and dense haze);
 * - resolution: `full` or `coarse` delivery (field, aerial table) of the same
 *   transport; coarse is physically the same model at a lower sampling;
 * - envelope: `reference` is one of the six recipes compared directly against
 *   the independent reference (QA record); `interpolated` lies inside their
 *   box hull, or differs in ground albedo, and is not itself measured: its
 *   accuracy is inferred from the reference recipes around it; `artistic`
 *   recipes (scaled scattering or absorption, sky tint) follow the stability
 *   and energy contract without a physical claim; `unqualified` physical
 *   recipes are admitted but outside the hull.
 *
 * The envelope is per recipe; accuracy also reads the instant's Sun
 * elevation. The reference measures the Sun at 45°, 0°, −3° and −6° (Natural
 * also 10°, −9°, −12°) and one Moon case:
 * - `measured`: a reference recipe at one of its reference Sun elevations;
 * - `interpolated`: inside the hull and between the reference elevations
 *   (−6° to 45°; Natural −12° to 45°), so inferred from measured cases around it;
 * - `extrapolated`: physically based, but outside the hull or with the Sun above
 *   45° or below the lowest reference elevation (night included): no accuracy claim;
 * - `unclaimed`: the preview transport or an artistic recipe, not physically based.
 */

import type { EarthRecipe } from './medium';
import type { RecipeTransport } from './multiple';

export type AtmosphereEnvelope = 'reference' | 'interpolated' | 'artistic' | 'unqualified';

export type AtmosphereAccuracy = 'measured' | 'interpolated' | 'extrapolated' | 'unclaimed';

export type AtmosphereValidity = {
	readonly transport: RecipeTransport;
	readonly resolution: 'full' | 'coarse';
	readonly envelope: AtmosphereEnvelope;
	/**
	 * The directional transport on a physical (non-artistic) recipe, inside the
	 * hull or not: a physically based product. Not an accuracy claim.
	 */
	readonly physicallyBased: boolean;
	/** The accuracy the independent reference supports for this recipe and Sun elevation. */
	readonly accuracy: AtmosphereAccuracy;
};

/**
 * The box hull of the reference recipes (QA record; reference
 * `MATCHED-INPUTS.md`). Bounds are inclusive. A recipe inside it is
 * interpolated, not measured: the hull does not establish accuracy at every
 * combination of its parameters. Ground albedo is measured at 0.2 only; the
 * stress grid shows stability, not accuracy, up to 0.9. Extending a bound needs
 * a reference run at that bound (recorded obligation).
 */
export const QUALIFIED_RECIPE_SPAN = {
	siteElevationMeters: [0, 3_000],
	aerosolOpticalDepth: [0, 2],
	angstromExponent: [0, 1.3],
	aerosolAlbedo: [0.9, 0.95],
	aerosolAsymmetry: [0.6, 0.8],
	aerosolScaleHeightMeters: [1_200, 2_000],
	molecularScaleHeightMeters: [8_000, 8_000],
	ozoneColumnDobson: [0, 300],
} as const satisfies Partial<Record<keyof EarthRecipe, readonly [number, number]>>;

type SpanKey = keyof typeof QUALIFIED_RECIPE_SPAN;
const NATURAL_REFERENCE: Record<SpanKey, number> = {
	siteElevationMeters: 0,
	aerosolOpticalDepth: 0.0077,
	angstromExponent: 0,
	aerosolAlbedo: 0.9,
	aerosolAsymmetry: 0.8,
	aerosolScaleHeightMeters: 1_200,
	molecularScaleHeightMeters: 8_000,
	ozoneColumnDobson: 300,
};
/** The reference recipes (`aloft` is Natural seen from 1 km), ground albedo 0.2. */
const REFERENCE_RECIPES: readonly Record<SpanKey, number>[] = [
	NATURAL_REFERENCE,
	{
		...NATURAL_REFERENCE,
		aerosolOpticalDepth: 0.4,
		angstromExponent: 1.3,
		aerosolAlbedo: 0.93,
		aerosolAsymmetry: 0.7,
		aerosolScaleHeightMeters: 1_500,
	},
	{
		...NATURAL_REFERENCE,
		aerosolOpticalDepth: 2,
		angstromExponent: 0.5,
		aerosolAlbedo: 0.95,
		aerosolAsymmetry: 0.6,
		aerosolScaleHeightMeters: 2_000,
	},
	{ ...NATURAL_REFERENCE, siteElevationMeters: 3_000 },
	{ ...NATURAL_REFERENCE, ozoneColumnDobson: 0 },
];
const REFERENCE_ALBEDO = 0.2;
/** Reference Sun elevations, degrees: Natural's (the first recipe), then every other's. */
const NATURAL_REFERENCE_ELEVATIONS = [45, 10, 0, -3, -6, -9, -12] as const;
const REFERENCE_ELEVATIONS = [45, 0, -3, -6] as const;
/** A Sun this close to a reference elevation is that measured case (instants are whole seconds). */
const REFERENCE_ELEVATION_TOLERANCE_DEGREES = 0.05;
const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));

const KEYS = Object.keys(QUALIFIED_RECIPE_SPAN) as SpanKey[];

function referenceIndex(recipe: EarthRecipe): number {
	if (!recipe.groundAlbedo.every((c) => same(c, REFERENCE_ALBEDO))) return -1;
	return REFERENCE_RECIPES.findIndex((r) => KEYS.every((key) => same(recipe[key], r[key])));
}

export function recipeEnvelope(recipe: EarthRecipe, tinted: boolean): AtmosphereEnvelope {
	if (tinted || recipe.scatteringScale !== 1 || recipe.absorptionScale !== 1) return 'artistic';
	for (const key of KEYS) {
		const [lo, hi] = QUALIFIED_RECIPE_SPAN[key];
		if (!(recipe[key] >= lo && recipe[key] <= hi)) return 'unqualified';
	}
	return referenceIndex(recipe) >= 0 ? 'reference' : 'interpolated';
}

/**
 * The accuracy the reference supports for a recipe and the instant's (effective,
 * geometric) Sun elevation in degrees.
 */
export function atmosphereAccuracy(
	transport: RecipeTransport,
	envelope: AtmosphereEnvelope,
	recipe: EarthRecipe,
	sunElevationDegrees: number,
): AtmosphereAccuracy {
	if (transport !== 'directional' || envelope === 'artistic') return 'unclaimed';
	if (envelope === 'unqualified' || !Number.isFinite(sunElevationDegrees)) return 'extrapolated';
	const index = referenceIndex(recipe);
	const elevations: readonly number[] =
		index === 0 ? NATURAL_REFERENCE_ELEVATIONS : REFERENCE_ELEVATIONS;
	const top = Math.max(...elevations);
	const bottom = Math.min(...elevations);
	const tolerance = REFERENCE_ELEVATION_TOLERANCE_DEGREES;
	if (sunElevationDegrees > top + tolerance || sunElevationDegrees < bottom - tolerance)
		return 'extrapolated';
	const atReference = elevations.some((e) => Math.abs(sunElevationDegrees - e) <= tolerance);
	return envelope === 'reference' && atReference ? 'measured' : 'interpolated';
}

export function atmosphereValidity(
	transport: RecipeTransport,
	resolution: 'full' | 'coarse',
	recipe: EarthRecipe,
	tinted: boolean,
	sunElevationDegrees: number,
): AtmosphereValidity {
	const envelope = recipeEnvelope(recipe, tinted);
	return {
		transport,
		resolution,
		envelope,
		physicallyBased: transport === 'directional' && envelope !== 'artistic',
		accuracy: atmosphereAccuracy(transport, envelope, recipe, sunElevationDegrees),
	};
}

/**
 * Plain-language statement of a product's validity for readouts: whether it is
 * physically based, then the accuracy the reference supports. Resolution is
 * named only when coarse, since a coarse product is the same model sampled lower.
 */
export function atmosphereValidityLabel(validity: AtmosphereValidity): string {
	const parts: string[] = [];
	if (validity.transport === 'preview') parts.push('preview');
	if (validity.envelope === 'artistic') parts.push('artistic');
	parts.push(validity.physicallyBased ? 'physical' : 'not physically based');
	if (validity.accuracy === 'measured') parts.push('measured against the reference');
	else if (validity.accuracy === 'interpolated')
		parts.push('accuracy interpolated between reference cases');
	else if (validity.accuracy === 'extrapolated')
		parts.push(
			validity.envelope === 'unqualified'
				? 'outside the reference recipes, accuracy not established'
				: 'Sun outside the reference elevations, accuracy not established',
		);
	if (validity.resolution === 'coarse') parts.push('coarse');
	return `Atmosphere ${parts.join(', ')}`;
}
