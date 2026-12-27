import { createAppCapacity } from '$lib/render/optics/app-capacity';
import { receiverGeometryKey } from '$lib/render/g4/lifecycle-dependencies';
import { describe, expect, it, vi } from 'vitest';
import {
	OPTICAL_CPU_TRIAL_BYTES,
	OPTICAL_GPU_TRIAL_BYTES,
	createOpticalCapacity,
} from '$lib/render/optics/capacity';
import {
	DEGRADATION_LADDER,
	OPTICAL_FLOOR_POLICY,
	OPTICAL_WORKING_TARGET_BYTES,
	appLimits,
	detectOpticalTier,
	evaluateWithholdingTrigger,
	limitsForTier,
	nextDegradationLevel,
} from '$lib/render/optics/resource-policy';
import {
	D1_PHYSICAL_AMPLIFICATION_DEFAULT,
	preflightDiffuseEnvelope,
} from '$lib/render/diffuse/memory';
import { transportMeter } from '$lib/render/skylight/bounce-d1';
import { admitAdaptiveRefinementIncrement } from '$lib/render/g4/caustic-producer';
import {
	receiverGeometryCache,
	releaseReceiverGeometry,
	type BuiltReceiverGeometry,
} from '$lib/render/g4/receiver-geometry-cache';
import { OpticalScene } from '$lib/render/optics/scene';
import { createSceneHost } from '$lib/render/optics/scene-host';

describe('WS5 · shared capacity ledger, residency classes & UMA cap', () => {
	it('tracks all four residency classes separately and enforces the unified UMA cap', () => {
		const capacity = createOpticalCapacity({ gpu: 100, cpu: 150, unified: 180 });
		const pinned = capacity.reserve('d1', { gpu: 0, cpu: 60 }, 'pinned-structural')!;
		const committed = capacity.reserve('g4', { gpu: 40, cpu: 20 }, 'committed-optical')!;
		const cached = capacity.reserve('geom-cache', { gpu: 0, cpu: 30 }, 'reproducible-cache')!;
		const scratch = capacity.reserve('cg-scratch', { gpu: 10, cpu: 10 }, 'job-scratch')!;

		expect(pinned && committed && cached && scratch).toBeTruthy();
		expect(capacity.stats().byClass).toEqual({
			'pinned-structural': { gpu: 0, cpu: 60 },
			'committed-optical': { gpu: 40, cpu: 20 },
			'reproducible-cache': { gpu: 0, cpu: 30 },
			'job-scratch': { gpu: 10, cpu: 10 },
		});
		expect(capacity.stats().unified).toEqual({ limit: 180, used: 170, peak: 170 });

		// Exceeds unified (170 + 20 = 190 > 180) even though gpu=50<=100 and cpu=140<=150.
		expect(capacity.reserve('extra', { gpu: 0, cpu: 20 }, 'job-scratch')).toBeNull();
		expect(capacity.stats().lastRefusal).toMatchObject({
			phase: 'reserve',
			domain: 'unified',
			entry: 'extra',
			deficitBytes: 10,
		});

		scratch.release();
		cached.release();
		committed.release();
		pinned.release();
		expect(capacity.stats().used).toEqual({ gpu: 0, cpu: 0 });
		expect(capacity.stats().unified.used).toBe(0);
		expect(capacity.stats().leases).toBe(0);
	});

	it('clamps setLimits against policy ceiling and keeps historical trial constants exported', () => {
		expect(OPTICAL_GPU_TRIAL_BYTES).toBe(64 * 2 ** 20);
		expect(OPTICAL_CPU_TRIAL_BYTES).toBe(128 * 2 ** 20);
		const capacity = createOpticalCapacity({ gpu: 128, cpu: 256, unified: 300 });
		capacity.setLimits({ gpu: 9999, cpu: 100, unified: 9999 });
		expect(capacity.limits()).toEqual({ gpu: 128, cpu: 100, unified: 300 });
	});

	it('performs dry-run GreedyDual-Size eviction before mutating state and refuses cleanly when insufficient', () => {
		let nowMs = 1000;
		const capacity = createOpticalCapacity(
			{ gpu: 0, cpu: 100 },
			{ now: () => nowMs, evictionHalfLifeMs: 1000 },
		);

		const evictedIds: string[] = [];
		let cacheAHeld = capacity.reserve('cache-a', { gpu: 0, cpu: 40 }, 'reproducible-cache')!;
		let cacheBHeld = capacity.reserve('cache-b', { gpu: 0, cpu: 40 }, 'reproducible-cache')!;

		capacity.registerCache({
			id: 'cache-a',
			owner: 'cache-a',
			bytes: { gpu: 0, cpu: 40 },
			recomputeCostMs: 5, // cheaper to recompute → evicted first
			lastUsedAt: 0,
			evict: () => {
				evictedIds.push('cache-a');
				cacheAHeld.release();
			},
		});
		capacity.registerCache({
			id: 'cache-b',
			owner: 'cache-b',
			bytes: { gpu: 0, cpu: 40 },
			recomputeCostMs: 500, // expensive to recompute → kept
			lastUsedAt: 1000,
			evict: () => {
				evictedIds.push('cache-b');
				cacheBHeld.release();
			},
		});

		// Dry-run refusal: timeline needs 120 B > 100 B limit; NO cache may be evicted.
		const refused = capacity.admitTimeline('big-job', [
			{ name: 'forward', bytes: { gpu: 0, cpu: 120 }, residencyClass: 'job-scratch' },
		]);
		expect(refused.ok).toBe(false);
		expect(evictedIds).toEqual([]);
		expect(capacity.stats().cacheCount).toBe(2);
		if (!refused.ok) {
			expect(refused.refusal).toMatchObject({
				phase: 'forward',
				domain: 'cpu',
				entry: 'big-job',
				deficitBytes: 20,
			});
		}

		// Timeline needs 60 B peak; evicting only cache-a (40 B) frees enough (used 40 + 60 = 100).
		const admitted = capacity.admitTimeline('medium-job', [
			{ name: 'receivers', bytes: { gpu: 0, cpu: 20 }, residencyClass: 'reproducible-cache' },
			{ name: 'forward', bytes: { gpu: 0, cpu: 60 }, residencyClass: 'job-scratch' },
			{ name: 'atomic-swap', bytes: { gpu: 0, cpu: 40 }, residencyClass: 'committed-optical' },
		]);
		expect(admitted.ok).toBe(true);
		expect(evictedIds).toEqual(['cache-a']);
		expect(capacity.stats().evictions).toBe(1);
		if (admitted.ok) {
			expect(admitted.lease.advancePhase('forward')).toBe(true);
			expect(admitted.lease.commit({ gpu: 0, cpu: 30 }, 'committed-optical')).toBe(true);
			expect(capacity.stats().byClass['committed-optical'].cpu).toBe(30);
			admitted.lease.release();
		}
		cacheBHeld.release();
		capacity.unregisterCache('cache-b');
		expect(capacity.stats().used.cpu).toBe(0);
		expect(capacity.stats().cacheCount).toBe(0);
	});

	it('admits nothing against memory that a cache said it would give back and did not', () => {
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 100 });
		const stuck = (id: string, evict: () => void) => {
			const lease = capacity.reserve(id, { gpu: 0, cpu: 40 }, 'reproducible-cache')!;
			capacity.registerCache({ id, owner: id, bytes: { gpu: 0, cpu: 40 }, recomputeCostMs: 1, evict });
			return lease;
		};
		// One fails while it leaves, one leaves without letting go.
		const leases = [
			stuck('throws', () => {
				throw new Error('evict');
			}),
			stuck('keeps', () => {}),
		];
		const wanted = { gpu: 0, cpu: 60 };
		expect(capacity.reserve('cache', wanted, 'reproducible-cache', 1e6)).toBeNull();
		expect(capacity.reserve('job', wanted, 'job-scratch')).toBeNull();
		expect(capacity.admitTimeline('phases', [{ name: 'only', bytes: wanted }])).toMatchObject({
			ok: false,
			refusal: { deficitBytes: 40 },
		});
		expect(capacity.stats().used.cpu).toBe(80);
		for (const lease of leases) lease.release();
		expect(capacity.reserve('job', wanted, 'job-scratch')).not.toBeNull();
	});

	it('respects pinned cache entries during GreedyDual-Size eviction', () => {
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 100 });
		const held = capacity.reserve('pinned-cache', { gpu: 0, cpu: 80 }, 'reproducible-cache')!;
		const evict = vi.fn(() => held.release());
		capacity.registerCache({
			id: 'pinned-cache',
			owner: 'pinned-cache',
			bytes: { gpu: 0, cpu: 80 },
			recomputeCostMs: 1,
			isPinned: () => true,
			evict,
		});
		const refused = capacity.admitTimeline('job', [
			{ name: 'forward', bytes: { gpu: 0, cpu: 50 }, residencyClass: 'job-scratch' },
		]);
		expect(refused.ok).toBe(false);
		expect(evict).not.toHaveBeenCalled();
		held.release();
		capacity.unregisterCache('pinned-cache');
	});

	it('admits disjoint GPU and CPU phases under a UMA cap smaller than maxGpu + maxCpu', () => {
		const capacity = createOpticalCapacity({ gpu: 100, cpu: 100, unified: 120 });
		const admitted = capacity.admitTimeline('disjoint-job', [
			{ name: 'cpu-heavy', bytes: { gpu: 10, cpu: 90 }, residencyClass: 'job-scratch' },
			{ name: 'gpu-heavy', bytes: { gpu: 90, cpu: 10 }, residencyClass: 'job-scratch' },
		]);
		expect(admitted.ok).toBe(true);
		if (admitted.ok) {
			expect(admitted.lease.advancePhase('gpu-heavy')).toBe(true);
			expect(capacity.stats().unified.used).toBe(100);
			admitted.lease.release();
		}
		expect(capacity.stats().unified.used).toBe(0);
	});

	it('preserves the trued-up phase budget across advancePhase (explicit phase table)', () => {
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 10_000 });
		const admitted = capacity.admitTimeline('trueup-table', [
			{ name: 'receivers', bytes: { gpu: 0, cpu: 100 }, residencyClass: 'job-scratch' },
			{ name: 'forward', bytes: { gpu: 0, cpu: 500 }, residencyClass: 'job-scratch' },
			{ name: 'reconstruction', bytes: { gpu: 0, cpu: 900 }, residencyClass: 'job-scratch' },
		]);
		expect(admitted.ok).toBe(true);
		if (!admitted.ok) return;
		const { lease } = admitted;
		// Receiver build came in smaller than preflight: exact budgets are 200/300.
		expect(
			lease.trueUp(
				{ gpu: 0, cpu: 300 },
				{
					phaseTable: [
						{ name: 'forward', bytes: { gpu: 0, cpu: 200 } },
						{ name: 'reconstruction', bytes: { gpu: 0, cpu: 300 } },
					],
				},
			),
		).toBe(true);
		expect(capacity.stats().byClass['job-scratch'].cpu).toBe(300);
		expect(lease.advancePhase('forward')).toBe(true);
		expect(lease.bytes().cpu).toBe(200); // never the stale 500
		expect(capacity.stats().byClass['job-scratch'].cpu).toBe(200);
		expect(lease.advancePhase('reconstruction')).toBe(true);
		expect(lease.bytes().cpu).toBe(300); // never the stale 900
		lease.release();
		expect(capacity.stats().byClass['job-scratch'].cpu).toBe(0);
		expect(capacity.stats().unified.used).toBe(0);
	});

	it('scales remaining phases by the measured/preflight ratio when no table is given', () => {
		const capacity = createOpticalCapacity({ gpu: 1000, cpu: 10_000 });
		const admitted = capacity.admitTimeline('trueup-scale', [
			{ name: 'receivers', bytes: { gpu: 10, cpu: 100 }, residencyClass: 'job-scratch' },
			{ name: 'forward', bytes: { gpu: 0, cpu: 500 }, residencyClass: 'job-scratch' },
			{ name: 'reconstruction', bytes: { gpu: 40, cpu: 900 }, residencyClass: 'job-scratch' },
		]);
		expect(admitted.ok).toBe(true);
		if (!admitted.ok) return;
		const { lease } = admitted;
		expect(lease.trueUp({ gpu: 20, cpu: 50 })).toBe(true); // gpu x2, cpu x0.5
		expect(lease.advancePhase('forward')).toBe(true);
		expect(lease.bytes()).toEqual({ gpu: 0, cpu: 250 });
		expect(lease.advancePhase('reconstruction')).toBe(true);
		expect(lease.bytes()).toEqual({ gpu: 80, cpu: 450 });
		expect(lease.advancePhase('receivers')).toBe(true);
		expect(lease.bytes()).toEqual({ gpu: 20, cpu: 50 }); // current phase entry == measurement
		lease.release();
		expect(capacity.stats().unified.used).toBe(0);
	});

	it('rejects a true-up phase table naming an undeclared phase without mutating the lease', () => {
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 1000 });
		const admitted = capacity.admitTimeline('trueup-bad', [
			{ name: 'receivers', bytes: { gpu: 0, cpu: 100 }, residencyClass: 'job-scratch' },
			{ name: 'forward', bytes: { gpu: 0, cpu: 200 }, residencyClass: 'job-scratch' },
		]);
		expect(admitted.ok).toBe(true);
		if (!admitted.ok) return;
		expect(() =>
			admitted.lease.trueUp(
				{ gpu: 0, cpu: 50 },
				{ phaseTable: [{ name: 'nope', bytes: { gpu: 0, cpu: 1 } }] },
			),
		).toThrow(RangeError);
		expect(admitted.lease.bytes().cpu).toBe(100);
		admitted.lease.advancePhase('forward');
		expect(admitted.lease.bytes().cpu).toBe(200);
		admitted.lease.release();
	});

	it('releases a trued-up lease cleanly when the job is aborted mid-timeline', () => {
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 10_000 });
		const admitted = capacity.admitTimeline('trueup-abort', [
			{ name: 'receivers', bytes: { gpu: 0, cpu: 100 }, residencyClass: 'job-scratch' },
			{ name: 'forward', bytes: { gpu: 0, cpu: 500 }, residencyClass: 'job-scratch' },
		]);
		expect(admitted.ok).toBe(true);
		if (!admitted.ok) return;
		const { lease } = admitted;
		lease.trueUp(
			{ gpu: 0, cpu: 120 },
			{ phaseTable: [{ name: 'forward', bytes: { gpu: 0, cpu: 150 } }] },
		);
		lease.advancePhase('forward');
		expect(capacity.stats().byClass['job-scratch'].cpu).toBe(150);
		lease.release(); // abort path
		expect(lease.released()).toBe(true);
		expect(lease.advancePhase('receivers')).toBe(false);
		expect(lease.trueUp({ gpu: 0, cpu: 1 })).toBe(false);
		expect(capacity.stats().byClass['job-scratch'].cpu).toBe(0);
		expect(capacity.stats().unified.used).toBe(0);
	});

	it('charges cached receiver geometry once as reproducible-cache and releases on eviction or invalidation', () => {
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 1000 });
		const scene = new OpticalScene();
		const cache = receiverGeometryCache(scene, capacity);
		const deps = {
			epoch: 'e:1:0:1',
			sceneDigest: 'digest-1',
			patchSizeM: 0.5,
			cellSizeM: 0.125,
			maxLeaves: 8192,
		};
		const fakeBuilt = { accountedBytes: 400 } as unknown as BuiltReceiverGeometry;

		cache.store(deps, fakeBuilt);
		expect(cache.chargedBytes()).toBe(400);
		expect(capacity.stats().byClass['reproducible-cache'].cpu).toBe(400);
		expect(capacity.stats().used.cpu).toBe(400);

		// Pressure evicts the unpinned geometry cache and frees its lease.
		const admitted = capacity.admitTimeline('incoming', [
			{ name: 'forward', bytes: { gpu: 0, cpu: 800 }, residencyClass: 'job-scratch' },
		]);
		expect(admitted.ok).toBe(true);
		expect(cache.chargedBytes()).toBe(0);
		expect(capacity.stats().byClass['reproducible-cache'].cpu).toBe(0);
		if (admitted.ok) admitted.lease.release();

		// Store again and release on snapshot invalidation.
		cache.store(deps, fakeBuilt);
		expect(capacity.stats().used.cpu).toBe(400);
		releaseReceiverGeometry(scene);
		expect(capacity.stats().used.cpu).toBe(0);
		expect(capacity.stats().cacheCount).toBe(0);
	});

	it('shares one full-resolution receiver mesh between cell limits it fits', () => {
		const cache = receiverGeometryCache(new OpticalScene());
		const deps = {
			epoch: 'e:1:0:1',
			sceneDigest: 'digest-1',
			patchSizeM: 0.5,
			cellSizeM: 0.125,
			maxLeaves: 16_384,
		};
		const built = { accountedBytes: 1, mesh: { leafCount: 5_000 } } as unknown as BuiltReceiverGeometry;
		cache.store(deps, built);
		const wider = cache.lookup({ ...deps, maxLeaves: 131_072 });
		expect(wider?.built).toBe(built);
		expect(wider?.key).toBe(receiverGeometryKey({ ...deps, maxLeaves: 131_072 }));
		// 5,000 cells do not fit half of 8,192, so that limit builds its own coarser mesh.
		expect(cache.lookup({ ...deps, maxLeaves: 8_192 })).toBeNull();

		// A coarsened mesh belongs to the limit that forced it.
		cache.store(deps, built, { sizeM: 0.125, coarser: [['0,0,0', 0.25]] });
		expect(cache.lookup({ ...deps, maxLeaves: 131_072 })).toBeNull();

		// It also belongs to the casters it stays fine around.
		cache.store(deps, built, { sizeM: 0.125, coarser: [['0,0,0', 0.25]] }, { castersKey: 'orb' });
		expect(cache.lookup(deps, 'orb')?.built).toBe(built);
		expect(cache.lookup(deps, 'orb\nmirror')).toBeNull();
	});
});

describe('WS5 · tier detection, degradation ladder & withholding triggers', () => {
	it('uses deviceMemory strictly as a downward guard (< 8, NOT <= 8)', () => {
		// Chrome caps deviceMemory at 8 on 16+ GB M2 Macs!
		expect(detectOpticalTier({ deviceMemory: 8 }).tier).toBe('tier-1-floor-m2-16gb');
		expect(detectOpticalTier({ deviceMemory: undefined }).tier).toBe('tier-1-floor-m2-16gb');
		expect(detectOpticalTier({ deviceMemory: 4 }).tier).toBe('tier-0-subfloor');
		expect(detectOpticalTier({ deviceMemory: 8, sessionDemoted: true }).tier).toBe('tier-0-subfloor');
		expect(detectOpticalTier({}).higherTiersStatus).toBe('unqualified');
		expect(OPTICAL_FLOOR_POLICY.status).toBe('provisional-pre-measurement');
		expect(OPTICAL_FLOOR_POLICY.limits.cpu).toBe(320 * 2 ** 20);
		expect(OPTICAL_FLOOR_POLICY.limits.gpu).toBe(96 * 2 ** 20);
		expect(OPTICAL_FLOOR_POLICY.limits.unified).toBe(384 * 2 ** 20);
		expect(limitsForTier(OPTICAL_FLOOR_POLICY, 'tier-0-subfloor').cpu).toBeLessThan(
			limitsForTier(OPTICAL_FLOOR_POLICY, 'tier-1-floor-m2-16gb').cpu,
		);
	});

	it('gives the experimental app budget only to machines that report the floor tier\'s memory', () => {
		const app = appLimits({ deviceMemory: 8 });
		expect(app).toEqual({
			cpu: 1024 * 2 ** 20,
			gpu: 256 * 2 ** 20,
			unified: 1024 * 2 ** 20,
			peak: 1280 * 2 ** 20,
		});
		expect(OPTICAL_WORKING_TARGET_BYTES).toBe(750 * 2 ** 20);
		expect(appLimits({})).toEqual(OPTICAL_FLOOR_POLICY.limits);
		expect(appLimits({ deviceMemory: 4 })).toEqual(OPTICAL_FLOOR_POLICY.subfloorLimits);
		expect(appLimits({ deviceMemory: 8, sessionDemoted: true })).toEqual(
			OPTICAL_FLOOR_POLICY.subfloorLimits,
		);
	});

	it('lets only job scratch use the temporary peak', () => {
		const capacity = createOpticalCapacity({ gpu: 100, cpu: 200, unified: 200, peak: 250 });
		expect(capacity.reserve('kept', { gpu: 0, cpu: 150 }, 'committed-optical')).not.toBeNull();
		expect(capacity.reserve('more', { gpu: 60, cpu: 0 }, 'committed-optical')).toBeNull();
		const scratch = capacity.reserve('job', { gpu: 60, cpu: 40 }, 'job-scratch');
		expect(scratch).not.toBeNull();
		expect(capacity.reserve('job', { gpu: 1, cpu: 0 }, 'job-scratch')).toBeNull();
		scratch!.release();
		const admitted = capacity.admitTimeline('update', [
			{ name: 'solve', bytes: { gpu: 60, cpu: 40 }, residencyClass: 'job-scratch' },
			{ name: 'swap', bytes: { gpu: 0, cpu: 50 }, residencyClass: 'committed-optical' },
		]);
		expect(admitted.ok).toBe(true);
		const refused = capacity.admitTimeline('update', [
			{ name: 'swap', bytes: { gpu: 60, cpu: 0 }, residencyClass: 'committed-optical' },
		]);
		expect(refused.ok).toBe(false);
	});

	it('makes all canvases of a page share one budget, and gives back what a canvas held', () => {
		const app = createAppCapacity({ gpu: 100, cpu: 100, unified: 150 });
		const stage = app.join();
		const preview = app.join();
		const held = stage.capacity.reserve('stage', { gpu: 40, cpu: 70 })!;
		expect(preview.capacity.reserve('preview', { gpu: 0, cpu: 31 })).toBeNull();
		expect(preview.capacity.stats().lastRefusal).toMatchObject({ domain: 'cpu', usedBytes: 70 });
		expect(preview.capacity.reserve('preview', { gpu: 20, cpu: 21 })).toBeNull();
		expect(preview.capacity.reserve('preview', { gpu: 20, cpu: 20 })).not.toBeNull();
		held.release();
		expect(preview.capacity.reserve('preview', { gpu: 0, cpu: 80 })).not.toBeNull();
		preview.leave();
		expect(stage.capacity.reserve('stage', { gpu: 50, cpu: 100 })).not.toBeNull();
	});

	it('grows an elastic budget with what is asked for, and gives room back under strain', () => {
		let at = 0;
		const app = createAppCapacity({ gpu: 100, cpu: 100, unified: 150 }, { elastic: true, now: () => at });
		const { capacity } = app.join();
		const other = app.join().capacity;
		const room = () => capacity.limits().cpu;
		expect(room()).toBe(200);
		expect(capacity.reserve('large', { gpu: 0, cpu: 260 })).toBeNull();
		capacity.learn(capacity.demand(), false);
		expect(capacity.limits()).toEqual({ gpu: 520, cpu: 520, unified: 780 });
		expect(other.limits()).toEqual(capacity.limits());
		expect(capacity.reserve('large', { gpu: 0, cpu: 260 })).not.toBeNull();
		expect(app.join().capacity.limits()).toEqual(capacity.limits());
		// The same need asks for no more room.
		capacity.learn(capacity.demand(), false);
		expect(room()).toBe(520);

		capacity.learn(capacity.demand(), true);
		expect(room()).toBe(260);
		at = 59_000;
		capacity.learn(capacity.demand(), false);
		expect(room()).toBe(260);
		at = 61_000;
		capacity.learn(capacity.demand(), false);
		expect(room()).toBe(520);
		// A second strain is remembered for longer, and room never falls below the base.
		capacity.learn(capacity.demand(), true);
		at = 122_000;
		capacity.learn(capacity.demand(), false);
		expect(room()).toBe(260);
		for (let n = 0; n < 9; n++) {
			at += 3_600_000;
			capacity.learn(capacity.demand(), true);
			expect(room()).toBeGreaterThanOrEqual(100);
		}
	});

	it('lets a job that runs double its room once, unless the budget is strained or fixed', () => {
		let at = 0;
		const app = createAppCapacity({ gpu: 100, cpu: 100 }, { elastic: true, now: () => at });
		const page = app.join().capacity;
		const worker = createOpticalCapacity(undefined, { ceiling: null });
		const sync = () => worker.setLimits(page.limits(), page.reach());
		sync();
		let evicted = 0;
		const cache = worker.reserve('cache', { gpu: 150, cpu: 0 }, 'reproducible-cache')!;
		worker.registerCache({ id: 'cache', owner: 'cache', bytes: { gpu: 150, cpu: 0 }, recomputeCostMs: 1, yields: true, evict: () => (evicted++, cache.release()) });
		// More than it may ever have changes nothing.
		expect(worker.reserve('job', { gpu: 500, cpu: 0 }, 'job-scratch')).toBeNull();
		expect(worker.limits().gpu).toBe(200);
		expect(worker.reserve('job', { gpu: 150, cpu: 0 }, 'job-scratch')).not.toBeNull();
		expect([worker.limits().gpu, evicted]).toEqual([400, 0]);
		// Once: the page has to hear of it first.
		expect(worker.reserve('job', { gpu: 300, cpu: 0 }, 'job-scratch')).toBeNull();
		page.learn(worker.demand(), false);
		sync();
		expect(worker.limits().gpu).toBeGreaterThan(400);
		// An allocation that failed ends it at once, and so does a strain that the page saw.
		worker.noteShortage();
		const held = worker.limits().gpu;
		expect(worker.reserve('job', { gpu: held, cpu: 0 }, 'job-scratch')).toBeNull();
		expect(worker.limits().gpu).toBe(held);
		page.learn(worker.demand(), true);
		expect(page.reach()).toBeNull();
		at = 1e9;
		expect(page.reach()).not.toBeNull();
		expect(createAppCapacity({ gpu: 100, cpu: 100 }).join().capacity.reach()).toBeNull();
	});

	it('leaves a budget alone that is not elastic', () => {
		const { capacity } = createAppCapacity({ gpu: 100, cpu: 100, unified: 150 }).join();
		expect(capacity.reserve('large', { gpu: 0, cpu: 260 })).toBeNull();
		capacity.learn(capacity.demand(), false);
		expect(capacity.limits()).toEqual({ gpu: 100, cpu: 100, unified: 150 });
	});

	it('lets a cache take the place of those that save less time for their bytes, or of none', () => {
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 100 });
		const gone: string[] = [];
		const keep = (id: string, cpu: number, savesMs: number, pinned = false) => {
			const lease = capacity.reserve(id, { gpu: 0, cpu }, 'reproducible-cache', savesMs);
			if (lease)
				capacity.registerCache({
					id,
					owner: id,
					bytes: { gpu: 0, cpu },
					recomputeCostMs: savesMs,
					isPinned: () => pinned,
					evict: () => {
						gone.push(id);
						lease.release();
					},
				});
			return lease !== null;
		};
		expect(keep('cheap', 40, 40)).toBe(true);
		expect(keep('dear', 40, 4000)).toBe(true);
		// Worth more than one of them, but its place alone is not enough: nothing goes for nothing.
		expect(keep('large', 80, 800)).toBe(false);
		expect(gone).toEqual([]);
		expect(keep('worthless', 40, 20)).toBe(false);
		expect(keep('better', 40, 400, true)).toBe(true);
		expect(gone).toEqual(['cheap']);
		// One in use stays, whatever it saves.
		expect(keep('best', 60, 60_000)).toBe(true);
		expect(gone).toEqual(['cheap', 'dear']);
		expect(keep('most', 60, 6_000_000)).toBe(true);
		expect(gone).toEqual(['cheap', 'dear', 'best']);
		expect(capacity.stats().used.cpu).toBe(100);
	});

	it('lets caches go down to a target, the cheapest to rebuild first and none in use', () => {
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 1000 }, { now: () => 0 });
		const gone: string[] = [];
		for (const [id, recomputeCostMs, pinned] of [
			['dear', 900, false],
			['cheap', 10, false],
			['used', 0, true],
		] as const) {
			const lease = capacity.reserve(id, { gpu: 0, cpu: 100 }, 'reproducible-cache')!;
			capacity.registerCache({
				id,
				owner: id,
				bytes: { gpu: 0, cpu: 100 },
				recomputeCostMs,
				isPinned: () => pinned,
				evict: () => (gone.push(id), lease.release()),
			});
		}
		expect(capacity.trim(300)).toEqual([]);
		expect(capacity.trim(250)).toEqual(['cheap']);
		expect(capacity.trim(0)).toEqual(['dear']);
		expect(gone).toEqual(['cheap', 'dear']);
		expect(capacity.held()).toEqual({ gpu: 0, cpu: 100 });
	});

	it('implements L0–L6 degradation ladder and observable runtime withholding triggers', () => {
		expect(DEGRADATION_LADDER.map((s) => s.id)).toEqual(['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
		expect(nextDegradationLevel(0)).toBe(1);
		expect(nextDegradationLevel(6)).toBe(6);

		expect(evaluateWithholdingTrigger({ ladderLevel: 4, sustainedLatencyBreach: true }).withhold).toBe(
			false,
		);
		expect(evaluateWithholdingTrigger({ ladderLevel: 5, sustainedLatencyBreach: true })).toMatchObject(
			{ withhold: true, trigger: 'sustained-latency-after-l5', label: 'g4-withheld-latency' },
		);
		expect(
			evaluateWithholdingTrigger({
				ladderLevel: 5,
				refusal: {
					phase: 'forward',
					domain: 'cpu',
					entry: 'g4',
					requiredBytes: 200,
					limitBytes: 100,
					usedBytes: 80,
					evictableBytes: 0,
					deficitBytes: 100,
				},
			}),
		).toMatchObject({ withhold: true, trigger: 'admission-deficit-after-l5' });
		expect(evaluateWithholdingTrigger({ ladderLevel: 0, workerOrDeviceLost: true })).toMatchObject({
			withhold: true,
			trigger: 'worker-or-device-loss',
		});
		expect(evaluateWithholdingTrigger({ ladderLevel: 0, rPropertyViolation: true })).toMatchObject({
			withhold: true,
			trigger: 'r-property-violation',
		});
	});
});

describe('WS5 · D1 preflight reserve-before-dispatch & adaptive G4 increment seam', () => {
	it('computes calibrated D1 preflight envelopes and reserves before dispatch', () => {
		const env = preflightDiffuseEnvelope({
			previousRetainedBytes: 1000,
			previousPeakBytes: 1500,
			level: 'fine',
		});
		expect(env.peakBytes).toBe(Math.ceil(1500 * 1.25 * D1_PHYSICAL_AMPLIFICATION_DEFAULT));

		const capacity = createOpticalCapacity({ gpu: 0, cpu: 10_000 });
		const meter = transportMeter({ capacity: () => capacity });
		const pre = meter.reserveBeforeDispatch({ level: 'coarse', estimatedPatches: 1, displayPoints: 0 });
		expect(pre.clamped).toBe(false);
		expect(capacity.stats().used.cpu).toBe(pre.reservedBytes);
		expect(capacity.stats().byClass['pinned-structural'].cpu).toBe(pre.reservedBytes);
		meter.release();
		expect(capacity.stats().used.cpu).toBe(0);
	});

	it('clamps adaptive G4 refinement increments with explicit receiver-coarsened label', () => {
		const capacity = createOpticalCapacity({ gpu: 0, cpu: 1000 });
		const ok = admitAdaptiveRefinementIncrement(capacity, 600);
		expect(ok.ok).toBe(true);
		const refused = admitAdaptiveRefinementIncrement(capacity, 600);
		expect(refused.ok).toBe(false);
		if (!refused.ok) {
			expect(refused.label).toBe('receiver-coarsened');
			expect(refused.refusal?.deficitBytes).toBe(200);
		}
		if (ok.ok) ok.lease.release();
		expect(capacity.stats().used.cpu).toBe(0);
	});

	it('transportMeter sheds on unified UMA cap overflow and commits calibrated preflightMultiplier', () => {
		const capacity = createOpticalCapacity({ gpu: 600, cpu: 1000, unified: 800 });
		const gpuLease = capacity.reserve('gpu-display', { gpu: 500, cpu: 0 }, 'committed-optical');
		expect(gpuLease).not.toBeNull();
		let pressureCalls = 0;
		const meter = transportMeter({
			capacity: () => capacity,
			preflightMultiplier: 2.0,
			onPressure: () => {
				pressureCalls += 1;
				return true;
			},
		});
		// Retained 200 * 2.0 = 400 CPU; 400 <= 1000 CPU cap, BUT 500 GPU + 400 CPU = 900 > 800 unified!
		meter.record({ retained: 200, peak: 250 } as never);
		expect(capacity.stats().used.cpu).toBe(400);
		expect(meter.shed()).toBe(true);
		expect(pressureCalls).toBe(1);
		meter.release();
		gpuLease?.release();
		expect(capacity.stats().used.cpu).toBe(0);
	});

	it('scene-host honors sub-floor deviceMemory < 8 guard and custom tier limits', () => {
		const originalNav = globalThis.navigator;
		try {
			Object.defineProperty(globalThis, 'navigator', {
				configurable: true,
				value: { deviceMemory: 4 },
			});
			const subfloorHost = createSceneHost();
			expect(subfloorHost.capacity.limits()).toEqual(OPTICAL_FLOOR_POLICY.subfloorLimits);
			subfloorHost.host().dispose();

			const customLimits = { gpu: 32 * 1024 * 1024, cpu: 64 * 1024 * 1024, unified: 80 * 1024 * 1024 };
			const customHost = createSceneHost({}, { capacityLimits: customLimits });
			expect(customHost.capacity.limits()).toEqual(customLimits);
			customHost.host().dispose();
		} finally {
			Object.defineProperty(globalThis, 'navigator', {
				configurable: true,
				value: originalNav,
			});
		}
	});
});
