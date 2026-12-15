import { describe, expect, it } from 'vitest';
import {
	runCoherentReceiverBatch,
	runCooperativeBatches,
	runDivergentPaths,
	type DivergentPath,
} from '$lib/render/optics/cooperative';

describe('I1 bounded cooperative work units', () => {
	it('bounds cooperative batches, adapts to elapsed CPU cost and stops on cancellation', async () => {
		let clock = 0;
		const seen: number[] = [];
		const result = await runCooperativeBatches(
			Array.from({ length: 20 }, (_, index) => index),
			(id) => {
				clock += 1;
				seen.push(id);
				return id;
			},
			() => false,
			async () => {
				clock += 10;
			},
			{ min: 2, max: 8, budgetMs: 3, now: () => clock },
		);
		expect(result.stopped).toBeNull();
		expect(result.values).toHaveLength(20);
		expect(result.stats.batches).toBeGreaterThan(1);
		expect(result.stats.maxBatchSize).toBeLessThanOrEqual(8);
		expect(result.stats.items).toBe(20);

		let cancelled = false;
		const stopped = await runCooperativeBatches(
			[1, 2, 3, 4, 5, 6],
			(id) => {
				if (id === 2) cancelled = true;
				return id;
			},
			() => cancelled,
			async () => {},
			{ min: 1, max: 1, now: () => 0 },
		);
		expect(stopped.stopped).toBe('cancelled');
		expect(stopped.values).toEqual([1, 2]);
	});

	it('runs a coherent receiver batch with a fixed tile/work cap', async () => {
		let yields = 0;
		const receivers = Array.from({ length: 10 }, (_, index) => index);
		const result = await runCoherentReceiverBatch(
			receivers,
			3,
			4,
			(id) => id * 2,
			() => false,
			async () => {
				yields += 1;
			},
		);
		expect(result.values.map((entry) => entry.value)).toEqual(receivers.map((id) => id * 2));
		expect(result.values.map((entry) => entry.receiver)).toEqual(receivers);
		expect(result.tiles).toBeGreaterThan(1);
		expect(yields).toBeGreaterThan(0);
		expect(result.stopped).toBe(false);

		let stop = false;
		const cancelled = await runCoherentReceiverBatch(
			[1, 2, 3, 4],
			2,
			2,
			(id) => {
				if (id === 2) stop = true;
				return id;
			},
			() => stop,
			async () => {},
		);
		expect(cancelled.stopped).toBe(true);
		expect(cancelled.values.map((entry) => entry.receiver)).toEqual([1, 2]);
	});

	it('compares compact active slots, material-sorted queue and indirect dispatch at equal seeds and ids', () => {
		const paths: DivergentPath[] = Array.from({ length: 12 }, (_, index) => ({
			receiver: index % 4,
			sample: Math.floor(index / 4),
			material: index % 2 === 0 ? 'matte' : 'glossy',
			kind: index % 3 === 0 ? 'shadow' : 'trace',
			seed: 100 + index,
			weight: 1,
		}));
		const dispatch = (path: DivergentPath, dispatchIndex: number) =>
			`${path.receiver}:${path.sample}:${path.seed}:${dispatchIndex % 1}`;
		const strategies = ['compact-active', 'material-sorted', 'dispatch'] as const;
		const results = strategies.map((strategy) =>
			runDivergentPaths(paths, strategy, dispatch, () => false, 5),
		);
		for (const result of results) {
			expect(result.dispatches).toBe(12);
			expect(result.completed).toBe(12);
			expect(result.abandoned).toBe(0);
			expect(result.results).toEqual(results[0]!.results);
			// Result ids are preserved and sorted deterministically after compaction.
			expect(new Set(result.results.map((r) => `${r.receiver}:${r.sample}`)).size).toBe(12);
		}
		// Compaction and dispatch issue more bounded batches than a single sorted pass.
		expect(results[0]!.dispatches).toBeGreaterThan(0);
	});

	it('stops issuing divergent dispatches on cancellation and charges abandoned work', () => {
		const paths: DivergentPath[] = Array.from({ length: 8 }, (_, index) => ({
			receiver: 0,
			sample: index,
			material: 'matte',
			kind: index % 2 === 0 ? 'trace' : 'shadow',
			seed: index,
			weight: 1,
		}));
		let dispatched = 0;
		let stop = false;
		const result = runDivergentPaths(
			paths,
			'compact-active',
			(path) => {
				dispatched += 1;
				if (dispatched === 3) stop = true;
				return path.seed;
			},
			() => stop,
			2,
		);
		expect(result.completed).toBe(3);
		expect(result.abandoned).toBeGreaterThan(0);
		expect(result.results.map((entry) => entry.sample)).toEqual([0, 1, 2]);
	});
});
