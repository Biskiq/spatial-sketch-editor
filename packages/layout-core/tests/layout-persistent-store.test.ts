/** Persistent map/vector branching and lazy frozen-root behavior. */
import { describe, expect, it } from 'vitest';
import {
	PersistentMap,
	PersistentVector
} from '../src/kernel/persistent-store';

describe('persistent storage roots', () => {
	it('branches maps through rotations and deletions without changing older roots', () => {
		const map = PersistentMap.from<number, number>([]);
		const oracle = new Map<number, number>();
		const versions: { root: ReturnType<typeof map.fork>; entries: [number, number][] }[] = [];
		for (let i = 0; i < 500; i += 1) {
			const key = (i * 31) % 137;
			if (i % 3 === 0) {
				map.delete(key);
				oracle.delete(key);
			} else {
				map.set(key, i);
				oracle.set(key, i);
			}
			if (i % 25 === 0) {
				versions.push({ root: map.fork(), entries: [...oracle].sort((a, b) => a[0] - b[0]) });
			}
			expect([...map]).toEqual([...oracle].sort((a, b) => a[0] - b[0]));
		}
		for (const version of versions) expect([...version.root]).toEqual(version.entries);
	});

	it('branches vectors at non-power-of-two lengths and reports only changed slots', () => {
		for (const length of [0, 1, 33, 64, 1001]) {
			const input = Array.from({ length }, (_, index) => index);
			const root = PersistentVector.from(input);
			if (length === 0) {
				expect(root.toArray()).toEqual([]);
				continue;
			}
			const next = root.set(length - 1, -1).set(0, -2);
			const expected = [...input];
			expected[length - 1] = -1;
			expected[0] = -2;
			expect(next.toArray()).toEqual(expected);
			expect(root.toArray()).toEqual(input);
			const different: number[] = [];
			next.diff(root, (index) => different.push(index));
			expect(different).toEqual(length === 1 ? [0] : [0, length - 1]);
		}
	});

	it('borrows a frozen large root and lazily copies only the edited path', () => {
		const array = Object.freeze(Array.from({ length: 100_000 }, (_, i) => i));
		const root = PersistentVector.fromFrozen(array);
		const branch = root.set(50_001, -1);
		expect(branch.get(50_001)).toBe(-1);
		expect(root.get(50_001)).toBe(50_001);
		const diffs: number[] = [];
		branch.diff(root, (index) => diffs.push(index));
		expect(diffs).toEqual([50_001]);
	});
});
