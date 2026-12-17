import { describe, expect, it } from 'vitest';
import { G4ContractError } from '$lib/render/g4/contract';
import { projection } from '$lib/render/transport/spectrum';
import {
	accumulateSpectralMoments,
	integrateSpectralFunction,
	projectSpectralSamples,
	spectralAccountingFromSamples,
} from '$lib/render/g4/spectral-moments';
import {
	projectDisplayNonNegative,
	projectNonNegativeBasis,
} from '$lib/render/g4/spectral-projection';
import {
	buildCommonNodeWitness,
	createUniformEyeQuadrature,
	evaluateRgbBoundaryHandoff,
	joinDispersiveEyeSuffix,
	replayDispersiveEyeSuffix,
} from '$lib/render/g4/spectral-eye-suffix';
import {
	auditCoupledBundleTransport,
} from '$lib/render/g4/spectral-bundles';
import {
	compositeGaussLegendre,
	independentSpectralReference,
	sweepPrismDispersion,
	cauchyRefractiveIndex,
} from '$lib/render/g4/spectral-references';
import {
	createSpectralRng,
	createSpectralWavelengthPlan,
	drawStratifiedWavelengthBundle,
	evaluateStratifiedBundleEstimate,
	wavelengthPdf,
	wavelengthStratumConditionalPdf,
	wavelengthStratumSelectionProbability,
} from '$lib/render/g4/spectral-sampling';
import {
	projectFixedPositiveBins,
	projectPerWavelengthClamp,
	quantizePrismOrder,
} from '$lib/render/g4/spectral-positive-bins';
import { runBoundedSpectralMultibounce } from '$lib/render/g4/spectral-multibounce';
import {
	createWetFilmCoverage,
	evaluateWetFilmDiffuseBridge,
} from '$lib/render/g4/spectral-wet';
import type { SurfaceShading } from '$lib/render/optics/types';

function errorCode(action: () => unknown): string {
	try {
		action();
		return 'no-error';
	} catch (error) {
		if (error instanceof G4ContractError) return String(error.issues[0]?.code ?? 'no-issue');
		return error instanceof Error ? error.message : String(error);
	}
}

describe('G4 Stage 4b spectral contract modules', () => {
	it('keeps signed dual moments unclamped and distinguishes all clamping modes', () => {
		const samples = [
			{ wavelengthNm: 520, measure: 1 },
			{ wavelengthNm: 650, measure: 0.2 },
		];
		const moments = accumulateSpectralMoments(samples);
		expect(moments.clamping).toBe('none');
		expect(moments.dual[0]).toBeLessThan(0);
		const unclamped = projectSpectralSamples(samples, 'unclamped');
		expect(unclamped.clamping).toBe('none');
		expect(unclamped.dual[0]).toBeLessThan(0);
		const perSample = projectSpectralSamples(samples, 'per-sample-clamped');
		expect(perSample.clamping).not.toBe('none');
		expect(perSample.dual.every((value) => value >= 0)).toBe(true);
		expect(perSample.dual[0]).toBeGreaterThan(unclamped.dual[0]);
		expect(perSample.dual[1]).toBeGreaterThan(unclamped.dual[1]);
		const account = spectralAccountingFromSamples(samples);
		expect(account.radiometricPower).toBeCloseTo(1.2, 12);
		expect(account.yObserver).not.toBeCloseTo(account.yRec709, 4);
	});

	it('counts per-pass clamps only at pass end when negative lobes cancel first', () => {
		const samples = [
			{ wavelengthNm: 520, measure: 1 },
			{ wavelengthNm: 600, measure: 1 },
			{ wavelengthNm: 440, measure: 1 },
		];
		const unclamped = projectSpectralSamples(samples, 'unclamped');
		expect(unclamped.dual.every((value) => value > 0)).toBe(true);
		const perPass = projectSpectralSamples(samples, 'per-pass-clamped');
		expect(perPass.clamping).toBe('per-pass');
		expect(perPass.clampedChannelCount).toBe(0);
		expect(perPass.dual).toEqual(unclamped.dual);
		const perSample = projectSpectralSamples(samples, 'per-sample-clamped');
		expect(perSample.clampedChannelCount).toBeGreaterThan(0);
	});

	it('withholds infeasible nonnegative basis targets and preserves Rec.709 Y in display projection', () => {
		const narrowband = projection(520);
		const basis = projectNonNegativeBasis({
			dual: [narrowband[0], narrowband[1], narrowband[2]],
		});
		expect(basis.status).toBe('infeasible');
		expect(basis.withheld).toBe(true);
		expect(basis.projectedRgb).toBeNull();
		const display = projectDisplayNonNegative(
			{ dual: [narrowband[0], narrowband[1], narrowband[2]] },
			'rec709-display',
		);
		expect(display.status).toBe('feasible');
		if (display.status === 'feasible') {
			expect(display.clamped).toBe(true);
			expect(display.basisConeFeasible).toBe(false);
			expect(display.projectedRgb.every((value) => value >= 0)).toBe(true);
			expect(Math.abs(display.yPreservedResidual)).toBeLessThanOrEqual(1e-12);
		}
		const negativeY = projectDisplayNonNegative({ dual: [1, -2, 1] }, 'rec709-display');
		expect(negativeY.status).toBe('infeasible');
		expect(negativeY.withheld).toBe(true);
	});

	it('supports single-stratum sampling with valid conditional PDF and exact bundle weights', () => {
		const proposal = {
			kind: 'uniform-floor-mixture' as const,
			mixFloor: 0.25,
			knots: Array.from({ length: 41 }, (_, index) => ({
				wavelengthNm: 380 + index * 10,
				weight: 0.1 + Math.exp(-0.5 * ((380 + index * 10 - 540) / 20) ** 2),
			})),
		};
		const strata = [
			{ id: 'blue', minNm: 380, maxNm: 500, sampleCount: 10 },
			{ id: 'green', minNm: 500, maxNm: 620, sampleCount: 20 },
			{ id: 'red', minNm: 620, maxNm: 780, sampleCount: 15 },
		];
		const plan = createSpectralWavelengthPlan(proposal, strata);
		const subStratum = plan.strata[1]!;
		expect(
			wavelengthStratumSelectionProbability(plan.proposal, subStratum),
		).toBeGreaterThan(0);
		expect(
			wavelengthStratumConditionalPdf(plan.proposal, subStratum, 560),
		).toBeGreaterThan(0);
		const quadrature = compositeGaussLegendre(
			(wavelengthNm) => wavelengthPdf(plan.proposal, wavelengthNm),
			{ maxPanelNm: 2 },
		);
		expect(quadrature).toBeCloseTo(1, 9);
		const rng = createSpectralRng(77);
		const uniforms = Array.from({ length: 45 }, () => rng());
		const peakedBundle = drawStratifiedWavelengthBundle(plan.proposal, plan.strata, uniforms);
		expect(peakedBundle.draws.length).toBe(45);
		const uniformProposal = {
			kind: 'uniform-floor-mixture' as const,
			mixFloor: 1,
			knots: proposal.knots.map((knot) => ({ ...knot, weight: 1 })),
		};
		const uniformBundle = drawStratifiedWavelengthBundle(
			uniformProposal,
			plan.strata,
			uniforms,
		);
		const uniformEstimate = evaluateStratifiedBundleEstimate(uniformBundle, () => 1);
		expect(uniformEstimate).toBeCloseTo(400, 9);
		expect(errorCode(() => wavelengthPdf({ ...proposal, mixFloor: 0 }, 500))).toBe(
			'invalid-mix-floor',
		);
		expect(
			errorCode(() =>
				createSpectralWavelengthPlan(proposal, [
					{ id: 'a', minNm: 380, maxNm: 500, sampleCount: 4 },
					{ id: 'b', minNm: 520, maxNm: 780, sampleCount: 4 },
				]),
			),
		).toBe('strata-gap');
	});

	it('matches independent flat-white reference and monotonic dispersion ordering', () => {
		const reference = independentSpectralReference(() => 1, { maxPanelNm: 2 });
		const integrated = integrateSpectralFunction(() => 1, { stepNm: 0.05 });
		expect(reference.rgb[0]).toBeCloseTo(1, 6);
		expect(reference.rgb[1]).toBeCloseTo(1, 6);
		expect(reference.rgb[2]).toBeCloseTo(1, 6);
		expect(reference.yObserver).toBeCloseTo(1, 7);
		expect(reference.yRec709).toBeCloseTo(1, 7);
		expect(integrated.dual[0]).toBeCloseTo(reference.rgb[0], 6);
		expect(integrated.power).toBeCloseTo(400, 6);
		const sweep = sweepPrismDispersion([400, 450, 500, 550, 600, 650, 700]);
		expect(sweep.allTransmitted).toBe(true);
		expect(sweep.monotonicNoInversion).toBe(true);
		expect(sweep.redToVioletDeviationSpreadRad).toBeGreaterThan(0);
		expect(sweep.traces[0]!.refractiveIndex).toBeGreaterThan(
			sweep.traces[sweep.traces.length - 1]!.refractiveIndex,
		);
		expect(cauchyRefractiveIndex(400)).toBeGreaterThan(cauchyRefractiveIndex(700));
	});

	it('quantifies coupled covariance and TIR divergence with fail-closed guards', () => {
		const audit = auditCoupledBundleTransport({
			lanes: [
				{ id: 'a', wavelengthNm: 440, marginalWeight: 0.5 },
				{ id: 'b', wavelengthNm: 650, marginalWeight: 0.5 },
			],
			incidenceRad: (41.15 * Math.PI) / 180,
			propagationDistanceM: 1,
			dispersion: { A: 1.5046, B: 4200 },
			splitAngleToleranceRad: 1e-4,
			prefixVisibilityProbability: 0.6,
			replicateCount: 512,
			seed: 7,
			laneNoiseFraction: 0.1,
		});
		expect(audit.divergence.tirBranchDivergence).toBe(true);
		expect(audit.divergence.branchCount).toBe(2);
		expect(audit.covariance.coupledBundleVariance).toBeGreaterThan(
			audit.covariance.naiveDiagonalVariance,
		);
		expect(audit.covariance.maxOffDiagonalCorrelation).toBeGreaterThan(0.5);
		expect(
			errorCode(() =>
				auditCoupledBundleTransport({
					lanes: [
						{ id: 'a', wavelengthNm: 440, marginalWeight: 0.5 },
						{ id: 'b', wavelengthNm: 650, marginalWeight: 0.6 },
					],
					incidenceRad: 0.7,
					propagationDistanceM: 1,
					dispersion: { A: 1.5046, B: 4200 },
					splitAngleToleranceRad: 1e-4,
					prefixVisibilityProbability: 0.6,
					replicateCount: 8,
					seed: 7,
					laneNoiseFraction: 0.1,
				}),
			),
		).toBe('marginal-weight-normalization');
	});

	it('joins common-node dispersive eye suffix with one projection and one-sample replay', () => {
		const quadrature = createUniformEyeQuadrature(32, 'unit-eye');
		const incoming = (wavelengthNm: number) =>
			0.2 + Math.exp(-0.5 * ((wavelengthNm - 480) / 30) ** 2);
		const suffix = (wavelengthNm: number) =>
			Math.exp(-0.5 * ((wavelengthNm - 550) / 18) ** 2);
		const witness = buildCommonNodeWitness(quadrature, incoming, suffix);
		const joined = joinDispersiveEyeSuffix({
			quadrature,
			incoming: witness.incoming,
			suffix: witness.suffix,
		});
		const boundary = evaluateRgbBoundaryHandoff({
			quadrature,
			incoming: witness.incoming,
			suffix: witness.suffix,
		});
		expect(joined.dualProjectionCount).toBe(1);
		expect(joined.projectedBeforeSuffix).toBe(false);
		expect(boundary.dualProjectionCount).toBe(2);
		expect(boundary.projectedBeforeSuffix).toBe(true);
		expect(joined.rgb).not.toEqual(boundary.rgb);
		const replay = replayDispersiveEyeSuffix({
			quadrature,
			incoming: witness.incoming,
			suffix: witness.suffix,
			uniform: 0.25,
		});
		expect(replay.dualProjectionCount).toBe(1);
		expect(replay.estimatorWeight).toBeCloseTo(400, 9);
		expect(
			errorCode(() =>
				joinDispersiveEyeSuffix({
					quadrature,
					incoming: { ...witness.incoming, domain: { minNm: 400, maxNm: 780 } },
					suffix: witness.suffix,
				}),
			),
		).toBe('spectral-domain-mismatch');
		expect(
			errorCode(() =>
				replayDispersiveEyeSuffix({
					quadrature,
					incoming: witness.incoming,
					suffix: witness.suffix,
					uniform: 1,
				}),
			),
		).toBe('invalid-uniform');
	});

	it('retains positive-bin and per-wavelength-clamp negative controls and prism quantization', () => {
		const samples = [{ wavelengthNm: 520, measure: 1 }];
		const exact = projectSpectralSamples(samples, 'unclamped').dual;
		const bin3 = projectFixedPositiveBins(samples, 3);
		const bin64 = projectFixedPositiveBins(samples, 64);
		expect(bin3.rgb.every((value) => value >= 0)).toBe(true);
		expect(bin64.rgb.every((value) => value >= 0)).toBe(true);
		expect(bin3.rgb[0]).toBeGreaterThanOrEqual(exact[0]);
		const clamp = projectPerWavelengthClamp(samples);
		expect(clamp.rgb.every((value) => value >= 0)).toBe(true);
		expect(clamp.lostNegativeLobeMagnitude).toBeGreaterThan(0);
		expect(errorCode(() => projectFixedPositiveBins(samples, 0))).toBe('invalid-bin-count');
		const quantized = quantizePrismOrder([400, 430, 460, 490, 520, 550, 580, 610, 640, 670, 700], 4);
		expect(quantized.collapsedPairs).toBeGreaterThan(0);
		expect(quantized.strictOrderInversions).toBe(0);
	});

	it('keeps bounded spectral multi-bounce contractive and rejects non-contractive feedback', () => {
		const wavelengths = [400, 460, 520, 580, 640, 700].map((wavelengthNm) => ({
			wavelengthNm,
			weightNm: 400 / 6,
		}));
		const nodes = [0, 1].map((node) => ({
			id: `n${node}`,
			reflectance: wavelengths.map(() => (node === 0 ? 0.4 : 0.3)),
			emission: wavelengths.map(() => (node === 0 ? 1 : 0)),
		}));
		const result = runBoundedSpectralMultibounce({
			wavelengths,
			nodes,
			formFactors: [
				[0.1, 0.4],
				[0.3, 0.1],
			],
			maxBounces: 64,
			tolerance: 1e-9,
		});
		expect(result.bounded).toBe(true);
		expect(result.productionD1Modified).toBe(false);
		expect(result.spectralRadiusMax).toBeLessThan(1);
		expect(result.residualMax).toBeLessThanOrEqual(1e-9);
		expect(
			errorCode(() =>
				runBoundedSpectralMultibounce({
					wavelengths,
					nodes: nodes.map((node) => ({ ...node, reflectance: wavelengths.map(() => 1) })),
					formFactors: [
						[0.5, 0.5],
						[0.5, 0.5],
					],
					maxBounces: 8,
					tolerance: 1e-9,
				}),
			),
		).toBe('non-contractive-feedback');
	});

	it('rejects negative RGB-collapsed reflectance before spectral-radius estimation', () => {
		const wavelengths = [405, 455, 505, 555, 605, 655, 705, 755].map((wavelengthNm) => ({
			wavelengthNm,
			weightNm: 50,
		}));
		const nodes = [0, 1].map((node) => ({
			id: `n${node}`,
			reflectance: wavelengths.map((_, index) => (index === 0 && node === 0 ? 1 : 0)),
			emission: wavelengths.map(() => 0),
		}));
		expect(
			errorCode(() =>
				runBoundedSpectralMultibounce({
					wavelengths,
					nodes,
					formFactors: [
						[0.1, 0.1],
						[0.1, 0.1],
					],
					maxBounces: 8,
					tolerance: 1e-9,
				}),
			),
		).toBe('negative-collapsed-reflectance');
	});

	it('binds C2 wet film coverage diffusely with exact dry/coverage endpoints', () => {
		const shading: SurfaceShading = {
			rho: [0.55, 0.42, 0.3],
			f0: [0.04, 0.04, 0.04],
			roughness: 0.35,
			metalness: 0,
			clearcoat: 0.5,
			clearcoatRoughness: 0.15,
			anisotropy: 0.2,
			emission: [0, 0, 0],
			labels: ['unit-wet'],
		};
		const wi: [number, number, number] = [0.6, 0, 0.8];
		const wo: [number, number, number] = [0, 0.6, 0.8];
		const dryBridge = evaluateWetFilmDiffuseBridge({
			shading,
			wet: createWetFilmCoverage({ coverage: 0, porous: true }),
			wi,
			wo,
		});
		expect(dryBridge.relativeGapDryWet).toBe(0);
		expect(dryBridge.coverageBlendResidual).toBe(0);
		const wetBridge = evaluateWetFilmDiffuseBridge({
			shading,
			wet: createWetFilmCoverage({ coverage: 1, porous: true }),
			wi,
			wo,
		});
		expect(wetBridge.exactC2).toBe(true);
		expect(wetBridge.relativeGapDryWet).toBeGreaterThan(0.01);
		expect(wetBridge.coverageBlendResidual).toBe(0);
		expect(
			errorCode(() =>
				evaluateWetFilmDiffuseBridge({
					shading: { ...shading, metalness: 1 },
					wet: createWetFilmCoverage({ coverage: 1, porous: true }),
					wi,
					wo,
				}),
			),
		).toBe('unsupported-wet-metalness');
	});
});
