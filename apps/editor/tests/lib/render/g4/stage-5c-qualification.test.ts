import { beforeAll, describe, expect, it } from 'vitest';
import {
	evaluateCombinedFieldMetrics,
	measurePairedComparison,
	summarizeReplicateCovariance,
} from '$lib/render/g4/combined-adaptive-replay';
import { finiteVolumeGraphFromReceiverMesh } from '$lib/render/g4/receiver-reconstruction';
import { makeGridMesh } from './receiver-test-helpers';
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

	it('re-verifies U2 across analytic and adaptive-5a RQMC inputs with explicit FWHM applicability', () => {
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
			const expectedApp = c.fwhmCenter !== null ? 'applicable' : 'not-applicable';
			for (const arm of c.arms) {
				expect(arm.metricsMean.fwhmApplicability).toBe(expectedApp);
				if (expectedApp === 'not-applicable') {
					expect(arm.metricsMean.fwhmStatus).toBe('not-applicable');
				}
				if (arm.reconstruction === 'identity') continue;
				expect(arm.metricsMean.nonnegative).toBe(true);
				expect(arm.constantRightErrMax).toBeLessThanOrEqual(STAGE_5C_GATES.lawErrorMax);
				expect(arm.weightedLeftErrMax).toBeLessThanOrEqual(STAGE_5C_GATES.lawErrorMax);
				expect(arm.massRelErrMax).toBeLessThanOrEqual(STAGE_5C_GATES.massRelativeErrorMax);
			}
		}
	});

	it('fails closed when FWHM is applicable but unavailable, and waives only when not-applicable', () => {
		const mesh = makeGridMesh({ nx: 4, ny: 4, h: 0.01, x0: 0, y0: 0 });
		const graph = finiteVolumeGraphFromReceiverMesh(mesh);
		const flat = new Array<number>(graph.cells.length).fill(1);
		const laws = {
			matrix: [],
			minEntry: 0,
			nonnegative: true,
			forbiddenCrossComponentTransfer: 0,
			constantRightError: 0,
			weightedLeftError: 0,
			componentConstantErrors: {},
			componentWeightedErrors: {},
			maxComponentConstantError: 0,
			maxComponentWeightedError: 0,
		};

		// Flat field has no half-max crossing -> FWHM is null.
		const applicableUnavailable = evaluateCombinedFieldMetrics({
			graph,
			rawValues: flat,
			reconstructedValues: flat,
			referenceValues: flat,
			laws,
			fwhmCenter: [0.02, 0.02],
			fwhmApplicability: 'applicable',
		});
		expect(applicableUnavailable.fwhmApplicability).toBe('applicable');
		expect(applicableUnavailable.fwhmRelativeError).toBeNull();
		expect(applicableUnavailable.fwhmStatus).toBe('unavailable');
		expect(applicableUnavailable.gates.fwhm).toBe(false);
		expect(applicableUnavailable.gates.passed).toBe(false);

		const notApplicable = evaluateCombinedFieldMetrics({
			graph,
			rawValues: flat,
			reconstructedValues: flat,
			referenceValues: flat,
			laws,
			fwhmCenter: null,
			fwhmApplicability: 'not-applicable',
		});
		expect(notApplicable.fwhmApplicability).toBe('not-applicable');
		expect(notApplicable.fwhmStatus).toBe('not-applicable');
		expect(notApplicable.gates.fwhm).toBe(true);
		expect(notApplicable.gates.passed).toBe(true);
	});

	it('keeps varianceRatioVsIidIdentity exact across all 15 cells and unifies N=1024 replicates', () => {
		const r = report!;
		expect(r.roughMatrix.cells).toHaveLength(15);
		const iidId = r.roughMatrix.cells.find(
			(c) => c.sampling === 'iid' && c.reconstruction === 'identity',
		)!;
		expect(iidId.varianceRatioVsIidIdentity).toBeCloseTo(1, 12);
		for (const cell of r.roughMatrix.cells) {
			expect(cell.varianceRatioVsIidIdentity).toBeCloseTo(cell.meanMse / iidId.meanMse, 12);
		}
		const iidNeu = r.roughMatrix.cells.find(
			(c) => c.sampling === 'iid' && c.reconstruction === 'neumann',
		)!;
		expect(iidNeu.varianceRatioVsIidIdentity).toBeGreaterThan(1.5);

		// Unified N=1024 replicates between matrix and regime crossover.
		for (const s of ['iid', 'adaptive-5a'] as const) {
			const matId = r.roughMatrix.cells.find((c) => c.sampling === s && c.reconstruction === 'identity')!;
			const crossId = r.roughMatrix.regimeCrossover.find(
				(x) => x.rootCount === 1024 && x.sampling === s && x.recon === 'identity',
			)!;
			expect(crossId.meanMse).toBeCloseTo(matId.meanMse, 12);
			expect(crossId.meanShapeL1).toBeCloseTo(matId.meanShapeL1, 12);
			const matNeu = r.roughMatrix.cells.find((c) => c.sampling === s && c.reconstruction === 'neumann')!;
			const crossNeu = r.roughMatrix.regimeCrossover.find(
				(x) => x.rootCount === 1024 && x.sampling === s && x.recon === 'neumann-2-full',
			)!;
			expect(crossNeu.meanMse).toBeCloseTo(matNeu.meanMse, 12);
		}

		// Separate rough-reference convergence check vs smooth specular control.
		expect(r.roughMatrix.roughReferenceConvergence.fullRoots).toBe(32768);
		expect(r.roughMatrix.roughReferenceConvergence.halfToFullFluxRelDiff).toBeLessThan(0.05);
		expect(r.roughMatrix.smoothSpecularControl.roughness).toBe(0);
		expect(r.roughMatrix.smoothSpecularControl.centroidDriftM).toBeLessThan(0.01);

		expect(r.roughMatrix.rqmcIdentityVsIidIdentityRatio).toBeLessThanOrEqual(
			STAGE_5C_GATES.rqmcVarianceRatioVsIidMax,
		);
		expect(r.roughMatrix.guideInvalidatedOnRoughnessEdit).toBe(true);

		const at = (n: number, s: string, rec: string) =>
			r.roughMatrix.regimeCrossover.find(
				(x) => x.rootCount === n && x.sampling === s && x.recon === rec,
			)!;
		expect(at(256, 'iid', 'neumann-1-tight').meanMse).toBeLessThan(
			at(256, 'iid', 'identity').meanMse,
		);
		expect(at(1024, 'adaptive-5a', 'sinkhorn-1-tight').meanMse).toBeLessThan(
			at(1024, 'adaptive-5a', 'neumann-2-full').meanMse,
		);
		expect(at(1024, 'adaptive-5a', 'sinkhorn-1-tight').meanMse).toBeLessThanOrEqual(
			at(1024, 'adaptive-5a', 'identity').meanMse,
		);
	});

	it('uses unbiased ANOVA decomposition for rough GGX splitting and measures RGB covariance', () => {
		const r = report!;
		expect(r.roughSplitting.conditionalSharedCorrelation).toBeGreaterThan(0.7);
		expect(r.roughSplitting.conditionalDecorrelatedCorrelation).toBeLessThan(0.25);
		expect(r.roughSplitting.measuredPrefixVariance).toBeGreaterThanOrEqual(0);
		expect(r.roughSplitting.decisionShared.selectedFanout).toBe(1);
		expect(r.roughSplitting.guardPreventedInflation).toBe(true);
		expect(r.roughSplitting.naiveSharedMseRatioVsUnsplit).toBeGreaterThan(1);
		expect(r.roughSplitting.selectedSharedMseRatioVsUnsplit).toBeCloseTo(1, 12);

		expect(r.roughCovariance.replicates).toBe(STAGE_5C_REPLICATES);
		expect(r.roughCovariance.gainTransformParityError).toBeLessThanOrEqual(
			STAGE_5C_GATES.gainTransformParityMax,
		);
		expect(r.roughCovariance.fullOverDiagonalRatio).toBeLessThan(0.2);
		expect(r.roughCovariance.sampleCountClaimedIndependent).toBe(false);
	});

	it('enforces H5 disposition taxonomy, balanced AB/BA pairs, and exact separated ledger sums', () => {
		const r = report!;
		expect(r.h5.comparisons.length).toBeGreaterThanOrEqual(3);
		for (const cmp of r.h5.comparisons) {
			expect(cmp.pairCount).toBeGreaterThanOrEqual(STAGE_5C_GATES.pairedObservationsMin);
			const ab = cmp.observations.filter((o) => o.order === 'AB').length;
			const ba = cmp.observations.filter((o) => o.order === 'BA').length;
			expect(ab).toBe(ba);
			expect(['confirmed-savings', 'confirmed-regression', 'inconclusive']).toContain(
				cmp.disposition,
			);
			expect(cmp.savingsConfirmed).toBe(cmp.disposition === 'confirmed-savings');
		}
		// Per-ray RQMC comparisons must honestly report regression without hiding worst-pair regression.
		const rqmcCmp = r.h5.comparisons.find((c) => c.id === 'iid-vs-adaptive5a-rough-caustic-ms')!;
		expect(rqmcCmp.disposition).toBe('confirmed-regression');
		expect(rqmcCmp.noWorstCaseRegression).toBe(false);

		const neumannVsSinkhorn = r.h5.comparisons.find(
			(c) => c.id === 'sinkhorn1hop-vs-neumann-build-apply-ms',
		)!;
		expect(neumannVsSinkhorn.candidateMean).toBeLessThan(neumannVsSinkhorn.baselineMean);
		expect(neumannVsSinkhorn.disposition).not.toBe('confirmed-regression');

		// Exact ledger sum invariants across all separated categories.
		expect(r.h5.costLedger['adaptive-5a+neumann+adaptive-combined']!.modeledWorkUnits.pilot).toBe(0);
		expect(
			r.h5.costLedger['learned-guide-defensive+neumann+adaptive-combined']!.modeledWorkUnits.pilot,
		).toBe(256);
		for (const ledger of Object.values(r.h5.costLedger)) {
			const m = ledger.modeledWorkUnits;
			expect(m.total).toBe(
				m.setup +
					m.pilot +
					m.guideFit +
					m.trace +
					m.splitChildren +
					m.reconstructionBuild +
					m.reconstructionApply +
					m.exchange +
					m.solveSweeps,
			);
			const w = ledger.measuredWallMs;
			expect(w.total).toBeCloseTo(
				w.setup + w.pilot + w.trace + w.reconstruction + w.exchangeSetup + w.solve,
				9,
			);
			const rm = ledger.retainedMemoryBytes;
			expect(rm.total).toBe(rm.operatorSparse + rm.fieldTypedArray + rm.guide + rm.exchange);
			expect(ledger.peakQualificationBytes.total).toBe(
				ledger.peakQualificationBytes.denseLawMatrix,
			);
			expect(ledger.serializationBytes.total).toBe(ledger.serializationBytes.fieldJson);
			expect(rm.fieldTypedArray).toBe(256 * 8);
		}
	});

	it('classifies H5 confirmed-savings, confirmed-regression, and inconclusive dispositions accurately', () => {
		const savings = measurePairedComparison({
			id: 'test-savings',
			unit: 'ms',
			pairCount: 8,
			runBaseline: () => 10,
			runCandidate: () => 4,
		});
		expect(savings.disposition).toBe('confirmed-savings');
		expect(savings.savingsConfirmed).toBe(true);
		expect(savings.noWorstCaseRegression).toBe(true);

		const regression = measurePairedComparison({
			id: 'test-regression',
			unit: 'ms',
			pairCount: 8,
			runBaseline: () => 4,
			runCandidate: () => 10,
		});
		expect(regression.disposition).toBe('confirmed-regression');
		expect(regression.savingsConfirmed).toBe(false);
		expect(regression.noWorstCaseRegression).toBe(false);

		const noisy = measurePairedComparison({
			id: 'test-inconclusive',
			unit: 'ms',
			pairCount: 8,
			runBaseline: (p) => (p % 2 === 0 ? 10 : 4),
			runCandidate: (p) => (p % 2 === 0 ? 4 : 10),
		});
		expect(noisy.disposition).toBe('inconclusive');
		expect(noisy.savingsConfirmed).toBe(false);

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
});
