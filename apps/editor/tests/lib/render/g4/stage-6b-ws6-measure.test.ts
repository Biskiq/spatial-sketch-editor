/**
 * G4 Stage 6b · WS6-measure instrument validation and contract tests.
 *
 * Verifies the mathematical integrity of the WS6 measurement instruments:
 * - Exact Student-t quantiles, Welch df, B4/B18 gate and inconclusive logic
 * - Anderson–Darling test against Student-t_nu
 * - Exact five-term error decomposition telescoping identity (zero double-counting)
 * - Tier 2 independent forward vs reverse ball-lens reference agreement (H8)
 * - Tier 3 Richardson GCI asymptotic acceptance vs non-asymptotic rejection
 * - U2 10-phase sub-cell alignment sweep and parity with production `produceCaustic`
 * - Production bandwidth-schedule parity of every Neumann operator the instruments evaluate
 * - Display-kernel coverage (no cutoff holes), pooled lens peak, sequential milestone risk
 */
import { describe, expect, it } from 'vitest';
import { makeGridMesh } from './receiver-test-helpers';
import {
	andersonDarlingStudentT,
	evaluateRichardsonTriplet,
	evaluateScalarGate,
	jackknifeStatistic,
	simulateSequentialMilestoneRisk,
	studentTCdf,
	t975,
	welchDegreesOfFreedom,
} from './ws6-measure/stats';
import {
	analyticGaussian2D,
	analyticGaussianPeak,
	createIndependentRng,
	exactCellAverageSmooth,
} from './ws6-measure/references';
import {
	computeFiveTermDecomposition,
	evaluateDisplayKernelMetrics,
	isUnderResolved,
	PRODUCTION_SETTLED_ROOTS,
	PRODUCTION_SINGLE_UPDATE_ROOTS,
	productionBandwidthRadiusByCell,
	productionNeumannGraph,
	productionSmoothingSigmaOverH,
	SPATIAL_GATES,
} from './ws6-measure/metrics';
import { finiteVolumeGraphFromReceiverMesh } from '$lib/render/g4/receiver-reconstruction';
import {
	runReferenceValidation,
	runU2PhaseSweep,
	runWs6MeasureSuite,
	SUBCELL_PHASES,
} from './ws6-measure/experiments';

describe('WS6-measure statistical contracts (B4, B15, B18)', () => {
	it('computes exact Student-t 95% quantiles and Welch degrees of freedom', () => {
		expect(t975(7)).toBeCloseTo(2.36462425, 5);
		expect(t975(15)).toBeCloseTo(2.13144955, 5);
		expect(t975(30)).toBeCloseTo(2.04227246, 5);
		expect(studentTCdf(0, 7)).toBeCloseTo(0.5, 10);
		expect(studentTCdf(2.36462425, 7)).toBeCloseTo(0.975, 5);

		const dfEqual = welchDegreesOfFreedom(1, 7, 1, 7);
		expect(dfEqual).toBeCloseTo(14, 6);
		const dfExactRef = welchDegreesOfFreedom(0.5, 7, 0, Number.POSITIVE_INFINITY);
		expect(dfExactRef).toBe(7);
	});

	it('enforces B4 mechanical acceptance and all six B18 inconclusive conditions', () => {
		const pass = evaluateScalarGate({
			metric: 'pass-case',
			prodMean: 1.01,
			prodSe: 0.005,
			prodDf: 7,
			refMean: 1.0,
			refSe: 0.001,
			refDf: 11,
			refSystematicBound: 0.002,
			tolerance: 0.05,
		});
		expect(pass.verdict).toBe('pass');
		expect(pass.inconclusiveReasons).toEqual([]);

		// Half-width too wide -> inconclusive (never pass)
		const wide = evaluateScalarGate({
			metric: 'wide-ci',
			prodMean: 1.01,
			prodSe: 0.03,
			prodDf: 7,
			refMean: 1.0,
			refSe: 0,
			refDf: Number.POSITIVE_INFINITY,
			refSystematicBound: 0,
			tolerance: 0.05,
		});
		expect(wide.verdict).toBe('inconclusive');
		expect(wide.inconclusiveReasons).toContain('half-width-too-wide');

		// Under-resolved feature -> always inconclusive even if point diff were tiny
		const underRes = evaluateScalarGate({
			metric: 'under-resolved',
			prodMean: 1.0,
			prodSe: 0.001,
			prodDf: 7,
			refMean: 1.0,
			refSe: 0,
			refDf: Number.POSITIVE_INFINITY,
			refSystematicBound: 0,
			tolerance: 0.05,
			underResolved: true,
		});
		expect(underRes.verdict).toBe('inconclusive');
		expect(underRes.inconclusiveReasons).toContain('under-resolved-or-capped');

		// Unconverged reference (ref HW > tol / 3) -> inconclusive
		const unconvRef = evaluateScalarGate({
			metric: 'unconverged-ref',
			prodMean: 1.0,
			prodSe: 0.001,
			prodDf: 7,
			refMean: 1.0,
			refSe: 0.01, // 2.365 * 0.01 = 0.0236 > 0.05/3 = 0.0167
			refDf: 7,
			refSystematicBound: 0,
			tolerance: 0.05,
		});
		expect(unconvRef.verdict).toBe('inconclusive');
		expect(unconvRef.inconclusiveReasons).toContain('unconverged-reference');

		// Demonstrated failure (lower bound > tolerance) -> fail
		const fail = evaluateScalarGate({
			metric: 'clear-fail',
			prodMean: 1.2,
			prodSe: 0.01,
			prodDf: 7,
			refMean: 1.0,
			refSe: 0,
			refDf: Number.POSITIVE_INFINITY,
			refSystematicBound: 0,
			tolerance: 0.05,
		});
		expect(fail.verdict).toBe('fail');
	});

	it('Anderson–Darling test accepts true t_7 pivots and rejects biased pivots', () => {
		// Generate 200 synthetic exact t_7 pivots from independent normal / chi-square draws
		const rng = createIndependentRng(0x12345678);
		const randn = () => {
			const u1 = Math.max(1e-12, rng());
			const u2 = rng();
			return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
		};
		const truePivots: number[] = [];
		const biasedPivots: number[] = [];
		for (let i = 0; i < 200; i++) {
			const z = randn();
			let chi2 = 0;
			for (let k = 0; k < 7; k++) {
				const g = randn();
				chi2 += g * g;
			}
			const t = z / Math.sqrt(chi2 / 7);
			truePivots.push(t);
			biasedPivots.push(t + 1.5);
		}
		const adNull = andersonDarlingStudentT(truePivots, 7);
		const adShifted = andersonDarlingStudentT(biasedPivots, 7);
		expect(adNull.rejectsAt05).toBe(false);
		expect(adShifted.rejectsAt05).toBe(true);
		expect(adShifted.statisticA2).toBeGreaterThan(10);
	});

	it('Richardson GCI validates asymptotic O(h^2) triplets and rejects non-monotone triplets', () => {
		// Exact f(h) = 1.0 + 2.0 * h^2 at h = 0.01, 0.02, 0.04
		const exact = evaluateRichardsonTriplet(0.01, 1.0002, 0.02, 1.0008, 0.04, 1.0032, 2);
		expect(exact.monotone).toBe(true);
		expect(exact.observedOrderP).toBeCloseTo(2.0, 6);
		expect(exact.richardsonExtrapolate).toBeCloseTo(1.0, 8);
		expect(exact.asymptoticValid).toBe(true);

		const nonMono = evaluateRichardsonTriplet(0.01, 1.0, 0.02, 1.05, 0.04, 1.02, 2);
		expect(nonMono.monotone).toBe(false);
		expect(nonMono.asymptoticValid).toBe(false);
	});

	it('Richardson asymptotic ratio is not tautological: a non-asymptotic triplet with fFine/fMid ~ 1 fails', () => {
		// Observed order p = log2(8e-4 / 1e-4) = 3 while the scheme order is 2: the Roache ratio
		// |e23| / (r^p_th |e12|) = 2 must reject, although |fFine/fMid| = 0.9999 ~ 1 (the old
		// |e23| / (r^p_obs |e12|) * fFine/fMid ratio was identically ~1 here).
		const t = evaluateRichardsonTriplet(0.01, 1.0001, 0.02, 1.0002, 0.04, 1.001, 2);
		expect(t.monotone).toBe(true);
		expect(Math.abs(t.fFine / t.fMid - 1)).toBeLessThan(1e-3);
		expect(t.observedOrderP).toBeCloseTo(3, 6);
		expect(t.asymptoticRatio).toBeCloseTo(2, 6);
		expect(t.asymptoticValid).toBe(false);
		expect(() => evaluateRichardsonTriplet(0.01, 1, 0.02, 1, 0.04, 1, 0)).toThrow();
	});

	it('quantifies repeated 95% gate checks at progressive milestones (sequential FWER)', () => {
		const risk = simulateSequentialMilestoneRisk({
			replicates: 8,
			milestones: [1, 2, 4, 8, 16, 32, 64],
			perUpdateReplicateSd: 0.05,
			tolerance: 0.1,
			trials: 20_000,
			seed: 7,
		});
		expect(risk.singleCheckNonCoverage).toBeGreaterThan(0.035);
		expect(risk.singleCheckNonCoverage).toBeLessThan(0.065);
		expect(risk.familywiseNonCoverage).toBeGreaterThan(risk.singleCheckNonCoverage * 2);
		expect(risk.familywiseNonCoverageBonferroni).toBeLessThan(risk.familywiseNonCoverage);
		expect(risk.boundaryFalsePassFirstMilestone).toBeLessThan(0.035);
		expect(risk.boundaryFalsePassAnyMilestone).toBeGreaterThan(risk.boundaryFalsePassFirstMilestone);
	});

	it('jackknife SE of a sample mean equals the classical SE', () => {
		const xs = [1.2, 0.7, 1.9, 1.1, 0.4, 1.5, 0.9, 1.3];
		const jk = jackknifeStatistic(xs.length, (idx) => idx.reduce((a, i) => a + xs[i]!, 0) / idx.length);
		const m = xs.reduce((a, b) => a + b, 0) / xs.length;
		const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
		expect(jk.estimate).toBeCloseTo(m, 12);
		expect(jk.se).toBeCloseTo(sd / Math.sqrt(xs.length), 12);
		expect(jk.jackknifeBias).toBeCloseTo(0, 12);
	});
});

describe('WS6-measure five-term decomposition & references (B1, B2, B7)', () => {
	it('satisfies exact algebraic telescoping identity with zero double-counting', () => {
		const h = 0.00625;
		const mesh = makeGridMesh({ nx: 24, ny: 24, h });
		const leaves = mesh.cells.filter((c) => c.isLeaf);
		const field = analyticGaussian2D(12.5 * h, 12.5 * h, 0.02, 1);
		const rng = createIndependentRng(0xbeef1234);

		const exactAvg = new Map<string, number>();
		const v1Avg = new Map<string, number>();
		const rawHat = new Map<string, number>();
		for (const c of leaves) {
			const ex = exactCellAverageSmooth(
				field,
				c.bounds.uMin,
				c.bounds.uMax,
				c.bounds.vMin,
				c.bounds.vMax,
			);
			exactAvg.set(c.cellId, ex);
			// Inject small synthetic coverage perturbation (1%) and sampling noise (10%)
			const v1 = ex * 0.99;
			v1Avg.set(c.cellId, v1);
			rawHat.set(c.cellId, Math.max(0, v1 * (1 + 0.1 * (rng() - 0.5))));
		}

		const decomp = computeFiveTermDecomposition({
			mesh,
			bandwidthRoots: PRODUCTION_SINGLE_UPDATE_ROOTS,
			rawFiniteRootByCellId: rawHat,
			convergedV1CellAvgByCellId: v1Avg,
			exactAnalyticCellAvgByCellId: exactAvg,
			refField: field,
			refPeakValue: analyticGaussianPeak(0.02, 1),
			method: 'neumann-diffusion',
		});

		expect(decomp.telescopingResidualL1).toBeLessThan(1e-13);
		expect(decomp.peakTelescopingResidual).toBeLessThan(1e-13);
		expect(decomp.totalContinuousL1).toBeLessThanOrEqual(decomp.sumOfTermL1s + 1e-12);
		expect(decomp.solverL1).toBeLessThan(1e-10);
		expect(decomp.kernelL1).toBeGreaterThan(0);
		expect(decomp.coverageL1).toBeCloseTo(0.01, 2);
		expect(decomp.projectionL1).toBeGreaterThan(0);
	});

	it('evaluates every Neumann operator on the production bandwidth schedule', () => {
		const h = 0.25;
		const mesh = makeGridMesh({ nx: 8, ny: 8, h });
		expect(productionSmoothingSigmaOverH(PRODUCTION_SINGLE_UPDATE_ROOTS)).toBeCloseTo(0.278, 3);
		expect(productionSmoothingSigmaOverH(PRODUCTION_SETTLED_ROOTS)).toBe(0.25);
		for (const [roots, sigmaOverH] of [
			[PRODUCTION_SINGLE_UPDATE_ROOTS, 0.5 * (1 + 32.768) ** (-1 / 6)],
			[PRODUCTION_SETTLED_ROOTS, 0.25],
			[0, 0.5],
		] as const) {
			const radii = productionBandwidthRadiusByCell(mesh, roots);
			for (const c of mesh.cells.filter((leaf) => leaf.isLeaf)) {
				// sigma_smooth = r / 2
				expect(radii[c.cellId]! / 2 / h).toBeCloseTo(sigmaOverH, 9);
			}
		}
		const legacy = finiteVolumeGraphFromReceiverMesh(mesh);
		const single = productionNeumannGraph(mesh, PRODUCTION_SINGLE_UPDATE_ROOTS);
		const settled = productionNeumannGraph(mesh, PRODUCTION_SETTLED_ROOTS);
		const c0 = (g: typeof legacy): number => g.faces[0]!.conductance;
		// The radius-less default (sigma = 0.5h) is not the production operator at any root count.
		expect(c0(settled)).toBeLessThan(c0(single));
		expect(c0(single)).toBeLessThan(c0(legacy));
	});

	it('display-kernel metrics have no cutoff holes: a uniform field at h = 250 mm gives 0% L1', () => {
		const h = 0.25;
		const nx = 16;
		const mesh = makeGridMesh({ nx, ny: nx, h });
		const leaves = mesh.cells.filter((c) => c.isLeaf);
		const values = new Map(leaves.map((c) => [c.cellId, 3.5] as const));
		const centre = (nx * h) / 2;
		for (const displaySigmaM of [0.02, 0.05, 0.1]) {
			const d = evaluateDisplayKernelMetrics({
				leaves,
				valuesByCellId: values,
				refField: () => 3.5,
				evalOrigin: [centre, centre],
				evalHalfM: 1.0,
				evalGridN: 64,
				displaySigmaM,
			});
			expect(d.displayL1).toBeLessThan(1e-5);
			expect(Math.abs(d.displayPeakRelError)).toBeLessThan(1e-5);
		}
	});

	it('cross-checks Tier 2 independent ball-lens forward vs reverse reference', () => {
		const refVal = runReferenceValidation({ fast: true });
		const t2 = refVal.tier2LensForwardVsReverse;
		// The forward peak is an unbiased centre-cell mean that agrees with reverse r = 0.
		expect(t2.peakVsReverseCenter.withinCombined2Se).toBe(true);
		// Replicate-max is an upward-biased diagnostic, never the reported peak.
		expect(t2.forwardReplicateMaxMeanDiagnostic).toBeGreaterThan(t2.forwardPeakMean);
		expect(t2.forwardFloorHitFraction).toBeGreaterThan(0.9);
		expect(t2.forwardFloorHitFraction).toBeLessThan(1);
		// At r = 0 (focus peak) and r = 1 cm, forward and reverse must agree within 3 sigma
		for (const check of refVal.tier2LensForwardVsReverse.radialCrossChecks) {
			expect(Math.abs(check.zScore)).toBeLessThan(3.5);
		}
		// Tier 3 Richardson must accept asymptotic Gaussian triplet and reject non-asymptotic production triplet
		expect(refVal.tier3RichardsonGci.asymptoticGaussian2cmPeak.asymptoticValid).toBe(true);
		expect(refVal.tier3RichardsonGci.nonAsymptoticGaussian2cmPeak.asymptoticValid).toBe(false);
	}, 60_000);

	it('runs the 10-phase U2 sub-cell alignment sweep and identifies worst-phase corner behavior', () => {
		expect(SUBCELL_PHASES.length).toBeGreaterThanOrEqual(8);
		const sweep = runU2PhaseSweep();
		const u2Sigma2 = sweep.originalU2Scale.find((s) => s.sigmaM === 0.02)!;
		expect(u2Sigma2.phaseCount).toBe(10);
		// Center phase should be near Stage 2b's -3.04%
		expect(Math.abs(u2Sigma2.centerPhase.neumannPeakRelError)).toBeLessThan(0.045);
		// Corner phase has strictly worse peak attenuation than center phase
		expect(Math.abs(u2Sigma2.worstPhaseNeumann.neumannPeakRelError)).toBeGreaterThan(
			Math.abs(u2Sigma2.centerPhase.neumannPeakRelError),
		);
		// Production scale h = 125 mm is strictly under-resolved for sigma = 2 cm
		expect(isUnderResolved(0.125, 0.02)).toBe(true);
		expect(SPATIAL_GATES.peakRelMax).toBe(0.05);
	}, 60_000);
});

describe('WS6-measure end-to-end fast suite parity', () => {
	it('runs the full WS6-measure pipeline in fast mode with bit-identical produceCaustic parity', async () => {
		const report = await runWs6MeasureSuite({ fast: true });
		expect(report.contract).toBe('g4-stage-6b-ws6-measure/1');
		expect(report.calibration.parityWithProduceCausticMaxAbsDiff).toBeLessThan(1e-12);
		// The guided launch lands most roots of a fixed-size block in the footprint, so
		// a root gained by one cell is lost by another: the independent-cell formula
		// overstates the footprint SE instead of understating it.
		expect(report.calibration.b16CorrelationFactor.footprintTrueToNaiveSeRatio).toBeGreaterThan(0.3);
		expect(report.calibration.b16CorrelationFactor.footprintTrueToNaiveSeRatio).toBeLessThan(1.0);
		// True replicate-level footprint SE must match the store's domain-integral SE closely
		expect(report.calibration.strata.footprintFluxReplicateFunctional.rmsReportedSe).toBeCloseTo(
			report.calibration.strata.footprintFluxStoreSe.rmsReportedSe,
			2,
		);
		expect(report.sceneLadder.hallPerRoomLadder[0]!.perRoom.length).toBe(3);
		expect(report.sceneLadder.cabinetLadder.length).toBeGreaterThanOrEqual(3);
		expect(report.lensRoi.ladder.length).toBe(5);
		expect(report.lensRoi.b10AdaptiveLeafEstimates.length).toBe(4);
		// Matched operator: replicate-mean Neumann equals production Neumann at the same roots.
		expect(report.calibration.replicateMeanVsProductionMaxAbsDiff).toBeLessThan(1e-9);
		expect(report.calibration.operatorSmoothingSigmaOverH).toBeCloseTo(
			productionSmoothingSigmaOverH(report.calibration.operatorBandwidthRoots),
			12,
		);
		for (const rung of report.sceneLadder.cabinetLadder) {
			if (rung.replicateMeanVsProductionMaxAbsDiff !== null) {
				expect(rung.replicateMeanVsProductionMaxAbsDiff).toBeLessThan(1e-9);
			}
		}
		// Lens finite-hit curve separates launched rays from floor hits and uses pooled peaks.
		for (const rung of report.lensRoi.ladder) {
			for (const point of rung.finiteHitCurve) {
				expect(point.floorHitsInRoi).toBeLessThanOrEqual(point.launchedApertureRays);
				expect(Number.isFinite(point.neumannPooledPeakRelError.estimate)).toBe(true);
			}
		}
		// Hall identity column comes from the identity field, not the selected method.
		for (const rung of report.sceneLadder.hallPerRoomLadder) {
			if (rung.selectedMethod !== 'neumann-diffusion') continue;
			for (const room of rung.perRoom) {
				expect(room.continuousL1Identity).not.toBe(room.continuousL1Selected);
			}
		}
	}, 180_000);
});
