/**
 * G3 · the bounded spectral model for dispersive paths.
 *
 * Ordinary transport is RGB. A path switches to one sampled wavelength at its
 * first dispersive refraction (a Cauchy `b > 0` solid) and stays spectral.
 *
 * - **Observer:** CIE 1931 2° via the Wyman–Sloan–Shirley multi-lobe fit
 *   (JCGT 2013), pinned here; XYZ → linear Rec.709 with the standard D65
 *   matrix.
 * - **Upsampling:** an RGB value `a` becomes `Σ a_j b_j(λ)` over a smooth,
 *   non-negative partition of unity, so a bounded RGB reflectance stays
 *   bounded (in [0, 1] when every channel is) and white stays flat.
 * - **Projection:** `RGB_c = ∫ L(λ) w_c(λ) dλ` with dual weights
 *   `w = (M·cmf)·G⁻¹`, `G_jk = ∫ b_j (M·cmf)_k`. Any upsampled RGB spectrum
 *   therefore projects back to itself exactly, and the implicit illuminant is
 *   the one that makes flat white RGB (1, 1, 1). Negative per-sample weights
 *   are kept: clamping would bias the estimate.
 *
 * Wavelengths are a rotated van der Corput sequence over 380–780 nm, stratified
 * at every progressive prefix.
 */
import type { Rgb } from '../diffuse/types';

export const LAMBDA_MIN_NM = 380;
export const LAMBDA_MAX_NM = 780;
export const LAMBDA_PDF = 1 / (LAMBDA_MAX_NM - LAMBDA_MIN_NM);

function lobe(lambda: number, mu: number, s1: number, s2: number) {
	const t = (lambda - mu) / (lambda < mu ? s1 : s2);
	return Math.exp(-0.5 * t * t);
}

/** CIE 1931 2° colour matching functions (Wyman–Sloan–Shirley multi-lobe fit). */
export function cie1931(lambda: number): Rgb {
	return [
		1.056 * lobe(lambda, 599.8, 37.9, 31.0) +
			0.362 * lobe(lambda, 442.0, 16.0, 26.7) -
			0.065 * lobe(lambda, 501.1, 20.4, 26.2),
		0.821 * lobe(lambda, 568.8, 46.9, 40.5) + 0.286 * lobe(lambda, 530.9, 16.3, 31.1),
		1.217 * lobe(lambda, 437.0, 11.8, 36.0) + 0.681 * lobe(lambda, 459.0, 26.0, 13.8),
	];
}

/** XYZ → linear Rec.709 (D65). */
export const XYZ_TO_LINEAR_709 = [
	[3.2404542, -1.5371385, -0.4985314],
	[-0.969266, 1.8760108, 0.041556],
	[0.0556434, -0.2040259, 1.0572252],
] as const;

const smooth = (a: number, b: number, x: number) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};

/** The partition-of-unity basis (blue, green, red order is r, g, b by index). */
export function basis(lambda: number): Rgb {
	const blue = 1 - smooth(480, 510, lambda);
	const red = smooth(570, 600, lambda);
	return [red, 1 - blue - red, blue];
}

/** The spectral value of an RGB quantity at `lambda` (nm). */
export function upsample(rgb: readonly [number, number, number], lambda: number): number {
	const b = basis(lambda);
	return rgb[0] * b[0] + rgb[1] * b[1] + rgb[2] * b[2];
}

function targetWeights(lambda: number): Rgb {
	const xyz = cie1931(lambda);
	return XYZ_TO_LINEAR_709.map((row) => row[0] * xyz[0] + row[1] * xyz[1] + row[2] * xyz[2]) as Rgb;
}

function invert3(m: number[][]): number[][] {
	const [a, b, c] = m as [number[], number[], number[]];
	const det =
		a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) -
		a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) +
		a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
	const cof = (r0: number[], r1: number[], i: number, j: number) =>
		r0[i]! * r1[j]! - r0[j]! * r1[i]!;
	return [
		[cof(b, c, 1, 2) / det, -cof(a, c, 1, 2) / det, cof(a, b, 1, 2) / det],
		[-cof(b, c, 0, 2) / det, cof(a, c, 0, 2) / det, -cof(a, b, 0, 2) / det],
		[cof(b, c, 0, 1) / det, -cof(a, c, 0, 1) / det, cof(a, b, 0, 1) / det],
	];
}

/** G⁻¹ of the basis against the target weights, integrated at 0.5 nm. */
export const SPECTRUM_DUAL = (() => {
	const g = [
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
	];
	const step = 0.5;
	for (let lambda = LAMBDA_MIN_NM + step / 2; lambda < LAMBDA_MAX_NM; lambda += step) {
		const b = basis(lambda);
		const t = targetWeights(lambda);
		for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) g[j]![k]! += b[j]! * t[k]! * step;
	}
	return invert3(g);
})();

/** The dual projection weights w_c(λ): ∫ upsample(a)(λ) w(λ) dλ = a. */
export function projection(lambda: number): Rgb {
	const t = targetWeights(lambda);
	return [0, 1, 2].map(
		(c) =>
			t[0] * SPECTRUM_DUAL[0]![c]! + t[1] * SPECTRUM_DUAL[1]![c]! + t[2] * SPECTRUM_DUAL[2]![c]!,
	) as Rgb;
}

/** The base-2 radical inverse (van der Corput) of a sample index. */
function radicalInverse(i: number): number {
	let bits = i >>> 0;
	bits = ((bits << 16) | (bits >>> 16)) >>> 0;
	bits = (((bits & 0x55555555) << 1) | ((bits & 0xaaaaaaaa) >>> 1)) >>> 0;
	bits = (((bits & 0x33333333) << 2) | ((bits & 0xcccccccc) >>> 2)) >>> 0;
	bits = (((bits & 0x0f0f0f0f) << 4) | ((bits & 0xf0f0f0f0) >>> 4)) >>> 0;
	bits = (((bits & 0x00ff00ff) << 8) | ((bits & 0xff00ff00) >>> 8)) >>> 0;
	return bits / 4294967296;
}

/**
 * The wavelength (nm) of sample `index` of a pixel whose sequence is rotated by
 * `rotation` ∈ [0, 1): a Cranley–Patterson-rotated van der Corput point. Every
 * sample is marginally uniform over 380–780 nm, and every prefix of 2ᵏ samples
 * puts exactly one wavelength in each 1/2ᵏ of the range. A progressive pass
 * therefore covers the whole spectrum at any count; a stratum-of-the-final-
 * count scheme would make every earlier pass spectrally biased.
 */
export function sampleWavelength(rotation: number, index: number): number {
	const s = (radicalInverse(index) + rotation) % 1;
	return LAMBDA_MIN_NM + s * (LAMBDA_MAX_NM - LAMBDA_MIN_NM);
}
