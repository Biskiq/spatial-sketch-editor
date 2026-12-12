/**
 * Spectral quadrature bases for the E1 atmosphere.
 *
 * A basis is a list of sample wavelengths with one CIE XYZ weight per sample.
 * Each weight is the colour-matching integral over that sample's stratum, so a
 * spectrum that is constant within each stratum integrates exactly. Radiometric
 * work happens on the nonnegative samples; conversion to linear working RGB
 * happens once, through `toRgb`, after transport.
 *
 * Runtime: `stratifiedBasis(12)` — twelve equal strata over 400–700 nm, each
 * sampled at its centre, the 360–400 and 700–830 nm tails folded into the end
 * strata's weights. Reference: `uniformBasis(1)` — 1 nm strata over 360–830.
 * The units of a spectrum are per nanometre; `toXyz` multiplies by the
 * luminous efficacy so Y is photometric (cd/m² for radiance, lux for
 * irradiance).
 */

import {
	LUMINOUS_EFFICACY,
	SPECTRUM_MAX_NM,
	SPECTRUM_MIN_NM,
	SOLAR_TEMPERATURE_K,
	XYZ_TO_LINEAR_RGB,
	colourMatching,
	planckShape,
} from './data';

export type SpectralBasis = {
	/** Identity of the quadrature, part of every cache key that depends on it. */
	readonly key: string;
	readonly wavelengths: Float64Array;
	/** Lower/upper stratum edges per sample, nm. */
	readonly lower: Float64Array;
	readonly upper: Float64Array;
	/** 683 · ∫stratum x̄, ȳ, z̄ dλ per sample, interleaved XYZ. */
	readonly xyzWeights: Float64Array;
	/** The same weights mapped to linear Rec.709 RGB, interleaved RGB. */
	readonly rgbWeights: Float64Array;
};

const INTEGRATION_STEP_NM = 0.05;

function cmfIntegral(lower: number, upper: number): [number, number, number] {
	const out: [number, number, number] = [0, 0, 0];
	if (!(upper > lower)) return out;
	const steps = Math.max(1, Math.ceil((upper - lower) / INTEGRATION_STEP_NM));
	const h = (upper - lower) / steps;
	for (let i = 0; i < steps; i += 1) {
		const c = colourMatching(lower + (i + 0.5) * h);
		out[0] += c[0] * h;
		out[1] += c[1] * h;
		out[2] += c[2] * h;
	}
	return out;
}

function makeBasis(
	key: string,
	wavelengths: readonly number[],
	lower: readonly number[],
	upper: readonly number[],
): SpectralBasis {
	const n = wavelengths.length;
	const xyz = new Float64Array(n * 3);
	const rgb = new Float64Array(n * 3);
	for (let i = 0; i < n; i += 1) {
		const w = cmfIntegral(lower[i]!, upper[i]!);
		for (let c = 0; c < 3; c += 1) xyz[i * 3 + c] = LUMINOUS_EFFICACY * w[c]!;
		for (let row = 0; row < 3; row += 1) {
			const m = XYZ_TO_LINEAR_RGB[row]!;
			rgb[i * 3 + row] = m[0] * xyz[i * 3]! + m[1] * xyz[i * 3 + 1]! + m[2] * xyz[i * 3 + 2]!;
		}
	}
	return {
		key,
		wavelengths: Float64Array.from(wavelengths),
		lower: Float64Array.from(lower),
		upper: Float64Array.from(upper),
		xyzWeights: xyz,
		rgbWeights: rgb,
	};
}

export type StratifiedBasisOptions = {
	readonly min?: number;
	readonly max?: number;
	/** Fold the 360–min and max–830 tails into the end strata. Default true. */
	readonly foldTails?: boolean;
};

/** `count` equal strata over [min, max], sampled at their centres. */
export function stratifiedBasis(
	count: number,
	options: StratifiedBasisOptions = {},
): SpectralBasis {
	if (!Number.isInteger(count) || count < 3 || count > 512) {
		throw new RangeError('stratified basis count must be an integer within [3, 512]');
	}
	const min = options.min ?? 400;
	const max = options.max ?? 700;
	const fold = options.foldTails ?? true;
	if (!(min >= SPECTRUM_MIN_NM && max <= SPECTRUM_MAX_NM && max > min)) {
		throw new RangeError('stratified basis range must lie within 360–830 nm');
	}
	const width = (max - min) / count;
	const wavelengths: number[] = [];
	const lower: number[] = [];
	const upper: number[] = [];
	for (let i = 0; i < count; i += 1) {
		wavelengths.push(min + (i + 0.5) * width);
		lower.push(i === 0 && fold ? SPECTRUM_MIN_NM : min + i * width);
		upper.push(i === count - 1 && fold ? SPECTRUM_MAX_NM : min + (i + 1) * width);
	}
	return makeBasis(
		`strat:${count}:${min}:${max}:${fold ? 'fold' : 'trunc'}`,
		wavelengths,
		lower,
		upper,
	);
}

/** Uniform `step` nm strata over the full 360–830 nm domain (reference). */
export function uniformBasis(step: number): SpectralBasis {
	if (!(step > 0) || !Number.isFinite(step)) throw new RangeError('step must be positive');
	const count = Math.round((SPECTRUM_MAX_NM - SPECTRUM_MIN_NM) / step);
	if (Math.abs(count * step - (SPECTRUM_MAX_NM - SPECTRUM_MIN_NM)) > 1e-9 || count > 4_700) {
		throw new RangeError('step must divide 470 nm into at most 4700 strata');
	}
	const wavelengths: number[] = [];
	const lower: number[] = [];
	const upper: number[] = [];
	for (let i = 0; i < count; i += 1) {
		lower.push(SPECTRUM_MIN_NM + i * step);
		upper.push(SPECTRUM_MIN_NM + (i + 1) * step);
		wavelengths.push(SPECTRUM_MIN_NM + (i + 0.5) * step);
	}
	return makeBasis(`uniform:${step}`, wavelengths, lower, upper);
}

/** The production runtime basis. */
export const RUNTIME_BASIS_COUNT = 12;

/** Photometric XYZ of a sampled spectrum (cd/m² or lux in Y). */
export function toXyz(
	basis: SpectralBasis,
	values: ArrayLike<number>,
	offset = 0,
): [number, number, number] {
	const w = basis.xyzWeights;
	let x = 0;
	let y = 0;
	let z = 0;
	const n = basis.wavelengths.length;
	for (let i = 0; i < n; i += 1) {
		const v = values[offset + i]!;
		x += v * w[i * 3]!;
		y += v * w[i * 3 + 1]!;
		z += v * w[i * 3 + 2]!;
	}
	return [x, y, z];
}

/** Linear Rec.709 RGB of a sampled spectrum. Negative gamut excursions are kept, not clamped. */
export function toRgb(
	basis: SpectralBasis,
	values: ArrayLike<number>,
	offset = 0,
): [number, number, number] {
	const w = basis.rgbWeights;
	let r = 0;
	let g = 0;
	let b = 0;
	const n = basis.wavelengths.length;
	for (let i = 0; i < n; i += 1) {
		const v = values[offset + i]!;
		r += v * w[i * 3]!;
		g += v * w[i * 3 + 1]!;
		b += v * w[i * 3 + 2]!;
	}
	return [r, g, b];
}

/**
 * The declared display realization: componentwise clamp of negative linear
 * RGB to zero. Only consumers that store RGB textures apply it; physical
 * samples and XYZ readings never pass through it.
 */
export function clampGamut(rgb: readonly [number, number, number]): [number, number, number] {
	return [Math.max(0, rgb[0]), Math.max(0, rgb[1]), Math.max(0, rgb[2])];
}

/**
 * Top-of-atmosphere solar spectral irradiance for this basis, normalized with
 * the basis's own photopic quadrature so that its luminance is exactly
 * `normalLux`. The same normalization serves the Moon with its own flux.
 */
export function solarSpectrum(basis: SpectralBasis, normalLux: number): Float64Array {
	if (!Number.isFinite(normalLux) || normalLux < 0) {
		throw new RangeError('normalLux must be finite and non-negative');
	}
	const n = basis.wavelengths.length;
	const shape = new Float64Array(n);
	// Point samples, like every other spectral quantity of the basis.
	for (let i = 0; i < n; i += 1) shape[i] = planckShape(basis.wavelengths[i]!, SOLAR_TEMPERATURE_K);
	const y = toXyz(basis, shape)[1];
	const scale = y > 0 ? normalLux / y : 0;
	for (let i = 0; i < n; i += 1) shape[i]! *= scale;
	return shape;
}

/**
 * Spectral uplift of a linear RGB reflectance: a piecewise-linear partition of
 * unity (blue below 480 nm, red above 600 nm, linear crossovers). Exact for a
 * grey reflectance and bounded in [0, 1] for channels in [0, 1].
 */
export function reflectanceSpectrum(
	basis: SpectralBasis,
	rgb: readonly [number, number, number],
): Float64Array {
	const out = new Float64Array(basis.wavelengths.length);
	for (let i = 0; i < out.length; i += 1) {
		const lambda = basis.wavelengths[i]!;
		const blue = lambda <= 480 ? 1 : lambda >= 510 ? 0 : (510 - lambda) / 30;
		const red = lambda <= 570 ? 0 : lambda >= 600 ? 1 : (lambda - 570) / 30;
		const green = 1 - blue - red;
		out[i] = blue * rgb[2] + green * rgb[1] + red * rgb[0];
	}
	return out;
}
