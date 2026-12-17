/**
 * G4 · frozen response-span matrix and query helpers.
 *
 * The matrix freezes what each query must retain and what can change without
 * tracing. An unsupported functional fails closed before any field bytes are
 * read. Stage 4a qualifies the diffuse rows; the dispersive eye suffix remains
 * a replay-required row for Stage 4b.
 */
import { freezeContract } from './contract';
import type {
	MomentRequirement,
	ResponseSpanQuery,
	ResponseSpanRow,
	ResponseTerm,
} from './response-types';

export const RESPONSE_SPAN_MATRIX: readonly ResponseSpanRow[] = freezeContract([
	{
		query: 'incident-power',
		requiredMoments: ['incident-power'],
		canChange: ['gain', 'fixed-support-bandwidth-replay'],
		invalidates: ['geometry', 'coverage', 'proposal-epoch'],
		limit:
			'One independent scalar power moment; gains scale linearly and cannot recover spectral or angular detail.',
		approval: 'baseline',
	},
	{
		query: 'incident-rgb',
		requiredMoments: ['incident-rgb', 'incident-power'],
		canChange: ['gain', 'fixed-support-bandwidth-replay', 'compatible-rgb-albedo'],
		invalidates: ['geometry', 'coverage', 'proposal-epoch', 'material-generation'],
		limit: 'The RGB triple and power cannot recover an arbitrary spectral product.',
		approval: 'baseline',
	},
	{
		query: 'spectral-lambert',
		requiredMoments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'],
		canChange: ['gain', 'fixed-support-bandwidth-replay', 'same-basis-coefficients'],
		invalidates: [
			'geometry',
			'coverage',
			'proposal-epoch',
			'material-generation',
			'spectral-model',
		],
		limit:
			'Fixed material or new coefficients inside the three-function basis need the nine b_j w_k moments and three b_j moments; four observed moments cannot recover unequal reflected spectra.',
		approval: 'qualified-representation',
	},
	{
		query: 'coupled-dielectric-diffuse',
		requiredMoments: [
			'coupled-dielectric-incident-factor',
			'spectral-material-response',
			'incident-power',
		],
		canChange: ['gain', 'view-direction-for-exit-factor', 'fixed-support-bandwidth-replay'],
		invalidates: [
			'geometry',
			'coverage',
			'proposal-epoch',
			'material-generation',
			'roughness',
			'ior',
			'wet-mix',
			'frame',
			'coupling',
			'spectral-model',
		],
		limit:
			'Uses (1−E_i)(1−E_o)/(π(1−E_avg)) with the denominator guard and capped base albedo of evaluateSurfaceSplit; roughness, η, wet mix, frame or coupling changes invalidate the stored moment. Separable coat transmission folds into the incident and exit factors.',
		approval: 'qualified-representation',
	},
	{
		query: 'charlie-sheen-layered',
		requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power'],
		canChange: ['gain', 'qualified-direction-in-span'],
		invalidates: [
			'geometry',
			'coverage',
			'proposal-epoch',
			'material-generation',
			'roughness',
			'frame',
			'spectral-model',
		],
		limit:
			'Charlie half-vector and base attenuation 1−s max(E_s(i),E_s(o)) are evaluated jointly with azimuth and wavelength; independent angular and spectral marginals fail. Bounded bins or joint low rank require held-out error bounds.',
		approval: 'qualified-representation',
	},
	{
		query: 'dispersive-eye-suffix',
		requiredMoments: ['dispersive-wavelength-samples'],
		alternativeRequiredMoments: [['replay']],
		canChange: ['gain', 'qualified-direction-in-span'],
		invalidates: [
			'geometry',
			'coverage',
			'proposal-epoch',
			'spectral-model',
			'dispersive-quadrature',
			'material-generation',
		],
		limit:
			'Retain wavelength-conditioned incoming and directional response on a common spectral domain or replay a matched quadrature; an already projected RGB result supports only a separately measured approximation.',
		approval: 'replay-required',
	},
] satisfies ResponseSpanRow[]);

export function responseSpanRow(query: ResponseSpanQuery): ResponseSpanRow {
	const row = RESPONSE_SPAN_MATRIX.find((entry) => entry.query === query);
	if (!row) throw new Error(`Unknown response span query: ${query}`);
	return row;
}

/** Required moments for a descriptor query, derived from the frozen span matrix. */
export function requiredMomentsForQuery(query: ResponseSpanQuery): readonly MomentRequirement[] {
	return responseSpanRow(query).requiredMoments;
}

/** Sufficient alternative retained sets; at least one set must be satisfied. */
function requiredMomentAlternativesForQuery(
	query: ResponseSpanQuery,
): readonly (readonly MomentRequirement[])[] {
	const row = responseSpanRow(query);
	return [row.requiredMoments, ...(row.alternativeRequiredMoments ?? [])];
}

export function requiredMomentsSatisfied(
	query: ResponseSpanQuery,
	available: ReadonlySet<MomentRequirement>,
): boolean {
	return requiredMomentAlternativesForQuery(query).some((set) =>
		set.every((moment) => available.has(moment)),
	);
}

/** A compiled RGB/Lambert query uses the RGB baseline; spectral-first uses the spectral span. */
export function lambertSpanForSpectral(spectral: { readonly kind: string }): ResponseSpanQuery {
	return spectral.kind === 'rgb' ? 'incident-rgb' : 'spectral-lambert';
}

/** Every descriptor term declares the additive nonnegative term class it carries. */
export function termHasClass(terms: readonly ResponseTerm[], cls: 'Q' | 'U'): boolean {
	return terms.some((term) => term.class === cls);
}
