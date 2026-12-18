import { beforeAll, describe, expect, it } from 'vitest';
import {
	measurePairedComparison,
	summarizeReplicateCovariance,
} from '$lib/render/g4/combined-adaptive-replay';
import {
	STAGE_5C_GATES,
	STAGE_5C_REPLICATES,
	runStage5cQualification,
	type Stage5cReport,
} from './stage-5c-qualification';

describe('G4 Stage 5c combined adaptive replay qualification (U2/H5)', () => {
	let report: Stage5cReport | undefined;

	beforeAll(async () => {
		report = await runStage5cQualification();
	}, 60_000);

	it('passes all Stage 5c obligations with zero reopened 3c/4c decisions', () => {
		const r = report!;
		expect(r.replicates).toBeGreaterThanOrEqual(STAGE_5C_GATES.minIndependentReplicates);
		expect(r.replicates).toBe(STAGE_5C_REPLICATES);
		expect(Object.values(r.obligations).every(Boolean)).toBe(true);
		expect(r.stage4cSummary.allGuardsRejected).toBe(true);
		expect(r.stage4cSummary.guardCount).toBe(37);
		expect(r.stage4cSummary.e9BitIdentical).toBe(true);
		expect(r.stage4cSummary.wetPartialAdmitted).toBe(false);
		expect(r.stage4cSummary.wetPartialReason).toBe('partial-wet-coverage-requires-bridge');
		expect(r.stage4cSummary.u1CombinedAdditiveError).toBeLessThanOrEqual(
			STAGE_5C_GATES.additiveErrorMax,
		);
		expect(r.stage4cSummary.signed520Labels).toContain('signed-negative-lobe-preserved');
		expect(Object.values(r.stage5bSummary.obligations).every(Boolean)).toBe(true);
	});

	it('re-verifies U2 across analytic and adaptive-5a RQMC inputs with refinement stability', () => {
		const r = report!;
		expect(r.u2.cases.map((c) => c.caseId)).toEqual([
			'gaussian-2cm',
			'gaussian-4cm',
			'spot-gradient-3cm',
			'clipped-gaussian-2cm',
		]);
		expect(r.u2.neumannAnalyticAllPass).toBe(true);
		expect(r.u2.neumannRqmcAllPass).toBe(true);
		expect(r.u2.sinkhorn1AnalyticAllPass).toBe(true);
		expect(r.u2.sinkhorn1RqmcAllPass).toBe(true);
		expect(r.u2.sinkhorn2AnalyticAllPass).toBe(true);
		expect(r.u2.analyticPeak24).toBeLessThanOrEqual(r.u2.analyticPeak20);
		expect(r.u2.analyticL1_24).toBeLessThanOrEqual(r.u2.analyticL1_20);
		expect(r.u2.refinementStable).toBe(true);

		for (const c of r.u2.cases) {
			for (const arm of c.arms) {
				if (arm.reconstruction === 'identity') continue;
				expect(arm.metricsMean.nonnegative).toBe(true);
				expect(arm.constantRightErrMax).toBeLessThanOrEqual(STAGE_5C_GATES.lawErrorMax);
				expect(arm.weightedLeftErrMax).toBeLessThanOrEqual(STAGE_5C_GATES.lawErrorMax);
				expect(arm.massRelErrMax).toBeLessThanOrEqual(STAGE_5C_GATES.massRelativeErrorMax);
			}
		}
	});

	it('quantifies real rough-interface sampling x reconstruction crossover and guide invalidation', () => {
		const r = report!;
		expect(r.roughMatrix.rqmcIdentityVsIidIdentityRatio).toBeLessThanOrEqual(
			STAGE_5C_GATES.rqmcVarianceRatioVsIidMax,
		);
		expect(r.roughMatrix.guideInvalidatedOnRoughnessEdit).toBe(true);
		expect(r.roughMatrix.snellCentroidDriftM).toBeLessThan(0.01);

		const at = (n: number, s: string, rec: string) =>
			r.roughMatrix.regimeCrossover.find(
				(x) => x.rootCount === n && x.sampling === s && x.recon === rec,
			)!;
		// Low-sample noisy IID regime: Neumann smoothing lowers MSE vs raw identity.
		expect(at(256, 'iid', 'neumann-1-tight').meanMse).toBeLessThan(
			at(256, 'iid', 'identity').meanMse,
		);
		// High-sample adaptive-5a regime: tight Sinkhorn preserves peak and beats fixed Neumann.
		expect(at(1024, 'adaptive-5a', 'sinkhorn-1-tight').meanMse).toBeLessThan(
			at(1024, 'adaptive-5a', 'neumann-2-full').meanMse,
		);
		expect(at(1024, 'adaptive-5a', 'sinkhorn-1-tight').meanMse).toBeLessThanOrEqual(
			at(1024, 'adaptive-5a', 'identity').meanMse,
		);
	});

	it('measures actual rough GGX splitting correlation and replicate RGB covariance', () => {
		const r = report!;
		expect(r.roughSplitting.measuredSharedCorrelation).toBeGreaterThan(0.7);
		expect(r.roughSplitting.decisionShared.selectedFanout).toBe(1);
		expect(r.roughSplitting.guardPreventedInflation).toBe(true);
		expect(r.roughSplitting.naiveSharedMseRatioVsUnsplit).toBeGreaterThan(1);

		expect(r.roughCovariance.replicates).toBe(STAGE_5C_REPLICATES);
		expect(r.roughCovariance.gainTransformParityError).toBeLessThanOrEqual(
			STAGE_5C_GATES.gainTransformParityMax,
		);
		expect(r.roughCovariance.fullOverDiagonalRatio).toBeLessThan(0.2);
		expect(r.roughCovariance.sampleCountClaimedIndependent).toBe(false);
	});

	it('records H5 paired AB/BA comparisons and complete deterministic cost ledgers', () => {
		const r = report!;
		expect(r.h5.comparisons.length).toBeGreaterThanOrEqual(3);
		for (const cmp of r.h5.comparisons) {
			expect(cmp.pairCount).toBeGreaterThanOrEqual(STAGE_5C_GATES.pairedObservationsMin);
			expect(cmp.observations.some((o) => o.order === 'AB')).toBe(true);
			expect(cmp.observations.some((o) => o.order === 'BA')).toBe(true);
		}
		const neumannVsSinkhorn = r.h5.comparisons.find(
			(c) => c.id === 'sinkhorn1hop-vs-neumann-build-apply-ms',
		)!;
		expect(Number.isFinite(neumannVsSinkhorn.bootstrap95.lower)).toBe(true);
		expect(Number.isFinite(neumannVsSinkhorn.bootstrap95.upper)).toBe(true);
		expect(typeof neumannVsSinkhorn.savingsConfirmed).toBe('boolean');
		expect(neumannVsSinkhorn.candidateMean).toBeLessThan(neumannVsSinkhorn.baselineMean);

		for (const ledger of Object.values(r.h5.costLedger)) {
			expect(Number.isFinite(ledger.totalUnits)).toBe(true);
			expect(ledger.totalUnits).toBeGreaterThan(0);
			expect(Number.isFinite(ledger.memoryBytes.total)).toBe(true);
			expect(ledger.memoryBytes.total).toBeGreaterThan(0);
		}
	});

	it('exercises the live D1/G3/G4 seam with ordinary reuse, closure isolation and bit identity', () => {
		const r = report!;
		expect(r.liveSeam.neumannCausticStatus).toBe('qualified');
		expect(r.liveSeam.neumannReadbackOk).toBe(true);
		expect(r.liveSeam.sinkhornReadbackOk).toBe(true);
		expect(r.liveSeam.ordinaryReusedOnCausticEdit).toBe(true);
		expect(r.liveSeam.closureStaysOrdinaryOnly).toBe(true);
		expect(r.liveSeam.ordinaryClearMaxDiff).toBe(0);
		expect(r.liveSeam.neumannVsSinkhornFluxRelDiff).toBeLessThan(1e-6);
	});

	it('distinguishes confirmed savings from regressions in paired H5 helper and covariance parity', () => {
		const faster = measurePairedComparison({
			id: 'test-faster',
			unit: 'ms',
			pairCount: 8,
			runBaseline: () => 10,
			runCandidate: () => 4,
		});
		expect(faster.savingsConfirmed).toBe(true);
		expect(faster.relativeSavings).toBeCloseTo(0.6, 6);

		const slower = measurePairedComparison({
			id: 'test-slower',
			unit: 'ms',
			pairCount: 8,
			runBaseline: () => 4,
			runCandidate: () => 10,
		});
		expect(slower.savingsConfirmed).toBe(false);
		expect(slower.noWorstCaseRegression).toBe(false);

		const cov = summarizeReplicateCovariance(
			[
				[1.0, 0.9, 0.8],
				[1.2, 1.08, 0.96],
				[0.8, 0.72, 0.64],
				[1.1, 0.99, 0.88],
			],
			[2.0, 0.5, 1.5],
		);
		expect(cov.gainTransformParityError).toBeLessThanOrEqual(1e-12);
		expect(cov.sampleCountClaimedIndependent).toBe(false);
	});
});
