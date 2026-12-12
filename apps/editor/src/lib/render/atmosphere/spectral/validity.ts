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
 * - envelope: `qualified` recipes lie inside the span the reference and the
 *   stress grid qualify; `artistic` recipes (scaled scattering or absorption,
 *   sky tint) follow the stability and energy contract without a physical
 *   claim; `unqualified` physical recipes are admitted but outside that span.
 */

import type { EarthRecipe } from './medium';
import type { RecipeTransport } from './multiple';

export type AtmosphereEnvelope = 'qualified' | 'artistic' | 'unqualified';

export type AtmosphereValidity = {
	readonly transport: RecipeTransport;
	readonly resolution: 'full' | 'coarse';
	readonly envelope: AtmosphereEnvelope;
	/** Directional transport for a qualified recipe (at either resolution). */
	readonly physicallyQualified: boolean;
};

/**
 * Recipe span the qualification covers: the box hull of the reference recipes
 * (QA record, E1 directional solver; reference `MATCHED-INPUTS.md`). Bounds are
 * inclusive; parameters not listed (ground albedo) are qualified over their
 * whole admitted range by the stress grid. Extending a bound needs a reference
 * run at that bound (owner frontier).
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

export function recipeEnvelope(recipe: EarthRecipe, tinted: boolean): AtmosphereEnvelope {
	if (tinted || recipe.scatteringScale !== 1 || recipe.absorptionScale !== 1) return 'artistic';
	for (const [key, [lo, hi]] of Object.entries(QUALIFIED_RECIPE_SPAN)) {
		const value = recipe[key as keyof typeof QUALIFIED_RECIPE_SPAN];
		if (!(value >= lo && value <= hi)) return 'unqualified';
	}
	return 'qualified';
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
		physicallyQualified: transport === 'directional' && envelope === 'qualified',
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
	if (validity.resolution === 'coarse') parts.push('coarse');
	return `Atmosphere ${parts.join(', ')}`;
}
