/**
 * The N13 oracle must be able to fail. These fixtures are analytic: every
 * expected hole, gap and area is known by construction, so a checker that
 * silently accepted everything would fail here first.
 */
import { describe, expect, it } from 'vitest';
import {
	certifyWithin,
	insideUnion,
	intervalsAt,
	ringIsSimple,
	symmetricDifferenceArea,
	unionArea,
	type Point,
	type Ring,
} from './n13-geometry';

const square = (min: number, max: number): Ring => [
	[min, min],
	[max, min],
	[max, max],
	[min, max],
];

describe('SL3c N13 oracle', () => {
	it('treats a contained ring as a hole, not material', () => {
		const outer = square(0, 4);
		const hole = square(1, 3);
		expect(insideUnion([2, 2], [outer])).toBe(true);
		expect(insideUnion([2, 2], [outer, hole])).toBe(false);
		expect(insideUnion([0.5, 0.5], [outer, hole])).toBe(true);
		expect(insideUnion([3.5, 3.5], [outer, hole])).toBe(true);
		expect(intervalsAt([outer, hole], 2)).toEqual([
			[0, 1],
			[3, 4],
		]);
	});

	it('integrates the symmetric difference exactly, including a hole', () => {
		const a = square(0, 2);
		const b = square(0.5, 2.5);
		// 2 × 2 squares offset by 0.5 in both axes: |A| + |B| − 2|A∩B|
		// = 4 + 4 − 2(1.5²) = 3.5.
		expect(symmetricDifferenceArea([a], [b])).toBeCloseTo(3.5, 9);
		const outer = square(0, 4);
		const hole = square(1, 3);
		expect(unionArea([outer, hole])).toBeCloseTo(12, 9);
		expect(symmetricDifferenceArea([outer], [outer, hole])).toBeCloseTo(4, 9);
	});

	it('certifies two boundaries at the tolerance and rejects a real gap', () => {
		const a = square(0, 2);
		const exact = certifyWithin([a], [a], 1e-4);
		expect(exact.within).toBe(true);
		expect(exact.bound).toBeLessThanOrEqual(1e-4);

		const shifted = square(0.01, 2.01);
		const shiftedResult = certifyWithin([a], [shifted], 1e-4);
		expect(shiftedResult.within).toBe(false);
		expect(shiftedResult.witness).not.toBeNull();
	});

	it('finds a sub-millimetre spike that fixed-step sampling could miss', () => {
		const plain = square(0, 2);
		const spiked: Point[] = [
			[0, 0],
			[1 - 1e-6, 0],
			[1, -0.001],
			[1 + 1e-6, 0],
			[2, 0],
			[2, 2],
			[0, 2],
		];
		const result = certifyWithin([spiked], [plain], 1e-4);
		expect(result.within).toBe(false);
		expect(result.witness?.[1]).toBeCloseTo(-0.001, 6);
	});

	it('rejects a self-crossing ring', () => {
		expect(
			ringIsSimple([
				[0, 0],
				[2, 2],
				[2, 0],
				[0, 2],
			]),
		).toBe(false);
		expect(ringIsSimple(square(0, 2))).toBe(true);
	});
});
