/**
 * CP3 · the direct gather draws points of a scrambled Sobol set. Its direction numbers have to
 * make nets, so that every power of two of samples is even; where the points fall on a cell is
 * held by the `sobol` part of the GPU probe.
 */
import { describe, expect, it } from 'vitest';
import { SOBOL_MATRIX } from '$lib/render/gpu-photons/wgsl/gather-points';

/** The words of point `index`, before shuffling and scrambling. */
const wordOf = (index: number, d: number) => {
	let x = 0;
	for (let i = index, k = 0; i; i >>>= 1, k++) if (i & 1) x = (x ^ SOBOL_MATRIX[32 * d + k]!) >>> 0;
	return x;
};
const top = (word: number, bits: number) => (bits ? word >>> (32 - bits) : 0);

describe('the direction numbers of the gather', () => {
	it('stratifies every power of two of points in each dimension', () => {
		for (let d = 0; d < 4; d++)
			for (let m = 1; m <= 8; m++) {
				const strata = new Set(Array.from({ length: 2 ** m }, (_, i) => top(wordOf(i, d), m)));
				expect(strata.size, `dimension ${d}, ${2 ** m} points`).toBe(2 ** m);
			}
	});

	it('makes a net of the place on a cell: one point in every dyadic box', () => {
		for (let m = 1; m <= 8; m++)
			for (let a = 0; a <= m; a++) {
				const boxes = new Set(
					Array.from(
						{ length: 2 ** m },
						(_, i) => `${top(wordOf(i, 0), a)}:${top(wordOf(i, 1), m - a)}`,
					),
				);
				expect(boxes.size, `${2 ** m} points in ${2 ** a} × ${2 ** (m - a)} boxes`).toBe(2 ** m);
			}
	});
});
