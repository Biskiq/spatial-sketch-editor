import { describe, expect, it } from 'vitest';
import { createPixelSampler } from '$lib/render/transport/pixel-sampler';

const WIDTH = 480;

/** Four values from one dimension on, of every sample of a square tile. */
function draws(samples: number, tile: number, from: number, seed = 77): number[][] {
	const make = createPixelSampler(seed, WIDTH, samples);
	const out: number[][] = [];
	for (let y = 0; y < tile; y++)
		for (let x = 0; x < tile; x++)
			for (let s = 0; s < samples; s++) {
				const rng = make((16 + y) * WIDTH + 32 + x, s);
				for (let i = 0; i < from; i++) rng.next();
				out.push([rng.next(), rng.next(), rng.next(), rng.next()]);
			}
	return out;
}

describe('WS8 · evenly spread draws', () => {
	it.each([
		[16, 1],
		[64, 1],
		[4, 4],
		[16, 8],
	])('fills every box once with %i samples on %i pixels a side', (samples, tile) => {
		for (const from of [0, 4, 36]) {
			const points = draws(samples, tile, from);
			const n = points.length;
			for (let columns = 1; columns <= n; columns *= 2) {
				const boxes = new Set(
					points.map(([x, y]) => `${Math.floor(x! * columns)},${Math.floor((y! * n) / columns)}`),
				);
				expect(boxes.size).toBe(n);
			}
			for (const d of [2, 3])
				expect(new Set(points.map((p) => Math.floor(p[d]! * n))).size).toBe(n);
		}
	});

	it('fills every box with the first samples of a pixel too', () => {
		const points = draws(64, 1, 0).slice(0, 16);
		expect(new Set(points.map(([x, y]) => `${Math.floor(x! * 4)},${Math.floor(y! * 4)}`)).size).toBe(
			16,
		);
	});

	it('keeps one sample even over all seeds, so no estimate shifts', () => {
		const bins = new Array(16).fill(0);
		const n = 16000;
		let product = 0;
		for (let seed = 0; seed < n; seed++) {
			const rng = createPixelSampler(seed, WIDTH, 16)(1234, 5);
			const [a, b] = [rng.next(), rng.next()];
			bins[Math.floor(a * 16)]++;
			product += (a - 0.5) * (b - 0.5);
		}
		const chi = bins.reduce((sum, count) => sum + (count - n / 16) ** 2 / (n / 16), 0);
		expect(chi).toBeLessThan(37.7);
		expect(Math.abs(product / n) * 12).toBeLessThan(4 / Math.sqrt(n));
	});

	it('repeats and never leaves [0, 1)', () => {
		expect(draws(16, 2, 0)).toEqual(draws(16, 2, 0));
		expect(draws(16, 2, 0)).not.toEqual(draws(16, 2, 0, 78));
		for (const p of draws(64, 8, 0)) for (const v of p) expect(v >= 0 && v < 1).toBe(true);
	});
});
