import { describe, expect, it } from 'vitest';
import { createRecentWeakMap } from '$lib/render/g4/recent-weak-map';

describe('recent weak map', () => {
	it('keeps what is read and forgets what is not, within two generations', () => {
		const memo = createRecentWeakMap<object, number>(4);
		const used = {};
		const idle = {};
		memo.set(used, 1);
		memo.set(idle, 2);
		for (let i = 0; i < 40; i += 1) {
			memo.set({}, i);
			expect(memo.get(used)).toBe(1);
		}
		expect(memo.get(idle)).toBeUndefined();
	});

	it('replaces a value without using up room', () => {
		const memo = createRecentWeakMap<object, number>(2);
		const [a, b] = [{}, {}];
		memo.set(a, 0);
		for (let i = 1; i <= 20; i += 1) memo.set(b, i);
		expect([memo.get(a), memo.get(b)]).toEqual([0, 20]);
	});
});
