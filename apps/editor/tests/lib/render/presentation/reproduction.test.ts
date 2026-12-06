/**
 * LF2 — the `spatial-v1` reference and the response resolver.
 *
 * The expectations below are derived from the published shoulder definition
 * (knee 0.75, C¹ rational segment, ratio-preserving) with hand arithmetic and an
 * inline reimplementation, not by calling the module under test to produce its own
 * oracle. Rendered behaviour is held by the browser witness; this file holds the
 * isolated math the shader is later compared against.
 */
import { describe, expect, it } from 'vitest';
import {
	CALIBRATED_RESPONSE,
	displayGain,
	displayResponseIdentity,
	reproduceSrgb8,
	resolveDisplayResponse,
	sameDisplayResponse,
	shoulderLinear,
} from '$lib/render/presentation/reproduction';
import { encodeSpatialSnapshotPixels, halfToFloat } from '$lib/render/presentation/readback-encode';

const srgb8 = (v: number) => {
	const c = Math.min(1, Math.max(0, v));
	return Math.round((c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
};
/** Independent scalar form: s(m) = 0.75 + 0.25 d / (d + 0.25), d = m - 0.75. */
const scalar = (m: number) => (m <= 0.75 ? m : 0.75 + (0.25 * (m - 0.75)) / (m - 0.75 + 0.25));

describe('spatial-v1 reference', () => {
	it('keeps the calibrated mid-grey and differentiates highlights above 1', () => {
		const expected: Array<[number, number]> = [
			[0.2158605, 128],
			[1, 240],
			[2, 250],
			[4, 253],
			[8, 254],
		];
		for (const [linear, code] of expected) {
			const [r] = reproduceSrgb8([linear, linear, linear], { kind: 'spatial-v1', exposureEV: 0 });
			expect(Math.abs(r - code)).toBeLessThanOrEqual(1);
			expect(r).toBe(srgb8(scalar(linear)));
		}
		const ramp = [1, 2, 4, 8].map((v) => reproduceSrgb8([v, v, v], { kind: 'spatial-v1', exposureEV: 0 })[0]);
		for (let i = 1; i < ramp.length; i += 1) expect(ramp[i]!).toBeGreaterThan(ramp[i - 1]!);
	});

	it('is the identity at and below the knee and C1 across it', () => {
		for (const v of [0, 0.1, 0.5, 0.75]) expect(shoulderLinear([v, v, v], 0)).toEqual([v, v, v]);
		const h = 1e-6;
		const left = (scalar(0.75) - scalar(0.75 - h)) / h;
		const right = (scalar(0.75 + h) - scalar(0.75)) / h;
		expect(left).toBeCloseTo(1, 4);
		expect(right).toBeCloseTo(1, 4);
		expect(scalar(1e9)).toBeLessThan(1);
	});

	it('preserves channel ratios above the knee and never exceeds 1', () => {
		const out = shoulderLinear([6, 3, 1.5], 0);
		expect(out[0] / out[1]).toBeCloseTo(2, 9);
		expect(out[1] / out[2]).toBeCloseTo(2, 9);
		expect(Math.max(...out)).toBeLessThan(1);
		expect(Math.max(...out)).toBeCloseTo(scalar(6), 9);
	});

	it('applies exposure as 2^EV before the shoulder and clamps negatives', () => {
		expect(displayGain({ kind: 'spatial-v1', exposureEV: 1 })).toBe(2);
		expect(displayGain(CALIBRATED_RESPONSE)).toBe(1);
		expect(shoulderLinear([0.25, 0.25, 0.25], 1)).toEqual([0.5, 0.5, 0.5]);
		expect(shoulderLinear([-1, 0.5, 0.5], 0)[0]).toBe(0);
	});

	it('calibrated clamps to display range', () => {
		expect(reproduceSrgb8([4, 0.2158605, -1], CALIBRATED_RESPONSE)).toEqual([255, 128, 0]);
	});
});

describe('display response resolution', () => {
	const rep = { kind: 'spatial-v1', exposureEV: 1.5 } as const;
	it('is Calibrated without a recipe, without a World, and for flat-colour', () => {
		expect(resolveDisplayResponse(undefined)).toBe(CALIBRATED_RESPONSE);
		expect(resolveDisplayResponse({ reproduction: undefined, treatment: 'natural' } as never)).toBe(CALIBRATED_RESPONSE);
		expect(resolveDisplayResponse({ reproduction: rep, treatment: 'natural' } as never, { worldShown: false })).toBe(CALIBRATED_RESPONSE);
		expect(resolveDisplayResponse({ reproduction: rep, treatment: 'flat-colour' } as never)).toBe(CALIBRATED_RESPONSE);
	});
	it('selects Spatial for natural and clay, clamping and refusing non-finite EV', () => {
		for (const treatment of ['natural', 'clay']) {
			expect(resolveDisplayResponse({ reproduction: rep, treatment } as never)).toEqual(rep);
		}
		expect(resolveDisplayResponse({ reproduction: { kind: 'spatial-v1', exposureEV: 99 }, treatment: 'natural' } as never)).toEqual({ kind: 'spatial-v1', exposureEV: 12 });
		expect(resolveDisplayResponse({ reproduction: { kind: 'spatial-v1', exposureEV: Number.NaN }, treatment: 'natural' } as never)).toBe(CALIBRATED_RESPONSE);
	});
	it('compares and identifies by content', () => {
		expect(sameDisplayResponse(rep, { ...rep })).toBe(true);
		expect(sameDisplayResponse(rep, { kind: 'spatial-v1', exposureEV: 1 })).toBe(false);
		expect(sameDisplayResponse(rep, CALIBRATED_RESPONSE)).toBe(false);
		expect(displayResponseIdentity(CALIBRATED_RESPONSE)).toBe('calibrated');
		expect(displayResponseIdentity(rep)).not.toBe(displayResponseIdentity({ kind: 'spatial-v1', exposureEV: 0 }));
	});
});

describe('Spatial snapshot encode', () => {
	it('decodes half floats exactly', () => {
		expect(halfToFloat(0x3c00)).toBe(1);
		expect(halfToFloat(0x4000)).toBe(2);
		expect(halfToFloat(0x4800)).toBe(8);
		expect(halfToFloat(0xc000)).toBe(-2);
		expect(halfToFloat(0x0000)).toBe(0);
		expect(halfToFloat(0x7c00)).toBe(Infinity);
		expect(Number.isNaN(halfToFloat(0x7e00))).toBe(true);
	});
	it('shoulders then sRGB-encodes, forces opaque alpha and zeroes non-finite', () => {
		const px = new Uint16Array([0x3c00, 0x4000, 0x4800, 0, 0x7e00, 0x7c00, 0x0000, 0, 0x3555, 0x3555, 0x3555, 0x3c00]);
		const out = encodeSpatialSnapshotPixels(px, 3, 1, 0);
		expect([...out.subarray(0, 4)]).toEqual([...reproduceSrgb8([1, 2, 8], { kind: 'spatial-v1', exposureEV: 0 }), 255]);
		expect([...out.subarray(4, 8)]).toEqual([0, 0, 0, 255]);
		expect(out[8]).toBe(reproduceSrgb8([0.333251953125, 0.333251953125, 0.333251953125], { kind: 'spatial-v1', exposureEV: 0 })[0]);
		expect(() => encodeSpatialSnapshotPixels(px, 4, 1, 0)).toThrow();
	});
});
