/**
 * The World's display response: pure, Three-free and the one numerical reference.
 *
 * Scene-linear RGB leaves shading; presentation applies **exposure compensation**
 * and a **highlight shoulder**, and the output pass applies the sRGB transfer once.
 * This module is the CPU statement of that function. The renderer's TSL node
 * (`spatial-shoulder.ts`) must agree with it, and the browser witness compares
 * rendered bytes against it on both backends.
 *
 * ## Separation from optical computation
 *
 * Presentation reads the shaded result and nothing else. Nothing here is ever an
 * input to an optical producer, a capture, a transport term or an optical product
 * key: `displayResponseIdentity` is for presentation-derived products (a snapshot
 * image) only, and `tests/arch` refuses an import of this directory from the
 * optical and reflection owners.
 *
 * ## Function (`spatial-v1`)
 *
 * For finite non-negative `rgb`: `x = rgb · 2^EV`, `m = max(x)`. At `m ≤ k` the
 * result is `x`. Otherwise `d = m − k`, `s = k + (1 − k) d / (d + 1 − k)` and the
 * result is `x · s / m`, which preserves linear RGB ratios. `k = 0.75`: the curve
 * is C¹ at the knee (slope 1) and approaches 1 asymptotically, reserving a
 * quarter of the linear display range for highlights.
 */
import {
	SCENE_REPRODUCTION_EV_MAX,
	SCENE_REPRODUCTION_EV_MIN,
	type SceneEnvironment,
} from '@portfolio/project-model/units';

/** The shoulder knee in scene-linear. Fixed for this named recipe. */
export const SPATIAL_V1_KNEE = 0.75 as const;

/** The display-response version recorded in derived keys (not optical keys). */
export const SPATIAL_V1_VERSION = 1 as const;

export { SCENE_REPRODUCTION_EV_MAX, SCENE_REPRODUCTION_EV_MIN };

/** What a World shows. Absent reproduction is Calibrated. */
export type DisplayResponse =
	| { readonly kind: 'calibrated' }
	| { readonly kind: 'spatial-v1'; readonly exposureEV: number };

export const CALIBRATED_RESPONSE: DisplayResponse = Object.freeze({ kind: 'calibrated' });

/**
 * The response an accepted Scene environment selects on a surface. Total.
 *
 * The stored recipe is the **choice**; this is what a surface presents. Calibrated
 * stays in force where identity is promised: no World shown (Paper, Studio and
 * neutral inspection) and the `flat-colour` Treatment, whose unlit colours are an
 * analytical reading. `clay` is lit and follows the choice.
 */
export function resolveDisplayResponse(
	environment: Pick<SceneEnvironment, 'reproduction' | 'treatment'> | null | undefined,
	options: { readonly worldShown: boolean } = { worldShown: true },
): DisplayResponse {
	const reproduction = environment?.reproduction;
	if (reproduction === undefined || !options.worldShown) return CALIBRATED_RESPONSE;
	if (environment?.treatment === 'flat-colour') return CALIBRATED_RESPONSE;
	const ev = reproduction.exposureEV;
	if (!Number.isFinite(ev)) return CALIBRATED_RESPONSE;
	return {
		kind: 'spatial-v1',
		exposureEV: Math.min(SCENE_REPRODUCTION_EV_MAX, Math.max(SCENE_REPRODUCTION_EV_MIN, ev)),
	};
}

export function sameDisplayResponse(a: DisplayResponse, b: DisplayResponse): boolean {
	if (a.kind !== b.kind) return false;
	return a.kind === 'calibrated' || (b.kind === 'spatial-v1' && a.exposureEV === b.exposureEV);
}

/** The linear gain the output stage multiplies by: `2^EV`. */
export function displayGain(response: DisplayResponse): number {
	return response.kind === 'calibrated' ? 1 : 2 ** response.exposureEV;
}

/**
 * Stable identity for **presentation-derived** products (a snapshot image).
 * Never an optical key: those carry their own producer versions.
 */
export function displayResponseIdentity(response: DisplayResponse): string {
	return response.kind === 'calibrated'
		? 'calibrated'
		: `spatial-v${SPATIAL_V1_VERSION}@${response.exposureEV}`;
}

export type LinearRgb = readonly [number, number, number];

/** One scene-linear triple through `spatial-v1`; negatives clamp to zero first. */
export function shoulderLinear(rgb: LinearRgb, exposureEV: number): [number, number, number] {
	const gain = 2 ** exposureEV;
	const x: [number, number, number] = [
		Math.max(0, rgb[0]) * gain,
		Math.max(0, rgb[1]) * gain,
		Math.max(0, rgb[2]) * gain,
	];
	const m = Math.max(x[0], x[1], x[2]);
	const k = SPATIAL_V1_KNEE;
	if (m <= k) return x;
	const d = m - k;
	const s = k + ((1 - k) * d) / (d + 1 - k);
	const scale = s / m;
	return [x[0] * scale, x[1] * scale, x[2] * scale];
}

/** The exact sRGB transfer of one linear value, unclamped above 1 by `min`. */
export function encodeSrgb(linear: number): number {
	const c = Math.min(1, Math.max(0, linear));
	return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
}

export function decodeSrgb(encoded: number): number {
	return encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4;
}

/** The expected 8-bit sRGB code of one shaded linear triple under a response. */
export function reproduceSrgb8(
	rgb: LinearRgb,
	response: DisplayResponse,
): [number, number, number] {
	const shown: LinearRgb =
		response.kind === 'calibrated'
			? [
					Math.min(1, Math.max(0, rgb[0])),
					Math.min(1, Math.max(0, rgb[1])),
					Math.min(1, Math.max(0, rgb[2])),
				]
			: shoulderLinear(rgb, response.exposureEV);
	return [
		Math.round(encodeSrgb(shown[0]) * 255),
		Math.round(encodeSrgb(shown[1]) * 255),
		Math.round(encodeSrgb(shown[2]) * 255),
	];
}
