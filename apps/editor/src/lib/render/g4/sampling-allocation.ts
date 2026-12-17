/**
 * G4 Stage 5a · Cost-aware variance-balanced source/stratum allocation (D6).
 *
 * Minimizes `Σ v_i / N_i` under `Σ c_i N_i ≤ B` with reserved minima,
 * `N_i ∝ √(v_i / c_i)` continuous targets, integer greedy rounding and explicit
 * unused-budget reporting.
 */
import {
	freezeContract,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isPositiveFinite,
	issue,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export type AllocationStratum = {
	readonly id: string;
	/** Estimated variance of the weighted stratum target (including gains/risk). */
	readonly variance: number;
	/** Cost of one root/sample in this stratum. */
	readonly cost: number;
	readonly minAllocation?: number;
	readonly maxAllocation?: number;
};

export type AllocationEntry = {
	readonly id: string;
	readonly samples: number;
	readonly cost: number;
	readonly variance: number;
};

export type VarianceBalancedAllocation = {
	readonly allocations: readonly AllocationEntry[];
	readonly totalSamples: number;
	readonly totalCost: number;
	readonly unusedBudget: number;
	readonly estimatedVariance: number;
	readonly continuousVariance: number;
	readonly roundingGap: number;
	readonly continuousTargets: readonly { readonly id: string; readonly samples: number }[];
};

export type AllocationOptions = {
	readonly totalCost: number;
};

function validateStratum(
	stratum: AllocationStratum,
	index: number,
	seen: Set<string>,
	issues: ValidationIssue[],
): void {
	const path = `$.strata[${index}]`;
	if (!isNonEmptyString(stratum.id))
		issues.push(issue(`${path}.id`, 'invalid-stratum-id', 'Stratum id is required.'));
	else if (seen.has(stratum.id))
		issues.push(issue(`${path}.id`, 'duplicate-stratum-id', 'Stratum ids must be unique.'));
	else seen.add(stratum.id);
	if (!isNonNegativeFinite(stratum.variance))
		issues.push(
			issue(`${path}.variance`, 'invalid-variance', 'Variance must be finite and nonnegative.'),
		);
	if (!isPositiveFinite(stratum.cost))
		issues.push(issue(`${path}.cost`, 'invalid-cost', 'Cost must be positive and finite.'));
	const min = stratum.minAllocation ?? 0;
	if (!isNonNegativeInteger(min))
		issues.push(
			issue(
				`${path}.minAllocation`,
				'invalid-min-allocation',
				'Minimum must be nonnegative integer.',
			),
		);
	if (stratum.maxAllocation !== undefined) {
		if (!isNonNegativeInteger(stratum.maxAllocation))
			issues.push(
				issue(
					`${path}.maxAllocation`,
					'invalid-max-allocation',
					'Maximum must be nonnegative integer.',
				),
			);
		else if (stratum.maxAllocation < min)
			issues.push(issue(`${path}.maxAllocation`, 'max-below-min', 'Maximum must be >= minimum.'));
		else if (stratum.maxAllocation === 0 && stratum.variance > 0)
			issues.push(
				issue(
					`${path}.maxAllocation`,
					'positive-variance-zero-max',
					'Positive-variance stratum cannot have maxAllocation 0.',
				),
			);
	}
}

function varianceTerm(variance: number, samples: number): number {
	if (!(variance > 0)) return 0;
	if (samples <= 0) return Number.POSITIVE_INFINITY;
	return variance / samples;
}

export function allocationVariance(
	strata: readonly Pick<AllocationStratum, 'variance'>[],
	counts: readonly number[],
): number {
	let total = 0;
	for (let index = 0; index < strata.length; index += 1) {
		total += varianceTerm(strata[index]!.variance, counts[index] ?? 0);
	}
	return total;
}

export function allocationCost(
	strata: readonly Pick<AllocationStratum, 'cost'>[],
	counts: readonly number[],
): number {
	let total = 0;
	for (let index = 0; index < strata.length; index += 1)
		total += strata[index]!.cost * (counts[index] ?? 0);
	return total;
}

export function allocateVarianceBalanced(
	strataInput: readonly AllocationStratum[],
	options: AllocationOptions,
): ValidationResult<VarianceBalancedAllocation> {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(strataInput) || strataInput.length === 0) {
		issues.push(issue('$.strata', 'missing-strata', 'At least one stratum is required.'));
	} else {
		const seen = new Set<string>();
		for (let index = 0; index < strataInput.length; index += 1)
			validateStratum(strataInput[index]!, index, seen, issues);
	}
	if (!isFiniteNumber(options.totalCost) || options.totalCost < 0)
		issues.push(
			issue('$.totalCost', 'invalid-budget', 'Total cost budget must be finite and nonnegative.'),
		);
	if (issues.length) return { ok: false, issues };
	const strata = strataInput;
	const budget = options.totalCost;
	const minima = strata.map((stratum) => stratum.minAllocation ?? 0);
	const maxima = strata.map((stratum) => stratum.maxAllocation ?? Number.POSITIVE_INFINITY);
	const minimumCost = allocationCost(strata, minima);
	if (minimumCost > budget + 1e-9) {
		return {
			ok: false,
			issues: [
				issue(
					'$.totalCost',
					'budget-below-minimum',
					`Budget ${budget} is below the minimum allocated cost ${minimumCost}.`,
				),
			],
		};
	}

	const continuousCounts = (lambda: number): number[] =>
		strata.map((stratum, index) => {
			if (!(stratum.variance > 0)) return minima[index]!;
			const raw = lambda * Math.sqrt(stratum.variance / stratum.cost);
			return Math.min(maxima[index]!, Math.max(minima[index]!, raw));
		});
	let continuous: number[];
	let maximumReachableCost = allocationCost(strata, maxima);
	const finiteBudget = Math.min(budget, maximumReachableCost);
	if (!(maximumReachableCost > minimumCost) || finiteBudget <= minimumCost + 1e-12) {
		continuous = [...minima];
	} else {
		let low = 0;
		let high = 1;
		for (let guard = 0; guard < 128; guard += 1) {
			const cost = allocationCost(strata, continuousCounts(high));
			if (cost >= finiteBudget) break;
			high *= 2;
		}
		maximumReachableCost = allocationCost(strata, continuousCounts(high));
		if (maximumReachableCost <= finiteBudget) {
			continuous = continuousCounts(high);
		} else {
			for (let iteration = 0; iteration < 100; iteration += 1) {
				const mid = 0.5 * (low + high);
				const cost = allocationCost(strata, continuousCounts(mid));
				if (cost <= finiteBudget) low = mid;
				else high = mid;
			}
			continuous = continuousCounts(low);
		}
	}
	const integerCounts = continuous.map((value, index) =>
		Math.min(maxima[index]!, Math.max(minima[index]!, Math.floor(value + 1e-12))),
	);
	let currentCost = allocationCost(strata, integerCounts);
	let remaining = budget - currentCost;
	let guard = 0;
	while (remaining > 1e-12 && guard < 100_000) {
		let bestIndex = -1;
		let bestRatio = -1;
		for (let index = 0; index < strata.length; index += 1) {
			const stratum = strata[index]!;
			if (integerCounts[index]! >= maxima[index]!) continue;
			if (stratum.cost > remaining + 1e-12) continue;
			if (!(stratum.variance > 0)) continue;
			const n = integerCounts[index]!;
			const reduction = n <= 0 ? Number.POSITIVE_INFINITY : stratum.variance / (n * (n + 1));
			const ratio = reduction / stratum.cost;
			if (ratio > bestRatio) {
				bestRatio = ratio;
				bestIndex = index;
			}
		}
		if (bestIndex < 0) break;
		integerCounts[bestIndex] = integerCounts[bestIndex]! + 1;
		currentCost = allocationCost(strata, integerCounts);
		remaining = budget - currentCost;
		guard += 1;
	}
	const allocations: AllocationEntry[] = strata.map((stratum, index) => ({
		id: stratum.id,
		samples: integerCounts[index]!,
		cost: stratum.cost * integerCounts[index]!,
		variance: varianceTerm(stratum.variance, integerCounts[index]!),
	}));
	const estimatedVariance = allocations.reduce((sum, entry) => sum + entry.variance, 0);
	const continuousVariance = allocationVariance(strata, continuous);
	const totalCost = currentCost;
	const roundingGap =
		Number.isFinite(estimatedVariance) && Number.isFinite(continuousVariance)
			? estimatedVariance - continuousVariance
			: estimatedVariance === continuousVariance
				? 0
				: Number.POSITIVE_INFINITY;
	return {
		ok: true,
		value: freezeContract({
			allocations,
			totalSamples: integerCounts.reduce((sum, count) => sum + count, 0),
			totalCost,
			unusedBudget: Math.max(0, budget - totalCost),
			estimatedVariance,
			continuousVariance,
			roundingGap,
			continuousTargets: strata.map((stratum, index) => ({
				id: stratum.id,
				samples: continuous[index]!,
			})),
		}),
	};
}
