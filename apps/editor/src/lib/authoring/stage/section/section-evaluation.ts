/**
 * The Section evaluation memo (SL3c, D.3).
 *
 * Section is evaluated only while it is on. During a Slice handle drag a new
 * parameter value arrives per frame; Undo and Redo re-admit the same accepted
 * revision, so their Section is the same Section. The memo is keyed by:
 *
 * - the compiled geometry's **identity** (its array references are the geometry);
 * - the compile generation;
 * - a value-equal parameter key, reveal included.
 *
 * **Reveal is normalised to its effective ids.** Selection supplies `reveal`,
 * and a selected source that is already `included` is not changed by it: the
 * evaluator leaves `revealed` false and emits the same fragments. Passing such
 * an id would make every selection change a memo miss and re-evaluate the whole
 * Section. The base (no-reveal) result is therefore shared by every selection
 * whose sources are included, filtered or have no material, and only a selected
 * outside-depth/outside-crop source (plus an unknown id, which must stay in
 * `unmatchedRevealIds`) takes a second, revealed evaluation. Both live in the
 * small entry table, so alternating a selection between the sheet's own ink and
 * one x-ray never thrashes the memo.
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
/** One base result and a reveal variant or two are enough for one interaction. */
const MAX_ENTRIES = 4;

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

type Entry = {
	readonly geometry: CompiledLayoutGeometry;
	readonly key: string;
	readonly result: SectionEvaluationResult;
};

export function createSectionEvaluator() {
	const entries: Entry[] = [];
	let hits = 0;
	let misses = 0;

	function evaluateExact(input: SectionEvaluationInput): SectionEvaluationResult {
		const key = `${input.generationId}|${sectionParameterKey(input.parameters)}`;
		const held = entries.find((entry) => entry.geometry === input.geometry && entry.key === key);
		if (held !== undefined) {
			hits += 1;
			return held.result;
		}
		misses += 1;
		const result = evaluateLayoutSection(input.geometry, input.parameters, {
			generationId: input.generationId,
		});
		entries.push({ geometry: input.geometry, key, result });
		if (entries.length > MAX_ENTRIES) entries.shift();
		return result;
	}

	/**
	 * Evaluate with the reveal set reduced to the ids that can still change the
	 * Section. `evaluateLayoutSection` is the authority for what reveal means;
	 * this function only asks it once without reveal and once with the effective
	 * remainder, never modifies a result.
	 */
	function evaluate(input: SectionEvaluationInput): SectionEvaluationResult {
		const requested = input.parameters.reveal;
		if (requested.length === 0) return evaluateExact(input);
		const base = evaluateExact({
			...input,
			parameters: { ...input.parameters, reveal: [] },
		});
		if (base.kind !== 'evaluated') return base;
		const effective = requested.filter((sourceId) => {
			const row = base.section.membership.find((entry) => entry.sourceId === sourceId);
			if (row === undefined) return true;
			return row.reason === 'outside-depth' || row.reason === 'outside-crop';
		});
		if (effective.length === 0) return base;
		return evaluateExact({
			...input,
			parameters: { ...input.parameters, reveal: effective },
		});
	}

	return {
		evaluate,
		/** Test and QA observation only; production never reads it. */
		stats: (): SectionEvaluationStats => ({ hits, misses }),
		reset(): void {
			entries.length = 0;
			hits = 0;
			misses = 0;
		},
	};
}
