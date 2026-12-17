/**
 * G4 Stage 5a · Source-domain stratification and complete-bundle estimation (D9).
 *
 * Complete bundles sum stratum means with each stratum's own denominator;
 * selected strata divide by their selection probability. Nested seeds and
 * gain edits do not transfer variance gains between unrelated integrands.
 */
import {
	freezeContract,
	isFiniteNumber,
	isNonEmptyString,
	isPositiveFinite,
	isPositiveInteger,
} from './contract';

export type GridStratum = {
	readonly id: string;
	readonly row: number;
	readonly col: number;
	readonly selectionProbability: number;
	/** Conditional density on the stratum; integrates to one on the stratum measure. */
	readonly conditionalDensity: number;
	readonly bounds: {
		readonly uMin: number;
		readonly uMax: number;
		readonly vMin: number;
		readonly vMax: number;
	};
};

export function createUniformGridStrata(
	rows: number,
	cols: number,
	options: { readonly totalMeasure?: number } = {},
): readonly GridStratum[] {
	if (!isPositiveInteger(rows) || !isPositiveInteger(cols))
		throw new Error('Grid strata require positive integer rows and cols.');
	const totalMeasure = options.totalMeasure ?? 1;
	if (!isPositiveFinite(totalMeasure))
		throw new Error('Grid total measure must be positive and finite.');
	const selectionProbability = 1 / (rows * cols);
	const conditionalDensity = (rows * cols) / totalMeasure;
	const out: GridStratum[] = [];
	for (let row = 0; row < rows; row += 1) {
		for (let col = 0; col < cols; col += 1) {
			out.push(
				Object.freeze({
					id: `stratum-${row}-${col}`,
					row,
					col,
					selectionProbability,
					conditionalDensity,
					bounds: Object.freeze({
						uMin: col / cols,
						uMax: (col + 1) / cols,
						vMin: row / rows,
						vMax: (row + 1) / rows,
					}),
				}),
			);
		}
	}
	return Object.freeze(out);
}

export function sampleUniformGridPoint(
	stratum: GridStratum,
	u1: number,
	u2: number,
): { readonly u: number; readonly v: number } {
	if (!isFiniteNumber(u1) || u1 < 0 || u1 > 1 || !isFiniteNumber(u2) || u2 < 0 || u2 > 1)
		throw new Error('Stratum sample coordinates must lie in [0, 1].');
	const { bounds } = stratum;
	return {
		u: bounds.uMin + u1 * (bounds.uMax - bounds.uMin),
		v: bounds.vMin + u2 * (bounds.vMax - bounds.vMin),
	};
}

export type StratumEstimateInput = {
	readonly id: string;
	readonly selectionProbability: number;
	readonly conditionalDensity: number;
	readonly values: readonly number[];
};

export type StratifiedEstimate = {
	readonly estimate: number;
	readonly totalSamples: number;
	readonly strata: readonly {
		readonly id: string;
		readonly sampleCount: number;
		readonly meanValue: number;
		readonly contribution: number;
	}[];
};

function validateEstimateInputs(inputs: readonly StratumEstimateInput[]): void {
	if (!Array.isArray(inputs) || inputs.length === 0)
		throw new Error('Stratified estimation requires at least one stratum.');
	const seen = new Set<string>();
	for (const input of inputs) {
		if (!isNonEmptyString(input.id)) throw new Error('Stratum id is required.');
		if (seen.has(input.id)) throw new Error(`Duplicate stratum id "${input.id}".`);
		seen.add(input.id);
		if (
			!isFiniteNumber(input.selectionProbability) ||
			input.selectionProbability <= 0 ||
			input.selectionProbability > 1
		)
			throw new Error('Stratum selectionProbability must lie in (0, 1].');
		if (!isPositiveFinite(input.conditionalDensity))
			throw new Error('Stratum conditionalDensity must be positive and finite.');
		if (!Array.isArray(input.values) || input.values.length === 0)
			throw new Error(`Stratum "${input.id}" needs at least one sample.`);
		if (!input.values.every((value: number) => isFiniteNumber(value)))
			throw new Error(`Stratum "${input.id}" values must be finite.`);
	}
}

/**
 * Complete-bundle estimator: `Σ_s (1/m_s) Σ_l f_sl / p_s(f_sl)` with `p_s`
 * integrating to one on each stratum.
 */
export function estimateStratifiedBundle(
	inputs: readonly StratumEstimateInput[],
): StratifiedEstimate {
	validateEstimateInputs(inputs);
	let probabilitySum = 0;
	for (const input of inputs) probabilitySum += input.selectionProbability;
	if (Math.abs(probabilitySum - 1) > 1e-9)
		throw new Error(
			`Complete stratified bundle probabilities must sum to 1 (got ${probabilitySum}).`,
		);
	let estimate = 0;
	let totalSamples = 0;
	const strata = inputs.map((input) => {
		const count = input.values.length;
		totalSamples += count;
		let sum = 0;
		for (const value of input.values) sum += value;
		const meanValue = sum / count;
		const contribution = meanValue / input.conditionalDensity;
		estimate += contribution;
		return { id: input.id, sampleCount: count, meanValue, contribution };
	});
	return freezeContract({ estimate, totalSamples, strata });
}

/** Selected-stratum estimator: divide by selection probability and conditional density. */
export function estimateSelectedStratum(input: StratumEstimateInput): number {
	validateEstimateInputs([input]);
	const mean = input.values.reduce((sum, value) => sum + value, 0) / input.values.length;
	return mean / (input.selectionProbability * input.conditionalDensity);
}
