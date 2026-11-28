/**
 * The one-entry Section evaluation memo (SL3c, D.3).
 *
 * Section is evaluated only while it is on. During a Slice handle drag a new
 * parameter value arrives per frame; Undo and Redo re-admit the same accepted
 * revision, so their Section is the same Section. The memo is keyed by:
 *
 * - the compiled geometry's **identity** (its array references are the geometry);
 * - the compile generation;
 * - a value-equal parameter key, reveal included.
 *
 * One entry is enough for every one of those cases, and it keeps the cost at one
 * evaluation per accepted change rather than one per frame or per read.
 */
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	evaluateLayoutSection,
	type SectionEvaluationResult,
	type SectionParameters,
} from '@portfolio/layout-core/world';

export type SectionEvaluationInput = {
	readonly geometry: CompiledLayoutGeometry;
	readonly generationId: string;
	readonly parameters: SectionParameters;
};

export type SectionEvaluationStats = {
	readonly hits: number;
	readonly misses: number;
};

const NUMBER_DIGITS = 12;

function numberKey(value: number): string {
	return Number.isFinite(value) ? value.toFixed(NUMBER_DIGITS) : String(value);
}

/** A value-equal key: two parameters with the same values never re-evaluate. */
export function sectionParameterKey(parameters: SectionParameters): string {
	const filter = parameters.sourceKindFilter;
	return [
		parameters.origin.map(numberKey).join(','),
		parameters.along.map(numberKey).join(','),
		parameters.normal.map(numberKey).join(','),
		numberKey(parameters.halfLength),
		numberKey(parameters.depthMeters),
		numberKey(parameters.datumMeters),
		filter === null ? '*' : [...filter].sort().join(','),
		[...parameters.reveal].sort().join('\u0000'),
	].join('|');
}

export function createSectionEvaluator() {
	let held: {
		readonly geometry: CompiledLayoutGeometry;
		readonly key: string;
		readonly result: SectionEvaluationResult;
	} | null = null;
	let hits = 0;
	let misses = 0;

	function evaluate(input: SectionEvaluationInput): SectionEvaluationResult {
		const key = `${input.generationId}|${sectionParameterKey(input.parameters)}`;
		if (held !== null && held.geometry === input.geometry && held.key === key) {
			hits += 1;
			return held.result;
		}
		misses += 1;
		const result = evaluateLayoutSection(input.geometry, input.parameters, {
			generationId: input.generationId,
		});
		held = { geometry: input.geometry, key, result };
		return result;
	}

	return {
		evaluate,
		/** Test and QA observation only; production never reads it. */
		stats: (): SectionEvaluationStats => ({ hits, misses }),
		reset(): void {
			held = null;
			hits = 0;
			misses = 0;
		},
	};
}
