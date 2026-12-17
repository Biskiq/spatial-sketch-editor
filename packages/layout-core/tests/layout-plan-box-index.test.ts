/** Plan-space box index and dynamic spatial index superset/update contracts. */
import { describe, expect, it } from 'vitest';
import { createDynamicBvh, createPlanBoxIndex, type PlanBox } from '@portfolio/layout-core/world';

const box = (minX: number, minZ: number, maxX: number, maxZ: number): PlanBox => ({
	minX,
	minZ,
	maxX,
	maxZ
});

describe('plan box index', () => {
	it('returns every overlapping box in insertion order', () => {
		const index = createPlanBoxIndex([
			box(0, 0, 1, 1),
			box(2, 2, 3, 3),
			box(0.5, 0.5, 2.5, 2.5),
			box(9, 9, 10, 10)
		]);
		expect(index.overlaps(box(0.75, 0.75, 1.25, 1.25))).toEqual([0, 2]);
		expect(index.size).toBe(4);
	});

	it('keeps boxes inverted on both axes and answers inverted or non-finite queries', () => {
		const index = createPlanBoxIndex([
			box(4, 4, 1, 1),
			box(10, 10, 11, 11),
			box(0, 0, 1, 1)
		]);
		expect(index.overlaps(box(1, 1, 4, 4))).toContain(0);
		expect(index.overlaps(box(20, 20, 21, 21))).toEqual([]);
		const inverted = index.overlaps(box(6, 6, 5, 5));
		for (const entry of inverted) expect(entry).toBeLessThan(index.size);
		const nan = index.overlaps(box(Number.NaN, 0, 1, 1));
		for (const entry of nan) expect(entry).toBeLessThan(index.size);
	});

	it('keeps a box larger than the cell budget in every answer it belongs to', () => {
		const index = createPlanBoxIndex([box(-1000, -1, 1000, 1), box(0, 0, 0.5, 0.5)]);
		expect(index.overlaps(box(0, 0, 0.1, 0.1))).toEqual([0, 1]);
	});
});

describe('dynamic BVH spatial index', () => {
	const testBoxes: PlanBox[] = [
		box(0, 0, 1, 1),
		box(2, 2, 3, 3),
		box(0.5, 0.5, 2.5, 2.5),
		box(9, 9, 10, 10),
		box(4, 4, 1, 1),
		box(-1000, -1, 1000, 1),
		box(Number.NaN, 0, 1, 1),
		box(20, 20, 30, 30)
	];

	it('handles empty and single-entry indices safely', () => {
		const empty = createDynamicBvh([]);
		expect(empty.size).toBe(0);
		expect(empty.overlaps(box(0, 0, 10, 10))).toEqual([]);
		const single = createDynamicBvh([box(1, 1, 3, 3)]);
		expect(single.size).toBe(1);
		expect(single.overlaps(box(2, 2, 4, 4))).toEqual([0]);
		expect(single.overlaps(box(5, 5, 6, 6))).toEqual([]);
	});

	it('matches PlanBoxIndex for inverted and non-finite boxes and queries', () => {
		const bvh = createDynamicBvh(testBoxes);
		const planBoxIndex = createPlanBoxIndex(testBoxes);
		const queries = [
			box(0.75, 0.75, 1.25, 1.25),
			box(1, 1, 4, 4),
			box(20, 20, 21, 21),
			box(6, 6, 5, 5),
			box(Number.NaN, 0, 1, 1),
			box(-50, -0.5, 50, 0.5),
			box(100, 100, 200, 200)
		];
		for (const query of queries) {
			const fromBvh = [...bvh.overlaps(query)].sort((a, b) => a - b);
			const fromIndex = [...planBoxIndex.overlaps(query)].sort((a, b) => a - b);
			expect(fromBvh).toEqual(fromIndex);
		}
	});

	it('supports in-place updates, ancestor refits and deep clone isolation', () => {
		const bvh = createDynamicBvh([box(0, 0, 1, 1), box(5, 5, 6, 6), box(10, 10, 11, 11)]);
		const cloned = bvh.clone();
		bvh.update(0, box(22, 22, 23, 23));
		expect(bvh.overlaps(box(0.5, 0.5, 1.5, 1.5))).toEqual([]);
		expect(bvh.overlaps(box(20, 20, 25, 25))).toEqual([0]);
		bvh.update(0, box(0, 0, 1, 1));
		expect(bvh.overlaps(box(0.5, 0.5, 1.5, 1.5))).toEqual([0]);
		expect(bvh.overlaps(box(20, 20, 25, 25))).toEqual([]);

		cloned.update(0, box(100, 100, 101, 101));
		expect(cloned.overlaps(box(0.5, 0.5, 1.5, 1.5))).toEqual([]);
		expect(cloned.overlaps(box(99, 99, 102, 102))).toEqual([0]);
		expect(bvh.overlaps(box(99, 99, 102, 102))).toEqual([]);
	});
});
