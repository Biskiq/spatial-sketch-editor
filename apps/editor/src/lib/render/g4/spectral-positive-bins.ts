/**
 * G4 Stage 4b · excluded negative control for universal positive-bin
 * conversion and per-wavelength clamping (E15).
 *
 * Fixed equal-width positive bins quantize wavelengths to bin centres and
 * multiply by nonnegative clamped dual weights; per-wavelength clamping zeroes
 * every negative dual lobe. Both guarantee nonnegative output only by losing
 * signed gamut information, quantizing prism dispersion order and biasing
 * narrowband spectral lines. This module exists solely to measure that loss.
 */
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, projection } from '../transport/spectrum';
import {
	G4ContractError,
	freezeContract,
	isFiniteNumber,
	isPositiveInteger,
	issue,
	type ValidationIssue,
} from './contract';
import { validateSpectralSamples, type SpectralRgb, type SpectralSample } from './spectral-moments';
import { tracePrism, type PrismTraceOptions } from './spectral-references';

const WIDTH_NM = LAMBDA_MAX_NM - LAMBDA_MIN_NM;

export type PositiveBinProjection = {
	readonly kind: 'positive-bin-projection';
	readonly mode: 'fixed-positive-bins';
	readonly binCount: number;
	readonly binWidthNm: number;
	readonly power: number;
	readonly rgb: SpectralRgb;
	readonly binPowers: readonly number[];
	readonly binCentresNm: readonly number[];
	readonly nonnegative: true;
};

export type PerWavelengthClampProjection = {
	readonly kind: 'per-wavelength-clamp-projection';
	readonly mode: 'per-wavelength-clamp';
	readonly power: number;
	readonly rgb: SpectralRgb;
	readonly lostNegativeLobeMagnitude: number;
	readonly negativeLobeSampleCount: number;
	readonly nonnegative: true;
};

export type BinQuantization = {
	readonly kind: 'bin-quantization';
	readonly wavelengthNm: number;
	readonly binCount: number;
	readonly binWidthNm: number;
	readonly binIndex: number;
	readonly centreNm: number;
	readonly offsetNm: number;
};

export type PrismBinQuantizationLine = {
	readonly wavelengthNm: number;
	readonly binIndex: number;
	readonly binCentreNm: number;
	readonly exactDeviationRad: number | null;
	readonly quantizedDeviationRad: number | null;
	readonly quantizationErrorRad: number | null;
};

export type PrismBinQuantization = {
	readonly kind: 'prism-bin-quantization';
	readonly binCount: number;
	readonly binWidthNm: number;
	readonly lines: readonly PrismBinQuantizationLine[];
	readonly collapsedPairs: number;
	readonly strictOrderInversions: number;
	readonly maxDeviationErrorRad: number;
	readonly note: string;
};

function validateSamples(samples: readonly SpectralSample[]): void {
	const issues = validateSpectralSamples(samples);
	if (issues.length) throw new G4ContractError('PositiveBinProjection', issues);
}

function validateBinCount(binCount: number): void {
	if (!isPositiveInteger(binCount) || binCount > 512) {
		throw new G4ContractError('PositiveBinProjection', [
			issue('$.binCount', 'invalid-bin-count', 'Bin count must be a positive integer up to 512.'),
		]);
	}
}

/** Quantize one wavelength to its fixed equal-width bin centre. */
export function quantizeWavelengthToBin(wavelengthNm: number, binCount: number): BinQuantization {
	const issues: ValidationIssue[] = [];
	if (
		!isFiniteNumber(wavelengthNm) ||
		wavelengthNm < LAMBDA_MIN_NM ||
		wavelengthNm > LAMBDA_MAX_NM
	) {
		issues.push(
			issue(
				'$.wavelengthNm',
				'wavelength-out-of-range',
				'Wavelength must lie in the pinned 380–780 nm domain.',
			),
		);
	}
	if (!isPositiveInteger(binCount) || binCount > 512) {
		issues.push(
			issue('$.binCount', 'invalid-bin-count', 'Bin count must be a positive integer up to 512.'),
		);
	}
	if (issues.length) throw new G4ContractError('BinQuantization', issues);
	const binWidthNm = WIDTH_NM / binCount;
	const binIndex = Math.min(
		binCount - 1,
		Math.floor(((wavelengthNm - LAMBDA_MIN_NM) / WIDTH_NM) * binCount),
	);
	const centreNm = LAMBDA_MIN_NM + (binIndex + 0.5) * binWidthNm;
	return freezeContract<BinQuantization>({
		kind: 'bin-quantization',
		wavelengthNm,
		binCount,
		binWidthNm,
		binIndex,
		centreNm,
		offsetNm: wavelengthNm - centreNm,
	});
}

/** Fixed positive-bin conversion: guaranteed nonnegative, wavelength quantized. */
export function projectFixedPositiveBins(
	samples: readonly SpectralSample[],
	binCount: number,
): PositiveBinProjection {
	validateBinCount(binCount);
	validateSamples(samples);
	const binWidthNm = WIDTH_NM / binCount;
	const binPowers = new Array<number>(binCount).fill(0);
	const binCentresNm = Array.from(
		{ length: binCount },
		(_, index) => LAMBDA_MIN_NM + (index + 0.5) * binWidthNm,
	);
	let power = 0;
	for (const sample of samples) {
		const binIndex = Math.min(
			binCount - 1,
			Math.floor(((sample.wavelengthNm - LAMBDA_MIN_NM) / WIDTH_NM) * binCount),
		);
		binPowers[binIndex]! += sample.measure;
		power += sample.measure;
	}
	const rgb = [0, 0, 0];
	for (let index = 0; index < binCount; index++) {
		const centre = binCentresNm[index]!;
		const w = projection(centre);
		const weight = Math.max(0, w[0]);
		const weightG = Math.max(0, w[1]);
		const weightB = Math.max(0, w[2]);
		rgb[0]! += binPowers[index]! * weight;
		rgb[1]! += binPowers[index]! * weightG;
		rgb[2]! += binPowers[index]! * weightB;
	}
	return freezeContract<PositiveBinProjection>({
		kind: 'positive-bin-projection',
		mode: 'fixed-positive-bins',
		binCount,
		binWidthNm,
		power,
		rgb: [rgb[0]!, rgb[1]!, rgb[2]!],
		binPowers,
		binCentresNm,
		nonnegative: true,
	});
}

/** Per-wavelength clamp: zeroes every negative dual weight before summing. */
export function projectPerWavelengthClamp(
	samples: readonly SpectralSample[],
): PerWavelengthClampProjection {
	validateSamples(samples);
	const rgb = [0, 0, 0];
	let power = 0;
	let lostNegativeLobeMagnitude = 0;
	let negativeLobeSampleCount = 0;
	for (const sample of samples) {
		const w = projection(sample.wavelengthNm);
		power += sample.measure;
		let sampleNegative = false;
		for (let c = 0; c < 3; c++) {
			if (w[c]! < 0) {
				lostNegativeLobeMagnitude += sample.measure * Math.abs(w[c]!);
				sampleNegative = true;
			}
			rgb[c]! += sample.measure * Math.max(0, w[c]!);
		}
		if (sampleNegative) negativeLobeSampleCount++;
	}
	return freezeContract<PerWavelengthClampProjection>({
		kind: 'per-wavelength-clamp-projection',
		mode: 'per-wavelength-clamp',
		power,
		rgb: [rgb[0]!, rgb[1]!, rgb[2]!],
		lostNegativeLobeMagnitude,
		negativeLobeSampleCount,
		nonnegative: true,
	});
}

/** Prism deviation quantization and order-collapse witness across bin counts. */
export function quantizePrismOrder(
	wavelengthsNm: readonly number[],
	binCount: number,
	options: PrismTraceOptions = {},
): PrismBinQuantization {
	validateBinCount(binCount);
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(wavelengthsNm) || wavelengthsNm.length < 2) {
		issues.push(
			issue(
				'$.wavelengthsNm',
				'invalid-dispersion-sweep',
				'At least two wavelengths are required.',
			),
		);
	} else {
		for (let index = 0; index < wavelengthsNm.length; index++) {
			const wavelength = wavelengthsNm[index];
			if (!isFiniteNumber(wavelength) || wavelength < LAMBDA_MIN_NM || wavelength > LAMBDA_MAX_NM) {
				issues.push(
					issue(
						`$.wavelengthsNm[${index}]`,
						'wavelength-out-of-range',
						'Wavelength must lie in 380–780 nm.',
					),
				);
			}
			if (index > 0 && wavelength <= wavelengthsNm[index - 1]!) {
				issues.push(
					issue(
						`$.wavelengthsNm[${index}]`,
						'non-increasing-wavelengths',
						'Wavelengths must be strictly increasing.',
					),
				);
			}
		}
	}
	if (issues.length) throw new G4ContractError('PrismBinQuantization', issues);
	const binWidthNm = WIDTH_NM / binCount;
	const lines: PrismBinQuantizationLine[] = [];
	for (const wavelengthNm of wavelengthsNm) {
		const quantization = quantizeWavelengthToBin(wavelengthNm, binCount);
		const exact = tracePrism(wavelengthNm, options);
		const quantized = tracePrism(quantization.centreNm, options);
		lines.push({
			wavelengthNm,
			binIndex: quantization.binIndex,
			binCentreNm: quantization.centreNm,
			exactDeviationRad: exact.deviationRad,
			quantizedDeviationRad: quantized.deviationRad,
			quantizationErrorRad:
				exact.deviationRad !== null && quantized.deviationRad !== null
					? quantized.deviationRad - exact.deviationRad
					: null,
		});
	}
	let collapsedPairs = 0;
	let strictOrderInversions = 0;
	let maxDeviationErrorRad = 0;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		if (line.quantizationErrorRad !== null) {
			maxDeviationErrorRad = Math.max(maxDeviationErrorRad, Math.abs(line.quantizationErrorRad));
		}
		for (let j = i + 1; j < lines.length; j++) {
			const other = lines[j]!;
			if (line.binIndex === other.binIndex) collapsedPairs++;
			if (
				line.exactDeviationRad !== null &&
				other.exactDeviationRad !== null &&
				line.quantizedDeviationRad !== null &&
				other.quantizedDeviationRad !== null
			) {
				const exactOrder = line.exactDeviationRad - other.exactDeviationRad;
				const quantizedOrder = line.quantizedDeviationRad - other.quantizedDeviationRad;
				if (exactOrder * quantizedOrder < 0) strictOrderInversions++;
			}
		}
	}
	return freezeContract<PrismBinQuantization>({
		kind: 'prism-bin-quantization',
		binCount,
		binWidthNm,
		lines,
		collapsedPairs,
		strictOrderInversions,
		maxDeviationErrorRad,
		note: 'Fixed positive bins quantize prism deviation to bin centres and collapse distinct wavelengths into ties; midpoint ordering is monotone so strict inversions are reported separately.',
	});
}
