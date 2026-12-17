/**
 * G4 Stage 4b · signed linear spectral moments and metric accounting.
 *
 * E1/E3/E10 contract: accumulate signed linear moments against the pinned G3
 * dual projection weights with zero clamping, and keep the CIE 1931 2°
 * observer luminance, linear Rec.709 display luminance and independent
 * radiometric power integral explicitly separate. Clamping modes exist only as
 * measured negative controls; the default path never clamps a score, sample or
 * pass.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, basis, projection } from '../transport/spectrum';
import {
	G4ContractError,
	freezeContract,
	isFiniteNumber,
	isNonNegativeFinite,
	isPlainObject,
	issue,
	type ValidationIssue,
} from './contract';

export const SPECTRAL_MIN_NM = LAMBDA_MIN_NM;
export const SPECTRAL_MAX_NM = LAMBDA_MAX_NM;
export const SPECTRAL_WIDTH_NM = LAMBDA_MAX_NM - LAMBDA_MIN_NM;

/** Pinned observer CIE 1931 2° photometric row against the dual moments. */
export const OBSERVER_Y_WEIGHTS = [0.279445447, 0.66446484, 0.056089712] as const;
/** Incumbent linear Rec.709 display luminance row. */
export const REC709_Y_WEIGHTS = [0.2126, 0.7152, 0.0722] as const;
/** Exact integrals of the three partition-of-unity basis functions, in nm. */
export const BASIS_SPAN_NM = [195, 90, 115] as const;

export type SpectralRgb = readonly [number, number, number];

export type SpectralSample = {
	readonly wavelengthNm: number;
	readonly measure: number;
};

export type SpectralMoments = {
	readonly kind: 'signed-linear-dual-moments';
	readonly power: number;
	readonly dual: SpectralRgb;
	readonly basis: SpectralRgb;
	readonly basisDual: readonly [SpectralRgb, SpectralRgb, SpectralRgb];
	readonly sampleCount: number;
	readonly clamping: 'none';
};

export type SpectralProjectionMode =
	| 'unclamped'
	| 'per-score-clamped'
	| 'per-sample-clamped'
	| 'per-pass-clamped';

export type SpectralProjectionResult = {
	readonly kind: 'spectral-projection';
	readonly mode: SpectralProjectionMode;
	readonly clamping: 'none' | 'per-score' | 'per-sample' | 'per-pass';
	readonly power: number;
	readonly dual: SpectralRgb;
	readonly negativeWeightSampleCount: number;
	readonly clampedChannelCount: number;
};

export type SpectralAccounting = {
	readonly kind: 'spectral-accounting';
	/** Independent radiometric integral ∫ Φ(λ) dλ, measured before projection. */
	readonly radiometricPower: number;
	/** CIE 1931 2° observer luminance from the pinned observer row. */
	readonly yObserver: number;
	/** Incumbent linear Rec.709 display luminance from projected coefficients. */
	readonly yRec709: number;
	readonly signedDual: SpectralRgb;
	readonly basis: SpectralRgb;
	readonly basisDual: readonly [SpectralRgb, SpectralRgb, SpectralRgb];
	readonly basisReconstructedPower: number;
	readonly sampleCount: number;
};

const add = (issues: ValidationIssue[], path: string, code: string, message: string): void => {
	issues.push(issue(path, code, message));
};

function dot3(row: readonly [number, number, number], value: SpectralRgb): number {
	return row[0] * value[0] + row[1] * value[1] + row[2] * value[2];
}

function clampChannel(value: number): number {
	return value < 0 ? 0 : value;
}

/** Validate one spectral measure sample (wavelength inside 380–780 nm). */
export function validateSpectralSamples(samples: unknown, path = '$.samples'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(samples)) {
		add(issues, path, 'invalid-spectral-samples', 'Spectral samples must be an array.');
		return issues;
	}
	for (let index = 0; index < samples.length; index++) {
		const samplePath = `${path}[${index}]`;
		const sample = samples[index];
		if (!isPlainObject(sample)) {
			add(issues, samplePath, 'invalid-spectral-sample', 'Sample must be a plain object.');
			continue;
		}
		if (
			!isFiniteNumber(sample.wavelengthNm) ||
			sample.wavelengthNm < LAMBDA_MIN_NM ||
			sample.wavelengthNm > LAMBDA_MAX_NM
		) {
			add(
				issues,
				`${samplePath}.wavelengthNm`,
				'wavelength-out-of-range',
				'Wavelength must lie in the pinned 380–780 nm domain.',
			);
		}
		if (!isNonNegativeFinite(sample.measure)) {
			add(
				issues,
				`${samplePath}.measure`,
				'invalid-spectral-measure',
				'Spectral measure must be finite and nonnegative.',
			);
		}
	}
	return issues;
}

function assertSamples(samples: readonly SpectralSample[]): readonly SpectralSample[] {
	const issues = validateSpectralSamples(samples);
	if (issues.length) throw new G4ContractError('SpectralSamples', issues);
	return samples;
}

/** One deterministic midpoint quadrature sample list over an interval. */
export function sampleSpectrumFunction(
	evaluator: (wavelengthNm: number) => number,
	options: {
		readonly stepNm?: number;
		readonly minNm?: number;
		readonly maxNm?: number;
	} = {},
): readonly SpectralSample[] {
	const stepNm = options.stepNm ?? 0.25;
	const minNm = options.minNm ?? LAMBDA_MIN_NM;
	const maxNm = options.maxNm ?? LAMBDA_MAX_NM;
	const issues: ValidationIssue[] = [];
	if (!isFiniteNumber(stepNm) || stepNm <= 0) {
		add(
			issues,
			'$.stepNm',
			'invalid-quadrature-step',
			'Quadrature step must be positive and finite.',
		);
	}
	if (!isFiniteNumber(minNm) || minNm < LAMBDA_MIN_NM || minNm >= LAMBDA_MAX_NM) {
		add(
			issues,
			'$.minNm',
			'wavelength-out-of-range',
			'Quadrature minimum lies outside 380–780 nm.',
		);
	}
	if (!isFiniteNumber(maxNm) || maxNm > LAMBDA_MAX_NM || maxNm <= LAMBDA_MIN_NM) {
		add(
			issues,
			'$.maxNm',
			'wavelength-out-of-range',
			'Quadrature maximum lies outside 380–780 nm.',
		);
	}
	if (Number.isFinite(minNm) && Number.isFinite(maxNm) && maxNm <= minNm) {
		add(issues, '$.maxNm', 'invalid-quadrature-range', 'Quadrature maximum must exceed minimum.');
	}
	const count =
		Number.isFinite(stepNm) && stepNm > 0 && Number.isFinite(minNm) && Number.isFinite(maxNm)
			? Math.ceil((maxNm - minNm) / stepNm)
			: 0;
	if (count > 1_000_000) {
		add(issues, '$.stepNm', 'quadrature-too-fine', 'Quadrature would exceed one million samples.');
	}
	if (issues.length) throw new G4ContractError('SpectralQuadrature', issues);
	const samples: SpectralSample[] = [];
	for (let boundary = minNm; boundary < maxNm - 1e-12; boundary += stepNm) {
		const upper = Math.min(maxNm, boundary + stepNm);
		const width = upper - boundary;
		const wavelengthNm = boundary + width / 2;
		const value = evaluator(wavelengthNm);
		if (!isNonNegativeFinite(value)) {
			throw new G4ContractError('SpectralQuadrature', [
				issue(
					'$.evaluator',
					'invalid-spectrum-value',
					`Spectrum value at ${wavelengthNm} nm must be finite and nonnegative.`,
				),
			]);
		}
		samples.push({ wavelengthNm, measure: value * width });
	}
	return freezeContract(samples);
}

/**
 * Accumulate signed linear dual moments. No score, sample or pass is clamped:
 * negative dual weights produce signed channel moments even for nonnegative
 * physical spectra.
 */
export function accumulateSpectralMoments(samples: readonly SpectralSample[]): SpectralMoments {
	const validSamples = assertSamples(samples);
	let power = 0;
	const dual = [0, 0, 0];
	const basisSum = [0, 0, 0];
	const basisDual: [number[], number[], number[]] = [
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
	];
	for (const sample of validSamples) {
		const b = basis(sample.wavelengthNm);
		const w = projection(sample.wavelengthNm);
		power += sample.measure;
		for (let j = 0; j < 3; j++) {
			basisSum[j]! += sample.measure * b[j]!;
			for (let k = 0; k < 3; k++) {
				basisDual[j]![k]! += sample.measure * b[j]! * w[k]!;
			}
		}
		for (let k = 0; k < 3; k++) dual[k]! += sample.measure * w[k]!;
	}
	return freezeContract<SpectralMoments>({
		kind: 'signed-linear-dual-moments',
		power,
		dual: [dual[0]!, dual[1]!, dual[2]!],
		basis: [basisSum[0]!, basisSum[1]!, basisSum[2]!],
		basisDual: [
			[basisDual[0][0]!, basisDual[0][1]!, basisDual[0][2]!],
			[basisDual[1][0]!, basisDual[1][1]!, basisDual[1][2]!],
			[basisDual[2][0]!, basisDual[2][1]!, basisDual[2][2]!],
		],
		sampleCount: validSamples.length,
		clamping: 'none',
	});
}

/** Integrate a nonnegative continuous spectrum with midpoint quadrature. */
export function integrateSpectralFunction(
	evaluator: (wavelengthNm: number) => number,
	options: {
		readonly stepNm?: number;
		readonly minNm?: number;
		readonly maxNm?: number;
	} = {},
): SpectralMoments {
	return accumulateSpectralMoments(sampleSpectrumFunction(evaluator, options));
}

/**
 * Project spectral samples with a selected clamping policy. `unclamped` is the
 * qualified path; all clamped modes are negative controls only.
 */
export function projectSpectralSamples(
	samples: readonly SpectralSample[],
	mode: SpectralProjectionMode = 'unclamped',
): SpectralProjectionResult {
	const validSamples = assertSamples(samples);
	const dual = [0, 0, 0];
	let power = 0;
	let negativeWeightSampleCount = 0;
	let clampedChannelCount = 0;
	for (const sample of validSamples) {
		const w = projection(sample.wavelengthNm);
		power += sample.measure;
		if (w[0] < 0 || w[1] < 0 || w[2] < 0) negativeWeightSampleCount++;
		for (let c = 0; c < 3; c++) {
			const contribution = sample.measure * w[c]!;
			if (mode === 'per-score-clamped' || mode === 'per-sample-clamped') {
				if (contribution < 0) clampedChannelCount++;
				dual[c]! += clampChannel(contribution);
			} else {
				dual[c]! += contribution;
			}
		}
	}
	if (mode === 'per-pass-clamped') {
		for (let c = 0; c < 3; c++) {
			if (dual[c]! < 0) clampedChannelCount++;
			dual[c] = clampChannel(dual[c]!);
		}
	}
	const clamping: SpectralProjectionResult['clamping'] =
		mode === 'unclamped'
			? 'none'
			: mode === 'per-score-clamped'
				? 'per-score'
				: mode === 'per-sample-clamped'
					? 'per-sample'
					: 'per-pass';
	return freezeContract<SpectralProjectionResult>({
		kind: 'spectral-projection',
		mode,
		clamping,
		power,
		dual: [dual[0]!, dual[1]!, dual[2]!],
		negativeWeightSampleCount,
		clampedChannelCount: clamping === 'none' ? 0 : clampedChannelCount,
	});
}

/**
 * Separate photometric/radiometric accounting from signed moments. Observer
 * luminance uses the CIE 1931 2° row; display luminance uses Rec.709; power is
 * the independent pre-projection integral.
 */
export function spectralAccountingFromMoments(moments: SpectralMoments): SpectralAccounting {
	return freezeContract<SpectralAccounting>({
		kind: 'spectral-accounting',
		radiometricPower: moments.power,
		yObserver: dot3(OBSERVER_Y_WEIGHTS, moments.dual),
		yRec709: dot3(REC709_Y_WEIGHTS, moments.dual),
		signedDual: moments.dual,
		basis: moments.basis,
		basisDual: moments.basisDual,
		basisReconstructedPower:
			moments.dual[0] * BASIS_SPAN_NM[0] +
			moments.dual[1] * BASIS_SPAN_NM[1] +
			moments.dual[2] * BASIS_SPAN_NM[2],
		sampleCount: moments.sampleCount,
	});
}

export function spectralAccountingFromSamples(
	samples: readonly SpectralSample[],
): SpectralAccounting {
	return spectralAccountingFromMoments(accumulateSpectralMoments(samples));
}

/** Signed difference between an observed and reference RGB triple. */
export function signedChannelDifference(actual: SpectralRgb, reference: SpectralRgb): SpectralRgb {
	return freezeContract<SpectralRgb>([
		actual[0] - reference[0],
		actual[1] - reference[1],
		actual[2] - reference[2],
	]);
}

export function maxAbsChannel(value: SpectralRgb): number {
	return Math.max(Math.abs(value[0]), Math.abs(value[1]), Math.abs(value[2]));
}
