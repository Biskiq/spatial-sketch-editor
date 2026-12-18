/**
 * G4 Stage 5a · Bounded rough-interface splitting selection and execution (D8).
 *
 * Estimates conditional-variance reduction against upstream variance and
 * extra work. Splits are either fully sampled or refused/fallen back to one
 * continuation; overflowing children are never dropped.
 */
import {
	freezeContract,
	isFiniteNumber,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isPositiveFinite,
	isPositiveInteger,
} from './contract';

export type SplitFanoutInput = {
	readonly prefixVariance: number;
	readonly conditionalVariance: number;
	readonly baseCost: number;
	readonly childCost: number;
	readonly maxFanout: number;
	readonly minFanout?: number;
	/** Equicorrelation between child estimates; default 0 (independent children). */
	readonly correlation?: number;
};

export type SplitFanoutCandidate = {
	readonly fanout: number;
	readonly averageVariance: number;
	readonly totalVariance: number;
	readonly cost: number;
	readonly objective: number;
	readonly valid: boolean;
};

export type SplitFanoutDecision = {
	readonly selectedFanout: number;
	readonly unsplitFanout: 1;
	readonly splitSupported: boolean;
	readonly reason: string;
	readonly unsplitObjective: number;
	readonly selectedObjective: number;
	readonly savingFraction: number;
	readonly independentFormulaFanout: number | null;
	readonly candidates: readonly SplitFanoutCandidate[];
};

export function varianceOfEquicorrelatedAverage(
	conditionalVariance: number,
	fanout: number,
	correlation: number,
): number {
	if (!(conditionalVariance > 0) || fanout <= 1) return conditionalVariance;
	return (conditionalVariance * (1 + (fanout - 1) * correlation)) / fanout;
}

export function selectSplitFanout(input: SplitFanoutInput): SplitFanoutDecision {
	if (!isNonNegativeFinite(input.prefixVariance))
		throw new Error('prefixVariance must be finite and nonnegative.');
	if (!isNonNegativeFinite(input.conditionalVariance))
		throw new Error('conditionalVariance must be finite and nonnegative.');
	if (!isPositiveFinite(input.baseCost) || !isPositiveFinite(input.childCost))
		throw new Error('baseCost and childCost must be positive and finite.');
	if (!isPositiveInteger(input.maxFanout)) throw new Error('maxFanout must be a positive integer.');
	const minFanout = input.minFanout ?? 1;
	if (!isPositiveInteger(minFanout) || minFanout > input.maxFanout)
		throw new Error('minFanout must be a positive integer not exceeding maxFanout.');
	const correlation = input.correlation ?? 0;
	if (!isFiniteNumber(correlation) || correlation < -1 || correlation > 1)
		throw new Error('correlation must lie in [-1, 1].');

	const candidates: SplitFanoutCandidate[] = [];
	for (let fanout = 1; fanout <= input.maxFanout; fanout += 1) {
		const validCorrelation = 1 + (fanout - 1) * correlation >= -1e-12;
		const averageVariance = validCorrelation
			? Math.max(0, varianceOfEquicorrelatedAverage(input.conditionalVariance, fanout, correlation))
			: Number.POSITIVE_INFINITY;
		const totalVariance = input.prefixVariance + averageVariance;
		const cost = input.baseCost + fanout * input.childCost;
		const objective = validCorrelation ? totalVariance * cost : Number.POSITIVE_INFINITY;
		candidates.push({
			fanout,
			averageVariance,
			totalVariance,
			cost,
			objective,
			valid: validCorrelation,
		});
	}
	const unsplit = candidates[0]!;
	let selected = unsplit;
	let splitSupported = false;
	let reason = 'no-conditional-saving';
	if (!(input.conditionalVariance > 0)) {
		reason = 'zero-conditional-variance';
	} else {
		for (const candidate of candidates) {
			if (candidate.fanout < minFanout || candidate.fanout <= 1) continue;
			if (!candidate.valid) continue;
			if (!Number.isFinite(candidate.objective)) continue;
			if (candidate.objective < selected.objective - 1e-12 * Math.max(1, unsplit.objective)) {
				selected = candidate;
				splitSupported = true;
				reason = 'cost-weight-variance-reduced';
			}
		}
		if (!splitSupported) selected = unsplit;
	}
	if (selected.fanout > 1) splitSupported = true;
	const independentFormulaFanout =
		input.prefixVariance > 0 && input.conditionalVariance > 0
			? Math.sqrt(
					(input.conditionalVariance * input.baseCost) / (input.prefixVariance * input.childCost),
				)
			: null;
	return freezeContract({
		selectedFanout: splitSupported ? selected.fanout : 1,
		unsplitFanout: 1 as const,
		splitSupported,
		reason,
		unsplitObjective: unsplit.objective,
		selectedObjective: splitSupported ? selected.objective : unsplit.objective,
		savingFraction:
			unsplit.objective > 0 && splitSupported ? 1 - selected.objective / unsplit.objective : 0,
		independentFormulaFanout,
		candidates,
	});
}

export type BoundedSplitBudget = {
	readonly maxFanout: number;
	readonly maxActiveDescendants: number;
	readonly maxAncestryDepth: number;
};

export type BoundedSplitChild<T> = {
	readonly childIndex: number;
	readonly splitAncestry: readonly number[];
	readonly score: number;
	readonly value: T;
	readonly weight: number;
};

export type ExecuteBoundedSplitRequest<T> = {
	readonly parentScore: number;
	readonly parentAncestry: readonly number[];
	readonly requestedFanout: number;
	readonly activeDescendants: number;
	readonly budget: BoundedSplitBudget;
	readonly sampleUnsplit: () => { readonly score: number; readonly value: T };
	readonly sampleChild: (
		childIndex: number,
		ancestry: readonly number[],
	) => { readonly score: number; readonly value: T };
};

export type ExecuteBoundedSplitResult<T> =
	| {
			readonly status: 'split';
			readonly fanout: number;
			readonly estimator: number;
			readonly children: readonly BoundedSplitChild<T>[];
			readonly peakActiveDescendants: number;
	  }
	| {
			readonly status: 'unsplit';
			readonly fanout: 1;
			readonly reason: string;
			readonly estimator: number;
			readonly child: BoundedSplitChild<T>;
			readonly peakActiveDescendants: number;
	  }
	| {
			readonly status: 'refused';
			readonly reason: string;
	  };

export function executeBoundedSplit<T>(
	request: ExecuteBoundedSplitRequest<T>,
): ExecuteBoundedSplitResult<T> {
	if (!isFiniteNumber(request.parentScore)) throw new Error('parentScore must be finite.');
	if (!Array.isArray(request.parentAncestry) || !request.parentAncestry.every(isNonNegativeInteger))
		throw new Error('parentAncestry must be nonnegative integers.');
	if (!isPositiveInteger(request.requestedFanout))
		throw new Error('requestedFanout must be a positive integer.');
	if (!isNonNegativeInteger(request.activeDescendants))
		throw new Error('activeDescendants must be a nonnegative integer.');
	const { budget } = request;
	if (
		!isPositiveInteger(budget.maxFanout) ||
		!isPositiveInteger(budget.maxActiveDescendants) ||
		!isPositiveInteger(budget.maxAncestryDepth)
	)
		throw new Error('Split budget caps must be positive integers.');

	const unsplit = (reason: string): ExecuteBoundedSplitResult<T> => {
		if (request.activeDescendants + 1 > budget.maxActiveDescendants) {
			return { status: 'refused', reason: 'active-descendant-cap' };
		}
		const sample = request.sampleUnsplit();
		if (!isFiniteNumber(sample.score))
			throw new Error('Unsplit continuation returned a nonfinite score.');
		const child: BoundedSplitChild<T> = Object.freeze({
			childIndex: 0,
			splitAncestry: Object.freeze([...request.parentAncestry]),
			score: sample.score,
			value: sample.value,
			weight: request.parentScore,
		});
		return Object.freeze({
			status: 'unsplit' as const,
			fanout: 1 as const,
			reason,
			estimator: request.parentScore * sample.score,
			child,
			peakActiveDescendants: request.activeDescendants + 1,
		});
	};

	if (request.requestedFanout === 1) return unsplit('requested-unsplit');
	if (request.requestedFanout > budget.maxFanout) return unsplit('fanout-cap');
	if (request.parentAncestry.length + 1 > budget.maxAncestryDepth) return unsplit('ancestry-cap');
	if (request.activeDescendants + request.requestedFanout > budget.maxActiveDescendants)
		return unsplit('active-descendant-cap');

	const children: BoundedSplitChild<T>[] = [];
	let scoreSum = 0;
	for (let childIndex = 0; childIndex < request.requestedFanout; childIndex += 1) {
		const ancestry = [...request.parentAncestry, childIndex];
		const sample = request.sampleChild(childIndex, Object.freeze(ancestry));
		if (!isFiniteNumber(sample.score)) throw new Error('Split child returned a nonfinite score.');
		scoreSum += sample.score;
		children.push(
			Object.freeze({
				childIndex,
				splitAncestry: Object.freeze(ancestry),
				score: sample.score,
				value: sample.value,
				weight: request.parentScore / request.requestedFanout,
			}),
		);
	}
	const estimator = request.parentScore * (scoreSum / request.requestedFanout);
	if (!isFiniteNumber(estimator)) throw new Error('Bounded split estimator is nonfinite.');
	return Object.freeze({
		status: 'split' as const,
		fanout: request.requestedFanout,
		estimator,
		children: Object.freeze(children),
		peakActiveDescendants: request.activeDescendants + request.requestedFanout,
	});
}
