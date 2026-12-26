/** WS8 · light after a broad bounce is averaged along a surface without changing its amount. */
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '$lib/render/atmosphere/types';
import {
	createBounceFilter,
	createBounceSums,
	type EyeBounce,
} from '$lib/render/transport/bounce-filter';
import { sampler } from '$lib/render/transport/random';

const [W, H, SAMPLES] = [40, 30, 16];
const SIDE = 0.05;

type Seen = Partial<Pick<EyeBounce, 'surface' | 'normal' | 'weight' | 'inverseReach'>> & {
	readonly group?: number;
	readonly position?: Vec3;
};

/** Averages one light over a wall seen face on, and returns the mean light per pixel. */
function run(
	seen: (x: number, y: number) => Seen,
	light: (x: number, y: number, random: () => number) => number,
) {
	const filter = createBounceFilter(W, H, 1);
	const raw = new Float64Array(W * H);
	for (let pixel = 0; pixel < W * H; pixel++) {
		const [x, y] = [pixel % W, Math.floor(pixel / W)];
		for (let s = 0; s < SAMPLES; s++) {
			const { next } = sampler(3, pixel, s);
			const value = light(x, y, next);
			raw[pixel]! += value;
			filter.add(
				pixel,
				{
					surface: 'wall',
					position: [x * SIDE, y * SIDE, 0],
					normal: [0, 0, 1],
					weight: [1, 1, 1],
					eyeOrder: 0,
					breadth: 1,
					inverseReach: 0.2,
					...seen(x, y),
				},
				[value, value, value],
				seen(x, y).group,
			);
		}
	}
	const steps = filter.correctionSteps();
	let step = steps.next();
	while (!step.done) step = steps.next();
	const correction = step.value;
	return {
		raw: raw.map((v) => v / SAMPLES),
		out: raw.map((v, pixel) => (v + correction[pixel * 3]!) / SAMPLES),
	};
}

const mean = (values: ArrayLike<number>) =>
	Array.from(values).reduce((sum, v) => sum + v, 0) / values.length;
const spread = (values: ArrayLike<number>) => {
	const m = mean(values);
	return Math.sqrt(mean(Array.from(values, (v) => (v - m) ** 2)));
};

describe('bounce filter', () => {
	it('returns even light unchanged, also under a texture', () => {
		const texture = (x: number, y: number) => 0.2 + 0.6 * ((x + y) % 2);
		const { out } = run(
			(x, y) => ({ weight: [texture(x, y), texture(x, y), texture(x, y)] }),
			(x, y) => 3 * texture(x, y),
		);
		out.forEach((value, pixel) =>
			expect(value).toBeCloseTo(3 * texture(pixel % W, Math.floor(pixel / W)), 5),
		);
	});

	it('keeps light of a colour that the bounce itself does not return', () => {
		// A red mirror image of the sky over a surface that is matte in green and blue only.
		const { out } = run(
			() => ({ weight: [0, 1, 1] }),
			() => 2,
		);
		for (const value of out) expect(value).toBeCloseTo(2, 10);
	});

	it('leaves light alone whose bounce is too faint to share it by', () => {
		const { out } = run(
			() => ({ weight: [1.4e-45, 1, 1] }),
			() => 2,
		);
		for (const value of out) expect(value).toBeCloseTo(2, 10);
	});

	it('spreads rare bright samples and keeps the amount of light', () => {
		const { raw, out } = run(
			() => ({}),
			(_x, _y, random) => (random() < 0.01 ? 100 : 0),
		);
		expect(spread(out)).toBeLessThan(spread(raw) / 6);
		expect(Math.abs(mean(out) / mean(raw) - 1)).toBeLessThan(0.05);
	});

	it.each([
		['group', (x: number) => ({ group: x < W / 2 ? 0 : 1 })],
		['surface', (x: number) => ({ surface: x < W / 2 ? 'a' : 'b' })],
		['fold', (x: number) => ({ normal: (x < W / 2 ? [0, 0, 1] : [1, 0, 0]) as Vec3 })],
		['step', (x: number, y: number) => ({ position: [x * SIDE, y * SIDE, x < W / 2 ? 0 : 1] as Vec3 })],
	] as const)('never carries light across a %s', (_name, seen) => {
		const { out } = run(seen, (x) => (x < W / 2 ? 1 : 0));
		out.forEach((value, pixel) => expect(value).toBeCloseTo(pixel % W < W / 2 ? 1 : 0, 5));
	});

	it('narrows where other surfaces are close', () => {
		const edge = (inverseReach: number) => {
			const { out } = run(
				() => ({ inverseReach }),
				(x) => (x < W / 2 ? 1 : 0),
			);
			return out[(H / 2) * W + W / 2 + 2]!;
		};
		expect(edge(0.2)).toBeGreaterThan(0.1);
		expect(edge(1000)).toBeLessThan(edge(0.2) / 2);
	});

	it('keeps every surface of a pixel traced alone', () => {
		const alone = createBounceSums(1, 1);
		for (const surface of ['a', 'b', 'c', 'd'])
			alone.add(
				0,
				{
					surface,
					position: [0, 0, 0],
					normal: [0, 0, 1],
					weight: [1, 1, 1],
					eyeOrder: 0,
					breadth: 1,
					inverseReach: 0.2,
				},
				[1, 2, 3],
			);
		const { pixels, surfaces, names, sums } = alone.layers();
		expect([...pixels]).toEqual([0, 0, 0, 0]);
		expect([...surfaces].map((surface) => names[surface])).toEqual(['a', 'b', 'c', 'd']);
		expect(sums.every(Number.isFinite)).toBe(true);
		expect(sums).toHaveLength(4 * 14);
	});
});
