/**
 * Declared validity of an E1 atmospheric product.
 *
 * Three independent axes, never folded into one "quality":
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
 * The envelope is per recipe. The reference measures the Sun at 45°, 0°, −3°
 * and −6° (Natural also 10°, −9°, −12°) and no Moon rows; other elevations are
 * interpolated or extrapolated and the record makes no accuracy claim for them.
 */

import type { EarthRecipe } from './medium';
import type { RecipeTransport } from './multiple';

export type AtmosphereEnvelope = 'reference' | 'interpolated' | 'artistic' | 'unqualified';

export type AtmosphereValidity = {
	readonly transport: RecipeTransport;
	readonly resolution: 'full' | 'coarse';
	readonly envelope: AtmosphereEnvelope;
	/** Directional transport for a reference or interpolated recipe (at either resolution). */
	readonly physicallyQualified: boolean;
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
const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));

export function recipeEnvelope(recipe: EarthRecipe, tinted: boolean): AtmosphereEnvelope {
	if (tinted || recipe.scatteringScale !== 1 || recipe.absorptionScale !== 1) return 'artistic';
	const keys = Object.keys(QUALIFIED_RECIPE_SPAN) as SpanKey[];
	for (const key of keys) {
		const [lo, hi] = QUALIFIED_RECIPE_SPAN[key];
		if (!(recipe[key] >= lo && recipe[key] <= hi)) return 'unqualified';
	}
	const referenceAlbedo = recipe.groundAlbedo.every((c) => same(c, REFERENCE_ALBEDO));
	const reference = REFERENCE_RECIPES.some((r) => keys.every((key) => same(recipe[key], r[key])));
	return referenceAlbedo && reference ? 'reference' : 'interpolated';
}

export function atmosphereValidity(
	transport: RecipeTransport,
	resolution: 'full' | 'coarse',
	recipe: EarthRecipe,
	tinted: boolean,
): AtmosphereValidity {
	const envelope = recipeEnvelope(recipe, tinted);
	return {
		transport,
		resolution,
		envelope,
		physicallyQualified:
			transport === 'directional' && (envelope === 'reference' || envelope === 'interpolated'),
	};
}

/**
 * Plain-language statement of a product's validity for readouts. Every state
 * that is not physically qualified says so; resolution is named only when
 * coarse, since a coarse product is the same model sampled lower.
 */
export function atmosphereValidityLabel(validity: AtmosphereValidity): string {
	const parts: string[] = [];
	if (validity.transport === 'preview') parts.push('preview');
	if (validity.envelope === 'artistic') parts.push('artistic');
	else if (validity.envelope === 'unqualified') parts.push('outside the qualified range');
	parts.push(validity.physicallyQualified ? 'physical' : 'not physically qualified');
	if (validity.physicallyQualified && validity.envelope === 'interpolated')
		parts.push('interpolated between reference recipes');
	if (validity.resolution === 'coarse') parts.push('coarse');
	return `Atmosphere ${parts.join(', ')}`;
}
