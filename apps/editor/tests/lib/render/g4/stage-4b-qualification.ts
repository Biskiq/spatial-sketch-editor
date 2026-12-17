/**
 * G4 Stage 4b · reproducible measured spectral qualification.
 *
 * Deterministic bounded comparisons for E1–E8, E10, E14, E15 plus the
 * self-contained wet-film coverage response contract. Returns a compact report
 * printed by `apps/editor/tests/e2e/g4-stage-4b/run.ts`. No production Stage 3
 * transport, Stage 2c worker state or D1 diffuse exchange is modified.
 */
import {
	LAMBDA_MAX_NM,
	LAMBDA_MIN_NM,
	basis,
	projection,
	upsample,
} from '$lib/render/transport/spectrum';
import { G4ContractError, G4_IDENTITY_VERSION, G4_RECIPE_VERSION } from '$lib/render/g4/contract';
import {
	createResponseDescriptor,
	type AngularBasis,
	type DiffuseResponseFamily,
	type ResponseDescriptor,
	type ResponseSpanQuery,
} from '$lib/render/g4/response';
import {
	accumulateSeparableMoments,
	evaluateExactResponse,
	type Dir,
	type ResponseIncidentEvent,
	type Rgb,
	type SeparableResponseMoments,
} from '$lib/render/g4/response-eval';
import {
	OBSERVER_Y_WEIGHTS,
	REC709_Y_WEIGHTS,
	accumulateSpectralMoments,
	integrateSpectralFunction,
	projectSpectralSamples,
	sampleSpectrumFunction,
	spectralAccountingFromMoments,
	spectralAccountingFromSamples,
	type SpectralMoments,
	type SpectralRgb,
	type SpectralSample,
} from '$lib/render/g4/spectral-moments';
import {
	compareJointAndSeparateFieldProjection,
	evaluateBasisSpectrum,
	projectDisplayNonNegative,
	projectNonNegativeBasis,
} from '$lib/render/g4/spectral-projection';
import {
	createSpectralWavelengthPlan,
	drawSpectralUniforms,
	drawStratifiedWavelengthBundle,
	evaluateStratifiedBundleEstimate,
	createSpectralRng,
	validateSpectralWavelengthPlan,
	wavelengthPdf,
	wavelengthPlanSummary,
	wavelengthStratumConditionalPdf,
	type SpectralImportanceProposal,
	type SpectralStratum,
} from '$lib/render/g4/spectral-sampling';
import { auditCoupledBundleTransport } from '$lib/render/g4/spectral-bundles';
import {
	evaluateLambertSpectralFirst,
	evaluateSpectralFirstU,
} from '$lib/render/g4/spectral-response';
import {
	compositeGaussLegendre,
	daylightLikeSpectrum,
	independentSpectralReference,
	sweepPrismDispersion,
	cauchyRefractiveIndex,
	tracePrism,
} from '$lib/render/g4/spectral-references';
import { runBoundedSpectralMultibounce } from '$lib/render/g4/spectral-multibounce';
import {
	buildCommonNodeWitness,
	compareEyeSuffixResults,
	createUniformEyeQuadrature,
	evaluateRgbBoundaryHandoff,
	joinDispersiveEyeSuffix,
	measureEyeSuffixPrismOrder,
	replayDispersiveEyeSuffix,
} from '$lib/render/g4/spectral-eye-suffix';
import {
	projectFixedPositiveBins,
	projectPerWavelengthClamp,
	quantizePrismOrder,
} from '$lib/render/g4/spectral-positive-bins';
import {
	WET_FILM_MATERIAL_ADMISSION_HANDOFF,
	createWetFilmCoverage,
	createWetFilmResponseBinding,
	evaluateWetFilmDiffuseBridge,
} from '$lib/render/g4/spectral-wet';
import type { SurfaceShading } from '$lib/render/optics/types';

const PI = Math.PI;
const FRAME = {
	frameGeneration: 'stage-4b-frame',
	normalModel: 'matched-shading-geometric' as const,
	parity: 1 as const,
};
const RGB_MODEL = { kind: 'rgb' as const, space: 'linear-rec709' as const, modelVersion: 1 as const };
const SPECTRAL_MODEL = {
	kind: 'coupled-spectral' as const,
	observer: 'cie-1931-2deg' as const,
	basisVersion: 1 as const,
	minNm: 380 as const,
	maxNm: 780 as const,
	quadrature: 'shared-nodes' as const,
	modelVersion: 1 as const,
};
const NO_COMPRESSION = { allowed: false, maxRelativeError: 0 } as const;

const LAMBERT_SHADING: SurfaceShading = {
	rho: [0.88, 0.22, 0.12],
	f0: [0, 0, 0],
	roughness: 0.8,
	metalness: 0,
	emission: [0, 0, 0],
	labels: ['stage-4b', 'lambert'],
};
const COUPLED_SHADING: SurfaceShading = {
	rho: [0.55, 0.42, 0.3],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.35,
	metalness: 0,
	clearcoat: 0.65,
	clearcoatRoughness: 0.15,
	anisotropy: 0.3,
	emission: [0, 0, 0],
	labels: ['stage-4b', 'coupled'],
};
const CHARLIE_SHADING: SurfaceShading = {
	rho: [0.35, 0.3, 0.25],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.45,
	metalness: 0,
	clearcoat: 0.4,
	clearcoatRoughness: 0.2,
	anisotropy: 0.2,
	sheen: [0.8, 0.55, 0.35],
	sheenRoughness: 0.35,
	emission: [0, 0, 0],
	labels: ['stage-4b', 'charlie'],
};

function makeDir(mu: number, phi: number): Dir {
	const sinTheta = Math.sqrt(Math.max(0, 1 - mu * mu));
	return [sinTheta * Math.cos(phi), sinTheta * Math.sin(phi), mu];
}

function termsFor(family: DiffuseResponseFamily, cls: 'Q' | 'U') {
	if (family === 'lambert-uncoupled') {
		return [
			{
				id: 'lambert',
				family,
				class: cls,
				weighting: 'nonnegative-additive' as const,
				separable: true,
				propagation: cls === 'Q' ? ('q-exchange' as const) : ('explicit-caustic' as const),
				incidentEligible: true,
			},
		];
	}
	if (family === 'coupled-dielectric-diffuse') {
		return [
			{
				id: 'coupled',
				family,
				class: cls,
				weighting: 'nonnegative-additive' as const,
				separable: true,
				propagation: 'explicit-caustic' as const,
				incidentEligible: true,
			},
		];
	}
	return [
		{
			id: 'sheen',
			family,
			class: cls,
			weighting: 'nonnegative-additive' as const,
			separable: false,
			propagation: 'explicit-caustic' as const,
			incidentEligible: true,
		},
		{
			id: 'base',
			family,
			class: cls,
			weighting: 'nonnegative-additive' as const,
			separable: false,
			propagation: 'explicit-caustic' as const,
			incidentEligible: true,
		},
	];
}

function makeDescriptor(args: {
	readonly id: string;
	readonly family: DiffuseResponseFamily;
	readonly cls: 'Q' | 'U';
	readonly spectral: typeof RGB_MODEL | typeof SPECTRAL_MODEL;
	readonly shading: SurfaceShading;
	readonly query: ResponseSpanQuery;
	readonly requiredMoments: ResponseDescriptor['requiredMoments'];
	readonly angularBasis: AngularBasis;
}): ResponseDescriptor {
	return createResponseDescriptor({
		recipeVersion: G4_RECIPE_VERSION,
		identityVersion: G4_IDENTITY_VERSION,
		materialGeneration: `stage-4b-${args.id}`,
		side: 'front',
		frame: FRAME,
		spectral: args.spectral,
		shading: args.shading,
		query: args.query,
		family: args.family,
		class: args.cls,
		terms: termsFor(args.family, args.cls),
		incidentEligible: true,
		requiredMoments: args.requiredMoments,
		angularBasis: args.angularBasis,
		compression: NO_COMPRESSION,
		replayManifestKey: `stage-4b-replay-${args.id}`,
	});
}

const LAMBERT_SPECTRAL = makeDescriptor({
	id: 'lambert-spectral',
	family: 'lambert-uncoupled',
	cls: 'Q',
	spectral: SPECTRAL_MODEL,
	shading: LAMBERT_SHADING,
	query: 'spectral-lambert',
	requiredMoments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'],
	angularBasis: {
		kind: 'directional-events',
		frameGeneration: FRAME.frameGeneration,
		eventKey: 'stage-4b-lambert-events',
	},
});
const LAMBERT_RGB = makeDescriptor({
	id: 'lambert-rgb',
	family: 'lambert-uncoupled',
	cls: 'Q',
	spectral: RGB_MODEL,
	shading: LAMBERT_SHADING,
	query: 'incident-rgb',
	requiredMoments: ['incident-rgb', 'incident-power'],
	angularBasis: { kind: 'scalar-lambert' },
});
const COUPLED_SPECTRAL = makeDescriptor({
	id: 'coupled-spectral',
	family: 'coupled-dielectric-diffuse',
	cls: 'U',
	spectral: SPECTRAL_MODEL,
	shading: COUPLED_SHADING,
	query: 'coupled-dielectric-diffuse',
	requiredMoments: [
		'coupled-dielectric-incident-factor',
		'spectral-material-response',
		'incident-power',
	],
	angularBasis: {
		kind: 'directional-events',
		frameGeneration: FRAME.frameGeneration,
		eventKey: 'stage-4b-coupled-events',
	},
});
const COUPLED_RGB = makeDescriptor({
	id: 'coupled-rgb',
	family: 'coupled-dielectric-diffuse',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: COUPLED_SHADING,
	query: 'coupled-dielectric-diffuse',
	requiredMoments: [
		'coupled-dielectric-incident-factor',
		'spectral-material-response',
		'incident-power',
	],
	angularBasis: {
		kind: 'directional-events',
		frameGeneration: FRAME.frameGeneration,
		eventKey: 'stage-4b-coupled-rgb-events',
	},
});
const CHARLIE_SPECTRAL = makeDescriptor({
	id: 'charlie-spectral',
	family: 'charlie-sheen-layered',
	cls: 'U',
	spectral: SPECTRAL_MODEL,
	shading: CHARLIE_SHADING,
	query: 'charlie-sheen-layered',
	requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power'],
	angularBasis: {
		kind: 'directional-events',
		frameGeneration: FRAME.frameGeneration,
		eventKey: 'stage-4b-charlie-events',
	},
});
const CHARLIE_RGB = makeDescriptor({
	id: 'charlie-rgb',
	family: 'charlie-sheen-layered',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: CHARLIE_SHADING,
	query: 'charlie-sheen-layered',
	requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power'],
	angularBasis: {
		kind: 'directional-events',
		frameGeneration: FRAME.frameGeneration,
		eventKey: 'stage-4b-charlie-rgb-events',
	},
});

function maxAbsDiff(a: readonly number[], b: readonly number[]): number {
	return Math.max(...a.map((value, index) => Math.abs(value - b[index]!)));
}

function maxAbs(value: readonly number[]): number {
	return Math.max(...value.map((entry) => Math.abs(entry)));
}

function relativeError(actual: readonly number[], reference: readonly number[]): number {
	return maxAbsDiff(actual, reference) / Math.max(maxAbs(reference), 1e-12);
}

function relativeGap(a: number, b: number): number {
	return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-12);
}

function solveLinear(matrix: readonly (readonly number[])[], rhs: readonly number[]): number[] {
	const n = rhs.length;
	const rows = matrix.map((row, index) => [...row, rhs[index]!]);
	for (let column = 0; column < n; column++) {
		let pivot = column;
		for (let row = column + 1; row < n; row++) {
			if (Math.abs(rows[row]![column]!) > Math.abs(rows[pivot]![column]!)) pivot = row;
		}
		const swap = rows[column]!;
		rows[column] = rows[pivot]!;
		rows[pivot] = swap;
		const diagonal = rows[column]![column]!;
		if (Math.abs(diagonal) <= 1e-14) throw new Error('Singular linear system.');
		rows[column] = rows[column]!.map((value) => value / diagonal);
		for (let row = 0; row < n; row++) {
			if (row === column) continue;
			const factor = rows[row]![column]!;
			rows[row] = rows[row]!.map((value, index) => value - factor * rows[column]![index]!);
		}
	}
	return rows.map((row) => row[n]!);
}

function lineSample(wavelengthNm: number, measure = 1): SpectralSample {
	return { wavelengthNm, measure };
}

function lineProjection(wavelengthNm: number): SpectralRgb {
	const w = projection(wavelengthNm);
	return [w[0], w[1], w[2]];
}

function spectralLambertMoments(moments: SpectralMoments): Extract<
	SeparableResponseMoments,
	{ readonly family: 'lambert-uncoupled'; readonly spectralKind: 'spectral' }
> {
	return {
		kind: 'separable-moments',
		descriptorKey: 'stage-4b-derived-lambert-spectral',
		query: 'spectral-lambert',
		family: 'lambert-uncoupled',
		spectralKind: 'spectral',
		incidentPower: moments.power,
		spectralBasisDual: moments.basisDual,
		spectralBasis: moments.basis,
	};
}

function hueAngle(rgb: readonly number[]): number {
	return Math.atan2(
		Math.sqrt(3) * (rgb[1]! - rgb[2]!),
		2 * rgb[0]! - rgb[1]! - rgb[2]!,
	);
}

function circularOrderInversions(
	reference: readonly (readonly number[])[],
	converted: readonly (readonly number[])[],
): { readonly inversions: number; readonly pairs: number } {
	const referenceHues = reference.map((value) => hueAngle(value));
	const convertedHues = converted.map((value) => hueAngle(value));
	let inversions = 0;
	let pairs = 0;
	for (let i = 0; i < reference.length; i++) {
		if (Math.hypot(...reference[i]!) <= 1e-9) continue;
		if (Math.hypot(...converted[i]!) <= 1e-9) continue;
		for (let j = i + 1; j < reference.length; j++) {
			if (Math.hypot(...reference[j]!) <= 1e-9) continue;
			if (Math.hypot(...converted[j]!) <= 1e-9) continue;
			const referenceSign = Math.sign(Math.sin(referenceHues[i]! - referenceHues[j]!));
			const convertedSign = Math.sign(Math.sin(convertedHues[i]! - convertedHues[j]!));
			if (referenceSign === 0 || convertedSign === 0) continue;
			pairs++;
			if (referenceSign !== convertedSign) inversions++;
		}
	}
	return { inversions, pairs };
}

type GuardEntry = {
	readonly name: string;
	readonly kind: 'throw' | 'flag';
	readonly code: string;
	readonly expected: string;
	readonly rejected: boolean;
};

function throwGuard(name: string, expected: string, action: () => unknown): GuardEntry {
	try {
		action();
		return { name, kind: 'throw', code: 'no-error', expected, rejected: false };
	} catch (error) {
		const code =
			error instanceof G4ContractError
				? String(error.issues[0]?.code ?? 'unknown-contract-issue')
				: error instanceof Error
					? error.message
					: String(error);
		return { name, kind: 'throw', code, expected, rejected: code === expected };
	}
}

function flagGuard(
	name: string,
	expected: string,
	predicate: () => boolean,
): GuardEntry {
	const promoted = predicate();
	return {
		name,
		kind: 'flag',
		code: promoted ? expected : 'not-flagged',
		expected,
		rejected: promoted,
	};
}

export function runStage4bQualification() {
	// ------------------------------------------------------------------ E1
	const e1Lines = [420, 450, 480, 520, 540, 600, 650].map((wavelengthNm, index) =>
		lineSample(wavelengthNm, 0.4 + 0.25 * index),
	);
	const e1Moments = accumulateSpectralMoments(e1Lines);
	const e1Unclamped = projectSpectralSamples(e1Lines, 'unclamped');
	const e1PerScore = projectSpectralSamples(e1Lines, 'per-score-clamped');
	const e1PerSample = projectSpectralSamples(e1Lines, 'per-sample-clamped');
	const e1PerPass = projectSpectralSamples(e1Lines, 'per-pass-clamped');
	const e1SingleLine = lineProjection(520);
	const e1SingleMoments = accumulateSpectralMoments([lineSample(520)]);
	const e1SingleUnclamped = projectSpectralSamples([lineSample(520)], 'unclamped');
	const e1SinglePerSample = projectSpectralSamples([lineSample(520)], 'per-sample-clamped');
	const e1SinglePerPass = projectSpectralSamples([lineSample(520)], 'per-pass-clamped');
	const e1NegativeLobeLines = [420, 450, 480, 520, 540, 600, 650].filter((wavelengthNm) =>
		lineProjection(wavelengthNm).some((value) => value < 0),
	).length;
	const e1SubsetA = accumulateSpectralMoments(e1Lines.slice(0, 3));
	const e1SubsetB = accumulateSpectralMoments(e1Lines.slice(3));
	const e1LinearityResidual = maxAbsDiff(
		e1Moments.dual,
		[
			e1SubsetA.dual[0] + e1SubsetB.dual[0],
			e1SubsetA.dual[1] + e1SubsetB.dual[1],
			e1SubsetA.dual[2] + e1SubsetB.dual[2],
		],
	);
	const e1 = {
		sampleCount: e1Lines.length,
		negativeLobeLineCount: e1NegativeLobeLines,
		signedDual: e1Moments.dual,
		power: e1Moments.power,
		clamping: e1Moments.clamping,
		unclampedDual: e1Unclamped.dual,
		perScoreClampedDual: e1PerScore.dual,
		perSampleClampedDual: e1PerSample.dual,
		perPassClampedDual: e1PerPass.dual,
		perScoreBiasMaxAbs: maxAbsDiff(e1Unclamped.dual, e1PerScore.dual),
		perSampleBiasMaxAbs: maxAbsDiff(e1Unclamped.dual, e1PerSample.dual),
		perPassBiasMaxAbs: maxAbsDiff(e1Unclamped.dual, e1PerPass.dual),
		perScoreRelativeL1Bias:
			maxAbsDiff(e1Unclamped.dual, e1PerScore.dual) /
			Math.max(maxAbs(e1Unclamped.dual), 1e-12),
		perPassRelativeL1Bias:
			maxAbsDiff(e1Unclamped.dual, e1PerPass.dual) /
			Math.max(maxAbs(e1Unclamped.dual), 1e-12),
		singleLineWavelengthNm: 520,
		singleLineExactProjection: e1SingleLine,
		singleLineMomentResidual: maxAbsDiff(e1SingleLine, e1SingleMoments.dual),
		singleLinePerSampleBias: maxAbsDiff(e1SingleUnclamped.dual, e1SinglePerSample.dual),
		singleLinePerPassBias: maxAbsDiff(e1SingleUnclamped.dual, e1SinglePerPass.dual),
		linearityResidual: e1LinearityResidual,
		note: 'Signed dual moments accumulate without clamping; clamped controls are negative controls only.',
	};

	// ------------------------------------------------------------------ E2
	const flatWhite = integrateSpectralFunction(() => 1, { stepNm: 0.05 });
	const feasibleFlat = projectNonNegativeBasis({
		dual: flatWhite.dual,
		radiometricPower: flatWhite.power,
	});
	const inGamutSpectrum = sampleSpectrumFunction(
		(wavelengthNm) => upsample([0.2, 0.5, 0.8], wavelengthNm),
		{ stepNm: 0.25 },
	);
	const inGamutMoments = accumulateSpectralMoments(inGamutSpectrum);
	const feasibleInGamut = projectNonNegativeBasis({
		dual: inGamutMoments.dual,
		radiometricPower: inGamutMoments.power,
	});
	const narrowbandTarget = lineProjection(520);
	const infeasibleNarrowband = projectNonNegativeBasis({ dual: narrowbandTarget, radiometricPower: 1 });
	const displayNarrowband = projectDisplayNonNegative(
		{ dual: narrowbandTarget },
		'rec709-display',
	);
	const negativeYTarget: SpectralRgb = [0.1, -0.5, 0.1];
	const infeasibleNegativeY = projectDisplayNonNegative(
		{ dual: negativeYTarget },
		'rec709-display',
	);
	const zeroYTarget: SpectralRgb = [0.7152, -0.2126, 0];
	const infeasibleZeroY = projectDisplayNonNegative(
		{ dual: zeroYTarget },
		'rec709-display',
	);
	const blackFeasible = projectDisplayNonNegative({ dual: [0, 0, 0] }, 'rec709-display');
	const zeroYCheck =
		REC709_Y_WEIGHTS[0] * zeroYTarget[0] +
		REC709_Y_WEIGHTS[1] * zeroYTarget[1] +
		REC709_Y_WEIGHTS[2] * zeroYTarget[2];
	const e2 = {
		feasibleFlatWhite: {
			status: feasibleFlat.status,
			coefficients: feasibleFlat.basisCoefficients,
			photometric: feasibleFlat.photometric,
			residuals: feasibleFlat.residuals,
			signedDual: feasibleFlat.signedDual,
		},
		feasibleInGamut: {
			status: feasibleInGamut.status,
			coefficients: feasibleInGamut.basisCoefficients,
			photometric: feasibleInGamut.photometric,
			residuals: feasibleInGamut.residuals,
			albedo: [0.2, 0.5, 0.8],
		},
		infeasibleNarrowband: {
			status: infeasibleNarrowband.status,
			reason: infeasibleNarrowband.reason,
			withheld: infeasibleNarrowband.withheld,
			projectedRgb: infeasibleNarrowband.projectedRgb,
			basisCoefficients: infeasibleNarrowband.basisCoefficients,
			negativeBasisIndices:
				infeasibleNarrowband.status === 'infeasible'
					? infeasibleNarrowband.diagnostics.negativeBasisIndices
					: [],
			negativeLobeMagnitude:
				infeasibleNarrowband.status === 'infeasible'
					? infeasibleNarrowband.diagnostics.negativeLobeMagnitude
					: 0,
			photometric: infeasibleNarrowband.photometric,
			residuals: infeasibleNarrowband.residuals,
		},
		displayProjectionNarrowband: {
			status: displayNarrowband.status,
			clamped: displayNarrowband.status === 'feasible' ? displayNarrowband.clamped : null,
			basisConeFeasible:
				displayNarrowband.status === 'feasible' ? displayNarrowband.basisConeFeasible : null,
			projectedRgb: displayNarrowband.projectedRgb,
			yPre: displayNarrowband.yPre,
			yPost: displayNarrowband.yPost,
			yObserverPre: displayNarrowband.yObserverPre,
			yObserverPost: displayNarrowband.yObserverPost,
			yRec709Pre: displayNarrowband.yRec709Pre,
			yRec709Post: displayNarrowband.yRec709Post,
			yPreservedResidual: displayNarrowband.yPreservedResidual,
			maxChannelChange: displayNarrowband.maxChannelChange,
		},
		infeasibleNegativeY: {
			status: infeasibleNegativeY.status,
			reason: infeasibleNegativeY.status === 'infeasible' ? infeasibleNegativeY.reason : null,
			withheld: infeasibleNegativeY.withheld,
			projectedRgb: infeasibleNegativeY.projectedRgb,
			yPre: infeasibleNegativeY.yPre,
		},
		infeasibleZeroY: {
			status: infeasibleZeroY.status,
			reason: infeasibleZeroY.status === 'infeasible' ? infeasibleZeroY.reason : null,
			withheld: infeasibleZeroY.withheld,
			projectedRgb: infeasibleZeroY.projectedRgb,
			zeroYResidual: zeroYCheck,
		},
		blackFeasible: {
			status: blackFeasible.status,
			projectedRgb: blackFeasible.status === 'feasible' ? blackFeasible.projectedRgb : null,
		},
		note: 'Nonnegative basis projection withholds out-of-cone targets; the labeled display projection preserves the Rec.709 luminance row and reports both Y metrics.',
	};

	// ------------------------------------------------------------------ E3
	const flatAccounting = spectralAccountingFromSamples(
		sampleSpectrumFunction(() => 1, { stepNm: 0.05 }),
	);
	const flatIndependent = independentSpectralReference(() => 1, { maxPanelNm: 2 });
	const sample450 = spectralAccountingFromSamples([lineSample(450)]);
	const sample540 = spectralAccountingFromSamples([lineSample(540)]);
	const sample650 = spectralAccountingFromSamples([lineSample(650)]);
	const equalPowerA = sample540;
	const equalPowerB = sample650;
	const equalObserverScale = equalPowerA.yObserver / equalPowerB.yObserver;
	const equalObserverB = spectralAccountingFromSamples([lineSample(650, equalObserverScale)]);
	const equalDisplayScale = equalPowerA.yRec709 / equalPowerB.yRec709;
	const equalDisplayB = spectralAccountingFromSamples([lineSample(650, equalDisplayScale)]);
	const e3 = {
		flatWhite: {
			radiometricPower: flatAccounting.radiometricPower,
			yObserver: flatAccounting.yObserver,
			yRec709: flatAccounting.yRec709,
			signedDual: flatAccounting.signedDual,
			independentReference: flatIndependent,
			observerResidual: flatAccounting.yObserver - flatIndependent.yObserver,
			displayResidual: flatAccounting.yRec709 - flatIndependent.yRec709,
		},
		monochromatic: {
			line450: {
				radiometricPower: sample450.radiometricPower,
				yObserver: sample450.yObserver,
				yRec709: sample450.yRec709,
				signedDual: sample450.signedDual,
			},
			line540: {
				radiometricPower: sample540.radiometricPower,
				yObserver: sample540.yObserver,
				yRec709: sample540.yRec709,
				signedDual: sample540.signedDual,
			},
			line650: {
				radiometricPower: sample650.radiometricPower,
				yObserver: sample650.yObserver,
				yRec709: sample650.yRec709,
				signedDual: sample650.signedDual,
			},
		},
		equalPower: {
			powerA: equalPowerA.radiometricPower,
			powerB: equalPowerB.radiometricPower,
			powerGap: relativeGap(equalPowerA.radiometricPower, equalPowerB.radiometricPower),
			observerYGap: relativeGap(equalPowerA.yObserver, equalPowerB.yObserver),
			displayYGap: relativeGap(equalPowerA.yRec709, equalPowerB.yRec709),
			yObserverA: equalPowerA.yObserver,
			yObserverB: equalPowerB.yObserver,
			yRec709A: equalPowerA.yRec709,
			yRec709B: equalPowerB.yRec709,
		},
		equalObserverY: {
			scale: equalObserverScale,
			powerA: equalPowerA.radiometricPower,
			powerB: equalObserverB.radiometricPower,
			powerGap: relativeGap(equalPowerA.radiometricPower, equalObserverB.radiometricPower),
			observerYGap: relativeGap(equalPowerA.yObserver, equalObserverB.yObserver),
			displayYGap: relativeGap(equalPowerA.yRec709, equalObserverB.yRec709),
			yObserverA: equalPowerA.yObserver,
			yObserverB: equalObserverB.yObserver,
			yRec709A: equalPowerA.yRec709,
			yRec709B: equalObserverB.yRec709,
		},
		equalDisplayY: {
			scale: equalDisplayScale,
			powerA: equalPowerA.radiometricPower,
			powerB: equalDisplayB.radiometricPower,
			powerGap: relativeGap(equalPowerA.radiometricPower, equalDisplayB.radiometricPower),
			observerYGap: relativeGap(equalPowerA.yObserver, equalDisplayB.yObserver),
			displayYGap: relativeGap(equalPowerA.yRec709, equalDisplayB.yRec709),
			yObserverA: equalPowerA.yObserver,
			yObserverB: equalDisplayB.yObserver,
			yRec709A: equalPowerA.yRec709,
			yRec709B: equalDisplayB.yRec709,
		},
		weights: {
			observer: OBSERVER_Y_WEIGHTS,
			rec709: REC709_Y_WEIGHTS,
		},
		note: 'Observer CIE 1931 Y, linear Rec.709 display Y and the independent radiometric integral are separate contract fields.',
	};

	// ------------------------------------------------------------------ E4
	const peakedSpectrum = (wavelengthNm: number): number =>
		0.08 +
		0.9 * Math.exp(-0.5 * ((wavelengthNm - 452) / 4) ** 2) +
		0.65 * Math.exp(-0.5 * ((wavelengthNm - 538) / 3) ** 2) +
		1.0 * Math.exp(-0.5 * ((wavelengthNm - 622) / 5) ** 2);
	const importanceKnots: { wavelengthNm: number; weight: number }[] = [];
	for (let wavelengthNm = LAMBDA_MIN_NM; wavelengthNm <= LAMBDA_MAX_NM; wavelengthNm += 5) {
		importanceKnots.push({
			wavelengthNm,
			weight: peakedSpectrum(wavelengthNm) + 1e-4,
		});
	}
	const importanceProposal: SpectralImportanceProposal = {
		kind: 'uniform-floor-mixture',
		mixFloor: 0.25,
		knots: importanceKnots,
	};
	const uniformProposal: SpectralImportanceProposal = {
		kind: 'uniform-floor-mixture',
		mixFloor: 1,
		knots: importanceKnots,
	};
	const sampleStrata: readonly SpectralStratum[] = [
		{ id: 'violet', minNm: 380, maxNm: 480, sampleCount: 48 },
		{ id: 'green', minNm: 480, maxNm: 580, sampleCount: 32 },
		{ id: 'red', minNm: 580, maxNm: 700, sampleCount: 48 },
		{ id: 'deep-red', minNm: 700, maxNm: 780, sampleCount: 16 },
	];
	const plan = createSpectralWavelengthPlan(importanceProposal, sampleStrata);
	const planSummary = wavelengthPlanSummary(plan.proposal, plan.strata);
	const totalSamples = sampleStrata.reduce((sum, stratum) => sum + stratum.sampleCount, 0);
	const e4PowerReference = compositeGaussLegendre(peakedSpectrum, { maxPanelNm: 0.25 });
	const e4RgbReference = [0, 1, 2].map((channel) =>
		compositeGaussLegendre(
			(wavelengthNm) => peakedSpectrum(wavelengthNm) * projection(wavelengthNm)[channel]!,
			{ maxPanelNm: 0.25 },
		),
	);
	const e4Replicates = 64;
	const e4PowerImportance: number[] = [];
	const e4PowerUniform: number[] = [];
	const e4RgbImportance: number[][] = [[], [], []];
	const e4RgbUniform: number[][] = [[], [], []];
	for (let replicate = 0; replicate < e4Replicates; replicate++) {
		const uniforms = drawSpectralUniforms(totalSamples, 9000 + replicate);
		const importanceBundle = drawStratifiedWavelengthBundle(
			importanceProposal,
			sampleStrata,
			uniforms,
		);
		const uniformBundle = drawStratifiedWavelengthBundle(
			uniformProposal,
			sampleStrata,
			uniforms,
		);
		e4PowerImportance.push(
			evaluateStratifiedBundleEstimate(importanceBundle, peakedSpectrum),
		);
		e4PowerUniform.push(evaluateStratifiedBundleEstimate(uniformBundle, peakedSpectrum));
		for (let channel = 0; channel < 3; channel++) {
			e4RgbImportance[channel]!.push(
				evaluateStratifiedBundleEstimate(
					importanceBundle,
					(wavelengthNm) => peakedSpectrum(wavelengthNm) * projection(wavelengthNm)[channel]!,
				),
			);
			e4RgbUniform[channel]!.push(
				evaluateStratifiedBundleEstimate(
					uniformBundle,
					(wavelengthNm) => peakedSpectrum(wavelengthNm) * projection(wavelengthNm)[channel]!,
				),
			);
		}
	}
	const meanOf = (values: readonly number[]) =>
		values.reduce((sum, value) => sum + value, 0) / values.length;
	const varianceOf = (values: readonly number[]) => {
		const mean = meanOf(values);
		return (
			values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
			Math.max(1, values.length - 1)
		);
	};
	const e4PowerMeanImportance = meanOf(e4PowerImportance);
	const e4PowerMeanUniform = meanOf(e4PowerUniform);
	const e4PowerVarianceImportance = varianceOf(e4PowerImportance);
	const e4PowerVarianceUniform = varianceOf(e4PowerUniform);
	const e4PowerBias = e4PowerMeanImportance - e4PowerReference;
	const e4PowerStandardError = Math.sqrt(e4PowerVarianceImportance / e4Replicates);
	const e4RgbMeanImportance = e4RgbImportance.map(meanOf);
	const e4RgbMeanUniform = e4RgbUniform.map(meanOf);
	const e4RgbBiasMax = Math.max(
		...e4RgbMeanImportance.map((value, channel) =>
			Math.abs(value - e4RgbReference[channel]!),
		),
	);
	const e4RgbReferenceScale = Math.max(...e4RgbReference.map((value) => Math.abs(value)), 1e-12);
	const e4RgbVarianceImportance = e4RgbImportance.map(varianceOf);
	const e4RgbVarianceUniform = e4RgbUniform.map(varianceOf);
	const e4RgbVarianceRatio =
		e4RgbVarianceImportance.reduce((sum, value) => sum + value, 0) /
		Math.max(
			e4RgbVarianceUniform.reduce((sum, value) => sum + value, 0),
			1e-30,
		);
	const e4 = {
		planId: 'stage-4b-peaked-strata',
		sampleCount: totalSamples,
		strata: planSummary.strata,
		pdfMin: planSummary.pdfMin,
		pdfMax: planSummary.pdfMax,
		uniformFloorPdf: planSummary.uniformFloorPdf,
		normalizationResidual: planSummary.normalizationResidual,
		selectionProbabilitySum: planSummary.selectionProbabilitySum,
		replicates: e4Replicates,
		power: {
			reference: e4PowerReference,
			importanceMean: e4PowerMeanImportance,
			uniformMean: e4PowerMeanUniform,
			bias: e4PowerBias,
			relativeBias: Math.abs(e4PowerBias) / Math.max(e4PowerReference, 1e-12),
			standardError: e4PowerStandardError,
			zScore: Math.abs(e4PowerBias) / Math.max(e4PowerStandardError, 1e-30),
			importanceVariance: e4PowerVarianceImportance,
			uniformVariance: e4PowerVarianceUniform,
			varianceRatioImportanceToUniform:
				e4PowerVarianceImportance / Math.max(e4PowerVarianceUniform, 1e-30),
			varianceReductionFactor:
				e4PowerVarianceUniform / Math.max(e4PowerVarianceImportance, 1e-30),
		},
		projection: {
			referenceRgb: e4RgbReference,
			importanceMeanRgb: e4RgbMeanImportance,
			uniformMeanRgb: e4RgbMeanUniform,
			biasMaxAbs: e4RgbBiasMax,
			biasRelative: e4RgbBiasMax / e4RgbReferenceScale,
			importanceVarianceSum: e4RgbVarianceImportance.reduce((sum, value) => sum + value, 0),
			uniformVarianceSum: e4RgbVarianceUniform.reduce((sum, value) => sum + value, 0),
			varianceRatioImportanceToUniform: e4RgbVarianceRatio,
		},
		stratumConditionalPdfSample: wavelengthStratumConditionalPdf(
			importanceProposal,
			sampleStrata[0]!,
			430,
		),
		drawnBundleSample: drawStratifiedWavelengthBundle(
			importanceProposal,
			sampleStrata,
			drawSpectralUniforms(totalSamples, 42),
		).draws.length,
		note: 'Defensive mixture PDF stays positive; unequal stratum widths and counts are weighted with their own denominators.',
	};

	// ------------------------------------------------------------------ E5
	const bundleLanes = [
		{ id: 'lane-440', wavelengthNm: 440, marginalWeight: 0.18 },
		{ id: 'lane-480', wavelengthNm: 480, marginalWeight: 0.18 },
		{ id: 'lane-520', wavelengthNm: 520, marginalWeight: 0.16 },
		{ id: 'lane-560', wavelengthNm: 560, marginalWeight: 0.16 },
		{ id: 'lane-600', wavelengthNm: 600, marginalWeight: 0.16 },
		{ id: 'lane-650', wavelengthNm: 650, marginalWeight: 0.16 },
	];
	const bundleAudit = auditCoupledBundleTransport({
		lanes: bundleLanes,
		incidenceRad: (41.15 * Math.PI) / 180,
		propagationDistanceM: 1,
		dispersion: { A: 1.5046, B: 4200 },
		splitAngleToleranceRad: 1e-4,
		prefixVisibilityProbability: 0.6,
		replicateCount: 2048,
		seed: 12345,
		laneNoiseFraction: 0.1,
	});
	const e5 = {
		divergence: bundleAudit.divergence,
		covariance: bundleAudit.covariance,
		note: bundleAudit.note,
	};

	// ------------------------------------------------------------------ E6
	const spectralEvents: ResponseIncidentEvent[] = [
		{
			kind: 'spectral',
			direction: makeDir(0.85, 0.2),
			wavelengthNm: 450,
			measure: 0.7,
			power: 0.7,
			eventId: 'e6-450',
		},
		{
			kind: 'spectral',
			direction: makeDir(0.55, 1.0),
			wavelengthNm: 520,
			measure: 1.1,
			power: 1.1,
			eventId: 'e6-520',
		},
		{
			kind: 'spectral',
			direction: makeDir(0.3, 2.1),
			wavelengthNm: 640,
			measure: 0.9,
			power: 0.9,
			eventId: 'e6-640',
		},
	];
	const e6View = makeDir(0.5, 0.4);
	const lambertMoments = accumulateSeparableMoments(LAMBERT_SPECTRAL, spectralEvents);
	if (lambertMoments.family !== 'lambert-uncoupled' || lambertMoments.spectralKind !== 'spectral') {
		throw new Error('Expected spectral Lambert moments.');
	}
	const lambertFirst = evaluateLambertSpectralFirst(lambertMoments, [
		LAMBERT_SHADING.rho[0],
		LAMBERT_SHADING.rho[1],
		LAMBERT_SHADING.rho[2],
	]);
	const lambertExactStage4a = evaluateExactResponse(LAMBERT_SPECTRAL, spectralEvents, e6View).rgb;
	const coupledFirst = evaluateSpectralFirstU(
		COUPLED_SPECTRAL,
		COUPLED_RGB,
		spectralEvents,
		e6View,
	);
	const charlieFirst = evaluateSpectralFirstU(
		CHARLIE_SPECTRAL,
		CHARLIE_RGB,
		spectralEvents,
		e6View,
	);
	const metamerLines = [430, 490, 540, 580, 630] as const;
	const metamerFeatures = metamerLines.map((wavelengthNm) => {
		const dual = projection(wavelengthNm);
		return [1, dual[0], dual[1], dual[2]] as const;
	});
	const metamerH = [
		...solveLinear(
			[0, 1, 2, 3].map((feature) =>
				[0, 1, 2, 3].map((line) => metamerFeatures[line]![feature]!),
			),
			[0, 1, 2, 3].map((feature) => -metamerFeatures[4]![feature]!),
		),
		1,
	];
	const metamerA = metamerH.map((value) => Math.max(0, value));
	const metamerB = metamerH.map((value) => Math.max(0, -value));
	const metamerDirection = makeDir(0.6, 0.25);
	const metamerEventsA: ResponseIncidentEvent[] = metamerLines.map((wavelengthNm, index) => ({
		kind: 'spectral',
		direction: metamerDirection,
		wavelengthNm,
		measure: metamerA[index]!,
		power: metamerA[index]!,
		eventId: `metamer-a-${wavelengthNm}`,
	}));
	const metamerEventsB: ResponseIncidentEvent[] = metamerLines.map((wavelengthNm, index) => ({
		kind: 'spectral',
		direction: metamerDirection,
		wavelengthNm,
		measure: metamerB[index]!,
		power: metamerB[index]!,
		eventId: `metamer-b-${wavelengthNm}`,
	}));
	const metamerLambertA = accumulateSeparableMoments(LAMBERT_SPECTRAL, metamerEventsA);
	const metamerLambertB = accumulateSeparableMoments(LAMBERT_SPECTRAL, metamerEventsB);
	if (
		metamerLambertA.family !== 'lambert-uncoupled' ||
		metamerLambertA.spectralKind !== 'spectral' ||
		metamerLambertB.family !== 'lambert-uncoupled' ||
		metamerLambertB.spectralKind !== 'spectral'
	) {
		throw new Error('Expected spectral Lambert metamer moments.');
	}
	const metamerFirstA = evaluateLambertSpectralFirst(metamerLambertA, [
		LAMBERT_SHADING.rho[0],
		LAMBERT_SHADING.rho[1],
		LAMBERT_SHADING.rho[2],
	]);
	const metamerFirstB = evaluateLambertSpectralFirst(metamerLambertB, [
		LAMBERT_SHADING.rho[0],
		LAMBERT_SHADING.rho[1],
		LAMBERT_SHADING.rho[2],
	]);
	const coupledMetamerA = evaluateSpectralFirstU(
		COUPLED_SPECTRAL,
		COUPLED_RGB,
		metamerEventsA,
		e6View,
	);
	const coupledMetamerB = evaluateSpectralFirstU(
		COUPLED_SPECTRAL,
		COUPLED_RGB,
		metamerEventsB,
		e6View,
	);
	const charlieMetamerA = evaluateSpectralFirstU(
		CHARLIE_SPECTRAL,
		CHARLIE_RGB,
		metamerEventsA,
		e6View,
	);
	const charlieMetamerB = evaluateSpectralFirstU(
		CHARLIE_SPECTRAL,
		CHARLIE_RGB,
		metamerEventsB,
		e6View,
	);
	const metamerIncidentPowerDiff = Math.abs(
		metamerLambertA.incidentPower - metamerLambertB.incidentPower,
	);
	const metamerIncidentDualDiff = (() => {
		const a = [0, 0, 0];
		const b = [0, 0, 0];
		for (let j = 0; j < 3; j++) {
			for (let k = 0; k < 3; k++) {
				a[k]! += metamerLambertA.spectralBasisDual[j]![k]!;
				b[k]! += metamerLambertB.spectralBasisDual[j]![k]!;
			}
		}
		return maxAbsDiff(a, b);
	})();
	const e6 = {
		lambert: {
			incidentPower: lambertFirst.incidentPower,
			incidentDual: lambertFirst.incidentDual,
			incidentBasis: lambertFirst.incidentBasis,
			spectralFirstRgb: lambertFirst.spectralFirstRgb,
			postProjectionRgb: lambertFirst.postProjectionRgb,
			signedDifference: lambertFirst.signedDifference,
			maxAbsDifference: lambertFirst.maxAbsDifference,
			relativeError: lambertFirst.relativeError,
			stage4aExactResidual: maxAbsDiff(lambertFirst.spectralFirstRgb, lambertExactStage4a),
		},
		coupled: {
			spectralFirstRgb: coupledFirst.spectralFirstRgb,
			postProjectionRgb: coupledFirst.postProjectionRgb,
			signedDifference: coupledFirst.signedDifference,
			maxAbsDifference: coupledFirst.maxAbsDifference,
			relativeError: coupledFirst.relativeError,
			stage4aExactResidual: coupledFirst.stage4aExactResidual,
		},
		charlie: {
			spectralFirstRgb: charlieFirst.spectralFirstRgb,
			postProjectionRgb: charlieFirst.postProjectionRgb,
			signedDifference: charlieFirst.signedDifference,
			maxAbsDifference: charlieFirst.maxAbsDifference,
			relativeError: charlieFirst.relativeError,
			stage4aExactResidual: charlieFirst.stage4aExactResidual,
		},
		metamer: {
			incidentPowerDiff: metamerIncidentPowerDiff,
			incidentDualDiff: metamerIncidentDualDiff,
			lambertSpectralFirstGap: maxAbsDiff(
				metamerFirstA.spectralFirstRgb,
				metamerFirstB.spectralFirstRgb,
			),
			lambertSpectralFirstRelativeGap:
				maxAbsDiff(metamerFirstA.spectralFirstRgb, metamerFirstB.spectralFirstRgb) /
				Math.max(maxAbs(metamerFirstA.postProjectionRgb), 1e-12),
			lambertPostProjectionGap: maxAbsDiff(
				metamerFirstA.postProjectionRgb,
				metamerFirstB.postProjectionRgb,
			),
			lambertPostErrorA: metamerFirstA.relativeError,
			lambertPostErrorB: metamerFirstB.relativeError,
			coupledSpectralFirstGap: maxAbsDiff(
				coupledMetamerA.spectralFirstRgb,
				coupledMetamerB.spectralFirstRgb,
			),
			coupledSpectralFirstRelativeGap:
				maxAbsDiff(coupledMetamerA.spectralFirstRgb, coupledMetamerB.spectralFirstRgb) /
				Math.max(maxAbs(coupledMetamerA.postProjectionRgb), 1e-12),
			coupledPostProjectionGap: maxAbsDiff(
				coupledMetamerA.postProjectionRgb,
				coupledMetamerB.postProjectionRgb,
			),
			coupledPostErrorA: coupledMetamerA.relativeError,
			coupledPostErrorB: coupledMetamerB.relativeError,
			charlieSpectralFirstGap: maxAbsDiff(
				charlieMetamerA.spectralFirstRgb,
				charlieMetamerB.spectralFirstRgb,
			),
			charlieSpectralFirstRelativeGap:
				maxAbsDiff(charlieMetamerA.spectralFirstRgb, charlieMetamerB.spectralFirstRgb) /
				Math.max(maxAbs(charlieMetamerA.postProjectionRgb), 1e-12),
			charliePostProjectionGap: maxAbsDiff(
				charlieMetamerA.postProjectionRgb,
				charlieMetamerB.postProjectionRgb,
			),
			charliePostErrorA: charlieMetamerA.relativeError,
			charliePostErrorB: charlieMetamerB.relativeError,
		},
		note: 'Spectral-first Lambert consumes Stage 4a spectralBasisDual/spectralBasis moments; coupled and Charlie U terms use exact spectral evaluation before one projection.',
	};

	// ------------------------------------------------------------------ E7
	const flatNeutralMoments = integrateSpectralFunction(() => 1, { stepNm: 0.05 });
	const flatExactDual: SpectralRgb = [1, 1, 1];
	const neutralRoundTrip = [400, 460, 520, 580, 640, 700].map((wavelengthNm) => ({
		wavelengthNm,
		reconstructed: evaluateBasisSpectrum(flatExactDual, wavelengthNm),
	}));
	const neutralWhite = evaluateLambertSpectralFirst(
		spectralLambertMoments(flatNeutralMoments),
		[1, 1, 1],
	);
	const daylightMoments = integrateSpectralFunction(daylightLikeSpectrum, { stepNm: 0.05 });
	const daylightIndependent = independentSpectralReference(daylightLikeSpectrum, {
		maxPanelNm: 1,
	});
	const daylightWhite = evaluateLambertSpectralFirst(
		spectralLambertMoments(daylightMoments),
		[1, 1, 1],
	);
	const coloredReflectance = (wavelengthNm: number): number =>
		0.02 + 0.85 * Math.exp(-0.5 * ((wavelengthNm - 630) / 35) ** 2);
	const coloredSource = (wavelengthNm: number): number =>
		0.03 +
		0.9 * Math.exp(-0.5 * ((wavelengthNm - 465) / 22) ** 2) +
		0.25 * Math.exp(-0.5 * ((wavelengthNm - 600) / 30) ** 2);
	const coloredProduct = (wavelengthNm: number): number =>
		(coloredReflectance(wavelengthNm) * coloredSource(wavelengthNm)) / PI;
	const coloredMoments = integrateSpectralFunction(coloredProduct, { stepNm: 0.05 });
	const coloredReference = independentSpectralReference(coloredProduct, { maxPanelNm: 1 });
	const coloredReflectanceMoments = integrateSpectralFunction(coloredReflectance, {
		stepNm: 0.05,
	});
	const coloredSourceMoments = integrateSpectralFunction(coloredSource, { stepNm: 0.05 });
	const coloredPostProjection: SpectralRgb = [
		(coloredReflectanceMoments.dual[0] * coloredSourceMoments.dual[0]) / PI,
		(coloredReflectanceMoments.dual[1] * coloredSourceMoments.dual[1]) / PI,
		(coloredReflectanceMoments.dual[2] * coloredSourceMoments.dual[2]) / PI,
	];
	const prismWavelengths = [400, 420, 450, 480, 500, 550, 600, 650, 700];
	const bk7Prism = sweepPrismDispersion(prismWavelengths);
	const cauchyPrism = sweepPrismDispersion(prismWavelengths, {
		index: (wavelengthNm) => cauchyRefractiveIndex(wavelengthNm, { A: 1.5046, B: 4200 }),
	});
	const prismTarget = tracePrism(520).deviationRad!;
	const mixedSpectrum = (wavelengthNm: number): number => {
		const neutral = 0.25 * daylightLikeSpectrum(wavelengthNm);
		const trace = tracePrism(wavelengthNm);
		const gate =
			trace.deviationRad === null
				? 0
				: Math.exp(-0.5 * ((trace.deviationRad - prismTarget) / 0.02) ** 2);
		const dispersive =
			0.85 *
			Math.exp(-0.5 * ((wavelengthNm - 500) / 18) ** 2) *
			(0.35 + 0.65 * gate);
		return neutral + dispersive;
	};
	const mixedMoments = integrateSpectralFunction(mixedSpectrum, { stepNm: 0.05 });
	const mixedReference = independentSpectralReference(mixedSpectrum, { maxPanelNm: 1 });
	const mixedBroadband = integrateSpectralFunction(
		(wavelengthNm) => 0.25 * daylightLikeSpectrum(wavelengthNm),
		{ stepNm: 0.05 },
	);
	const mixedDispersive = integrateSpectralFunction(
		(wavelengthNm) => mixedSpectrum(wavelengthNm) - 0.25 * daylightLikeSpectrum(wavelengthNm),
		{ stepNm: 0.05 },
	);
	const mixedAccounting = spectralAccountingFromMoments(mixedMoments);
	const monochromatic520 = spectralAccountingFromSamples([lineSample(520)]);
	const e7 = {
		neutral: {
			flatDual: flatNeutralMoments.dual,
			flatExactDual,
			flatIntegratedDualResidual: maxAbsDiff(flatNeutralMoments.dual, flatExactDual),
			flatRoundTripResidual: Math.max(
				...neutralRoundTrip.map((entry) => Math.abs(entry.reconstructed - 1)),
			),
			flatWhiteResponse: {
				spectralFirstRgb: neutralWhite.spectralFirstRgb,
				postProjectionRgb: neutralWhite.postProjectionRgb,
				signedDifference: neutralWhite.signedDifference,
				maxAbsDifference: neutralWhite.maxAbsDifference,
			},
			flatIndependentReference: flatIndependent,
			flatObserverResidual: flatAccounting.yObserver - flatIndependent.yObserver,
			flatDisplayResidual: flatAccounting.yRec709 - flatIndependent.yRec709,
			daylightDual: daylightMoments.dual,
			daylightReferenceDual: daylightIndependent.rgb,
			daylightDualResidual: maxAbsDiff(daylightMoments.dual, daylightIndependent.rgb),
			daylightWhiteResponseDifference: daylightWhite.maxAbsDifference,
			daylightObserverResidual:
				spectralAccountingFromMoments(daylightMoments).yObserver -
				daylightIndependent.yObserver,
			daylightDisplayResidual:
				spectralAccountingFromMoments(daylightMoments).yRec709 -
				daylightIndependent.yRec709,
		},
		coloured: {
			spectralFirstProjection: [
				coloredMoments.dual[0],
				coloredMoments.dual[1],
				coloredMoments.dual[2],
			],
			independentReference: coloredReference,
			projectionErrorMaxAbs: maxAbsDiff(coloredMoments.dual, coloredReference.rgb),
			projectionErrorRelative: relativeError(coloredMoments.dual, coloredReference.rgb),
			observerErrorRelative: Math.abs(
				spectralAccountingFromMoments(coloredMoments).yObserver - coloredReference.yObserver,
			) / Math.max(Math.abs(coloredReference.yObserver), 1e-12),
			displayErrorRelative: Math.abs(
				spectralAccountingFromMoments(coloredMoments).yRec709 - coloredReference.yRec709,
			) / Math.max(Math.abs(coloredReference.yRec709), 1e-12),
			powerErrorRelative: Math.abs(
				coloredMoments.power - coloredReference.radiometricPower,
			) / Math.max(Math.abs(coloredReference.radiometricPower), 1e-12),
			postProjectionRgb: coloredPostProjection,
			spectralProductRelativeError: relativeError(
				coloredPostProjection,
				coloredMoments.dual,
			),
			signedDifference: [
				coloredMoments.dual[0] - coloredPostProjection[0],
				coloredMoments.dual[1] - coloredPostProjection[1],
				coloredMoments.dual[2] - coloredPostProjection[2],
			],
		},
		dispersive: {
			bk7Prism: {
				allTransmitted: bk7Prism.allTransmitted,
				monotonicNoInversion: bk7Prism.monotonicNoInversion,
				adjacencyViolations: bk7Prism.adjacencyViolations,
				maxInversionRad: bk7Prism.maxInversionRad,
				redToVioletDeviationSpreadRad: bk7Prism.redToVioletDeviationSpreadRad,
				redIndex: bk7Prism.traces[bk7Prism.traces.length - 1]!.refractiveIndex,
				violetIndex: bk7Prism.traces[0]!.refractiveIndex,
				redDeviationRad: bk7Prism.traces[bk7Prism.traces.length - 1]!.deviationRad,
				violetDeviationRad: bk7Prism.traces[0]!.deviationRad,
			},
			cauchyPrism: {
				allTransmitted: cauchyPrism.allTransmitted,
				monotonicNoInversion: cauchyPrism.monotonicNoInversion,
				adjacencyViolations: cauchyPrism.adjacencyViolations,
				redToVioletDeviationSpreadRad: cauchyPrism.redToVioletDeviationSpreadRad,
				redIndex: cauchyPrism.traces[cauchyPrism.traces.length - 1]!.refractiveIndex,
				violetIndex: cauchyPrism.traces[0]!.refractiveIndex,
				redDeviationRad: cauchyPrism.traces[cauchyPrism.traces.length - 1]!.deviationRad,
				violetDeviationRad: cauchyPrism.traces[0]!.deviationRad,
			},
			note: 'Sellmeier BK7 and Cauchy normal dispersion both keep strict red→violet deviation ordering.',
		},
		mixed: {
			spectralFirstRgb: mixedAccounting.signedDual,
			independentReferenceRgb: mixedReference.rgb,
			projectionErrorMaxAbs: maxAbsDiff(mixedAccounting.signedDual, mixedReference.rgb),
			projectionErrorRelative: relativeError(mixedAccounting.signedDual, mixedReference.rgb),
			observerErrorRelative: Math.abs(
				mixedAccounting.yObserver - mixedReference.yObserver,
			) / Math.max(Math.abs(mixedReference.yObserver), 1e-12),
			displayErrorRelative: Math.abs(mixedAccounting.yRec709 - mixedReference.yRec709) /
				Math.max(Math.abs(mixedReference.yRec709), 1e-12),
			powerErrorRelative: Math.abs(
				mixedAccounting.radiometricPower - mixedReference.radiometricPower,
			) / Math.max(Math.abs(mixedReference.radiometricPower), 1e-12),
			broadbandDispersiveSumResidual: maxAbsDiff(
				mixedAccounting.signedDual,
				[
					mixedBroadband.dual[0] + mixedDispersive.dual[0],
					mixedBroadband.dual[1] + mixedDispersive.dual[1],
					mixedBroadband.dual[2] + mixedDispersive.dual[2],
				],
			),
			observerY: mixedAccounting.yObserver,
			yRec709: mixedAccounting.yRec709,
			radiometricPower: mixedAccounting.radiometricPower,
		},
		controls: {
			monochromatic520: {
				signedDual: monochromatic520.signedDual,
				negativeChannelCount: monochromatic520.signedDual.filter((value) => value < 0).length,
				radiometricPower: monochromatic520.radiometricPower,
				yObserver: monochromatic520.yObserver,
				yRec709: monochromatic520.yRec709,
			},
			equalPower: e3.equalPower,
			equalObserverY: e3.equalObserverY,
			equalDisplayY: e3.equalDisplayY,
		},
	};

	// ------------------------------------------------------------------ E8
	// True 50 nm midpoint quadrature over [380, 780] nm: eight equal weights of 50 nm.
	const multibounceWavelengths = [405, 455, 505, 555, 605, 655, 705, 755].map(
		(wavelengthNm) => ({ wavelengthNm, weightNm: 50 }),
	);
	const multibounceRgb = [
		[0.86, 0.34, 0.18],
		[0.2, 0.78, 0.24],
		[0.82, 0.2, 0.22],
	];
	const multibounceEmissionRgb = [
		[1.0, 0.82, 0.62],
		[0, 0, 0],
		[0, 0, 0],
	];
	const multibounceFormFactors = [
		[0.05, 0.35, 0.3],
		[0.45, 0.05, 0.3],
		[0.35, 0.4, 0.05],
	];
	const multibounceNodes = multibounceRgb.map((rgb, nodeIndex) => ({
		id: `cavity-node-${nodeIndex}`,
		reflectance: multibounceWavelengths.map((wavelength) =>
			upsample(
				[rgb[0]!, rgb[1]!, rgb[2]!],
				wavelength.wavelengthNm,
			),
		),
		emission: multibounceWavelengths.map((wavelength) =>
			nodeIndex === 0
				? 0.8 *
					upsample(
						[
							multibounceEmissionRgb[0]![0]!,
							multibounceEmissionRgb[0]![1]!,
							multibounceEmissionRgb[0]![2]!,
						],
						wavelength.wavelengthNm,
					)
				: 0,
		),
	}));
	const multibounceReport = runBoundedSpectralMultibounce({
		wavelengths: multibounceWavelengths,
		nodes: multibounceNodes,
		formFactors: multibounceFormFactors,
		maxBounces: 64,
		tolerance: 1e-10,
	});
	const e8 = {
		...multibounceReport,
	};

	// ------------------------------------------------------------------ E10
	const ordinarySamples = [lineSample(520, 2)];
	const causticSamples = [lineSample(620, 0.2)];
	const jointSeparate = compareJointAndSeparateFieldProjection([
		{ id: 'ordinary', samples: ordinarySamples },
		{ id: 'caustic', samples: causticSamples },
	]);
	const partOrdinary = projectSpectralSamples(ordinarySamples, 'unclamped').dual;
	const partCaustic = projectSpectralSamples(causticSamples, 'unclamped').dual;
	const e10 = {
		...jointSeparate,
		partSignedFields: {
			ordinary: partOrdinary,
			caustic: partCaustic,
		},
		partNegativeLobesPreserved:
			partOrdinary.some((value) => value < 0) && partCaustic.some((value) => value < 0),
		note: 'Linear joint projection equals the separate signed sum; nonnegative display projection applied per part differs from one joint projection and is reported as an exact signed diagnostic.',
	};

	// ------------------------------------------------------------------ E14
	const eyeQuadrature64 = createUniformEyeQuadrature(64, 'stage-4b-eye-64');
	const eyeIncoming = (wavelengthNm: number): number =>
		0.15 +
		0.9 * Math.exp(-0.5 * ((wavelengthNm - 472) / 32) ** 2) +
		0.75 * Math.exp(-0.5 * ((wavelengthNm - 612) / 38) ** 2);
	const eyeSuffix = (wavelengthNm: number): number =>
		Math.exp(-0.5 * ((wavelengthNm - 545) / 14) ** 2);
	const eyeWitness64 = buildCommonNodeWitness(eyeQuadrature64, eyeIncoming, eyeSuffix);
	const eyeJoin64 = joinDispersiveEyeSuffix({
		quadrature: eyeQuadrature64,
		incoming: eyeWitness64.incoming,
		suffix: eyeWitness64.suffix,
	});
	const eyeBoundary64 = evaluateRgbBoundaryHandoff({
		quadrature: eyeQuadrature64,
		incoming: eyeWitness64.incoming,
		suffix: eyeWitness64.suffix,
	});
	const eyeComparison = compareEyeSuffixResults(eyeJoin64, eyeBoundary64);
	const eyeReference = [0, 1, 2].map((channel) =>
		compositeGaussLegendre(
			(wavelengthNm) =>
				eyeIncoming(wavelengthNm) *
				eyeSuffix(wavelengthNm) *
				projection(wavelengthNm)[channel]!,
			{ maxPanelNm: 1 },
		),
	);
	const eyeConvergence = [32, 64, 128].map((nodeCount) => {
		const quadrature = createUniformEyeQuadrature(nodeCount, `stage-4b-eye-${nodeCount}`);
		const witness = buildCommonNodeWitness(quadrature, eyeIncoming, eyeSuffix);
		const joined = joinDispersiveEyeSuffix({
			quadrature,
			incoming: witness.incoming,
			suffix: witness.suffix,
		});
		return {
			nodeCount,
			rgb: joined.rgb,
			maxAbsError: maxAbsDiff(joined.rgb, eyeReference),
			relativeError: relativeError(joined.rgb, eyeReference),
			dualProjectionCount: joined.dualProjectionCount,
		};
	});
	const eyeReplayCount = 1024;
	const eyeReplaySamples: number[][] = [[], [], []];
	let eyeFirstReplayDualProjectionCount = 0;
	const eyeReplayRng = createSpectralRng(2718281828);
	for (let replay = 0; replay < eyeReplayCount; replay++) {
		const replayResult = replayDispersiveEyeSuffix({
			quadrature: eyeQuadrature64,
			incoming: eyeWitness64.incoming,
			suffix: eyeWitness64.suffix,
			uniform: eyeReplayRng(),
		});
		if (replay === 0) eyeFirstReplayDualProjectionCount = replayResult.dualProjectionCount;
		for (let channel = 0; channel < 3; channel++) {
			eyeReplaySamples[channel]!.push(replayResult.rgb[channel]!);
		}
	}
	const eyeReplayMean: SpectralRgb = [
		meanOf(eyeReplaySamples[0]!),
		meanOf(eyeReplaySamples[1]!),
		meanOf(eyeReplaySamples[2]!),
	];
	const eyeReplayStandardError = eyeReplaySamples.map((samples) =>
		Math.sqrt(varianceOf(samples) / eyeReplayCount),
	);
	const eyeReplayMaxZScore = Math.max(
		...eyeReplayMean.map((mean, channel) =>
			Math.abs(mean - eyeJoin64.rgb[channel]!) / Math.max(eyeReplayStandardError[channel]!, 1e-30),
		),
	);
	const eyePrismOrder = measureEyeSuffixPrismOrder(eyeQuadrature64, eyeWitness64.suffix);
	const e14 = {
		quadratureId: eyeQuadrature64.quadratureId,
		domain: eyeQuadrature64.domain,
		nodeCount: eyeQuadrature64.nodes.length,
		join: eyeJoin64,
		boundaryControl: eyeBoundary64,
		comparison: eyeComparison,
		independentReferenceRgb: eyeReference,
		quadratureConvergence: eyeConvergence,
		replay: {
			sampleCount: eyeReplayCount,
			meanRgb: eyeReplayMean,
			maxAbsErrorVsJoin: maxAbsDiff(eyeReplayMean, eyeJoin64.rgb),
			relativeErrorVsJoin: relativeError(eyeReplayMean, eyeJoin64.rgb),
			standardError: eyeReplayStandardError,
			maxAbsZScore: eyeReplayMaxZScore,
			dualProjectionCount: eyeFirstReplayDualProjectionCount,
		},
		prismOrder: eyePrismOrder,
		note: 'One final dual projection at the eye after same-node spectral multiplication; the RGB boundary control projects twice and loses dispersion coherence.',
	};

	// ------------------------------------------------------------------ E15
	const e15Lines = [400, 420, 440, 460, 480, 500, 520, 540, 560, 580, 600, 620, 640, 660, 700];
	const e15ExactPerLine = e15Lines.map((wavelengthNm) =>
		projectSpectralSamples([lineSample(wavelengthNm)], 'unclamped').dual,
	);
	const e15ClampPerLine = e15Lines.map((wavelengthNm) =>
		projectPerWavelengthClamp([lineSample(wavelengthNm)]).rgb,
	);
	const e15OutOfGamutCount = e15ExactPerLine.filter((rgb) =>
		rgb.some((value) => value < 0),
	).length;
	const e15ClampOrder = circularOrderInversions(e15ExactPerLine, e15ClampPerLine);
	const perLineRelativeErrors = (
		actual: readonly SpectralRgb[],
		reference: readonly SpectralRgb[],
	): readonly number[] =>
		reference.map((entry, index) => relativeError(actual[index]!, entry));
	const e15ClampErrors = perLineRelativeErrors(e15ClampPerLine, e15ExactPerLine);
	const e15ClampAggregate = projectPerWavelengthClamp(
		e15Lines.map((wavelengthNm) => lineSample(wavelengthNm)),
	);
	const e15BinCounts = [3, 6, 8, 12, 16, 24, 32, 64];
	const e15Bins = e15BinCounts.map((binCount) => {
		const binPerLine = e15Lines.map((wavelengthNm) =>
			projectFixedPositiveBins([lineSample(wavelengthNm)], binCount).rgb,
		);
		const errors = perLineRelativeErrors(binPerLine, e15ExactPerLine);
		const hueOrder = circularOrderInversions(e15ExactPerLine, binPerLine);
		const prismQuantization = quantizePrismOrder(e15Lines, binCount);
		const combined = projectFixedPositiveBins(
			e15Lines.map((wavelengthNm) => lineSample(wavelengthNm)),
			binCount,
		);
		const exactCombined = projectSpectralSamples(
			e15Lines.map((wavelengthNm) => lineSample(wavelengthNm)),
			'unclamped',
		).dual;
		return {
			binCount,
			binWidthNm: (LAMBDA_MAX_NM - LAMBDA_MIN_NM) / binCount,
			maxRelativeError: Math.max(...errors),
			meanRelativeError: errors.reduce((sum, value) => sum + value, 0) / errors.length,
			combinedSignedDifference: [
				combined.rgb[0] - exactCombined[0],
				combined.rgb[1] - exactCombined[1],
				combined.rgb[2] - exactCombined[2],
			],
			negativeLobeChannelLoss: maxAbsDiff(exactCombined, combined.rgb),
			prismCollapsedPairs: prismQuantization.collapsedPairs,
			prismStrictOrderInversions: prismQuantization.strictOrderInversions,
			prismMaxDeviationErrorRad: prismQuantization.maxDeviationErrorRad,
			hueOrderInversions: hueOrder.inversions,
			hueOrderPairs: hueOrder.pairs,
		};
	});
	const e15 = {
		lineCount: e15Lines.length,
		outOfGamutLineCount: e15OutOfGamutCount,
		perWavelengthClamp: {
			maxRelativeError: Math.max(...e15ClampErrors),
			meanRelativeError:
				e15ClampErrors.reduce((sum, value) => sum + value, 0) / e15ClampErrors.length,
			lostNegativeLobeMagnitude: e15ClampAggregate.lostNegativeLobeMagnitude,
			negativeLobeSampleCount: e15ClampAggregate.negativeLobeSampleCount,
			hueOrderInversions: e15ClampOrder.inversions,
			hueOrderPairs: e15ClampOrder.pairs,
			rgb: e15ClampAggregate.rgb,
		},
		fixedPositiveBins: e15Bins,
		disposition: 'exclude',
		evidence:
			'Fixed positive bins guarantee nonnegative output only by quantizing wavelength and prism deviation; per-wavelength clamping permanently discards signed negative lobes and biases narrowband lines across every bin count.',
		note: 'Excluded negative control retained as evidence; no production conversion uses positive bins or per-wavelength clamping.',
	};

	// ------------------------------------------------------------- wet film
	const wetWi = makeDir(0.55, 0.2);
	const wetWo = makeDir(0.35, 0.9);
	const wetShading = COUPLED_SHADING;
	const porousWet = createWetFilmCoverage({ coverage: 1, porous: true });
	const nonporousWet = createWetFilmCoverage({ coverage: 1, porous: false });
	const porousBridge = evaluateWetFilmDiffuseBridge({
		shading: wetShading,
		wet: porousWet,
		wi: wetWi,
		wo: wetWo,
	});
	const nonporousBridge = evaluateWetFilmDiffuseBridge({
		shading: wetShading,
		wet: nonporousWet,
		wi: wetWi,
		wo: wetWo,
	});
	const coverageSweep = [0, 0.25, 0.5, 0.75, 1].map((coverage) => {
		const wet = createWetFilmCoverage({ coverage, porous: true });
		const bridge = evaluateWetFilmDiffuseBridge({
			shading: wetShading,
			wet,
			wi: wetWi,
			wo: wetWo,
		});
		return {
			coverage,
			relativeGapDryWet: bridge.relativeGapDryWet,
			coverageBlendResidual: bridge.coverageBlendResidual,
		};
	});
	const wetBinding = createWetFilmResponseBinding(wetShading, porousWet);
	const wetFilm = {
		porous: {
			coverage: porousBridge.coverage,
			relativeGapDryWet: porousBridge.relativeGapDryWet,
			relativeGapPorousVsNonporous: porousBridge.relativeGapPorousVsNonporous,
			coverageBlendResidual: porousBridge.coverageBlendResidual,
			dryDiffuse: porousBridge.dryDiffuse,
			porousDiffuse: porousBridge.porousDiffuse,
			nonporousFilmDiffuse: porousBridge.nonporousFilmDiffuse,
			exactC2: porousBridge.exactC2,
			dryDescriptorRepresentable: porousBridge.dryDescriptorRepresentable,
			materialAdmission: porousBridge.materialAdmission,
		},
		nonporous: {
			coverage: nonporousBridge.coverage,
			relativeGapDryWet: nonporousBridge.relativeGapDryWet,
			dryDiffuse: nonporousBridge.dryDiffuse,
			wetDiffuse: nonporousBridge.wetDiffuse,
			exactC2: nonporousBridge.exactC2,
			dryDescriptorRepresentable: nonporousBridge.dryDescriptorRepresentable,
			materialAdmission: nonporousBridge.materialAdmission,
		},
		coverageSweep,
		binding: wetBinding,
		handoff: WET_FILM_MATERIAL_ADMISSION_HANDOFF,
		boundary:
			'Kept self-contained under g4/spectral-wet.ts; no Stage 4a export, key, signature or dry-descriptor validation changed; material admission handed to Stage 4c.',
	};

	// ---------------------------------------------------------------- guards
	const guards: GuardEntry[] = [
		throwGuard('sample-wavelength-out-of-range', 'wavelength-out-of-range', () =>
			accumulateSpectralMoments([lineSample(800)]),
		),
		throwGuard('sample-negative-measure', 'invalid-spectral-measure', () =>
			accumulateSpectralMoments([lineSample(520, -1)]),
		),
		throwGuard('quadrature-invalid-step', 'invalid-quadrature-step', () =>
			sampleSpectrumFunction(() => 1, { stepNm: 0 }),
		),
		throwGuard('projection-non-finite-dual', 'invalid-signed-dual', () =>
			projectNonNegativeBasis({ dual: [1, Number.NaN, 0] }),
		),
		throwGuard('sample-proposal-nonpositive-floor', 'invalid-mix-floor', () =>
			wavelengthPdf({ ...importanceProposal, mixFloor: 0 }, 500),
		),
		throwGuard('sample-neg-importance-weight', 'invalid-importance-weight', () =>
			wavelengthPdf(
				{
					...importanceProposal,
					knots: importanceProposal.knots.map((knot, index) =>
						index === 0 ? { ...knot, weight: -1 } : knot,
					),
				},
				500,
			),
		),
		throwGuard('sample-all-zero-importance', 'importance-all-zero', () =>
			wavelengthPdf(
				{
					...importanceProposal,
					knots: importanceProposal.knots.map((knot) => ({ ...knot, weight: 0 })),
				},
				500,
			),
		),
		throwGuard('sample-knots-not-cover-domain', 'knots-do-not-cover-domain', () =>
			wavelengthPdf(
				{ ...importanceProposal, knots: importanceProposal.knots.slice(1) },
				500,
			),
		),
		throwGuard('strata-gap', 'strata-gap', () =>
			createSpectralWavelengthPlan(importanceProposal, [
				{ id: 'a', minNm: 380, maxNm: 480, sampleCount: 4 },
				{ id: 'b', minNm: 500, maxNm: 780, sampleCount: 4 },
			]),
		),
		throwGuard('strata-overlap', 'strata-overlap', () =>
			createSpectralWavelengthPlan(importanceProposal, [
				{ id: 'a', minNm: 380, maxNm: 520, sampleCount: 4 },
				{ id: 'b', minNm: 500, maxNm: 780, sampleCount: 4 },
			]),
		),
		throwGuard('strata-domain-mismatch', 'strata-domain-mismatch', () =>
			createSpectralWavelengthPlan(importanceProposal, [
				{ id: 'a', minNm: 400, maxNm: 780, sampleCount: 4 },
			]),
		),
		throwGuard('strata-zero-sample-count', 'invalid-sample-count', () =>
			createSpectralWavelengthPlan(importanceProposal, [
				{ id: 'a', minNm: 380, maxNm: 780, sampleCount: 0 },
			]),
		),
		throwGuard('strata-duplicate-id', 'duplicate-stratum-id', () =>
			createSpectralWavelengthPlan(importanceProposal, [
				{ id: 'a', minNm: 380, maxNm: 580, sampleCount: 4 },
				{ id: 'a', minNm: 580, maxNm: 780, sampleCount: 4 },
			]),
		),
		throwGuard('uniform-count-mismatch', 'uniform-count-mismatch', () =>
			drawStratifiedWavelengthBundle(importanceProposal, sampleStrata, [0.5]),
		),
		throwGuard('uniform-out-of-range', 'invalid-uniform', () =>
			drawStratifiedWavelengthBundle(
				importanceProposal,
				sampleStrata,
				Array.from({ length: totalSamples }, () => 1),
			),
		),
		throwGuard('bundle-marginal-weight-normalization', 'marginal-weight-normalization', () =>
			auditCoupledBundleTransport({
				lanes: bundleLanes.map((lane) => ({ ...lane, marginalWeight: lane.marginalWeight * 1.1 })),
				incidenceRad: (41.15 * Math.PI) / 180,
				propagationDistanceM: 1,
				dispersion: { A: 1.5046, B: 4200 },
				splitAngleToleranceRad: 1e-4,
				prefixVisibilityProbability: 0.6,
				replicateCount: 8,
				seed: 1,
				laneNoiseFraction: 0.1,
			}),
		),
		throwGuard('bundle-invalid-incidence', 'invalid-incidence-angle', () =>
			auditCoupledBundleTransport({
				lanes: bundleLanes,
				incidenceRad: 0,
				propagationDistanceM: 1,
				dispersion: { A: 1.5046, B: 4200 },
				splitAngleToleranceRad: 1e-4,
				prefixVisibilityProbability: 0.6,
				replicateCount: 8,
				seed: 1,
				laneNoiseFraction: 0.1,
			}),
		),
		throwGuard('bundle-invalid-replicates', 'invalid-replicate-count', () =>
			auditCoupledBundleTransport({
				lanes: bundleLanes,
				incidenceRad: (41.15 * Math.PI) / 180,
				propagationDistanceM: 1,
				dispersion: { A: 1.5046, B: 4200 },
				splitAngleToleranceRad: 1e-4,
				prefixVisibilityProbability: 0.6,
				replicateCount: 0,
				seed: 1,
				laneNoiseFraction: 0.1,
			}),
		),
		throwGuard('eye-suffix-domain-mismatch', 'spectral-domain-mismatch', () =>
			joinDispersiveEyeSuffix({
				quadrature: eyeQuadrature64,
				incoming: {
					...eyeWitness64.incoming,
					domain: { minNm: 400, maxNm: 780 },
				},
				suffix: eyeWitness64.suffix,
			}),
		),
		throwGuard('eye-suffix-node-set-mismatch', 'node-set-mismatch', () =>
			joinDispersiveEyeSuffix({
				quadrature: eyeQuadrature64,
				incoming: {
					...eyeWitness64.incoming,
					nodes: eyeWitness64.incoming.nodes.slice(1),
				},
				suffix: eyeWitness64.suffix,
			}),
		),
		throwGuard('eye-suffix-node-wavelength-mismatch', 'node-wavelength-mismatch', () =>
			joinDispersiveEyeSuffix({
				quadrature: eyeQuadrature64,
				incoming: {
					...eyeWitness64.incoming,
					nodes: eyeWitness64.incoming.nodes.map((node, index) =>
						index === 0 ? { ...node, wavelengthNm: node.wavelengthNm + 1 } : node,
					),
				},
				suffix: eyeWitness64.suffix,
			}),
		),
		throwGuard('eye-suffix-invalid-selection-probability', 'invalid-selection-probability', () =>
			joinDispersiveEyeSuffix({
				quadrature: {
					...eyeQuadrature64,
					nodes: eyeQuadrature64.nodes.map((node, index) =>
						index === 0 ? { ...node, selectionProbability: 0 } : node,
					),
				},
				incoming: eyeWitness64.incoming,
				suffix: eyeWitness64.suffix,
			}),
		),
		throwGuard('eye-suffix-replay-invalid-uniform', 'invalid-uniform', () =>
			replayDispersiveEyeSuffix({
				quadrature: eyeQuadrature64,
				incoming: eyeWitness64.incoming,
				suffix: eyeWitness64.suffix,
				uniform: 1,
			}),
		),
		throwGuard('positive-bins-invalid-bin-count', 'invalid-bin-count', () =>
			projectFixedPositiveBins([lineSample(520)], 0),
		),
		throwGuard('positive-bins-wavelength-out-of-range', 'wavelength-out-of-range', () =>
			projectFixedPositiveBins([lineSample(800)], 8),
		),
		throwGuard('multibounce-non-contractive', 'non-contractive-feedback', () =>
			runBoundedSpectralMultibounce({
				wavelengths: multibounceWavelengths,
				nodes: multibounceNodes.map((node) => ({ ...node, reflectance: node.reflectance.map(() => 1.5) })),
				formFactors: multibounceFormFactors.map((row) => row.map(() => 0.8)),
				maxBounces: 16,
				tolerance: 1e-8,
			}),
		),
		throwGuard('multibounce-not-converged', 'feedback-not-converged', () =>
			runBoundedSpectralMultibounce({
				wavelengths: multibounceWavelengths,
				nodes: multibounceNodes,
				formFactors: multibounceFormFactors,
				maxBounces: 1,
				tolerance: 1e-15,
			}),
		),
		throwGuard('multibounce-weight-normalization', 'quadrature-weight-normalization', () =>
			runBoundedSpectralMultibounce({
				wavelengths: multibounceWavelengths.map((node) => ({ ...node, weightNm: 40 })),
				nodes: multibounceNodes,
				formFactors: multibounceFormFactors,
				maxBounces: 16,
				tolerance: 1e-8,
			}),
		),
		throwGuard('wet-coverage-invalid', 'invalid-film-coverage', () =>
			createWetFilmCoverage({ coverage: 1.5, porous: true }),
		),
		throwGuard('wet-coverage-unsupported-model', 'unsupported-wet-film-model', () =>
			evaluateWetFilmDiffuseBridge({
				shading: wetShading,
				wet: { ...porousWet, internalDiffuse: 0.4 },
				wi: wetWi,
				wo: wetWo,
			}),
		),
		throwGuard('wet-coverage-metalness', 'unsupported-wet-metalness', () =>
			evaluateWetFilmDiffuseBridge({
				shading: { ...wetShading, metalness: 1 },
				wet: porousWet,
				wi: wetWi,
				wo: wetWo,
			}),
		),
		throwGuard('wet-coverage-direction', 'below-horizon-direction', () =>
			evaluateWetFilmDiffuseBridge({
				shading: wetShading,
				wet: porousWet,
				wi: [0, 0, -1],
				wo: wetWo,
			}),
		),
		throwGuard('lambert-spectral-requires-spectral-moments', 'lambert-moments-required', () =>
			evaluateLambertSpectralFirst(
				accumulateSeparableMoments(LAMBERT_RGB, [
					{ kind: 'rgb', direction: makeDir(0.8, 0.2), linearRgb: [1, 1, 1], power: 1 },
				]) as never,
				[1, 1, 1],
			),
		),
		throwGuard('lambert-spectral-invalid-albedo', 'invalid-albedo', () =>
			evaluateLambertSpectralFirst(lambertMoments, [-1, 0, 0]),
		),
		throwGuard('u-descriptor-material-mismatch', 'descriptor-material-mismatch', () =>
			evaluateSpectralFirstU(
				COUPLED_SPECTRAL,
				CHARLIE_RGB,
				spectralEvents,
				e6View,
			),
		),
		flagGuard(
			'infeasible-projection-outside-basis-cone',
			'outside-nonnegative-basis-cone',
			() =>
				infeasibleNarrowband.status === 'infeasible' &&
				infeasibleNarrowband.withheld &&
				infeasibleNarrowband.projectedRgb === null &&
				infeasibleNarrowband.basisCoefficients === null,
		),
		flagGuard('infeasible-projection-negative-y', 'negative-target-luminance', () =>
			infeasibleNegativeY.status === 'infeasible' &&
			infeasibleNegativeY.withheld &&
			infeasibleNegativeY.projectedRgb === null,
		),
		flagGuard(
			'infeasible-projection-zero-y-chroma',
			'zero-luminance-nonzero-chroma',
			() =>
				infeasibleZeroY.status === 'infeasible' &&
				infeasibleZeroY.withheld &&
				infeasibleZeroY.projectedRgb === null,
		),
	];

	validateSpectralWavelengthPlan(plan.proposal, plan.strata);
	const gates = {
		e1LinearityResidualMax: 1e-12,
		e1ClampingBiasMin: 1e-4,
		e1SingleLinePerPassBiasMin: 1e-4,
		e2FeasibleResidualMax: 1e-9,
		e2NarrowbandNegativeLobeMin: 1e-3,
		e3EqualPowerYObserverGapMin: 0.5,
		e3EqualPowerYRec709GapMin: 0.5,
		e3EqualYPowerGapMin: 0.5,
		e3IndependentResidualMax: 1e-6,
		e4BiasRelativeMax: 0.02,
		e4BiasZScoreMax: 4,
		e4PdfMinPositive: true,
		e4NormalizationResidualMax: 1e-9,
		e4VarianceRatioMax: 0.5,
		e5NaiveUnderestimateFractionMin: 0.5,
		e5MaxOffDiagonalCorrelationMin: 0.5,
		e5TirBranchDivergence: true,
		e5BranchCountMin: 2,
		e5MarginalMeanGapMax: 0.05,
		e6LambertSpectralProductErrorMin: 0.1,
		e6CoupledSpectralProductErrorMin: 0.1,
		e6CharlieSpectralProductErrorMin: 0.1,
		e6MetamerSpectralGapMin: 1e-3,
		e6MetamerRelativeGapMin: 0.05,
		e6MetamerPostGapMax: 1e-12,
		e7NeutralRoundTripMax: 1e-9,
		e7FlatIntegrationResidualMax: 1e-6,
		e7ReferenceRelativeMax: 1e-4,
		e7PrismMonotonic: true,
		e7MixedReferenceRelativeMax: 1e-3,
		e8SpectralRadiusMax: 1,
		e8MaxRelativeErrorMin: 0.01,
		e8SaturationDriftMin: 0.005,
		e10LinearDifferenceMax: 1e-12,
		e10NonlinearDifferenceMin: 1e-4,
		e14QuadratureConvergenceDecreasing: true,
		e14RelativeErrorVsReferenceMax: 0.05,
		e14BoundaryErrorMin: 0.05,
		e14ReplayRelativeErrorMax: 0.2,
		e14ReplayZScoreMax: 4,
		e14PrismOrderHueErrorMinDeg: 10,
		e15ClampRelativeErrorMin: 0.05,
		e15CoarseBinRelativeErrorMin: 0.05,
		e15CoarseBinPrismInversionOrCollapseMin: 1,
		e15FineBinRelativeErrorMin: 0.001,
		wetPorousGapMin: 0.01,
		wetNonporousGapMin: 0.01,
		wetCoverageBlendResidualMax: 1e-12,
	} as const;

	const obligations: Record<string, string> = {
		E1:
			'Signed dual moments accumulate without clamping; ' +
			e1.negativeLobeLineCount +
			' of ' +
			e1.sampleCount +
			' narrowband lines have negative dual lobes. Per-sample clamp bias ' +
			e1.perSampleBiasMaxAbs.toExponential(2) +
			'; single 520 nm line per-sample bias ' +
			e1.singleLinePerSampleBias.toExponential(2) +
			' and per-pass bias ' +
			e1.singleLinePerPassBias.toExponential(2) +
			'.',
		E2:
			'Feasible flat-white/in-gamut targets project with dual residual ' +
			e2.feasibleFlatWhite.residuals.dualMaxAbs.toExponential(2) +
			' and zero Y residual; the 520 nm narrowband target is withheld outside the nonnegative basis cone (negative lobe ' +
			e2.infeasibleNarrowband.negativeLobeMagnitude.toExponential(2) +
			'), while the separately labeled display projection preserves Rec.709 Y to ' +
			Math.abs(e2.displayProjectionNarrowband.yPreservedResidual ?? 0).toExponential(2) +
			'. Negative-Y and zero-Y chromatic targets are withheld.',
		E3:
			'Observer Y, Rec.709 display Y and independent power are separate fields; flat-white residuals vs independent quadrature are ' +
			Math.abs(e3.flatWhite.observerResidual).toExponential(2) +
			' (observer) and ' +
			Math.abs(e3.flatWhite.displayResidual).toExponential(2) +
			' (display). Equal-power 540/650 nm lines differ by ' +
			e3.equalPower.observerYGap.toFixed(3) +
			' observer Y and ' +
			e3.equalPower.displayYGap.toFixed(3) +
			' display Y; equal-observer-Y and equal-display-Y pairs differ by ' +
			e3.equalObserverY.powerGap.toFixed(3) +
			' and ' +
			e3.equalDisplayY.powerGap.toFixed(3) +
			' in power.',
		E4:
			'Defensive mixture PDF minimum ' +
			e4.pdfMin.toExponential(2) +
			' (>0) with normalization residual ' +
			Math.abs(e4.normalizationResidual).toExponential(2) +
			' over unequal widths/counts. Power bias relative ' +
			e4.power.relativeBias.toExponential(2) +
			' (z=' +
			e4.power.zScore.toFixed(2) +
			'); importance variance ratio ' +
			e4.power.varianceRatioImportanceToUniform.toExponential(2) +
			' (reduction ' +
			e4.power.varianceReductionFactor.toFixed(1) +
			'x) on peaked spectrum.',
		E5:
			'Coupled bundle preserves marginal weights and lane means (max relative gap ' +
			e5.covariance.marginalMeanMaxRelativeGap.toFixed(4) +
			'); naive independent variance is ' +
			(100 * e5.covariance.naiveUnderestimateFraction).toFixed(1) +
			'% below coupled variance (max off-diagonal correlation ' +
			e5.covariance.maxOffDiagonalCorrelation.toFixed(3) +
			'). Incidence 41.15° produces ' +
			e5.divergence.tirCount +
			' TIR and ' +
			e5.divergence.transmittedCount +
			' transmitted lanes, ' +
			e5.divergence.branchCount +
			' post-interface branches, max transmitted spread ' +
			((e5.divergence.maxTransmittedAngleSpreadRad * 180) / Math.PI).toFixed(3) +
			'°.',
		E6:
			'Spectral-first Lambert matches Stage 4a exact events to ' +
			e6.lambert.stage4aExactResidual.toExponential(2) +
			' and reduces narrowband product error to ' +
			e6.lambert.relativeError.toFixed(4) +
			' (post-projection relative error). Coupled and Charlie U terms match exact events to ' +
			Math.max(e6.coupled.stage4aExactResidual, e6.charlie.stage4aExactResidual).toExponential(2) +
			' with spectral-product errors ' +
			e6.coupled.relativeError.toFixed(4) +
			' and ' +
			e6.charlie.relativeError.toFixed(4) +
			'. Metamer pairs keep equal incident power/dual (diff ' +
			e6.metamer.incidentPowerDiff.toExponential(2) +
			'/' +
			e6.metamer.incidentDualDiff.toExponential(2) +
			') while post-projection relative errors are ' +
			e6.metamer.lambertPostErrorA.toFixed(3) +
			'/' +
			e6.metamer.lambertPostErrorB.toFixed(3) +
			' (Lambert), ' +
			e6.metamer.coupledPostErrorA.toFixed(3) +
			'/' +
			e6.metamer.coupledPostErrorB.toFixed(3) +
			' (coupled), ' +
			e6.metamer.charliePostErrorA.toFixed(3) +
			'/' +
			e6.metamer.charliePostErrorB.toFixed(3) +
			' (Charlie); spectral-first gaps are ' +
			e6.metamer.lambertSpectralFirstRelativeGap.toFixed(3) +
			'/' +
			e6.metamer.coupledSpectralFirstRelativeGap.toFixed(3) +
			'/' +
			e6.metamer.charlieSpectralFirstRelativeGap.toFixed(3) +
			' relative, while post-projection gaps are ' +
			e6.metamer.lambertPostProjectionGap.toExponential(2) +
			'.',
		E7:
			'Neutral flat round-trip residual ' +
			e7.neutral.flatRoundTripResidual.toExponential(2) +
			' (integrated dual residual ' +
			e7.neutral.flatIntegratedDualResidual.toExponential(2) +
			'); coloured spectral-first vs independent quadrature relative error ' +
			e7.coloured.projectionErrorRelative.toExponential(2) +
			' with post-projection spectral-product error ' +
			e7.coloured.spectralProductRelativeError.toFixed(4) +
			'; BK7 and Cauchy prism sweeps monotonic with no inversion (' +
			((e7.dispersive.bk7Prism.redToVioletDeviationSpreadRad * 180) / Math.PI).toFixed(3) +
			'° spread); mixed dispersive+broadband reference relative error ' +
			e7.mixed.projectionErrorRelative.toExponential(2) +
			'. Monochromatic, equal-power and equal-Y controls are included.',
		E8:
			'Bounded 3-node spectral cavity converges in ' +
			e8.iterationsMax +
			' bounces (residual ' +
			e8.residualMax.toExponential(2) +
			') with spectral radius ' +
			e8.spectralRadiusMax.toFixed(4) +
			' and condition number ' +
			e8.conditionNumberMax.toFixed(3) +
			'. RGB-collapsed multi-bounce drifts from spectral by relative error ' +
			e8.maxRelativeError.toFixed(4) +
			' and saturation drift ' +
			e8.saturationDriftMax.toFixed(4) +
			'; per-node feedback gain max ' +
			Math.max(...e8.perNodeFeedbackGainMax).toFixed(3) +
			'. Production D1 is untouched.',
		E10:
			'Linear joint vs separate signed difference is ' +
			e10.linearMaxAbsDifference.toExponential(2) +
			' (exact signed cancellation); nonnegative display projection applied jointly vs per part differs by signed ' +
			JSON.stringify(e10.nonlinearSignedDifference) +
			' (max ' +
			(e10.nonlinearMaxAbsDifference ?? 0).toExponential(2) +
			'). Negative lobes are preserved without clamping.',
		E14:
			'Common-node join uses ' +
			e14.join.dualProjectionCount +
			' final dual projection at the eye; quadrature relative error vs independent reference converges ' +
			e14.quadratureConvergence.map((entry) => entry.relativeError.toExponential(2)).join(' -> ') +
			' for 32/64/128 nodes. RGB-boundary control error is ' +
			e14.comparison.relativeError.toFixed(4) +
			' (signed difference ' +
			JSON.stringify(e14.comparison.signedDifference) +
			') and hue error up to ' +
			e14.prismOrder.hueErrorMaxDeg.toFixed(1) +
			'° with ' +
			e14.prismOrder.circularOrderInversions +
			'/' +
			e14.prismOrder.circularOrderPairs +
			' circular prism-order inversions. Replay mean relative error ' +
			e14.replay.relativeErrorVsJoin.toExponential(2) +
			' (z=' +
			e14.replay.maxAbsZScore.toFixed(2) +
			') with one dual projection per sample.',
		E15:
			'Negative control retained as Exclude: per-wavelength clamp mean relative line error ' +
			e15.perWavelengthClamp.meanRelativeError.toFixed(4) +
			' with lost negative lobe mass ' +
			e15.perWavelengthClamp.lostNegativeLobeMagnitude.toExponential(2) +
			' and ' +
			e15.perWavelengthClamp.hueOrderInversions +
			'/' +
			e15.perWavelengthClamp.hueOrderPairs +
			' prism-order hue inversions. Fixed positive bins: 3 bins relative error ' +
			e15.fixedPositiveBins[0]!.meanRelativeError.toFixed(4) +
			', 64 bins ' +
			e15.fixedPositiveBins[e15.fixedPositiveBins.length - 1]!.meanRelativeError.toFixed(4) +
			'; 3-bin prism collapse pairs ' +
			e15.fixedPositiveBins[0]!.prismCollapsedPairs +
			' and max deviation error ' +
			e15.fixedPositiveBins[0]!.prismMaxDeviationErrorRad.toExponential(2) +
			' rad.',
	};

	return {
		stage: '4b',
		gates,
		e1,
		e2,
		e3,
		e4,
		e5,
		e6,
		e7,
		e8,
		e10,
		e14,
		e15,
		wetFilm,
		guards,
		obligations,
		limitations: [
			'Qualification is deterministic synthetic evidence, not the separately held independent acceptance package.',
			'Stage 3 transport, Stage 3b eye walk and Stage 3c compositing are not integrated; joint moments and bounded representations remain pure spectral contracts for downstream consumers.',
			'Wet film coverage stays self-contained in g4/spectral-wet.ts: G3 SurfaceShading has no film field, so material producer admission, optional field plumbing and real-fixture requalification are handed to Stage 4c.',
			'Multi-bounce is a bounded per-node radiosity experiment only; production D1 RGB exchange was not modified.',
			'Positive bins and per-wavelength clamping are excluded negative controls retained as measured evidence; they are not production conversion paths.',
			'No runtime timing, GPU residency or worker high-water measurement is claimed; quadrature node counts and kernel counts are deterministic operation counts.',
			'Stage 4b rows use signed spectral channels; negative dual channels on narrowband fields are valid and never gated on minResponse >= 0.',
		],
		downstreamHandoff: [
			'Stage 4c: U1 factorial comparison of separate RGB projection, physical-Y basis-consistent projection, spectral-first response and joint composition on matched fixtures.',
			'Stage 4c: E9 incumbent D1/G3 regression, E11 local vs propagated caustic colour, E12 bounded spectral projection + spectral-first composition decision, and E14 real-fixture dispersive suffix replay.',
			'Stage 4c: wet-film material admission (optional SurfaceShading wet metadata, producer binding, Stage 4a descriptor/moment extension and wet fixtures) using spectral-wet.ts as the exact C2 bridge.',
			'Stage 4c: U4 presentation and verification of coupled dielectric diffuse and Charlie sheen receivers on real material fixtures.',
		],
	};
}
