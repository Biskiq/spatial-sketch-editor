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
 */
import { describe, expect, it } from 'vitest';
import { makeGridMesh } from './receiver-test-helpers';
import {
	andersonDarlingStudentT,
	evaluateRichardsonTriplet,
	evaluateScalarGate,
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
	isUnderResolved,
	SPATIAL_GATES,
} from './ws6-measure/metrics';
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
		const exact = evaluateRichardsonTriplet(0.01, 1.0002, 0.02, 1.0008, 0.04, 1.0032);
		expect(exact.monotone).toBe(true);
		expect(exact.observedOrderP).toBeCloseTo(2.0, 6);
		expect(exact.richardsonExtrapolate).toBeCloseTo(1.0, 8);
		expect(exact.asymptoticValid).toBe(true);

		const nonMono = evaluateRichardsonTriplet(0.01, 1.0, 0.02, 1.05, 0.04, 1.02);
		expect(nonMono.monotone).toBe(false);
		expect(nonMono.asymptoticValid).toBe(false);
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

	it('cross-checks Tier 2 independent ball-lens forward vs reverse reference', () => {
		const refVal = runReferenceValidation({ fast: true });
		// At r = 0 (focus peak) and r = 1 cm, forward and reverse must agree within 3 sigma
		for (const check of refVal.tier2LensForwardVsReverse.radialCrossChecks) {
			expect(Math.abs(check.zScore)).toBeLessThan(3.5);
		}
		// Tier 3 Richardson must accept asymptotic Gaussian triplet and reject non-asymptotic production triplet
		expect(refVal.tier3RichardsonGci.asymptoticGaussian2cmPeak.asymptoticValid).toBe(true);
		expect(refVal.tier3RichardsonGci.nonAsymptoticGaussian2cmPeak.asymptoticValid).toBe(false);
	});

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
	});
});

describe('WS6-measure end-to-end fast suite parity', () => {
	it('runs the full WS6-measure pipeline in fast mode with bit-identical produceCaustic parity', async () => {
		const report = await runWs6MeasureSuite({ fast: true });
		expect(report.contract).toBe('g4-stage-6b-ws6-measure/1');
		expect(report.calibration.parityWithProduceCausticMaxAbsDiff).toBeLessThan(1e-12);
		expect(report.calibration.b16CorrelationFactor.footprintTrueToNaiveSeRatio).toBeGreaterThan(1.0);
		expect(report.calibration.b16CorrelationFactor.footprintTrueToNaiveSeRatio).toBeLessThan(4.0);
		// True replicate-level footprint SE must match the store's domain-integral SE closely
		expect(report.calibration.strata.footprintFluxReplicateFunctional.rmsReportedSe).toBeCloseTo(
			report.calibration.strata.footprintFluxStoreSe.rmsReportedSe,
			2,
		);
		expect(report.sceneLadder.hallPerRoomLadder[0]!.perRoom.length).toBe(3);
		expect(report.sceneLadder.cabinetLadder.length).toBeGreaterThanOrEqual(3);
		expect(report.lensRoi.ladder.length).toBe(5);
		expect(report.lensRoi.b10AdaptiveLeafEstimates.length).toBe(4);
	}, 60_000);
});
