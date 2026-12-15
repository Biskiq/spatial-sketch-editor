/**
 * X1 · continuous tonal abstraction.
 *
 * The band function is **continuous in scene-relative luminance**: each band has
 * a finite transition width, so a moving source crosses a boundary smoothly
 * instead of snapping. It never dithers, never samples a random value and never
 * reads the previous frame, so the same illumination always gives the same
 * tone.
 *
 * `shapeTone` scales the linear RGB triple, preserving its chromaticity, so a
 * banded wall keeps its material hue. It abstains on black, on non-finite input
 * and at amount 0.
 */
import type { LinearRgb } from '../reproduction';

export type TonalBands = {
	/** Number of bands, at least 2. */
	readonly bands: number;
	/** Transition width as a fraction of one band, in [0, 0.5). */
	readonly width: number;
};

export const TONAL_BANDS_DEFAULT: TonalBands = { bands: 4, width: 0.35 };

/** Luminance of a linear RGB triple (Rec. 709 weights). */
export function sceneLuminance(rgb: LinearRgb): number {
	return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function smoothstep(edge0: number, edge1: number, value: number): number {
	if (!(edge1 > edge0)) return value >= edge1 ? 1 : 0;
	const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
	return t * t * (3 - 2 * t);
}

/**
 * The continuous banded level of a luminance in [0, 1]: `0` at black, `1` at
 * full scale, monotone in between. The return value is a display-relative
 * level, not a quantum: the transition term moves continuously between bands.
 */
export function tonalLevel(luminance: number, options: TonalBands = TONAL_BANDS_DEFAULT): number {
	if (!Number.isFinite(luminance) || luminance <= 0) return 0;
	const bands = Math.max(2, Math.round(options.bands));
	const width = Math.min(0.49, Math.max(0, options.width));
	const scaled = luminance * bands;
	const index = Math.floor(scaled);
	const fraction = scaled - index;
	const transition =
		width <= 0 ? (fraction >= 0.5 ? 1 : 0) : smoothstep(0.5 - width / 2, 0.5 + width / 2, fraction);
	const level = (index + transition) / bands;
	return Math.min(1, Math.max(0, level));
}

/**
 * Apply the continuous band response to a linear triple.
 *
 * `amount` 0 returns the input unchanged (exact identity). The result is a
 * proportionally scaled triple: hue and saturation ratios survive, and the
 * output is finite and nonnegative.
 */
export function shapeTone(
	rgb: LinearRgb,
	amount: number,
	options: TonalBands = TONAL_BANDS_DEFAULT,
): [number, number, number] {
	const base: [number, number, number] = [rgb[0], rgb[1], rgb[2]];
	if (
		!(amount > 0) ||
		!base.every((channel) => Number.isFinite(channel) && channel >= 0)
	) {
		return base;
	}
	const luminance = sceneLuminance(base);
	if (!(luminance > 1e-6)) return base;
	const level = tonalLevel(Math.min(1, luminance), options);
	const scale = (level * (Math.max(1, Math.min(1.5, luminance)))) / luminance;
	const mixed = Math.min(1, Math.max(0, amount));
	const factor = 1 + (scale - 1) * mixed;
	return [base[0] * factor, base[1] * factor, base[2] * factor];
}
