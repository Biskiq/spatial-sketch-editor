import { describe, expect, it } from 'vitest';
import { runStage5aQualification, STAGE_5A_GATES } from './stage-5a-qualification';

describe('G4 Stage 5a measured sampling qualification and arm dispositions', () => {
	const report = runStage5aQualification();
	const gates = report.gates;

	it('runs 8 independent randomizations per candidate and records RQMC wins, controls and invariants', () => {
		expect(report.replicates).toBe(gates.minRandomizations);
		expect(report.rqmc.arms.iidSmooth.estimateInterval95.tCritical).toBeGreaterThan(2);
		expect(report.rqmc.smoothVarianceRatio).toBeLessThanOrEqual(gates.rqmcSmoothVarianceRatioMax);
		expect(report.rqmc.roughVarianceRatio).toBeLessThanOrEqual(gates.rqmcRoughVarianceRatioMax);
		expect(report.rqmc.misalignedRatio).toBeGreaterThan(1);
		expect(report.rqmc.prefixMonotone).toBe(true);
		expect(report.rqmc.prefixProgression.map((entry) => entry.roots)).toEqual([64, 256, 1024]);
		expect(report.rqmc.plannedInvariants).toEqual({
			chunkReorderRestartExact: true,
			dimensionSkipExact: true,
			childSplitSeparated: true,
			laneSeparated: true,
			rejectionSeparated: true,
			replicateScrambleSeparated: true,
			prefixValuesNested: true,
		});
		expect(report.rqmc.gates.invariantsPassed).toBe(true);
		expect(report.obligations.D1).toBe(true);
		expect(report.obligations.D2).toBe(true);
		expect(report.obligations.D3).toBe(true);
	});

	it('verifies defensive support, exact overlapping densities, projection targets and rare-path witnesses', () => {
		expect(report.proposals.supportBoundPassed).toBe(true);
		expect(report.proposals.normalizationPassed).toBe(true);
		expect(report.proposals.supportDiagnostics.baseShare).toBeGreaterThanOrEqual(
			gates.defensiveBaseShareMin,
		);
		expect(report.proposals.supportDiagnostics.maxBaseOverMixture).toBeLessThanOrEqual(
			gates.defensiveSupportBoundMax + 1e-9,
		);
		expect(report.proposals.overlapPdfExact).toBeLessThanOrEqual(1e-12);
		expect(report.proposals.sampleConsistency.every((entry) => entry.maxRelativePdfError <= 1e-10)).toBe(
			true,
		);
		expect(report.proposals.bounds.frontFaceCount).toBe(1);
		expect(report.proposals.bounds.cornerFaceCount).toBe(3);
		expect(report.proposals.bounds.insideFaceCount).toBe(0);
		expect(report.proposals.tinyAperture.varianceReduction).toBeGreaterThan(2);
		expect(report.proposals.shapeCases.map((entry) => entry.id)).toEqual(['disc', 'rect', 'annulus']);
		expect(report.proposals.twoArches.gates.jointBeatsBase).toBe(true);
		expect(report.proposals.twoArches.gates.singleTargetBiased).toBe(true);
		expect(Math.abs(report.proposals.twoArches.systematicBiasBound)).toBeGreaterThan(0);
		expect(report.proposals.screenedPortal.gates.geometryBeatsBase).toBe(true);
		expect(report.proposals.zeroProbabilityLearnedBin.gates.bareGuideBiased).toBe(true);
		expect(report.proposals.zeroProbabilityLearnedBin.detectionCounts.bareGuide).toBe(0);
		expect(report.proposals.zeroProbabilityLearnedBin.detectionCounts.defensiveMixture).toBe(8);
		expect(report.proposals.roughEventGuide.gates.guideBeatsBase).toBe(true);
		expect(report.proposals.roughEventGuide.gates.floorPassed).toBe(true);
		expect(report.proposals.editInvalidation.guideCurrentBeforeEdit).toBe(true);
		expect(report.proposals.editInvalidation.guideCurrentAfterEdit).toBe(false);
		expect(report.proposals.editInvalidation.mseRatio).toBeGreaterThan(1);
		expect(report.obligations.A5).toBe(true);
		expect(report.obligations.A6).toBe(true);
		expect(report.obligations.D4).toBe(true);
		expect(report.obligations.D5).toBe(true);
		expect(report.obligations.D7).toBe(true);
	});

	it('verifies cost-aware allocation, bounded splitting and source stratification against matched controls', () => {
		expect(report.allocation.gates.balancedBeatsFixedPredicted).toBe(true);
		expect(report.allocation.gates.balancedBeatsFixedMeasured).toBe(true);
		expect(report.allocation.gates.balancedBeatsFluxMeasured).toBe(true);
		expect(report.allocation.gates.minimumsPassed).toBe(true);
		expect(report.allocation.minimaCheck.minimumCost).toBe(18);
		expect(report.splitting.rough.decision.selectedFanout).toBeGreaterThan(1);
		expect(report.splitting.rough.measuredMseRatio).toBeLessThanOrEqual(
			gates.splittingVarianceRatioMax,
		);
		expect(report.splitting.gates.smoothUnsplit).toBe(true);
		expect(report.splitting.gates.deltaUnsplit).toBe(true);
		expect(report.splitting.gates.correlationGuardPassed).toBe(true);
		expect(report.splitting.correlation.correlationAwareFanout).toBe(1);
		expect(report.splitting.correlation.matchedCostMseRatioOfNaiveSplit).toBeGreaterThan(1);
		expect(report.splitting.executionChecks.noDroppedChildren).toBe(true);
		expect(report.splitting.executionChecks.splitChildCount).toBe(3);
		expect(report.splitting.executionChecks.cappedReason).toBe('fanout-cap');
		expect(report.splitting.executionChecks.cappedChildCalls).toBe(0);
		expect(report.stratification.smooth.varianceRatios.grid4x4OverIid).toBeLessThanOrEqual(
			gates.stratificationSmoothVarianceRatioMax,
		);
		expect(report.stratification.rough.varianceRatios.grid4x4OverIid).toBeLessThanOrEqual(
			gates.stratificationRoughVarianceRatioMax,
		);
		expect(report.stratification.gainScaling.gainTransferAssumed).toBe(false);
		expect(report.stratification.gates.narrowFeatureDoesNotTransfer).toBe(true);
		expect(report.obligations.D6).toBe(true);
		expect(report.obligations.D8).toBe(true);
		expect(report.obligations.D9).toBe(true);
	});

	it('verifies replicate covariance, gain transform, correlated-bundle and shared-scramble inference', () => {
		expect(report.inference.gates.fullCovarianceOffDiagonalNonzero).toBe(true);
		expect(report.inference.gates.gainTransformMatches).toBe(true);
		expect(report.inference.gates.fullVsDiagonalDiffers).toBe(true);
		expect(report.inference.gates.sharedScrambleCorrelated).toBe(true);
		expect(report.inference.gates.bundleVarianceInflated).toBe(true);
		expect(report.inference.gates.singleReplicateWithheld).toBe(true);
		expect(report.inference.correlatedBundles.essDiagnostic).toBe(64);
		expect(report.inference.correlatedBundles.varianceRatioMeasuredVsNaive).toBeGreaterThanOrEqual(
			gates.tailVarianceRatioMin,
		);
		expect(report.obligations.H2).toBe(true);
		expect(report.obligations.H6).toBe(true);
	});

	it('records total-cost accounting, paired timing diagnostics, dispositions and downstream handoff', () => {
		const geometry = report.cost.costArms.find((arm) => arm.id === 'geometry-defensive-mixture')!;
		const guide = report.cost.costArms.find((arm) => arm.id === 'learned-defensive-guide')!;
		expect(geometry.selected).toBe(true);
		expect(guide.selected).toBe(true);
		expect(geometry.matchedQualityWorkRatio).toBeLessThan(0.5);
		expect(guide.matchedQualityWorkRatio).toBeLessThan(0.75);
		expect(guide.editRebuildPilot).toBe(true);
		expect(geometry.editRebuildPilot).toBe(false);
		expect(report.cost.gates.geometryMixtureSavesWork).toBe(true);
		expect(report.cost.gates.learnedGuideAmortizes).toBe(true);
		expect(report.cost.gates.allocationSavesMeasuredVariance).toBe(true);
		expect(report.cost.gates.splittingSavesMatchedCostWork).toBe(true);
		expect(report.cost.gates.stratificationSavesMatchedCostWork).toBe(true);
		expect(report.cost.gates.rqmcSavesMatchedQualityRoots).toBe(true);
		expect(report.cost.pairedTiming.count).toBe(8);
		expect(report.cost.pairedTiming.pairedBootstrap95.lower).toBeLessThanOrEqual(
			report.cost.pairedTiming.pairedBootstrap95.upper,
		);
		expect(report.obligations.D10).toBe(true);
		for (const obligation of [
			'A5',
			'A6',
			'D1',
			'D2',
			'D3',
			'D4',
			'D5',
			'D6',
			'D7',
			'D8',
			'D9',
			'D10',
			'H2',
			'H6',
		]) {
			expect(report.obligations[obligation]).toBe(true);
		}
		expect(report.dispositions.map((entry) => entry.obligation)).toEqual([
			'A5',
			'A6',
			'D1',
			'D2/D3',
			'D4',
			'D5',
			'D6',
			'D7',
			'D8',
			'D9',
			'D10',
			'H2',
			'H6',
		]);
		expect(report.u5Decision.control).toContain('IID');
		expect(report.u5Decision.proposals).toContain('defensive');
		expect(report.u5Decision.splitting).toContain('correlation');
		expect(report.limits.length).toBeGreaterThanOrEqual(5);
		expect(report.downstreamHandoff.stage6a).toContain('worker');
		expect(report.downstreamHandoff.preserved).toContain('forward-transport.ts');
	});
});
