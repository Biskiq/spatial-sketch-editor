import { describe, expect, it } from 'vitest';
import { compareOrdinary, comparePasses, fitComposition, matchComposition, type PassPlanes } from './matched-composition';

const WIDTH = 12;
const HEIGHT = 8;
const PIXELS = WIDTH * HEIGHT;

/** Repeatable values in (0, 1). */
const noise = (seed: number) => {
	let state = seed;
	return () => {
		state = (state * 48_271) % 2_147_483_647;
		return state / 2_147_483_647;
	};
};
const plane = (seed: number, scale: number) => {
	const next = noise(seed);
	return Float64Array.from({ length: PIXELS * 3 }, () => scale * next());
};
const ordinary = plane(3, 100);
const retainedQ = plane(5, 0.5);
const explicitU = plane(7, 60);

const pass = (channels: PassPlanes['channels'], values: ArrayLike<number>, ownedRows = HEIGHT) => {
	const radiance = new Float32Array(PIXELS * 4);
	for (let p = 0; p < ownedRows * WIDTH; p++) {
		for (let c = 0; c < 3; c++) radiance[p * 4 + c] = values[p * 3 + c]!;
		radiance[p * 4 + 3] = 1;
	}
	return { width: WIDTH, height: HEIGHT, radiance, channels };
};
const mix = (o: number, q: number, u: number) =>
	ordinary.map((value, i) => o * value + q * retainedQ[i]! + u * explicitU[i]!);
const on = pass({ ordinary, retainedQ, explicitU }, mix(1, 1, 1));
/** The same picture at twice the size, through the overlay's linear filter. */
const enlarge = (values: ArrayLike<number>) => {
	const rgba = new Float32Array(PIXELS * 16);
	const at = (x: number, y: number, c: number) =>
		values[
			(Math.min(HEIGHT - 1, Math.max(0, y)) * WIDTH + Math.min(WIDTH - 1, Math.max(0, x))) * 3 + c
		]!;
	for (let y = 0; y < HEIGHT * 2; y++)
		for (let x = 0; x < WIDTH * 2; x++)
			for (let c = 0; c < 3; c++) {
				const [u, v] = [(x + 0.5) / 2 - 0.5, (y + 0.5) / 2 - 0.5];
				const [i, j] = [Math.floor(u), Math.floor(v)];
				const row = (r: number) => at(i, r, c) * (1 - u + i) + at(i + 1, r, c) * (u - i);
				rgba[(y * WIDTH * 2 + x) * 4 + c] = row(j) * (1 - v + j) + row(j + 1) * (v - j);
			}
	return { width: WIDTH * 2, height: HEIGHT * 2, rgba };
};

describe('matched caustics off/on comparison', () => {
	it('finds the same ordinary light only where both passes own the pixel', () => {
		const off = pass(null, ordinary, 3);
		expect(compareOrdinary(off, on)).toMatchObject({ pixels: 3 * WIDTH });
		expect(compareOrdinary(off, on)!.relativeL1).toBeLessThan(1e-6);
	});

	it('sees caustic light that was counted as ordinary light', () => {
		const leaked = pass({ ordinary: mix(1, 0, 0.1), retainedQ, explicitU }, mix(1, 1, 1));
		expect(compareOrdinary(pass(null, ordinary), leaked)!.relativeL1).toBeGreaterThan(0.03);
	});

	it('gives every channel weight one in a correct picture', () => {
		const fit = fitComposition(enlarge(mix(1, 1, 1)), on)!;
		expect(fit.pixels).toBe(PIXELS * 4);
		expect(fit.weights!.ordinary).toBeCloseTo(1, 5);
		expect(fit.weights!.retainedQ).toBeCloseTo(1, 3);
		expect(fit.weights!.explicitU).toBeCloseTo(1, 5);
		expect(fit.relativeL1).toBeLessThan(1e-6);
		expect(fit.meanOrdinary + fit.meanAttributable).toBeCloseTo(fit.meanDisplayed, 4);
	});

	// A brighter picture is not enough: both of these add light over ordinary alone.
	it.each([
		['Q left out', [1, 0, 1], 'retainedQ', 0],
		['Q counted twice', [1, 2, 1], 'retainedQ', 2],
		['U counted twice', [1, 1, 2], 'explicitU', 2],
		['ordinary counted twice', [2, 1, 1], 'ordinary', 2],
	] as const)('sees %s', (_, [o, q, u], channel, weight) => {
		const fit = fitComposition(enlarge(mix(o, q, u)), on)!;
		expect(fit.weights![channel]).toBeCloseTo(weight, 3);
	});

	it('tells a pass shown as traced from the one shown denoised', () => {
		expect(comparePasses(on, on)).toEqual({ relativeL1: 0 });
		const other = pass({ ordinary, retainedQ, explicitU: explicitU.map((v) => 0.9 * v) }, mix(1, 1, 0.9));
		expect(comparePasses(on, other)!.relativeL1).toBeGreaterThan(0.03);
		expect(comparePasses(on, pass(null, ordinary))).toBeNull();
	});

	it('ignores pixels that mix in the raster picture', () => {
		const partial = pass({ ordinary, retainedQ, explicitU }, mix(1, 1, 1), 4);
		const picture = enlarge(mix(1, 1, 1));
		picture.rgba.fill(1e6, WIDTH * 2 * 8 * 4);
		expect(fitComposition(picture, partial)!.relativeL1).toBeLessThan(1e-6);
	});

	it('fits channels in the traced picture and keeps the denoised one apart', () => {
		const side = (picture: ArrayLike<number>, skipped: string | null) => ({
			pass: on,
			displayed: enlarge(picture),
			skipped,
		});
		const off = { pass: pass(null, ordinary), displayed: null, skipped: null };
		const traced = side(mix(1, 1, 1), 'weights refused');
		const matched = matchComposition({ off, on: side(mix(1, 1, 1.5), null), traced });
		expect(matched).toMatchObject({ asTraced: 'weights refused', cleaned: true, reason: null });
		expect(matched.composition!.weights!.explicitU).toBeCloseTo(1, 5);
		expect(matched.denoised!.weights!.explicitU).toBeCloseTo(1.5, 5);
		expect(matchComposition({ off, on: traced, traced: null }).composition).toBeNull();
	});
});
