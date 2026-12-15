import { describe, expect, it } from 'vitest';
import {
	allocatedSlot,
	AssemblyRowCache,
	BYTES_PER_RAY,
	SLOT_OVERHEAD,
	TABLE_OVERHEAD,
	tableBytes,
	type PrototypeTable,
} from '$lib/render/diffuse/assembly-cache';

function table(key: string): PrototypeTable {
	const slot = allocatedSlot(0);
	// 176 Int32 values = 704 bytes; plus TABLE_OVERHEAD + SLOT_OVERHEAD = 1024.
	slot.target = new Int32Array(176);
	const t: PrototypeTable = {
		key,
		localPatches: 0,
		patches: [],
		slots: [slot],
		bytes: () => tableBytes(t),
	};
	return t;
}

describe('D4 byte-bounded assembly cache accounting', () => {
	it('accounts actual typed-array bytes plus stated overhead', () => {
		const t = table('a');
		const bytes = tableBytes(t);
		expect(bytes).toBe(1024);
		expect(TABLE_OVERHEAD).toBe(256);
	});

	it('refuses admission before allocation when worst-case reserve exceeds budget', () => {
		const cache = new AssemblyRowCache(4096);
		cache.beginUpdate();
		const reserve = 3000;
		expect(cache.prepare(new Set(['a']), new Map([['a', reserve]]), 1500)).toBe(false);
		expect(cache.stats().retainedBytes).toBe(0);
		expect(cache.stats().overBudget).toBe(false);
		expect(cache.prepare(new Set(['a']), new Map([['a', reserve]]), 1000)).toBe(true);
		expect(cache.insert(table('a'), reserve)).toBe(true);
		cache.observe(1000);
		expect(cache.stats().retainedBytes).toBe(1024);
		expect(cache.stats().peakBytes).toBe(2024);
		expect(cache.stats().overBudget).toBe(false);
	});

	it('counts pinned-but-evicted entries as live until release', () => {
		const cache = new AssemblyRowCache(100_000);
		cache.beginUpdate();
		const reserve = 2048;
		expect(cache.prepare(new Set(['a']), new Map([['a', reserve]]), 512)).toBe(true);
		expect(cache.insert(table('a'), reserve)).toBe(true);
		expect(cache.pin('a')).not.toBeNull();
		cache.observe(512);
		cache.clear();
		let stats = cache.stats();
		expect(stats.retainedBytes).toBe(0);
		expect(stats.evictedLiveBytes).toBe(1024);
		expect(stats.liveBytes).toBe(1024);
		expect(stats.evictedLiveEvents).toBe(1);
		expect(stats.peakBytes).toBe(1536);
		// A table still under an active pin is readable and reusable.
		expect(cache.table('a')).not.toBeNull();
		expect(cache.pin('a')).not.toBeNull();
		cache.unpin('a');
		expect(cache.stats().evictedLiveBytes).toBe(1024);
		cache.unpin('a');
		stats = cache.stats();
		expect(stats.evictedLiveBytes).toBe(0);
		expect(stats.liveBytes).toBe(0);
		expect(stats.overBudget).toBe(false);
	});

	it('evicts unpinned LRU entries to admit a new table within budget', () => {
		const cache = new AssemblyRowCache(3000);
		cache.beginUpdate();
		expect(cache.prepare(new Set(['a']), new Map([['a', 1500]]), 500)).toBe(true);
		expect(cache.insert(table('a'), 1500)).toBe(true);
		expect(cache.prepare(new Set(['b']), new Map([['b', 1500]]), 500)).toBe(true);
		expect(cache.stats().evictions).toBe(1);
		expect(cache.insert(table('b'), 1500)).toBe(true);
		cache.observe(500);
		const stats = cache.stats();
		expect(stats.retainedBytes).toBe(1024);
		expect(stats.evictedLiveBytes).toBe(0);
		expect(stats.peakBytes).toBeLessThanOrEqual(cache.budgetBytes);
		expect(stats.overBudget).toBe(false);
	});

	it('charges preallocated maxRays slots exactly before growth', () => {
		const cache = new AssemblyRowCache(100_000);
		const capacity = 32;
		const slot = allocatedSlot(capacity);
		slot.count = 16;
		const t: PrototypeTable = {
			key: 'pre',
			localPatches: 1,
			patches: [],
			slots: [slot],
			bytes: () => tableBytes(t),
		};
		const expected = TABLE_OVERHEAD + BYTES_PER_RAY * capacity + SLOT_OVERHEAD;
		expect(tableBytes(t)).toBe(expected);
		expect(slot.target.length).toBe(capacity);
		expect(slot.origin.length).toBe(capacity * 3);
		// Capacity is already present at reservation time; refinement only advances
		// the active count and never replaces arrays.
		slot.count = capacity;
		expect(tableBytes(t)).toBe(expected);
		expect(slot.target.length).toBe(capacity);
		cache.beginUpdate();
		expect(cache.prepare(new Set(['pre']), new Map([['pre', expected]]), 0)).toBe(true);
		expect(cache.insert(t, expected)).toBe(true);
		cache.observe(0);
		expect(cache.stats().retainedBytes).toBe(expected);
	});

	it('refuses admission one byte below the exact allocation reserve and recovers', () => {
		const capacity = 32;
		const exact = TABLE_OVERHEAD + BYTES_PER_RAY * capacity + SLOT_OVERHEAD;
		const refused = new AssemblyRowCache(exact - 1);
		refused.beginUpdate();
		expect(refused.prepare(new Set(['a']), new Map([['a', exact]]), 0)).toBe(false);
		expect(refused.stats().retainedBytes).toBe(0);
		const accepted = new AssemblyRowCache(exact);
		accepted.beginUpdate();
		expect(accepted.prepare(new Set(['a']), new Map([['a', exact]]), 0)).toBe(true);
		const slot = allocatedSlot(capacity);
		const t: PrototypeTable = { key: 'a', localPatches: 1, patches: [], slots: [slot], bytes: () => tableBytes(t) };
		expect(tableBytes(t)).toBe(exact);
		expect(accepted.insert(t, exact)).toBe(true);
		accepted.observe(0);
		expect(accepted.stats().retainedBytes).toBe(exact);
		expect(accepted.stats().overBudget).toBe(false);
	});

	it('refuses new admission when pinned live bytes leave no room', () => {
		const cache = new AssemblyRowCache(2500);
		cache.beginUpdate();
		expect(cache.prepare(new Set(['a']), new Map([['a', 1500]]), 500)).toBe(true);
		expect(cache.insert(table('a'), 1500)).toBe(true);
		expect(cache.pin('a')).not.toBeNull();
		cache.clear();
		// Pinned a still reserves 1500 bytes; b needs 1500 + 500 working.
		expect(cache.prepare(new Set(['a', 'b']), new Map([['b', 1500]]), 500)).toBe(false);
		expect(cache.table('b')).toBeNull();
		expect(cache.stats().retainedBytes).toBe(0);
		expect(cache.stats().evictedLiveBytes).toBe(1024);
		expect(cache.stats().overBudget).toBe(false);
	});
});
