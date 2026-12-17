/**
 * G4 Stage 5a · Statistical inference helpers for independent replicates,
 * paired costs, covariance transforms and root-weight tail diagnostics (H2, H6).
 *
 * ESS-style diagnostics are never independent sample counts. Correlated
 * scrambles, split histories and shared bundles must be inferred through
 * independent replicate means or explicit covariance.
 */
import {
	freezeContract,
	isFiniteNumber,
	isNonNegativeFinite,
	type ValidationResult,
} from './contract';
import {
	expandUpperTriangleToFullMatrix,
	packFullMatrixToUpperTriangle,
	replicateMeanCovariance,
	upperTriangleDiagonalIndices,
	upperTriangleLength,
} from './moments';

const T_95_TABLE: readonly number[] = [
	Number.NaN,
	12.706204736,
	4.30265273,
	3.182446305,
	2.776445105,
	2.570581836,
	2.446911851,
	2.364624252,
	2.306004135,
	2.262157163,
	2.228138852,
	2.20098516,
	2.17881283,
	2.160368656,
	2.144786688,
	2.131449546,
	2.119905299,
	2.109815578,
	2.10092204,
	2.093024054,
	2.085963447,
	2.079613845,
	2.073873068,
	2.06865761,
	2.063898562,
	2.059538553,
	2.055529439,
	2.051830516,
	2.048407142,
	2.045229642,
	2.042272456,
];

const T_95_LARGE: readonly { readonly df: number; readonly value: number }[] = [
	{ df: 40, value: 2.02107539 },
	{ df: 50, value: 2.008559112 },
	{ df: 60, value: 2.000297822 },
	{ df: 80, value: 1.990063421 },
	{ df: 100, value: 1.983971519 },
	{ df: 120, value: 1.979930405 },
	{ df: Number.POSITIVE_INFINITY, value: 1.959963985 },
];

/** Two-sided 95% Student-t critical value. */
export function tCritical95(degreesOfFreedom: number): number {
	if (!Number.isFinite(degreesOfFreedom) || degreesOfFreedom < 1)
		throw new Error('Degrees of freedom must be >= 1.');
	if (Number.isInteger(degreesOfFreedom) && degreesOfFreedom <= 30)
		return T_95_TABLE[degreesOfFreedom]!;
	if (degreesOfFreedom > 120) {
		const z = 1.959963985;
		return z + (z * z * z + z) / (4 * degreesOfFreedom);
	}
	let previousDf = 30;
	let previousValue = T_95_TABLE[30]!;
	for (const entry of T_95_LARGE) {
		if (degreesOfFreedom <= entry.df) {
			if (!Number.isFinite(entry.df)) return entry.value;
			const span = entry.df - previousDf;
			const weight = span > 0 ? (degreesOfFreedom - previousDf) / span : 0;
			return previousValue + weight * (entry.value - previousValue);
		}
		previousDf = entry.df;
		previousValue = entry.value;
	}
	return 1.959963985;
}

export type MeanConfidenceInterval95 = {
	readonly count: number;
	readonly mean: number;
	readonly sampleVariance: number;
	readonly standardError: number;
	readonly tCritical: number;
	readonly halfWidth: number;
	readonly lower: number;
	readonly upper: number;
};

export function meanConfidenceInterval95(values: readonly number[]): MeanConfidenceInterval95 {
	if (
		!Array.isArray(values) ||
		values.length < 2 ||
		!values.every((value) => isFiniteNumber(value))
	)
		throw new Error('Mean confidence interval requires at least two finite values.');
	const count = values.length;
	let sum = 0;
	for (const value of values) sum += value;
	const mean = sum / count;
	let squared = 0;
	for (const value of values) squared += (value - mean) ** 2;
	const sampleVariance = squared / (count - 1);
	const standardError = Math.sqrt(sampleVariance / count);
	const t = tCritical95(count - 1);
	const halfWidth = t * standardError;
	return freezeContract({
		count,
		mean,
		sampleVariance,
		standardError,
		tCritical: t,
		halfWidth,
		lower: mean - halfWidth,
		upper: mean + halfWidth,
	});
}

export type PairedBootstrapInterval = {
	readonly count: number;
	readonly meanDifference: number;
	readonly lower: number;
	readonly upper: number;
	readonly probabilityPositive: number;
	readonly resamples: number;
	readonly seed: number;
};

/** Deterministic paired bootstrap interval for matched timing or derived metrics. */
export function pairedBootstrapMeanInterval(
	first: readonly number[],
	second: readonly number[],
	options: { readonly resamples?: number; readonly seed?: number } = {},
): PairedBootstrapInterval {
	if (
		!Array.isArray(first) ||
		!Array.isArray(second) ||
		first.length === 0 ||
		first.length !== second.length ||
		!first.every((value) => isFiniteNumber(value)) ||
		!second.every((value) => isFiniteNumber(value))
	)
		throw new Error('Paired bootstrap requires equal-length finite arrays.');
	const resamples = options.resamples ?? 2000;
	if (!Number.isInteger(resamples) || resamples <= 0)
		throw new Error('Bootstrap resamples must be a positive integer.');
	const seed = (options.seed ?? 0x51a7e2a) >>> 0;
	const differences = first.map((value, index) => value - second[index]!);
	const count = differences.length;
	let sum = 0;
	for (const difference of differences) sum += difference;
	const meanDifference = sum / count;
	let state = seed;
	const next = (): number => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 4294967296;
	};
	const means = new Array<number>(resamples);
	let positive = 0;
	for (let sampleIndex = 0; sampleIndex < resamples; sampleIndex += 1) {
		let total = 0;
		for (let i = 0; i < count; i += 1) {
			const pick = Math.min(count - 1, Math.floor(next() * count));
			total += differences[pick]!;
		}
		const mean = total / count;
		means[sampleIndex] = mean;
		if (mean > 0) positive += 1;
	}
	means.sort((a, b) => a - b);
	const lowerIndex = Math.max(0, Math.floor(0.025 * (resamples - 1)));
	const upperIndex = Math.min(resamples - 1, Math.ceil(0.975 * (resamples - 1)));
	return freezeContract({
		count,
		meanDifference,
		lower: means[lowerIndex]!,
		upper: means[upperIndex]!,
		probabilityPositive: positive / resamples,
		resamples,
		seed,
	});
}

export type WeightTailDiagnostics = {
	readonly count: number;
	readonly zeroCount: number;
	readonly occupancy: number;
	readonly sum: number;
	readonly sumSquares: number;
	/** `(Σw)²/Σw²` for nonnegative weights; a diagnostic, not an independent count. */
	readonly effectiveSampleSizeDiagnostic: number;
	readonly maxWeightShare: number;
	readonly topOnePercentMassShare: number;
	readonly minWeight: number;
	readonly maxWeight: number;
};

export function weightTailDiagnostics(weights: readonly number[]): WeightTailDiagnostics {
	if (!Array.isArray(weights) || weights.length === 0)
		throw new Error('Weight tail diagnostics require at least one weight.');
	let sum = 0;
	let sumSquares = 0;
	let zeroCount = 0;
	let maxWeight = 0;
	let minWeight = Number.POSITIVE_INFINITY;
	const sorted = [...weights];
	for (const weight of sorted) {
		if (!isNonNegativeFinite(weight))
			throw new Error('Weight tail diagnostics require finite nonnegative weights.');
		if (weight === 0) zeroCount += 1;
		if (weight > maxWeight) maxWeight = weight;
		if (weight < minWeight) minWeight = weight;
		sum += weight;
		sumSquares += weight * weight;
	}
	sorted.sort((a, b) => b - a);
	const topCount = Math.max(1, Math.ceil(sorted.length * 0.01));
	let topSum = 0;
	for (let index = 0; index < topCount; index += 1) topSum += sorted[index]!;
	return freezeContract({
		count: weights.length,
		zeroCount,
		occupancy: (weights.length - zeroCount) / weights.length,
		sum,
		sumSquares,
		effectiveSampleSizeDiagnostic: sumSquares > 0 ? (sum * sum) / sumSquares : 0,
		maxWeightShare: sum > 0 ? maxWeight / sum : 0,
		topOnePercentMassShare: sum > 0 ? topSum / sum : 0,
		minWeight: Number.isFinite(minWeight) ? minWeight : 0,
		maxWeight,
	});
}

export type TransformedCovariance = {
	readonly upperTriangle: readonly number[];
	readonly fullMatrix: readonly (readonly number[])[];
};

/** Covariance transform `G Σ Gᵀ` on upper-triangle covariance storage. */
export function transformCovarianceUpper(
	upper: readonly number[],
	dimension: number,
	transform: readonly (readonly number[])[],
): ValidationResult<TransformedCovariance> {
	if (!Number.isInteger(dimension) || dimension < 1)
		return {
			ok: false,
			issues: [
				{
					path: '$.dimension',
					code: 'invalid-dimension',
					message: 'Covariance dimension must be a positive integer.',
				},
			],
		};
	if (
		!Array.isArray(upper) ||
		upper.length !== upperTriangleLength(dimension) ||
		!upper.every((value) => isFiniteNumber(value))
	)
		return {
			ok: false,
			issues: [
				{
					path: '$.upper',
					code: 'invalid-covariance',
					message: 'Covariance upper triangle has the wrong size or nonfinite entries.',
				},
			],
		};
	if (
		!Array.isArray(transform) ||
		transform.length !== dimension ||
		!transform.every(
			(row) =>
				Array.isArray(row) &&
				row.length === dimension &&
				row.every((value) => isFiniteNumber(value)),
		)
	)
		return {
			ok: false,
			issues: [
				{
					path: '$.transform',
					code: 'invalid-transform',
					message: 'Transform must be a finite square matrix matching covariance dimension.',
				},
			],
		};
	const covariance = expandUpperTriangleToFullMatrix(upper, dimension);
	const product = Array.from({ length: dimension }, () => new Array<number>(dimension).fill(0));
	for (let i = 0; i < dimension; i += 1) {
		for (let j = 0; j < dimension; j += 1) {
			let sum = 0;
			for (let a = 0; a < dimension; a += 1) {
				const rowValue = transform[i]![a]!;
				if (rowValue === 0) continue;
				let inner = 0;
				for (let b = 0; b < dimension; b += 1) inner += covariance[a]![b]! * transform[j]![b]!;
				sum += rowValue * inner;
			}
			product[i]![j] = sum;
		}
	}
	const packed = packFullMatrixToUpperTriangle(product);
	if (!packed.ok) return packed;
	const fullMatrix = expandUpperTriangleToFullMatrix(packed.value, dimension);
	return {
		ok: true,
		value: freezeContract({
			upperTriangle: packed.value,
			fullMatrix,
		}),
	};
}

export type ReplicateInference = {
	readonly replicateCount: number;
	readonly dimension: number;
	readonly mean: readonly number[];
	readonly covarianceUpper: readonly number[];
	readonly covarianceFull: readonly (readonly number[])[];
	readonly intervals95: readonly {
		readonly channel: number;
		readonly mean: number;
		readonly standardError: number;
		readonly tCritical: number;
		readonly halfWidth: number;
		readonly lower: number;
		readonly upper: number;
	}[];
};

export type ReplicateInferenceResult =
	| { readonly ok: true; readonly value: ReplicateInference }
	| { readonly ok: false; readonly reason: string; readonly message: string };

/** Full joint replicate covariance and per-channel t intervals for independent replicates. */
export function inferReplicateMeans(
	replicateMeans: readonly (readonly number[])[],
): ReplicateInferenceResult {
	const covariance = replicateMeanCovariance(replicateMeans);
	if (!covariance.ok) return { ok: false, reason: covariance.reason, message: covariance.message };
	const rCount = replicateMeans.length;
	const dimension = replicateMeans[0]!.length;
	const mean = new Array<number>(dimension).fill(0);
	for (const vector of replicateMeans)
		for (let channel = 0; channel < dimension; channel += 1)
			mean[channel] = mean[channel]! + vector[channel]! / rCount;
	const diag = upperTriangleDiagonalIndices(dimension);
	const t = tCritical95(rCount - 1);
	const intervals95 = mean.map((value, channel) => {
		const varianceOfMean = covariance.upperTriangle[diag[channel]!]!;
		const standardError = Math.sqrt(Math.max(0, varianceOfMean));
		const halfWidth = t * standardError;
		return {
			channel,
			mean: value,
			standardError,
			tCritical: t,
			halfWidth,
			lower: value - halfWidth,
			upper: value + halfWidth,
		};
	});
	return freezeContract({
		ok: true as const,
		value: {
			replicateCount: rCount,
			dimension,
			mean,
			covarianceUpper: covariance.upperTriangle,
			covarianceFull: covariance.fullMatrix,
			intervals95,
		},
	}) as ReplicateInferenceResult;
}

/** Sum of n independent zero-mean observations variance helper for paired checks. */
export function sampleVariance(values: readonly number[]): number | null {
	if (
		!Array.isArray(values) ||
		values.length < 2 ||
		!values.every((value) => isFiniteNumber(value))
	)
		return null;
	let mean = 0;
	for (const value of values) mean += value / values.length;
	let sum = 0;
	for (const value of values) sum += (value - mean) ** 2;
	return sum / (values.length - 1);
}
