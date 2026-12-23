import { describe, expect, it } from 'vitest';
import { drainSteps, sortedSteps } from '$lib/render/optics/cooperative';

describe('sortedSteps', () => {
	it('matches the stable built-in sort at and around the run size', () => {
		const compare = (a: { key: number }, b: { key: number }) => a.key - b.key;
		for (const count of [0, 1, 2047, 2048, 2049, 4096, 13_001]) {
			const items = Array.from({ length: count }, (_, at) => ({ key: (at * 7919) % 509, at }));
			expect(drainSteps(sortedSteps(items, compare))).toEqual([...items].sort(compare));
		}
	});

	it('pauses between runs and between merges, and leaves its input alone', () => {
		const items = Array.from({ length: 8192 }, (_, at) => 8192 - at);
		const steps = sortedSteps(items, (a, b) => a - b);
		let pauses = 0;
		while (!steps.next().done) pauses += 1;
		// Four runs, then two merge passes over all four of them.
		expect(pauses).toBe(12);
		expect(items[0]).toBe(8192);
	});
});
