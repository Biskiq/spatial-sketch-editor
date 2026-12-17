/**
 * G4 Stage 4b · basis-consistent non-negative projection and infeasibility
 * diagnostics (E2, E10).
 *
 * Non-negative basis projection is defined only inside the non-negative cone
 * of the pinned partition-of-unity basis. Out-of-cone targets (for example
 * narrowband lines with negative dual lobes) are flagged and withheld, never
 * silently clamped or replaced by a fabricated spectrum. Display-only
 * projection preserves a positive unit-sum luminance row using the architecture
 * formula `Proj_r(v) = Y (v - m 1) / (Y - m)` and reports both Y metrics.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, basis } from '../transport/spectrum';
import {
	G4ContractError,
	freezeContract,
	isFiniteNumber,
	isNonNegativeFinite,
	isPlainObject,
	issue,
	type ValidationIssue,
} from './contract';
import {
	BASIS_SPAN_NM,
	OBSERVER_Y_WEIGHTS,
	REC709_Y_WEIGHTS,
	accumulateSpectralMoments,
	type SpectralRgb,
	type SpectralSample,
} from './spectral-moments';

const add = (issues: ValidationIssue[], path: string, code: string, message: string): void => {
	issues.push(issue(path, code, message));
};

function dot3(row: readonly [number, number, number], value: SpectralRgb): number {
	return row[0] * value[0] + row[1] * value[1] + row[2] * value[2];
}

function maxAbs(value: SpectralRgb): number {
	return Math.max(Math.abs(value[0]), Math.abs(value[1]), Math.abs(value[2]));
}

function validateDual(dual: unknown, path: string): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (
		!Array.isArray(dual) ||
		dual.length !== 3 ||
		!dual.every((component) => isFiniteNumber(component))
	) {
		add(issues, path, 'invalid-signed-dual', 'Signed dual target must be three finite numbers.');
	}
	return issues;
}

export type BasisPhotometricMetrics = {
	readonly yObserver: number;
	readonly yRec709: number;
	readonly radiometricPower: number;
	readonly basisReconstructedPower: number;
};

export type BasisNonNegativeProjection =
	| {
			readonly kind: 'basis-nonnegative-projection';
			readonly status: 'feasible';
			readonly reason: null;
			readonly withheld: false;
			readonly basisCoefficients: SpectralRgb;
			readonly signedDual: SpectralRgb;
			readonly projectedRgb: SpectralRgb;
			readonly photometric: BasisPhotometricMetrics;
			readonly residuals: {
				readonly dualMaxAbs: number;
				readonly yObserver: number;
				readonly yRec709: number;
				readonly radiometricPower: number | null;
			};
			readonly diagnostics: {
				readonly basisConeFeasible: true;
				readonly negativeBasisIndices: readonly number[];
				readonly minCoordinate: number;
				readonly clamped: false;
			};
	  }
	| {
			readonly kind: 'basis-nonnegative-projection';
			readonly status: 'infeasible';
			readonly reason: 'outside-nonnegative-basis-cone';
			readonly withheld: true;
			readonly basisCoefficients: null;
			readonly signedDual: SpectralRgb;
			readonly projectedRgb: null;
			readonly photometric: BasisPhotometricMetrics;
			readonly residuals: {
				readonly dualMaxAbs: number;
				readonly yObserver: number;
				readonly yRec709: number;
				readonly radiometricPower: number | null;
			};
			readonly diagnostics: {
				readonly basisConeFeasible: false;
				readonly negativeBasisIndices: readonly number[];
				readonly minCoordinate: number;
				readonly negativeLobeMagnitude: number;
				readonly clamped: false;
				readonly fabricatedSpectrum: false;
			};
	  };

/**
 * Basis-consistent non-negative spectral projection. Feasible targets return
 * their nonnegative basis coefficients (which equal the signed dual triple
 * inside the cone) and residuals. Infeasible targets are withheld with explicit
 * negative-lobe diagnostics; no clamped spectrum is fabricated.
 */
export function projectNonNegativeBasis(target: {
	readonly dual: unknown;
	readonly radiometricPower?: number;
}): BasisNonNegativeProjection {
	const issues = validateDual(target.dual, '$.dual');
	if (target.radiometricPower !== undefined && !isNonNegativeFinite(target.radiometricPower)) {
		add(
			issues,
			'$.radiometricPower',
			'invalid-radiometric-power',
			'Radiometric power must be finite and nonnegative.',
		);
	}
	if (issues.length) throw new G4ContractError('BasisNonNegativeProjection', issues);
	const dual = target.dual as SpectralRgb;
	const independentPower = target.radiometricPower;
	const basisPower =
		dual[0] * BASIS_SPAN_NM[0] + dual[1] * BASIS_SPAN_NM[1] + dual[2] * BASIS_SPAN_NM[2];
	const minCoordinate = Math.min(dual[0], dual[1], dual[2]);
	const negativeBasisIndices: number[] = [];
	for (let index = 0; index < 3; index++) {
		if (dual[index]! < 0) negativeBasisIndices.push(index);
	}
	const photometric: BasisPhotometricMetrics = {
		yObserver: dot3(OBSERVER_Y_WEIGHTS, dual),
		yRec709: dot3(REC709_Y_WEIGHTS, dual),
		radiometricPower: independentPower ?? basisPower,
		basisReconstructedPower: basisPower,
	};
	if (negativeBasisIndices.length > 0) {
		const negativeLobeMagnitude = negativeBasisIndices.reduce(
			(sum, index) => sum + Math.abs(dual[index]!),
			0,
		);
		return freezeContract<BasisNonNegativeProjection>({
			kind: 'basis-nonnegative-projection',
			status: 'infeasible',
			reason: 'outside-nonnegative-basis-cone',
			withheld: true,
			basisCoefficients: null,
			signedDual: [dual[0], dual[1], dual[2]],
			projectedRgb: null,
			photometric,
			residuals: {
				dualMaxAbs: maxAbs(dual),
				yObserver: photometric.yObserver,
				yRec709: photometric.yRec709,
				radiometricPower: independentPower === undefined ? null : basisPower - independentPower,
			},
			diagnostics: {
				basisConeFeasible: false,
				negativeBasisIndices,
				minCoordinate,
				negativeLobeMagnitude,
				clamped: false,
				fabricatedSpectrum: false,
			},
		});
	}
	const coefficients: SpectralRgb = [dual[0], dual[1], dual[2]];
	return freezeContract<BasisNonNegativeProjection>({
		kind: 'basis-nonnegative-projection',
		status: 'feasible',
		reason: null,
		withheld: false,
		basisCoefficients: coefficients,
		signedDual: [dual[0], dual[1], dual[2]],
		projectedRgb: coefficients,
		photometric,
		residuals: {
			dualMaxAbs: 0,
			yObserver: 0,
			yRec709: 0,
			radiometricPower: independentPower === undefined ? null : basisPower - independentPower,
		},
		diagnostics: {
			basisConeFeasible: true,
			negativeBasisIndices,
			minCoordinate,
			clamped: false,
		},
	});
}

/** Evaluate the basis-reconstructed spectrum `s(λ) = Σ dual_j b_j(λ)`. */
export function evaluateBasisSpectrum(dual: SpectralRgb, wavelengthNm: number): number {
	const issues = validateDual(dual, '$.dual');
	if (
		!isFiniteNumber(wavelengthNm) ||
		wavelengthNm < LAMBDA_MIN_NM ||
		wavelengthNm > LAMBDA_MAX_NM
	) {
		add(
			issues,
			'$.wavelengthNm',
			'wavelength-out-of-range',
			'Wavelength must lie in the pinned 380–780 nm domain.',
		);
	}
	if (issues.length) throw new G4ContractError('BasisSpectrum', issues);
	const b = basis(wavelengthNm);
	return dual[0] * b[0] + dual[1] * b[1] + dual[2] * b[2];
}

export type DisplayProjectionMetric = 'rec709-display' | 'observer-cie1931';

export type NonNegativeDisplayProjection =
	| {
			readonly kind: 'nonnegative-display-projection';
			readonly status: 'feasible';
			readonly reason: null;
			readonly withheld: false;
			readonly metric: DisplayProjectionMetric;
			readonly inputDual: SpectralRgb;
			readonly projectedRgb: SpectralRgb;
			readonly yPre: number;
			readonly yPost: number;
			readonly yPreservedResidual: number;
			readonly yObserverPre: number;
			readonly yObserverPost: number;
			readonly yRec709Pre: number;
			readonly yRec709Post: number;
			readonly minComponent: number;
			readonly projectedMin: number;
			readonly basisConeFeasible: boolean;
			readonly clamped: boolean;
			readonly maxChannelChange: number;
			readonly relativeChannelChange: number;
	  }
	| {
			readonly kind: 'nonnegative-display-projection';
			readonly status: 'infeasible';
			readonly reason: 'negative-target-luminance' | 'zero-luminance-nonzero-chroma';
			readonly withheld: true;
			readonly metric: DisplayProjectionMetric;
			readonly inputDual: SpectralRgb;
			readonly projectedRgb: null;
			readonly yPre: number;
			readonly yPost: null;
			readonly yPreservedResidual: null;
			readonly yObserverPre: number;
			readonly yObserverPost: null;
			readonly yRec709Pre: number;
			readonly yRec709Post: null;
			readonly minComponent: number;
			readonly projectedMin: null;
			readonly basisConeFeasible: false;
			readonly clamped: false;
			readonly maxChannelChange: null;
			readonly relativeChannelChange: null;
			readonly diagnostics: {
				readonly maxAbsDual: number;
				readonly blackIsOnlyYPreserving: boolean;
				readonly lostLuminance: number;
			};
	  };

/**
 * Project a signed dual target onto the nonnegative display simplex while
 * preserving one positive unit-sum luminance row. Infeasible negative or
 * zero-luminance chromatic targets are withheld.
 */
export function projectDisplayNonNegative(
	target: { readonly dual: unknown },
	metric: DisplayProjectionMetric = 'rec709-display',
): NonNegativeDisplayProjection {
	const issues = validateDual(target.dual, '$.dual');
	if (metric !== 'rec709-display' && metric !== 'observer-cie1931') {
		add(issues, '$.metric', 'unknown-projection-metric', 'Unknown luminance projection metric.');
	}
	if (issues.length) throw new G4ContractError('NonNegativeDisplayProjection', issues);
	const dual = target.dual as SpectralRgb;
	const row = metric === 'rec709-display' ? REC709_Y_WEIGHTS : OBSERVER_Y_WEIGHTS;
	const yPre = dot3(row, dual);
	const minComponent = Math.min(dual[0], dual[1], dual[2]);
	const yObserverPre = dot3(OBSERVER_Y_WEIGHTS, dual);
	const yRec709Pre = dot3(REC709_Y_WEIGHTS, dual);
	const maxAbsDual = maxAbs(dual);
	if (yPre < 0) {
		return freezeContract<NonNegativeDisplayProjection>({
			kind: 'nonnegative-display-projection',
			status: 'infeasible',
			reason: 'negative-target-luminance',
			withheld: true,
			metric,
			inputDual: [dual[0], dual[1], dual[2]],
			projectedRgb: null,
			yPre,
			yPost: null,
			yPreservedResidual: null,
			yObserverPre,
			yObserverPost: null,
			yRec709Pre,
			yRec709Post: null,
			minComponent,
			projectedMin: null,
			basisConeFeasible: false,
			clamped: false,
			maxChannelChange: null,
			relativeChannelChange: null,
			diagnostics: {
				maxAbsDual,
				blackIsOnlyYPreserving: false,
				lostLuminance: yPre,
			},
		});
	}
	if (yPre === 0) {
		if (maxAbsDual === 0) {
			return freezeContract<NonNegativeDisplayProjection>({
				kind: 'nonnegative-display-projection',
				status: 'feasible',
				reason: null,
				withheld: false,
				metric,
				inputDual: [0, 0, 0],
				projectedRgb: [0, 0, 0],
				yPre: 0,
				yPost: 0,
				yPreservedResidual: 0,
				yObserverPre,
				yObserverPost: yObserverPre,
				yRec709Pre,
				yRec709Post: yRec709Pre,
				minComponent,
				projectedMin: 0,
				basisConeFeasible: minComponent >= 0,
				clamped: false,
				maxChannelChange: 0,
				relativeChannelChange: 0,
			});
		}
		return freezeContract<NonNegativeDisplayProjection>({
			kind: 'nonnegative-display-projection',
			status: 'infeasible',
			reason: 'zero-luminance-nonzero-chroma',
			withheld: true,
			metric,
			inputDual: [dual[0], dual[1], dual[2]],
			projectedRgb: null,
			yPre: 0,
			yPost: null,
			yPreservedResidual: null,
			yObserverPre,
			yObserverPost: null,
			yRec709Pre,
			yRec709Post: null,
			minComponent,
			projectedMin: null,
			basisConeFeasible: false,
			clamped: false,
			maxChannelChange: null,
			relativeChannelChange: null,
			diagnostics: {
				maxAbsDual,
				blackIsOnlyYPreserving: true,
				lostLuminance: yPre,
			},
		});
	}
	let projected: SpectralRgb;
	let clamped = false;
	if (minComponent >= 0) {
		projected = [dual[0], dual[1], dual[2]];
	} else {
		clamped = true;
		const denominator = yPre - minComponent;
		projected = [
			(yPre * (dual[0] - minComponent)) / denominator,
			(yPre * (dual[1] - minComponent)) / denominator,
			(yPre * (dual[2] - minComponent)) / denominator,
		];
	}
	const yPost = dot3(row, projected);
	const maxChannelChange = Math.max(
		Math.abs(projected[0] - dual[0]),
		Math.abs(projected[1] - dual[1]),
		Math.abs(projected[2] - dual[2]),
	);
	return freezeContract<NonNegativeDisplayProjection>({
		kind: 'nonnegative-display-projection',
		status: 'feasible',
		reason: null,
		withheld: false,
		metric,
		inputDual: [dual[0], dual[1], dual[2]],
		projectedRgb: [projected[0], projected[1], projected[2]],
		yPre,
		yPost,
		yPreservedResidual: yPost - yPre,
		yObserverPre,
		yObserverPost: dot3(OBSERVER_Y_WEIGHTS, projected),
		yRec709Pre,
		yRec709Post: dot3(REC709_Y_WEIGHTS, projected),
		minComponent,
		projectedMin: Math.min(projected[0], projected[1], projected[2]),
		basisConeFeasible: minComponent >= 0,
		clamped,
		maxChannelChange,
		relativeChannelChange: maxChannelChange / Math.max(maxAbsDual, 1e-30),
	});
}

export type JointFieldProjectionComparison = {
	readonly kind: 'joint-vs-separate-field-projection';
	readonly jointRawSigned: SpectralRgb;
	readonly separateRawSignedSum: SpectralRgb;
	readonly linearSignedDifference: SpectralRgb;
	readonly linearMaxAbsDifference: number;
	readonly jointDisplayProjection: NonNegativeDisplayProjection;
	readonly separateDisplayProjections: readonly {
		readonly id: string;
		readonly projection: NonNegativeDisplayProjection;
	}[];
	readonly separateDisplaySum: SpectralRgb | null;
	readonly nonlinearSignedDifference: SpectralRgb | null;
	readonly nonlinearMaxAbsDifference: number | null;
	readonly negativeLobesPreserved: boolean;
	readonly clamped: false;
};

/**
 * Compare one joint projection of the combined field against separate
 * per-field projections. The linear comparison preserves signed differences
 * exactly; the nonnegative display comparison exposes the nonlinear bias of
 * summing separately projected fields.
 */
export function compareJointAndSeparateFieldProjection(
	parts: readonly { readonly id: string; readonly samples: readonly SpectralSample[] }[],
): JointFieldProjectionComparison {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(parts) || parts.length === 0) {
		add(issues, '$.parts', 'empty-projection-parts', 'At least one field part is required.');
	}
	if (issues.length) throw new G4ContractError('JointFieldProjection', issues);
	const jointSamples: SpectralSample[] = [];
	const seenIds = new Set<string>();
	for (let index = 0; index < parts.length; index++) {
		const part = parts[index]!;
		if (!isPlainObject(part) || typeof part.id !== 'string' || part.id.length === 0) {
			issues.push(issue(`$.parts[${index}].id`, 'invalid-part-id', 'Part id must be nonempty.'));
		} else if (seenIds.has(part.id)) {
			issues.push(
				issue(`$.parts[${index}].id`, 'duplicate-part-id', `Duplicate part id "${part.id}".`),
			);
		} else {
			seenIds.add(part.id);
		}
		jointSamples.push(...part.samples);
	}
	if (issues.length) throw new G4ContractError('JointFieldProjection', issues);
	const jointMoments = accumulateSpectralMoments(jointSamples);
	const separate = parts.map((part) => ({
		id: part.id,
		moments: accumulateSpectralMoments(part.samples),
	}));
	const separateSum: [number, number, number] = [0, 0, 0];
	for (const entry of separate) {
		separateSum[0] += entry.moments.dual[0];
		separateSum[1] += entry.moments.dual[1];
		separateSum[2] += entry.moments.dual[2];
	}
	const separateRaw: SpectralRgb = [separateSum[0], separateSum[1], separateSum[2]];
	const linearDifference: SpectralRgb = [
		jointMoments.dual[0] - separateRaw[0],
		jointMoments.dual[1] - separateRaw[1],
		jointMoments.dual[2] - separateRaw[2],
	];
	const jointDisplayProjection = projectDisplayNonNegative(
		{ dual: jointMoments.dual },
		'rec709-display',
	);
	const separateDisplayProjections = separate.map((entry) => ({
		id: entry.id,
		projection: projectDisplayNonNegative({ dual: entry.moments.dual }, 'rec709-display'),
	}));
	let separateDisplaySum: SpectralRgb | null = null;
	let nonlinearSignedDifference: SpectralRgb | null = null;
	let nonlinearMaxAbsDifference: number | null = null;
	if (
		jointDisplayProjection.status === 'feasible' &&
		separateDisplayProjections.every((entry) => entry.projection.status === 'feasible')
	) {
		const sum: [number, number, number] = [0, 0, 0];
		for (const entry of separateDisplayProjections) {
			if (entry.projection.status !== 'feasible') continue;
			sum[0] += entry.projection.projectedRgb[0];
			sum[1] += entry.projection.projectedRgb[1];
			sum[2] += entry.projection.projectedRgb[2];
		}
		separateDisplaySum = [sum[0], sum[1], sum[2]];
		const joint = jointDisplayProjection.projectedRgb;
		nonlinearSignedDifference = [joint[0] - sum[0], joint[1] - sum[1], joint[2] - sum[2]];
		nonlinearMaxAbsDifference = maxAbs(nonlinearSignedDifference);
	}
	return freezeContract<JointFieldProjectionComparison>({
		kind: 'joint-vs-separate-field-projection',
		jointRawSigned: jointMoments.dual,
		separateRawSignedSum: separateRaw,
		linearSignedDifference: linearDifference,
		linearMaxAbsDifference: maxAbs(linearDifference),
		jointDisplayProjection,
		separateDisplayProjections,
		separateDisplaySum,
		nonlinearSignedDifference,
		nonlinearMaxAbsDifference,
		negativeLobesPreserved:
			jointMoments.dual[0] < 0 || jointMoments.dual[1] < 0 || jointMoments.dual[2] < 0,
		clamped: false,
	});
}
