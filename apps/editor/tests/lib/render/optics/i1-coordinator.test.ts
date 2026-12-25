import { describe, expect, it, vi } from 'vitest';
import type { GpuRetirement } from '$lib/render/optics/gpu-completion';
import {
	createOpticalCoordinator,
	opticalRequest,
	type OpticalRequestDescriptor,
} from '$lib/render/optics/coordinator';

const EPOCH = { project: 'p1', source: 1, assets: 0, acceptance: 2 };
const VIEW = {
	cameraKey: 'cam-a',
	projection: 'proj-a',
	viewport: [1280, 720] as [number, number],
	displayPurpose: 'stage',
};

function request(
	overrides: Partial<OpticalRequestDescriptor> = {},
): OpticalRequestDescriptor {
	return opticalRequest({
		project: 'p1',
		epoch: EPOCH,
		acceptedRevision: 'rev-1',
		dependencySignature: 'dep-1',
		producer: 'producer',
		producerVersion: 'v1',
		coverage: 'full',
		resolution: 256,
		purpose: 'background',
		deviceGeneration: 1,
		...overrides,
	});
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('I1 per-Canvas optical coordinator', () => {
	it('adopts only bounded worker pool one by default and two with measured headroom', async () => {
		const coordinator = createOpticalCoordinator();
		const gates = [deferred<void>(), deferred<void>(), deferred<void>()];
		const started: number[] = [];
		const base = request({ purpose: 'coarse' });
		for (let index = 0; index < 3; index += 1) {
			const token = coordinator.open(base);
			void coordinator.submit(token, {
				kind: 'worker',
				run: async () => {
					started.push(index);
					await gates[index]!.promise;
				},
			});
		}
		expect(started).toEqual([0]);
		gates[0]!.resolve();
		await flush();
		expect(started).toEqual([0, 1]);
		expect(coordinator.stats().peakActiveWorkers).toBe(1);
		coordinator.dispose();

		const measured = createOpticalCoordinator({
			workerPoolLimit: 2,
			secondWorkerHeadroom: () => true,
		});
		let release!: () => void;
		const hold = new Promise<void>((resolve) => {
			release = resolve;
		});
		const first = measured.open(request());
		const second = measured.open(request());
		void measured.submit(first, { kind: 'worker', run: () => hold });
		void measured.submit(second, { kind: 'worker', run: () => hold });
		expect(measured.stats().activeWorkers).toBe(2);
		expect(measured.stats().workerPoolLimit).toBe(2);
		release();
		measured.dispose();

		const unmeasured = createOpticalCoordinator({
			workerPoolLimit: 2,
			secondWorkerHeadroom: () => false,
		});
		expect(unmeasured.workerLimit()).toBe(1);
		unmeasured.dispose();
	});

	it('orders work by purpose priority with stable-ID ties and keeps one GPU group in flight', async () => {
		const coordinator = createOpticalCoordinator();
		const gate = deferred<void>();
		const started: string[] = [];
		const hold = coordinator.open(request({ purpose: 'input' }));
		void coordinator.submit(hold, {
			kind: 'worker',
			run: async () => {
				started.push('hold');
				await gate.promise;
			},
		});
		const queued = [
			coordinator.open(request({ purpose: 'background' })),
			coordinator.open(request({ purpose: 'coarse' })),
			coordinator.open(request({ purpose: 'preview' })),
			coordinator.open(request({ purpose: 'coarse' })),
		];
		for (const token of queued) {
			void coordinator.submit(token, {
				kind: 'worker',
				run: () => {
					started.push(`${token.descriptor.purpose}:${token.id}`);
				},
			});
		}
		gate.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(started.slice(1)).toEqual([
			`preview:${queued[2]!.id}`,
			`coarse:${queued[1]!.id}`,
			`coarse:${queued[3]!.id}`,
			`background:${queued[0]!.id}`,
		]);

		const gpuStarted: number[] = [];
		const gpuGates = [deferred<void>(), deferred<void>()];
		for (let index = 0; index < 2; index += 1) {
			const token = coordinator.open(request({ purpose: 'preview' }));
			void coordinator.submit(token, {
				kind: 'gpu',
				run: async () => {
					gpuStarted.push(index);
					await gpuGates[index]!.promise;
				},
			});
		}
		expect(gpuStarted).toEqual([0]);
		expect(coordinator.stats()).toMatchObject({
			activeGpuGroups: 1,
			peakActiveGpuGroups: 1,
		});
		gpuGates[0]!.resolve();
		await flush();
		expect(gpuStarted).toEqual([0, 1]);
		gpuGates[1]!.resolve();
		coordinator.dispose();
	});

	it('coalesces queued latest-only work and aborts the superseded request immediately', async () => {
		const coordinator = createOpticalCoordinator();
		const gate = deferred<void>();
		const hold = coordinator.open(request({ purpose: 'coarse' }));
		void coordinator.submit(hold, { kind: 'worker', run: () => gate.promise });
		const first = coordinator.open(request({ purpose: 'refined' }));
		const firstOutcome = coordinator.submit(first, {
			kind: 'worker',
			coalesceKey: 'receiver-param',
			run: () => 'first',
		});
		const firstAborted = vi.fn();
		first.signal.addEventListener('abort', firstAborted);
		const second = coordinator.open(request({ purpose: 'refined' }));
		const secondOutcome = coordinator.submit(second, {
			kind: 'worker',
			coalesceKey: 'receiver-param',
			run: () => 'second',
		});
		await expect(firstOutcome).resolves.toEqual({ status: 'cancelled', reason: 'coalesced' });
		expect(first.cancelled).toBe(true);
		expect(firstAborted).toHaveBeenCalledTimes(1);
		expect(coordinator.stats().coalesced).toBe(1);
		gate.resolve();
		await expect(secondOutcome).resolves.toEqual({ status: 'completed', value: 'second' });
		coordinator.dispose();
	});

	it('drops superseded completions and refuses ABA callbacks even with identical content', async () => {
		const coordinator = createOpticalCoordinator();
		coordinator.bindAccepted({ project: 'p1', epoch: EPOCH, acceptedRevision: 'rev-1' });
		const old = coordinator.open(request({ purpose: 'coarse' }));
		const gate = deferred<string>();
		const oldOutcome = coordinator.submit(old, { kind: 'worker', run: () => gate.promise });
		const next = coordinator.open(request({ purpose: 'coarse' }));
		expect(old.id).not.toBe(next.id);
		expect(coordinator.isCurrent(old)).toBe(true);
		coordinator.cancel(old, 'superseded');
		expect(coordinator.isCurrent(old)).toBe(false);
		gate.resolve('late');
		await Promise.resolve();
		await Promise.resolve();
		expect(coordinator.stats().staleInstalls).toBeGreaterThan(0);
		await oldOutcome;
		const replay = coordinator.submit(old, { kind: 'worker', run: () => 'replayed' });
		await expect(replay).resolves.toMatchObject({ status: 'cancelled' });
		expect(coordinator.isCurrent(next)).toBe(true);
		coordinator.dispose();
	});

	it('drops a result when accepted epoch, revision, dependency or device generation changes mid-work', async () => {
		for (const change of ['epoch', 'revision', 'dependency', 'device'] as const) {
			const coordinator = createOpticalCoordinator();
			coordinator.bindAccepted({ project: 'p1', epoch: EPOCH, acceptedRevision: 'rev-1' });
			coordinator.setDeviceGeneration(1);
			coordinator.setDependency('producer', 'dep-1');
			const token = coordinator.open(request({ producer: 'producer' }));
			const gate = deferred<string>();
			const outcome = coordinator.submit(token, { kind: 'gpu', run: () => gate.promise });
			if (change === 'epoch') {
				coordinator.bindAccepted({ epoch: { ...EPOCH, acceptance: 3 } });
			} else if (change === 'revision') {
				coordinator.bindAccepted({ acceptedRevision: 'rev-2' });
			} else if (change === 'dependency') {
				coordinator.setDependency('producer', 'dep-2');
			} else {
				coordinator.setDeviceGeneration(2);
			}
			expect(token.cancelled).toBe(true);
			expect(coordinator.isCurrent(token)).toBe(false);
			gate.resolve('late');
			await outcome.then((result) => {
				expect(result.status).not.toBe('completed');
			});
			expect(coordinator.stats().staleInstalls).toBeGreaterThan(0);
			coordinator.dispose();
		}
	});

	it('throttles only background work after an input-to-presentation miss and resumes on time', async () => {
		const coordinator = createOpticalCoordinator({ interactionTargetMs: 24 });
		let clock = 0;
		coordinator.noteInput(0);
		coordinator.notePresentation(50);
		expect(coordinator.stats().throttled).toBe(true);
		expect(coordinator.stats().lastInputToPresentationMs).toBe(50);

		const background = coordinator.open(request({ purpose: 'background' }));
		const backgroundOutcome = coordinator.submit(background, {
			kind: 'worker',
			run: () => 'bg',
		});
		await Promise.resolve();
		expect(coordinator.stats().queuedWorker).toBe(1);
		const preview = coordinator.open(request({ purpose: 'preview' }));
		await expect(
			coordinator.submit(preview, { kind: 'worker', run: () => 'preview' }),
		).resolves.toEqual({ status: 'completed', value: 'preview' });

		// An on-time presentation resumes the queued checkpoint without a vsync loop.
		coordinator.noteInput(60);
		coordinator.notePresentation(70);
		await expect(backgroundOutcome).resolves.toEqual({ status: 'completed', value: 'bg' });
		expect(clock).toBe(0);
		coordinator.dispose();
	});

	it('cancels speculative work on Escape but keeps accepted work, and suspends on hidden', async () => {
		const coordinator = createOpticalCoordinator();
		const gate = deferred<void>();
		const settled = coordinator.open(request({ purpose: 'settled' }));
		const settledOutcome = coordinator.submit(settled, {
			kind: 'worker',
			run: () => gate.promise.then(() => 'settled'),
		});
		const speculative = coordinator.open(request({ purpose: 'anticipation' }));
		const specOutcome = coordinator.submit(speculative, {
			kind: 'worker',
			run: () => 'spec',
		});
		coordinator.cancelSpeculative();
		await expect(specOutcome).resolves.toEqual({ status: 'cancelled', reason: 'escape' });
		expect(settled.cancelled).toBe(false);

		const active = coordinator.open(request({ purpose: 'coarse' }));
		void coordinator.submit(active, { kind: 'worker', run: () => gate.promise });
		coordinator.setHidden(true);
		expect(active.cancelled).toBe(true);
		const hiddenOpen = coordinator.open(request({ purpose: 'input' }));
		expect(hiddenOpen.cancelled).toBe(true);
		expect(hiddenOpen.cancelledReason).toBe('hidden');
		coordinator.setHidden(false);
		expect(coordinator.isCurrent(hiddenOpen)).toBe(false);
		const fresh = coordinator.open(request({ purpose: 'input' }));
		expect(coordinator.isCurrent(fresh)).toBe(true);

		const background = coordinator.open(request({ purpose: 'refined' }));
		void coordinator.submit(background, { kind: 'worker', run: () => 'bg' });
		coordinator.setSuspended(true);
		expect(background.cancelled).toBe(true);
		const input = coordinator.open(request({ purpose: 'input' }));
		expect(input.cancelled).toBe(false);
		coordinator.dispose();
	});

	it('keeps a token live across bounded slices until explicitly closed', async () => {
		const coordinator = createOpticalCoordinator();
		const token = coordinator.open(request({ purpose: 'refined', view: VIEW }));
		const first = await coordinator.submit(token, {
			kind: 'gpu',
			keepAlive: true,
			run: () => 'slice-1',
		});
		expect(first).toEqual({ status: 'completed', value: 'slice-1' });
		expect(coordinator.isCurrent(token)).toBe(true);
		const second = await coordinator.submit(token, {
			kind: 'gpu',
			keepAlive: true,
			run: () => 'slice-2',
		});
		expect(second).toEqual({ status: 'completed', value: 'slice-2' });
		coordinator.close(token);
		expect(coordinator.isCurrent(token)).toBe(false);
		const closed = await coordinator.submit(token, { kind: 'gpu', run: () => 'late' });
		expect(closed.status).toBe('cancelled');
		coordinator.dispose();
	});

	it('holds the GPU slot until submitted work retires, including after cancellation', async () => {
		const gates = [deferred<void>(), deferred<void>()];
		let waits = 0;
		const coordinator = createOpticalCoordinator({
			gpuCompletion: () => gates[waits++]!.promise,
		});
		const started: number[] = [];
		const first = coordinator.open(request({ purpose: 'presentation' }));
		const firstOutcome = coordinator.submit(first, {
			kind: 'gpu',
			run: () => {
				started.push(1);
			},
		});
		const second = coordinator.open(request({ purpose: 'preview' }));
		const secondOutcome = coordinator.submit(second, {
			kind: 'gpu',
			run: () => {
				started.push(2);
			},
		});
		await flush();
		expect(started).toEqual([1]);
		expect(coordinator.stats()).toMatchObject({ activeGpuGroups: 1, gpuCompletions: 0 });

		// Cancellation cannot release a GPU submission that is still retiring.
		expect(coordinator.cancel(first, 'cancelled')).toBe(true);
		await flush();
		expect(started).toEqual([1]);
		expect(coordinator.stats().activeGpuGroups).toBe(1);

		gates[0]!.resolve();
		await expect(firstOutcome).resolves.toEqual({ status: 'cancelled', reason: 'cancelled' });
		await flush();
		expect(started).toEqual([1, 2]);
		expect(coordinator.stats().gpuCompletions).toBe(1);
		gates[1]!.resolve();
		await expect(secondOutcome).resolves.toEqual({ status: 'completed', value: undefined });
		expect(coordinator.stats()).toMatchObject({
			activeGpuGroups: 0,
			peakActiveGpuGroups: 1,
			gpuCompletions: 2,
		});
		coordinator.dispose();
	});

	it('isolates delayed GPU retirement failure from a replacement generation', async () => {
		const waits = [
			deferred<GpuRetirement>(),
			deferred<GpuRetirement>(),
			deferred<GpuRetirement>(),
		];
		let waitsStarted = 0;
		const coordinator = createOpticalCoordinator({
			gpuCompletion: () => waits[waitsStarted++]!.promise,
		});
		coordinator.setDeviceGeneration(1);
		const started: string[] = [];
		const old = coordinator.open(request({ purpose: 'presentation', deviceGeneration: 1 }));
		const oldOutcome = coordinator.submit(old, {
			kind: 'gpu',
			run: () => {
				started.push('old');
			},
		});
		await flush();
		expect(waitsStarted).toBe(1);

		coordinator.setDeviceGeneration(2);
		expect(coordinator.stats()).toMatchObject({ activeGpuGroups: 0, gpuAdmissionBlocked: false });
		const fresh = coordinator.open(request({ purpose: 'preview', deviceGeneration: 2 }));
		const freshOutcome = coordinator.submit(fresh, {
			kind: 'gpu',
			run: () => {
				started.push('fresh');
			},
		});
		await flush();
		expect(started).toEqual(['old', 'fresh']);
		expect(waitsStarted).toBe(2);

		waits[0]!.resolve({ status: 'unconfirmed', reason: 'old-renderer-fence-failed' });
		await expect(oldOutcome).resolves.toMatchObject({ status: 'cancelled' });
		expect(coordinator.stats()).toMatchObject({
			activeGpuGroups: 1,
			queuedGpu: 0,
			gpuAdmissionBlocked: false,
			gpuAdmissionBlockReason: null,
		});
		waits[1]!.resolve({ status: 'retired' });
		await expect(freshOutcome).resolves.toEqual({ status: 'completed', value: undefined });

		// A delayed old-renderer failure must not close admission for later work
		// of the replacement generation.
		const after = coordinator.open(request({ purpose: 'preview', deviceGeneration: 2 }));
		const afterOutcome = coordinator.submit(after, {
			kind: 'gpu',
			run: () => {
				started.push('after');
			},
		});
		await flush();
		expect(started).toEqual(['old', 'fresh', 'after']);
		expect(waitsStarted).toBe(3);
		waits[2]!.resolve({ status: 'retired' });
		await expect(afterOutcome).resolves.toEqual({ status: 'completed', value: undefined });
		expect(coordinator.stats()).toMatchObject({ activeGpuGroups: 0, gpuAdmissionBlocked: false });
		coordinator.dispose();
	});

	it('keeps replacement GPU slot ownership across delayed obsolete success', async () => {
		const waits = [
			deferred<GpuRetirement>(),
			deferred<GpuRetirement>(),
			deferred<GpuRetirement>(),
		];
		let waitsStarted = 0;
		const coordinator = createOpticalCoordinator({
			gpuCompletion: () => waits[waitsStarted++]!.promise,
		});
		coordinator.setDeviceGeneration(1);
		const started: string[] = [];
		const old = coordinator.open(request({ purpose: 'presentation', deviceGeneration: 1 }));
		const oldOutcome = coordinator.submit(old, {
			kind: 'gpu',
			run: () => {
				started.push('old');
			},
		});
		await flush();
		coordinator.setDeviceGeneration(2);
		const freshA = coordinator.open(request({ purpose: 'preview', deviceGeneration: 2 }));
		const freshAOutcome = coordinator.submit(freshA, {
			kind: 'gpu',
			run: () => {
				started.push('freshA');
			},
		});
		const freshB = coordinator.open(request({ purpose: 'preview', deviceGeneration: 2 }));
		const freshBOutcome = coordinator.submit(freshB, {
			kind: 'gpu',
			run: () => {
				started.push('freshB');
			},
		});
		await flush();
		expect(started).toEqual(['old', 'freshA']);
		expect(waitsStarted).toBe(2);

		waits[0]!.resolve({ status: 'retired' });
		await expect(oldOutcome).resolves.toMatchObject({ status: 'cancelled' });
		expect(started).toEqual(['old', 'freshA']);
		expect(coordinator.stats()).toMatchObject({ activeGpuGroups: 1, queuedGpu: 1 });
		waits[1]!.resolve({ status: 'retired' });
		await expect(freshAOutcome).resolves.toEqual({ status: 'completed', value: undefined });
		await flush();
		expect(started).toEqual(['old', 'freshA', 'freshB']);
		expect(waitsStarted).toBe(3);
		waits[2]!.resolve({ status: 'retired' });
		await expect(freshBOutcome).resolves.toEqual({ status: 'completed', value: undefined });
		expect(coordinator.stats().activeGpuGroups).toBe(0);
		coordinator.dispose();
	});

	it('ignores obsolete GPU run settlement without probing the replacement renderer', async () => {
		const wait = deferred<GpuRetirement>();
		let waitsStarted = 0;
		const coordinator = createOpticalCoordinator({
			gpuCompletion: () => {
				waitsStarted += 1;
				return waitsStarted === 1 ? wait.promise : Promise.resolve({ status: 'retired' } as const);
			},
		});
		coordinator.setDeviceGeneration(1);
		const oldRun = deferred<void>();
		const old = coordinator.open(request({ purpose: 'presentation', deviceGeneration: 1 }));
		const oldOutcome = coordinator.submit(old, { kind: 'gpu', run: () => oldRun.promise });
		coordinator.setDeviceGeneration(2);
		const fresh = coordinator.open(request({ purpose: 'preview', deviceGeneration: 2 }));
		const freshOutcome = coordinator.submit(fresh, { kind: 'gpu', run: () => 'fresh' });
		await flush();
		expect(waitsStarted).toBe(1);

		oldRun.resolve();
		await expect(oldOutcome).resolves.toMatchObject({ status: 'cancelled' });
		expect(waitsStarted).toBe(1);
		expect(coordinator.stats()).toMatchObject({
			activeGpuGroups: 1,
			gpuAdmissionBlocked: false,
		});
		wait.resolve({ status: 'retired' });
		await expect(freshOutcome).resolves.toEqual({ status: 'completed', value: 'fresh' });
		expect(coordinator.stats().activeGpuGroups).toBe(0);
		coordinator.dispose();
	});

	it('blocks GPU admission for the device generation after unconfirmed retirement', async () => {
		let calls = 0;
		const coordinator = createOpticalCoordinator({
			gpuCompletion: () => {
				calls += 1;
				return { status: 'unconfirmed', reason: 'webgl-client-wait-failed' };
			},
		});
		const started: string[] = [];
		const first = coordinator.open(request({ purpose: 'presentation' }));
		const firstOutcome = coordinator.submit(first, {
			kind: 'gpu',
			run: () => {
				started.push('first');
			},
		});
		const queued = coordinator.open(request({ purpose: 'preview' }));
		const queuedOutcome = coordinator.submit(queued, {
			kind: 'gpu',
			run: () => {
				started.push('queued');
			},
		});
		await flush();
		await expect(firstOutcome).resolves.toMatchObject({
			status: 'cancelled',
			reason: 'gpu-retirement-unconfirmed:webgl-client-wait-failed',
		});
		await expect(queuedOutcome).resolves.toMatchObject({
			status: 'cancelled',
			reason: 'gpu-retirement-unconfirmed:webgl-client-wait-failed',
		});
		expect(started).toEqual(['first']);
		expect(calls).toBe(1);
		expect(first.cancelled).toBe(true);
		expect(queued.cancelled).toBe(true);
		expect(coordinator.stats()).toMatchObject({
			activeGpuGroups: 1,
			queuedGpu: 0,
			gpuAdmissionBlocked: true,
			gpuAdmissionBlockReason: 'gpu-retirement-unconfirmed:webgl-client-wait-failed',
			gpuUnconfirmedRetirements: 1,
			gpuDeviceLosses: 0,
			gpuConfirmedRetirements: 0,
		});

		const rejected = coordinator.open(request({ purpose: 'preview' }));
		await expect(
			coordinator.submit(rejected, { kind: 'gpu', run: () => started.push('rejected') }),
		).resolves.toMatchObject({ status: 'cancelled' });
		expect(started).toEqual(['first']);
		expect(calls).toBe(1);
		expect(coordinator.stats().activeGpuGroups).toBe(1);

		// Worker work is unaffected by the GPU gate.
		const worker = coordinator.open(request({ purpose: 'coarse' }));
		await expect(
			coordinator.submit(worker, { kind: 'worker', run: () => 'worker-ok' }),
		).resolves.toEqual({ status: 'completed', value: 'worker-ok' });

		// Only a new device generation reopens GPU admission.
		coordinator.setDeviceGeneration(2);
		expect(coordinator.stats()).toMatchObject({
			activeGpuGroups: 0,
			gpuAdmissionBlocked: false,
			gpuAdmissionBlockReason: null,
		});
		const fresh = coordinator.open(request({ purpose: 'preview', deviceGeneration: 2 }));
		const freshOutcome = coordinator.submit(fresh, {
			kind: 'gpu',
			run: () => {
				started.push('fresh');
			},
		});
		await flush();
		// The same unconfirmed callback still blocks the replacement generation.
		await expect(freshOutcome).resolves.toMatchObject({ status: 'cancelled' });
		expect(started).toEqual(['first', 'fresh']);
		expect(calls).toBe(2);
		expect(coordinator.stats().gpuAdmissionBlocked).toBe(true);
		coordinator.dispose();
	});

	it('classifies device loss distinctly and blocks admission until a replacement generation', async () => {
		const coordinator = createOpticalCoordinator({
			gpuCompletion: () => ({ status: 'device-lost', reason: 'webgl-context-lost' }),
		});
		const token = coordinator.open(request({ purpose: 'presentation' }));
		const outcome = coordinator.submit(token, { kind: 'gpu', run: () => 'draw' });
		await expect(outcome).resolves.toEqual({
			status: 'cancelled',
			reason: 'gpu-device-lost:webgl-context-lost',
		});
		expect(coordinator.stats()).toMatchObject({
			activeGpuGroups: 1,
			gpuAdmissionBlocked: true,
			gpuDeviceLosses: 1,
			gpuUnconfirmedRetirements: 0,
		});
		const blocked = coordinator.open(request({ purpose: 'preview' }));
		await expect(coordinator.submit(blocked, { kind: 'gpu', run: () => 'draw' })).resolves.toEqual({
			status: 'cancelled',
			reason: 'gpu-device-lost:webgl-context-lost',
		});
		coordinator.dispose();
	});

	it('treats callback rejection or an invalid completion result as unconfirmed', async () => {
		for (const completion of [
			() => Promise.reject(new Error('fence query threw')),
			() => ({ status: 'not-a-status' }) as never,
		] as const) {
			const coordinator = createOpticalCoordinator({ gpuCompletion: completion });
			const token = coordinator.open(request({ purpose: 'presentation' }));
			const outcome = coordinator.submit(token, { kind: 'gpu', run: () => 'draw' });
			await flush();
			await expect(outcome).resolves.toMatchObject({ status: 'cancelled' });
			expect(coordinator.stats()).toMatchObject({
				activeGpuGroups: 1,
				gpuAdmissionBlocked: true,
				gpuUnconfirmedRetirements: 1,
			});
			coordinator.dispose();
		}
	});

	it('consumes the input timestamp once and ignores presentations with no new input', () => {
		const coordinator = createOpticalCoordinator({ interactionTargetMs: 24 });
		coordinator.noteInput(0);
		coordinator.notePresentation(10);
		expect(coordinator.stats()).toMatchObject({
			lastInputToPresentationMs: 10,
			throttled: false,
		});
		// No new input: a later presentation must not remeasure the stale input.
		coordinator.notePresentation(500);
		expect(coordinator.stats()).toMatchObject({
			lastInputToPresentationMs: 10,
			throttled: false,
		});
		coordinator.noteInput(1000);
		coordinator.notePresentation(1040);
		expect(coordinator.stats()).toMatchObject({
			lastInputToPresentationMs: 40,
			throttled: true,
		});
		coordinator.noteInput(1100);
		coordinator.notePresentation(1110);
		expect(coordinator.stats()).toMatchObject({
			lastInputToPresentationMs: 10,
			throttled: false,
		});
		coordinator.dispose();
	});

	it('recovers background work after a slow final gesture with one idle timer and no frames', async () => {
		vi.useFakeTimers();
		try {
			const coordinator = createOpticalCoordinator({ interactionTargetMs: 24, idleResumeMs: 80 });
			coordinator.noteInput(0);
			coordinator.notePresentation(50);
			expect(coordinator.stats().throttled).toBe(true);
			const background = coordinator.open(request({ purpose: 'settled' }));
			const outcome = coordinator.submit(background, {
				kind: 'worker',
				run: () => 'settled-result',
			});
			expect(coordinator.stats()).toMatchObject({ queuedWorker: 1, throttled: true });
			await vi.advanceTimersByTimeAsync(79);
			expect(coordinator.stats().queuedWorker).toBe(1);
			await vi.advanceTimersByTimeAsync(1);
			await expect(outcome).resolves.toEqual({ status: 'completed', value: 'settled-result' });
			expect(coordinator.stats()).toMatchObject({
				activeTokens: 0,
				throttled: false,
				idleRecoveries: 1,
				backgroundResumes: 0,
			});
			expect(vi.getTimerCount()).toBe(0);
			coordinator.dispose();
		} finally {
			vi.useRealTimers();
		}
	});

	it('retires completed, cancelled, coalesced and closed token records in bounded state', async () => {
		const coordinator = createOpticalCoordinator();
		let last: ReturnType<typeof coordinator.open> | null = null;
		for (let index = 0; index < 250; index += 1) {
			const token = coordinator.open(request({ purpose: 'coarse' }));
			last = token;
			const outcome = coordinator.submit(token, { kind: 'worker', run: () => index });
			if (index % 3 === 0) coordinator.cancel(token, 'cancelled');
			await outcome;
			expect(coordinator.stats().activeTokens).toBe(0);
		}
		const keepAlive = coordinator.open(request({ purpose: 'refined' }));
		await expect(
			coordinator.submit(keepAlive, { kind: 'worker', keepAlive: true, run: () => 1 }),
		).resolves.toEqual({ status: 'completed', value: 1 });
		expect(coordinator.stats().activeTokens).toBe(1);
		coordinator.close(keepAlive);
		expect(coordinator.stats()).toMatchObject({
			activeTokens: 0,
			queuedWorker: 0,
			queuedGpu: 0,
			retiredTokens: 251,
		});
		expect(last).not.toBeNull();
		expect(coordinator.isCurrent(last!)).toBe(false);
		await expect(
			coordinator.submit(last!, { kind: 'worker', run: () => 'replayed' }),
		).resolves.toMatchObject({ status: 'cancelled' });
		const replacement = coordinator.open(request({ purpose: 'coarse' }));
		expect(replacement.id).not.toBe(last!.id);
		expect(coordinator.isCurrent(replacement)).toBe(true);
		coordinator.close(replacement);
		coordinator.dispose();
	});

	it('goes passively idle when hidden or drained: no polling timers are armed', async () => {
		vi.useFakeTimers();
		try {
			const coordinator = createOpticalCoordinator();
			const token = coordinator.open(request({ purpose: 'coarse' }));
			await coordinator.submit(token, { kind: 'worker', run: () => 1 });
			expect(vi.getTimerCount()).toBe(0);
			expect(coordinator.stats()).toMatchObject({
				activeWorkers: 0,
				activeGpuGroups: 0,
				queuedWorker: 0,
				queuedGpu: 0,
				activeTokens: 0,
			});
			coordinator.dispose();
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('lets a unit join the thread of one that is no more urgent, and nothing else', async () => {
		const coordinator = createOpticalCoordinator();
		const started: string[] = [];
		const unit = (name: string, purpose: OpticalRequestDescriptor['purpose'], options: { thread?: string; beside?: boolean; coalesceKey?: string }) => {
			const gate = deferred<void>();
			void coordinator.submit(coordinator.open(request({ purpose })), {
				kind: 'worker',
				...options,
				run: async () => {
					started.push(name);
					await gate.promise;
				},
			});
			return gate;
		};
		const solve = unit('solve', 'first-valid', { thread: 'scene' });
		const elsewhere = unit('elsewhere', 'refined', { thread: 'other', beside: true });
		const next = unit('next', 'refined', { thread: 'scene' });
		const later = unit('later', 'refinement', { thread: 'scene', beside: true });
		expect(started).toEqual(['solve']);
		const display = unit('display', 'refined', { thread: 'scene', beside: true });
		expect(started).toEqual(['solve', 'display']);
		expect(coordinator.stats()).toMatchObject({ activeWorkers: 1, peakActiveWorkers: 1 });
		// The thread is taken until both have ended.
		solve.resolve();
		await flush();
		expect(started).toEqual(['solve', 'display']);
		display.resolve();
		await flush();
		expect(started).toEqual(['solve', 'display', 'elsewhere']);
		for (const gate of [elsewhere, next, later]) gate.resolve();
		await flush();
		await flush();
		expect(started).toHaveLength(5);

		// A display that has the thread to itself may be joined too, by one unit at a time.
		started.length = 0;
		const alone = unit('alone', 'refined', { thread: 'scene', beside: true, coalesceKey: 'one' });
		const newer = unit('newer', 'refined', { thread: 'scene', beside: true, coalesceKey: 'one' });
		const picture = unit('picture', 'first-valid', { thread: 'scene', beside: true });
		const third = unit('third', 'first-valid', { thread: 'scene', beside: true });
		expect(started).toEqual(['alone', 'picture']);
		for (const gate of [alone, picture, third, newer]) gate.resolve();
		for (let n = 0; n < 4; n++) await flush();
		expect([...started].sort()).toEqual(['alone', 'newer', 'picture', 'third']);
		coordinator.dispose();
	});
});
