/**
 * G4 Stage 6b WS5 · coordinator scheduling policy (rank 5a/5b, same-epoch
 * deferral, 2:1 WRR, resumable rank-5 quanta, floored ageing, navigation
 * cooldown timer, sustained latency watchdog), dual-slot atomic generation
 * swap, progressive first-valid caustic delivery, and restart rung step-down.
 */
import { describe, expect, it } from 'vitest';
import { createOpticalCoordinator, opticalRequest } from '$lib/render/optics/coordinator';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createCausticGenerationStore } from '$lib/render/g4/resident-generation';
import {
	DEFAULT_CAUSTIC_BUDGET,
	produceCaustic,
	produceCausticProgressive,
	progressiveRootStages,
} from '$lib/render/g4/caustic-producer';
import { createCausticController } from '$lib/render/g4/caustic-controller';
import { mirrorScene } from '../g4/stage-6a-fixtures';

const EPOCH_A = { project: 'p1', source: 1, assets: 1, acceptance: 1 };
const EPOCH_B = { project: 'p1', source: 2, assets: 1, acceptance: 1 };

function req(
	producer: string,
	purpose: Parameters<typeof opticalRequest>[0]['purpose'],
	epoch = EPOCH_A,
) {
	return opticalRequest({
		project: 'p1',
		epoch,
		acceptedRevision: 'rev-1',
		dependencySignature: `${producer}-dep`,
		producer,
		producerVersion: '1',
		purpose,
		deviceGeneration: 1,
	});
}

describe('WS5 coordinator scheduling policy', () => {
	it('rank 5a (caustic-g4 first-valid) defers same-epoch trace-g3 settled while rank 0-4 preempts', async () => {
		let t = 0;
		const coord = createOpticalCoordinator({
			now: () => t,
			navigationCooldownMs: 150,
		});
		coord.bindAccepted({ project: 'p1', epoch: EPOCH_A, acceptedRevision: 'rev-1' });
		const order: string[] = [];

		// Hold slot with a rank-4 job so both 5a and 5b queue up before draining.
		let releaseBlocker!: () => void;
		const blockerDone = coord.submit(coord.open(req('trace-g3', 'coarse')), {
			run: () =>
				new Promise<void>((resolve) => {
					releaseBlocker = resolve;
				}),
		});
		const g3Settled = coord.submit(coord.open(req('trace-g3', 'settled')), {
			run: () => {
				order.push('g3-settled');
			},
		});
		const g4First = coord.submit(coord.open(req('caustic-g4', 'first-valid')), {
			run: () => {
				order.push('g4-first-valid');
			},
		});
		const preview = coord.submit(coord.open(req('trace-g3', 'preview')), {
			run: () => {
				order.push('preview');
			},
		});

		releaseBlocker();
		await Promise.all([blockerDone, g3Settled, g4First, preview]);
		expect(order).toEqual(['preview', 'g4-first-valid', 'g3-settled']);
	});

	it('rank 5b applies 2:1 weighted round-robin between trace-g3 settled and caustic-g4 refinement', async () => {
		let t = 0;
		const coord = createOpticalCoordinator({
			now: () => t,
			wrrG3Weight: 2,
			wrrG4Weight: 1,
		});
		coord.bindAccepted({ project: 'p1', epoch: EPOCH_A, acceptedRevision: 'rev-1' });
		const dispatched: string[] = [];

		let releaseGate!: () => void;
		const gate = coord.submit(coord.open(req('trace-g3', 'preview')), {
			run: () =>
				new Promise<void>((resolve) => {
					releaseGate = resolve;
				}),
		});

		const tasks: Promise<unknown>[] = [];
		for (let i = 0; i < 4; i++) {
			tasks.push(
				coord.submit(coord.open(req('trace-g3', 'settled')), {
					run: () => {
						dispatched.push('g3');
					},
				}),
			);
		}
		for (let i = 0; i < 2; i++) {
			tasks.push(
				coord.submit(coord.open(req('caustic-g4', 'refinement')), {
					run: () => {
						dispatched.push('g4');
					},
				}),
			);
		}
		releaseGate();
		await Promise.all([gate, ...tasks]);
		expect(dispatched).toEqual(['g3', 'g3', 'g4', 'g3', 'g3', 'g4']);
		expect(coord.stats().wrrG3Quanta).toBe(4);
		expect(coord.stats().wrrG4Quanta).toBe(2);
	});

	it('supports resumable rank-5 quanta (max 1 suspendedHeavy) and O(1) cancel on epoch change', async () => {
		let t = 0;
		const coord = createOpticalCoordinator({ now: () => t });
		coord.bindAccepted({ project: 'p1', epoch: EPOCH_A, acceptedRevision: 'rev-1' });

		const events: string[] = [];
		let heavyStarted!: () => void;
		let proceedToYield!: () => void;
		const startedPromise = new Promise<void>((resolve) => {
			heavyStarted = resolve;
		});
		const proceedPromise = new Promise<void>((resolve) => {
			proceedToYield = resolve;
		});

		let heavyYield: (() => Promise<void>) | undefined;
		const heavy = coord.submit(coord.open(req('caustic-g4', 'refinement')), {
			run: async ({ yieldQuantum, signal }) => {
				heavyYield = yieldQuantum;
				events.push('heavy-start');
				heavyStarted();
				await proceedPromise;
				await yieldQuantum?.();
				if (signal.aborted) {
					events.push('heavy-aborted');
					return 'aborted';
				}
				events.push('heavy-resumed');
				return 'ok';
			},
		});
		await startedPromise;
		// Queue a higher priority preview job, then let heavy reach its yieldQuantum.
		const high = coord.submit(coord.open(req('trace-g3', 'preview')), {
			run: () => {
				events.push('preview');
			},
		});
		proceedToYield();
		expect(typeof heavyYield).toBe('function');
		await Promise.all([heavy, high]);
		expect(events).toEqual(['heavy-start', 'preview', 'heavy-resumed']);
		expect(coord.stats().suspendedHeavyCount).toBe(0);

		// Epoch change cancels a suspended heavy job immediately.
		let secondYieldReady!: () => void;
		const secondReady = new Promise<void>((resolve) => {
			secondYieldReady = resolve;
		});
		const heavy2 = coord.submit(coord.open(req('caustic-g4', 'refinement')), {
			run: async ({ yieldQuantum, signal }) => {
				secondYieldReady();
				await yieldQuantum?.();
				return signal.aborted ? 'aborted' : 'ok';
			},
		});
		await secondReady;
		coord.bindAccepted({ epoch: EPOCH_B });
		const outcome2 = await heavy2;
		expect(outcome2.status).toBe('cancelled');
		expect(coord.stats().suspendedHeavyCount).toBe(0);
	});

	it('floors ageing so rank 5 never preempts rank 0-4 and rank 6-8 never preempts rank 5', async () => {
		let t = 0;
		const coord = createOpticalCoordinator({
			now: () => t,
			ageingIntervalMs: 1000,
		});
		coord.bindAccepted({ project: 'p1', epoch: EPOCH_A, acceptedRevision: 'rev-1' });
		const order: string[] = [];

		let release!: () => void;
		const gate = coord.submit(coord.open(req('trace-g3', 'input')), {
			run: () =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		});
		const bg = coord.submit(coord.open(req('trace-g3', 'background')), {
			run: () => {
				order.push('background');
			},
		});
		const refined = coord.submit(coord.open(req('trace-g3', 'refined')), {
			run: () => {
				order.push('refined');
			},
		});
		// Advance wait time far beyond ageing intervals.
		t = 60_000;
		const coarse = coord.submit(coord.open(req('trace-g3', 'coarse')), {
			run: () => {
				order.push('coarse');
			},
		});
		release();
		await Promise.all([gate, bg, refined, coarse]);
		expect(order).toEqual(['coarse', 'refined', 'background']);
	});

	it('noteNavigation defers rank >= 5 world sampling for cooldown and resumes via one-shot timer', async () => {
		let t = 0;
		let timerCb: (() => void) | null = null;
		let timerCount = 0;
		const coord = createOpticalCoordinator({
			now: () => t,
			navigationCooldownMs: 150,
			setTimer: (cb) => {
				timerCount += 1;
				timerCb = cb;
				return timerCount;
			},
			clearTimer: () => {
				timerCb = null;
			},
		});
		coord.bindAccepted({ project: 'p1', epoch: EPOCH_A, acceptedRevision: 'rev-1' });
		let ran = false;
		coord.noteNavigation(0);
		expect(coord.stats().inNavigationCooldown).toBe(true);
		const pending = coord.submit(coord.open(req('caustic-g4', 'first-valid')), {
			run: () => {
				ran = true;
			},
		});
		expect(ran).toBe(false);
		expect(coord.stats().navigationDeferrals).toBeGreaterThan(0);

		t = 151;
		(timerCb as (() => void) | null)?.();
		await pending;
		expect(ran).toBe(true);
		expect(coord.stats().inNavigationCooldown).toBe(false);
		expect(timerCount).toBe(1);
	});

	it('holds GPU work in the cooldown too, until it is for something more urgent', async () => {
		let t = 0;
		let timer: (() => void) | null = null;
		const coord = createOpticalCoordinator({
			now: () => t,
			navigationCooldownMs: 150,
			setTimer: (cb) => ((timer = cb), 1),
			clearTimer: () => void (timer = null),
		});
		coord.bindAccepted({ project: 'p1', epoch: EPOCH_A, acceptedRevision: 'rev-1' });
		const ran: string[] = [];
		let purpose: 'refined' | 'coarse' = 'refined';
		const group = (name: string) =>
			coord.submit(coord.open(req('optical-gpu', 'refined')), {
				kind: 'gpu',
				purposeNow: () => purpose,
				run: () => void ran.push(name),
			});
		coord.noteNavigation(0);
		const first = group('first');
		expect(ran).toEqual([]);
		// Coarse light is asked for behind it: what comes before has to go now.
		purpose = 'coarse';
		coord.wake();
		await first;
		expect(ran).toEqual(['first']);
		purpose = 'refined';
		const second = group('second');
		t = 100;
		coord.noteNavigation(100);
		t = 200;
		coord.wake();
		expect(ran).toEqual(['first']);
		t = 251;
		(timer as (() => void) | null)?.();
		await second;
		expect(ran).toEqual(['first', 'second']);
	});

	it('sustainedLatencyBreach triggers only when samples exceed target across window', () => {
		let t = 0;
		const coord = createOpticalCoordinator({
			now: () => t,
			interactionTargetMs: 24,
			sustainedLatencyWindowMs: 2000,
			sustainedLatencyMinSamples: 3,
		});
		expect(coord.sustainedLatencyBreach()).toBe(false);
		coord.noteInput(0);
		t = 40;
		coord.notePresentation(t);
		expect(coord.sustainedLatencyBreach()).toBe(false);
		coord.noteInput(t);
		t = 80;
		coord.notePresentation(t);
		expect(coord.sustainedLatencyBreach()).toBe(false);
		coord.noteInput(t);
		t = 120;
		coord.notePresentation(t);
		expect(coord.sustainedLatencyBreach()).toBe(true);
		// One fast frame clears the sustained breach.
		coord.noteInput(t);
		t = 130;
		coord.notePresentation(t);
		expect(coord.sustainedLatencyBreach()).toBe(false);
	});

	it('progressiveRootStages doubles from 12.5% to 100% and dual-slot atomic swap charges old+new on same epoch', async () => {
		expect(progressiveRootStages(1024, 0.125)).toEqual([128, 256, 512, 1024]);
		expect(progressiveRootStages(256, 0.125)).toEqual([32, 64, 128, 256]);

		const fixture = await mirrorScene();
		const settled = await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
		expect(settled.status).toBe('published');

		const stages: { roots: number; refining: boolean; purpose: string }[] = [];
		const outcome = await produceCausticProgressive(
			fixture.world.scene,
			fixture.host,
			2,
			fixture.epoch(),
			fixture.causticJob({ replicates: 2, rootsPerReplicate: 128, cellSizeM: 0.25 }),
			() => false,
			{
				firstShare: 0.25,
				onStage: (s) => {
					stages.push({
						roots: s.rootsPerReplicate,
						refining: s.isRefining,
						purpose: s.purpose,
					});
				},
			},
		);
		expect(outcome.status).toBe('published');
		expect(stages.length).toBeGreaterThanOrEqual(2);
		expect(stages[0]!.purpose).toBe('first-valid');
		expect(stages[0]!.refining).toBe(true);
		expect(stages.at(-1)!.refining).toBe(false);

		// Dual-slot atomic swap
		const capacity = createOpticalCapacity({ gpu: 64 * 1024 * 1024, cpu: 256 * 1024 * 1024 });
		const store = createCausticGenerationStore();
		const pub = await produceCaustic(
			fixture.world.scene,
			fixture.host,
			3,
			fixture.epoch(),
			fixture.causticJob({ replicates: 2, rootsPerReplicate: 64, cellSizeM: 0.25 }),
			() => false,
		);
		expect(pub.status).toBe('published');
		if (pub.status !== 'published') return;

		const swap1 = store.installAtomic(pub, fixture.epoch(), { capacity });
		expect(swap1.ok).toBe(true);
		if (!swap1.ok) return;
		expect(swap1.detachedOldBeforeSwap).toBe(false);
		const afterFirst = capacity.stats().used.cpu;
		expect(afterFirst).toBe(swap1.descriptor.residentBytes);

		const swap2 = store.installAtomic(pub, fixture.epoch(), { capacity });
		expect(swap2.ok).toBe(true);
		if (!swap2.ok) return;
		expect(swap2.detachedOldBeforeSwap).toBe(false);
		expect(swap2.swapPeakBytes).toBe(afterFirst + swap2.descriptor.residentBytes);
		// Old slot released immediately after swap.
		expect(capacity.stats().used.cpu).toBe(swap2.descriptor.residentBytes);

		// Epoch change detaches old generation BEFORE installing new one.
		const swapEpoch = store.installAtomic(pub, EPOCH_B, { capacity });
		expect(swapEpoch.ok).toBe(true);
		if (!swapEpoch.ok) return;
		expect(swapEpoch.detachedOldBeforeSwap).toBe(true);
		expect(capacity.stats().used.cpu).toBe(swapEpoch.descriptor.residentBytes);

		store.dispose();
		expect(capacity.stats().used.cpu).toBe(0);
	}, 15_000);

	it('controller restart step-down advances L0 -> L1 -> ... -> L6 and resets cleanly', () => {
		const controller = createCausticController({
			client: {
				caustic: async () => ({ status: 'cancelled', epoch: EPOCH_A, reason: 'mock' }),
				epoch: () => EPOCH_A,
				dependencyKey: () => 'dep',
			},
			settled: () => null,
			roots: () => [],
			invalidate: () => {},
		});
		expect(controller.stats().degradationLevel).toBe(0);
		expect(controller.stepDownDegradation()).toBe(1);
		expect(controller.stepDownDegradation()).toBe(2);
		for (let i = 0; i < 10; i++) controller.stepDownDegradation();
		expect(controller.stats().degradationLevel).toBe(6);
		controller.resetDegradation();
		expect(controller.stats().degradationLevel).toBe(0);
		controller.dispose();
	});

	it('cancelling a suspendedHeavy entry never underflows activeWorkers or exceeds workerLimit', async () => {
		let nowMs = 0;
		const coord = createOpticalCoordinator({
			now: () => nowMs,
			workerPoolLimit: 1,
		});
		coord.bindAccepted({ project: 'p1', epoch: EPOCH_A, acceptedRevision: 'rev-1' });

		// Start a rank-5.5 heavy G4 refinement job and suspend it by queuing a higher-priority job.
		const heavyToken = coord.open(req('caustic-g4', 'refinement', EPOCH_A));
		let reachedYield = false;
		let finishHeavy!: () => void;
		const heavyDone = new Promise<void>((r) => (finishHeavy = r));
		let heavyResumedAfterCancel = false;
		const heavyPromise = coord.submit(heavyToken, {
			kind: 'worker',
			producer: 'caustic-g4',
			run: async ({ yieldQuantum, signal }) => {
				// Queue a higher-priority visibility query so yieldQuantum suspends heavyToken.
				const visToken = coord.open(req('optical-query', 'visibility', EPOCH_A));
				void coord.submit(visToken, {
					kind: 'worker',
					producer: 'optical-query',
					run: async () => {
						await heavyDone;
						return 'vis-ok';
					},
				});
				reachedYield = true;
				await yieldQuantum?.();
				heavyResumedAfterCancel = signal.aborted;
				return 'heavy-done';
			},
		});

		await Promise.resolve();
		expect(reachedYield).toBe(true);
		expect(coord.stats().suspendedHeavyCount).toBe(1);
		expect(coord.stats().activeWorkers).toBe(1); // visToken owns the 1 worker slot

		// Cancel heavyToken while it is suspended: must NOT decrement visToken's activeWorkers slot!
		coord.cancel(heavyToken, 'cancelled');
		await heavyPromise;
		expect(heavyResumedAfterCancel).toBe(true);
		expect(coord.stats().suspendedHeavyCount).toBe(0);
		expect(coord.stats().activeWorkers).toBe(1);
		expect(coord.stats().peakActiveWorkers).toBeLessThanOrEqual(1);

		// Finish visToken and verify activeWorkers returns cleanly to 0 (no underflow).
		finishHeavy();
		await new Promise((r) => setTimeout(r, 0));
		expect(coord.stats().activeWorkers).toBe(0);
		expect(coord.stats().peakActiveWorkers).toBeLessThanOrEqual(1);
		coord.dispose();
	});

	it('drain() respects wrrPreferred for equal-rank 5.5 peers instead of unconditionally resuming suspendedHeavy', async () => {
		let nowMs = 0;
		const coord = createOpticalCoordinator({
			now: () => nowMs,
			workerPoolLimit: 1,
			wrrG3Weight: 2,
			wrrG4Weight: 1,
		});
		coord.bindAccepted({ project: 'p1', epoch: EPOCH_A, acceptedRevision: 'rev-1' });

		const order: string[] = [];
		// Start a rank-5.5 G4 refinement job (wrrPreferred starts as 'g3').
		const g4Token = coord.open(req('caustic-g4', 'refinement', EPOCH_A));
		const g4Promise = coord.submit(g4Token, {
			kind: 'worker',
			producer: 'caustic-g4',
			run: async ({ yieldQuantum }) => {
				order.push('g4:q1');
				// Queue a G3 settled peer at equal rank 5.5, then yield.
				const g3Token = coord.open(req('trace-g3', 'settled', EPOCH_A));
				void coord.submit(g3Token, {
					kind: 'worker',
					producer: 'trace-g3',
					run: async () => {
						order.push('g3:q1');
						return 'g3';
					},
				});
				await yieldQuantum?.();
				order.push('g4:q2');
				return 'g4';
			},
		});

		await g4Promise;
		// Because wrrPreferred is 'g3', drain() must dispatch g3:q1 BEFORE resuming suspended g4:q2.
		expect(order).toEqual(['g4:q1', 'g3:q1', 'g4:q2']);
		coord.dispose();
	});

	it('caustic-controller wires progressive first-valid -> refinement stages and C15 latency withholding', async () => {
		const purposes: Array<string | undefined> = [];
		const rootCounts: number[] = [];
		let breach = false;
		const controller = createCausticController({
			client: {
				caustic: async (job, _dep, _sig, opts) => {
					purposes.push(opts?.purpose);
					rootCounts.push(job.budget?.rootsPerReplicate ?? 0);
					return { status: 'absent', epoch: EPOCH_A, sourcesKey: 's', reason: 'no-caustic-caster', report: { labels: [] } as never };
				},
				epoch: () => EPOCH_A,
				dependencyKey: () => 'dep-1',
			},
			settled: () => ({
				serial: 1,
				sources: { sky: null, lights: [], key: 's' } as never,
				reflectance: [],
				labels: [],
			}),
			roots: () => [],
			invalidate: () => {},
			progressive: true,
			sustainedLatencyBreach: () => breach,
		});
		// First read starts stage 0 with purpose 'first-valid' at 12.5% of the default budget.
		controller.read();
		await new Promise((r) => setTimeout(r, 0));
		expect(purposes[0]).toBe('first-valid');
		expect(rootCounts[0]).toBe(DEFAULT_CAUSTIC_BUDGET.rootsPerReplicate / 8);

		// C15: after L5 + sustainedLatencyBreach, read() withholds with g4-withheld-latency.
		for (let i = 0; i < 5; i++) controller.stepDownDegradation();
		breach = true;
		expect(controller.read()).toBeNull();
		expect(controller.stats().lastReason).toBe('g4-withheld-latency');
		controller.dispose();
	});
});
