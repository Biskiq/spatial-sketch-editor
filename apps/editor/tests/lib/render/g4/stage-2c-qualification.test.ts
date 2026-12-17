import { describe, expect, it } from 'vitest';
import { runStage2cQualification } from './stage-2c-qualification';

describe('Stage 2c qualification gates', () => {
	it('meets the C3/C9/W2/statistics/codec/capacity/V1 gates', async () => {
		const report = await runStage2cQualification();
		expect(report.c3.equivalent).toBe(true);
		expect(report.c3.splitVsMonolithicMaxAbsDifference).toBe(0);
		expect(report.c9.fullHistoryExact).toBe(true);
		expect(report.c9.progressiveKdeNegativeControlDrift).toBeGreaterThan(0.05);
		expect(report.w2.exactReplayMatchesFresh).toBe(true);
		expect(report.w2.massOnlyWithheldReason).toBe('replay-required');
		expect(report.w2.rawScalingOk).toBe(true);
		expect(report.statistics.rootCorrelationPreserved).toBe(true);
		expect(report.statistics.balancedEss).toBeCloseTo(100 / 30, 12);
		expect(report.statistics.balancedSe).toBeCloseTo(Math.sqrt(5 / 12), 12);
		expect(report.codec.dipoleMaxAbsError).toBeLessThanOrEqual(
			report.codec.dipolePrecisionBound + 1e-12,
		);
		expect(report.codec.dipoleWeightedAbsMassRelativeError).toBeLessThan(1e-6);
		expect(report.codec.nanWithheldReason).toBe('nonfinite-field-value');
		expect(report.capacity.preAllocationRefusalReason).toBe('allocation-refused');
		expect(report.capacity.externalReleaseTypedArrayBytes).toBe(0);
		expect(report.capacity.externalReleaseLedgerBytes).toBe(0);
		expect(report.capacity.externalReleaseReason).toBe('store-released');
		expect(report.capacity.swapPeakBytes).toBeGreaterThanOrEqual(report.capacity.coexistenceBytes);
		expect(report.v1Geometry.contactCutCount).toBeGreaterThan(0);
		expect(report.v1Geometry.contactFloorAreaM2).toBeCloseTo(15, 4);
		expect(report.v1Geometry.alphaMaskedCells).toBeGreaterThan(0);
		expect(report.v1Geometry.mirroredParity).toBe(-1);
		expect(report.v1Geometry.mirroredDeterminantSign).toBe(-1);
		expect(report.v1Geometry.seamPolicy).toBe('identity-only');
	});
});
