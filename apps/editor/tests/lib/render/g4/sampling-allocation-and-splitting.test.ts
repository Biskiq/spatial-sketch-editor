import { describe, expect, it } from 'vitest';
import {
	allocateVarianceBalanced,
	allocationCost,
	allocationVariance,
} from '$lib/render/g4/sampling-allocation';
import {
	executeBoundedSplit,
	selectSplitFanout,
	varianceOfEquicorrelatedAverage,
} from '$lib/render/g4/sampling-splitting';
import {
	createUniformGridStrata,
	estimateSelectedStratum,
	estimateStratifiedBundle,
	sampleUniformGridPoint,
} from '$lib/render/g4/sampling-stratification';

describe('G4 Stage 5a · Cost-aware allocation, bounded splitting and source stratification', () => {
	it('allocates variance-balanced samples with reserved minima, sparse sources and integer rounding', () => {
		const strata = [
			{ id: 'broad', variance: 4, cost: 1, minAllocation: 2 },
			{ id: 'sharp', variance: 1, cost: 4, minAllocation: 1 },
			{ id: 'sparse', variance: 0, cost: 2, minAllocation: 1 },
		];
		const result = allocateVarianceBalanced(strata, { totalCost: 34 });
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const byId = Object.fromEntries(result.value.allocations.map((entry) => [entry.id, entry]));
		expect(byId.broad!.samples).toBeGreaterThan(byId.sharp!.samples);
		expect(byId.sparse!.samples).toBe(1);
		expect(byId.broad!.samples).toBeGreaterThanOrEqual(2);
		expect(byId.sharp!.samples).toBeGreaterThanOrEqual(1);
		expect(result.value.totalCost).toBeLessThanOrEqual(34 + 1e-9);
		expect(allocationCost(strata, result.value.allocations.map((entry) => entry.samples))).toBeCloseTo(
			result.value.totalCost,
			9,
		);
		expect(result.value.estimatedVariance).toBeGreaterThanOrEqual(result.value.continuousVariance - 1e-9);
		// Small-budget brute-force check proves the rounded integer solution is optimal.
		const small = [
			{ id: 'a', variance: 2, cost: 1, minAllocation: 1 },
			{ id: 'b', variance: 1, cost: 2, minAllocation: 1 },
		];
		const smallBudget = 9;
		const smallResult = allocateVarianceBalanced(small, { totalCost: smallBudget });
		expect(smallResult.ok).toBe(true);
		if (!smallResult.ok) return;
		const counts = smallResult.value.allocations.map((entry) => entry.samples);
		let best = Number.POSITIVE_INFINITY;
		for (let a = 1; a <= smallBudget; a += 1) {
			for (let b = 1; b <= smallBudget; b += 1) {
				if (a + 2 * b <= smallBudget)
					best = Math.min(best, allocationVariance(small, [a, b]));
			}
		}
		expect(allocationVariance(small, counts)).toBeCloseTo(best, 12);
		expect(allocateVarianceBalanced([], { totalCost: 1 }).ok).toBe(false);
		const below = allocateVarianceBalanced(
			[{ id: 'a', variance: 1, cost: 1, minAllocation: 5 }],
			{ totalCost: 2 },
		);
		expect(below.ok).toBe(false);
		if (!below.ok) expect(below.issues[0]!.code).toBe('budget-below-minimum');
		const zeroBudget = allocateVarianceBalanced([{ id: 'a', variance: 1, cost: 1 }], {
			totalCost: 0,
		});
		expect(zeroBudget.ok).toBe(true);
		if (zeroBudget.ok) {
			expect(zeroBudget.value.estimatedVariance).toBe(Number.POSITIVE_INFINITY);
			expect(Number.isNaN(zeroBudget.value.roundingGap)).toBe(false);
		}
		expect(
			allocateVarianceBalanced(
				[{ id: 'a', variance: 1, cost: 1, maxAllocation: 0 }],
				{ totalCost: 1 },
			).ok,
		).toBe(false);
	});

	it('selects split fan-out by cost-weighted variance and handles bounds, correlation and caps', () => {
		const decision = selectSplitFanout({
			prefixVariance: 1,
			conditionalVariance: 16,
			baseCost: 1,
			childCost: 1,
			maxFanout: 8,
		});
		expect(decision.splitSupported).toBe(true);
		expect(decision.selectedFanout).toBeGreaterThan(1);
		// Brute-force minimum over candidates.
		const brute = [...decision.candidates].sort((a, b) => a.objective - b.objective)[0]!;
		expect(decision.selectedFanout).toBe(brute.fanout);
		expect(decision.independentFormulaFanout).toBeCloseTo(4, 6);
		expect(varianceOfEquicorrelatedAverage(16, 4, 0)).toBeCloseTo(4, 12);
		expect(varianceOfEquicorrelatedAverage(16, 4, 0.5)).toBeCloseTo(10, 12);
		const correlated = selectSplitFanout({
			prefixVariance: 1,
			conditionalVariance: 16,
			baseCost: 1,
			childCost: 1,
			maxFanout: 8,
			correlation: 0.9,
		});
		expect(correlated.selectedFanout).toBe(1);
		expect(correlated.splitSupported).toBe(false);
		const smooth = selectSplitFanout({
			prefixVariance: 2,
			conditionalVariance: 0,
			baseCost: 1,
			childCost: 1,
			maxFanout: 4,
		});
		expect(smooth.selectedFanout).toBe(1);
		expect(smooth.reason).toBe('zero-conditional-variance');

		const budget = { maxFanout: 4, maxActiveDescendants: 6, maxAncestryDepth: 3 };
		const split = executeBoundedSplit({
			parentScore: 10,
			parentAncestry: [],
			requestedFanout: 3,
			activeDescendants: 1,
			budget,
			sampleUnsplit: () => ({ score: 99, value: 'unsplit' }),
			sampleChild: (index, ancestry) => ({ score: index + 1, value: ancestry.join('/') }),
		});
		expect(split.status).toBe('split');
		if (split.status === 'split') {
			expect(split.children).toHaveLength(3);
			expect(split.children.map((child) => child.splitAncestry)).toEqual([[0], [1], [2]]);
			expect(split.children.map((child) => child.weight)).toEqual([10 / 3, 10 / 3, 10 / 3]);
			expect(split.estimator).toBeCloseTo(20, 12);
			expect(split.peakActiveDescendants).toBe(4);
		}
		let unsplitCalls = 0;
		let childCalls = 0;
		const capped = executeBoundedSplit({
			parentScore: 5,
			parentAncestry: [],
			requestedFanout: 6,
			activeDescendants: 0,
			budget,
			sampleUnsplit: () => {
				unsplitCalls += 1;
				return { score: 2, value: 'u' };
			},
			sampleChild: () => {
				childCalls += 1;
				return { score: 1, value: 'c' };
			},
		});
		expect(capped.status).toBe('unsplit');
		if (capped.status === 'unsplit') {
			expect(capped.reason).toBe('fanout-cap');
			expect(capped.estimator).toBe(10);
		}
		expect(unsplitCalls).toBe(1);
		expect(childCalls).toBe(0);
		const depthCapped = executeBoundedSplit({
			parentScore: 1,
			parentAncestry: [0, 1, 2],
			requestedFanout: 2,
			activeDescendants: 0,
			budget,
			sampleUnsplit: () => ({ score: 1, value: null }),
			sampleChild: () => ({ score: 1, value: null }),
		});
		expect(depthCapped.status).toBe('unsplit');
		if (depthCapped.status === 'unsplit') expect(depthCapped.reason).toBe('ancestry-cap');
		const refused = executeBoundedSplit({
			parentScore: 1,
			parentAncestry: [],
			requestedFanout: 2,
			activeDescendants: 6,
			budget,
			sampleUnsplit: () => ({ score: 1, value: null }),
			sampleChild: () => ({ score: 1, value: null }),
		});
		expect(refused.status).toBe('refused');
	});

	it('estimates complete and selected strata with own denominators and validates inputs', () => {
		const strata = createUniformGridStrata(2, 2);
		expect(strata).toHaveLength(4);
		expect(strata[0]!.selectionProbability).toBeCloseTo(0.25, 12);
		expect(strata[0]!.conditionalDensity).toBeCloseTo(4, 12);
		const point = sampleUniformGridPoint(strata[0]!, 0.5, 0.5);
		expect(point).toEqual({ u: 0.25, v: 0.25 });
		const inputs = strata.map((stratum) => ({
			id: stratum.id,
			selectionProbability: stratum.selectionProbability,
			conditionalDensity: stratum.conditionalDensity,
			values: stratum.bounds.uMax <= 0.5 ? [1, 1] : [0],
		}));
		const estimate = estimateStratifiedBundle(inputs);
		expect(estimate.estimate).toBeCloseTo(0.5, 12);
		expect(estimate.totalSamples).toBe(6);
		const constantInputs = strata.map((stratum) => ({
			id: stratum.id,
			selectionProbability: stratum.selectionProbability,
			conditionalDensity: stratum.conditionalDensity,
			values: [3],
		}));
		expect(estimateStratifiedBundle(constantInputs).estimate).toBeCloseTo(3, 12);
		const selected = estimateSelectedStratum({
			id: strata[0]!.id,
			selectionProbability: 0.25,
			conditionalDensity: 4,
			values: [1, 1],
		});
		expect(selected).toBeCloseTo(1, 12);
		expect(() =>
			estimateStratifiedBundle([
				{
					id: 'only',
					selectionProbability: 0.5,
					conditionalDensity: 4,
					values: [1],
				},
			]),
		).toThrow('sum to 1');
		expect(() =>
			estimateStratifiedBundle([
				{ id: 'a', selectionProbability: 0.5, conditionalDensity: 4, values: [] },
				{ id: 'b', selectionProbability: 0.5, conditionalDensity: 4, values: [1] },
			]),
		).toThrow('at least one sample');
	});
});
