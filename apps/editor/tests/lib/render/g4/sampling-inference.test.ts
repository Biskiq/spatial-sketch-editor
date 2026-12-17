import { describe, expect, it } from 'vitest';
import {
	inferReplicateMeans,
	meanConfidenceInterval95,
	pairedBootstrapMeanInterval,
	tCritical95,
	transformCovarianceUpper,
	weightTailDiagnostics,
} from '$lib/render/g4/sampling-inference';

describe('G4 Stage 5a · Replicate inference, covariance transforms and tail diagnostics', () => {
	it('builds Student-t intervals, replicate covariance and deterministic paired bootstrap intervals', () => {
		expect(tCritical95(1)).toBeCloseTo(12.706204736, 9);
		expect(tCritical95(7)).toBeCloseTo(2.364624252, 9);
		expect(tCritical95(1000)).toBeGreaterThan(1.95);
		expect(tCritical95(200)).toBeCloseTo(1.9719, 3);
		const interval = meanConfidenceInterval95([1, 2, 3, 4]);
		expect(interval.mean).toBe(2.5);
		expect(interval.sampleVariance).toBeCloseTo(5 / 3, 12);
		expect(interval.tCritical).toBeCloseTo(3.182446305, 9);
		expect(interval.halfWidth).toBeCloseTo(3.182446305 * Math.sqrt(5 / 3 / 4), 9);
		const inference = inferReplicateMeans([
			[1, 0],
			[3, 2],
			[2, 1],
			[4, 3],
		]);
		expect(inference.ok).toBe(true);
		if (inference.ok) {
			expect(inference.value.replicateCount).toBe(4);
			expect(inference.value.mean[0]).toBeCloseTo(2.5, 12);
			expect(inference.value.mean[1]).toBeCloseTo(1.5, 12);
			// Means covary exactly here (channel 2 = channel 1 - 1).
			expect(inference.value.covarianceFull[0]![1]).toBeCloseTo(
				inference.value.covarianceFull[0]![0],
				12,
			);
			expect(inference.value.intervals95).toHaveLength(2);
		}
		expect(inferReplicateMeans([[1, 2]]).ok).toBe(false);
		const first = [10, 12, 11, 13, 9, 14, 12, 10];
		const second = [9, 11, 10, 12, 8, 13, 11, 10];
		const bootstrapA = pairedBootstrapMeanInterval(first, second, { resamples: 500, seed: 7 });
		const bootstrapB = pairedBootstrapMeanInterval(first, second, { resamples: 500, seed: 7 });
		expect(bootstrapA).toEqual(bootstrapB);
		expect(bootstrapA.meanDifference).toBeCloseTo(0.875, 12);
		expect(bootstrapA.lower).toBeLessThanOrEqual(bootstrapA.upper);
		expect(bootstrapA.probabilityPositive).toBeGreaterThan(0.9);
		expect(() => pairedBootstrapMeanInterval([1], [1, 2])).toThrow('equal-length');
	});

	it('diagnoses root tails without treating weights as independent counts and transforms covariance', () => {
		const tails = weightTailDiagnostics([0, 1, 1, 1, 1]);
		expect(tails.count).toBe(5);
		expect(tails.zeroCount).toBe(1);
		expect(tails.occupancy).toBeCloseTo(0.8, 12);
		expect(tails.effectiveSampleSizeDiagnostic).toBeCloseTo(16 / 4, 12);
		expect(tails.maxWeightShare).toBeCloseTo(0.25, 12);
		expect(tails.topOnePercentMassShare).toBeCloseTo(0.25, 12);
		const heavy = weightTailDiagnostics([100, 0, 0, 0]);
		expect(heavy.effectiveSampleSizeDiagnostic).toBeCloseTo(1, 12);
		expect(heavy.occupancy).toBeCloseTo(0.25, 12);
		expect(() => weightTailDiagnostics([1, -1])).toThrow('nonnegative');
		// Anticorrelated two-channel covariance [[1,-1],[-1,1]] with gains (3, 0.5).
		const transformed = transformCovarianceUpper([1, -1, 1], 2, [
			[3, 0],
			[0, 0.5],
		]);
		expect(transformed.ok).toBe(true);
		if (transformed.ok) {
			expect(transformed.value.upperTriangle).toEqual([9, -1.5, 0.25]);
			expect(transformed.value.fullMatrix[1]![0]).toBeCloseTo(-1.5, 12);
		}
		expect(transformCovarianceUpper([1], 2, [[1, 0], [0, 1]]).ok).toBe(false);
		expect(transformCovarianceUpper([], 0, []).ok).toBe(false);
	});
});
