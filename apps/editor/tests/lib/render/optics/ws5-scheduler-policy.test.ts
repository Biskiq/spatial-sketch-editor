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
	});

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
});
