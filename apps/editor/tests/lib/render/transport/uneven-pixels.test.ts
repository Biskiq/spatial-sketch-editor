import { describe, expect, it } from 'vitest';
import { unevenPixels } from '$lib/render/transport/uneven-pixels';

const [W, H] = [20, 10];
const all = Array.from({ length: W * H }, (_, pixel) => pixel);

/** A picture of grey levels, with alpha 1. */
const picture = (level: (x: number, y: number) => number) => {
	const radiance = new Float32Array(W * H * 4);
	for (const pixel of all) {
		radiance.fill(level(pixel % W, Math.floor(pixel / W)), pixel * 4, pixel * 4 + 3);
		radiance[pixel * 4 + 3] = 1;
	}
	return radiance;
};

describe('unevenPixels', () => {
	it('takes both sides of every edge first, in the dark as in the light', () => {
		// Stripes of 0, 1, 4 and 9: equal steps to the eye.
		const radiance = picture((x) => Math.floor(x / 5) ** 2);
		const chosen = unevenPixels(radiance, W, H, all, 0.3);
		expect(chosen).toEqual(all.filter((pixel) => [4, 5, 9, 10, 14, 15].includes(pixel % W)));
	});

	it('takes the share asked for when nothing stands out, and everything when asked', () => {
		const even = picture(() => 1);
		expect(unevenPixels(even, W, H, all, 0.1)).toHaveLength(20);
		expect(unevenPixels(even, W, H, all, 1)).toEqual(all);
		expect(unevenPixels(even, W, H, [], 0.2)).toEqual([]);
	});

	it('does not look at pixels that are not in the tile', () => {
		const radiance = picture((x) => (x < 10 ? 1 : 0));
		for (const pixel of all) if (pixel % W >= 10) radiance[pixel * 4 + 3] = 0;
		radiance.fill(1.5, (4 * W + 4) * 4, (4 * W + 4) * 4 + 3);
		const owned = all.filter((pixel) => pixel % W < 10);
		const chosen = unevenPixels(radiance, W, H, owned, 0.01);
		expect(chosen).toEqual([4 * W + 4]);
	});

	it('chooses a pixel for the light around it, not only for its own', () => {
		// One pixel met a bright path; the ones beside it, which missed it, are chosen as well.
		const radiance = picture((x, y) => (x === 6 && y === 4 ? 25 : 1));
		const chosen = unevenPixels(radiance, W, H, all, 9 / all.length);
		expect(chosen).toHaveLength(9);
		for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) expect(chosen).toContain((4 + dy) * W + 6 + dx);
	});
});
