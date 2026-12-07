import { Group, Scene } from 'three';
import { CubeRenderTarget, type WebGPURenderer } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import { createLocalReflectionCapture } from '$lib/render/resources/local-reflection-capture';
import type { LocalProduct } from '$lib/render/resources/local-reflection-product';
import type { ReflectionResourceLedger } from '$lib/render/resources/reflection-resource-ledger';

const gate = vi.hoisted(() => {
	let release!: () => void;
	let started!: () => void;
	let released = new Promise<void>((resolve) => {
		release = resolve;
	});
	let startedPromise = new Promise<void>((resolve) => {
		started = resolve;
	});
	let blockFaces = true;
	let onFilter: (() => void) | null = null;
	const pmremRelease = vi.fn();
	const pmremDispose = vi.fn();
	return {
		get release() {
			return release;
		},
		get started() {
			return started;
		},
		get released() {
			return released;
		},
		get startedPromise() {
			return startedPromise;
		},
		get blockFaces() {
			return blockFaces;
		},
		set blockFaces(value: boolean) {
			blockFaces = value;
		},
		get onFilter() {
			return onFilter;
		},
		set onFilter(value: (() => void) | null) {
			onFilter = value;
		},
		pmremRelease,
		pmremDispose,
		reset() {
			released = new Promise<void>((resolve) => {
				release = resolve;
			});
			startedPromise = new Promise<void>((resolve) => {
				started = resolve;
			});
			blockFaces = true;
			onFilter = null;
			pmremRelease.mockClear();
			pmremDispose.mockClear();
		},
	};
});

vi.mock('$lib/render/resources/local-reflection-capture-faces', () => ({
	captureAbortError: () => Object.assign(new Error('capture aborted'), { name: 'AbortError' }),
	captureLocalFaces: async ({
		signal,
		onCancelledFace,
	}: {
		signal: AbortSignal;
		onCancelledFace: () => void;
	}) => {
		if (!gate.blockFaces) return;
		gate.started();
		await gate.released;
		if (signal.aborted) {
			onCancelledFace();
			throw Object.assign(new Error('capture aborted'), { name: 'AbortError' });
		}
	},
}));

vi.mock('$lib/render/resources/local-reflection-pmrem', () => ({
	createLocalPmremFilter: (
		_renderer: WebGPURenderer,
		ledger: ReflectionResourceLedger,
		_beginScope: () => () => void,
		retire: { retire: (fn: () => void) => void },
	) => {
		const scratch = ledger.track(1024, 'scratch', 'PMREM generator source');
		return {
			filter: () => {
				gate.onFilter?.();
				const target = new CubeRenderTarget(64);
				const token = ledger.track(2048, 'staging', 'PMREM filter target');
				return { target, token };
			},
			release: (filtered: { target: CubeRenderTarget; token: ReturnType<ReflectionResourceLedger['track']> }) => {
				gate.pmremRelease();
				filtered.token.transition('pending-retirement');
				retire.retire(() => {
					filtered.target.dispose();
					filtered.token.release();
				});
			},
			dispose: async () => {
				gate.pmremDispose();
				scratch.release();
			},
		};
	},
}));

describe('LF3 capture disposal', () => {
	it('aborts an in-flight realization and drains its staging cube before resolving', async () => {
		gate.reset();
		const renderer = {
			init: async () => undefined,
			backend: { device: { queue: { onSubmittedWorkDone: async () => undefined } } },
		} as unknown as WebGPURenderer;
		const root = new Group();
		const capture = createLocalReflectionCapture({
			renderer: () => renderer,
			backend: () => 'webgpu',
			scene: () => new Scene(),
			captureRoots: () => [root],
			epoch: () => 1,
			captureScope: () => null,
		});
		const reading = capture
			.request({
				key: 'local:disposal',
				contentKey: 'disposal',
				box: {
					roomId: 'room',
					center: [0, 0, 0],
					axisX: [1, 0],
					axisZ: [0, 1],
					halfExtents: [2, 2, 2],
					floorElevation: -2,
					ceilingElevation: 2,
					planArea: 16,
				},
				origin: [0, 0, 0],
				far: 10,
				originChoice: 'center',
			})
			.realize(new AbortController().signal);

		await gate.startedPromise;
		expect(capture.stats().resources.stagingTargets).toBe(1);
		let settled = false;
		const disposal = capture.dispose().then(() => {
			settled = true;
		});
		await Promise.resolve();
		expect(settled).toBe(false);

		gate.release();
		await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
		await disposal;
		expect(capture.stats().resources).toMatchObject({
			activeTargets: 0,
			stagingTargets: 0,
			pooledTargets: 0,
			pendingRetirementTargets: 0,
			scratchTargets: 0,
			totalTargets: 0,
			totalBytes: 0,
		});
	});

	it('releases filtered PMREM and staging cube without throwing when disposed mid-filter', async () => {
		gate.reset();
		gate.blockFaces = false;
		const renderer = {
			init: async () => undefined,
			backend: { device: { queue: { onSubmittedWorkDone: async () => undefined } } },
		} as unknown as WebGPURenderer;
		const root = new Group();
		const capture = createLocalReflectionCapture({
			renderer: () => renderer,
			backend: () => 'webgpu',
			scene: () => new Scene(),
			captureRoots: () => [root],
			epoch: () => 1,
			captureScope: () => null,
		});
		let disposal: Promise<void> | null = null;
		gate.onFilter = () => {
			disposal = capture.dispose();
		};
		const reading = capture
			.request({
				key: 'local:mid-filter',
				contentKey: 'mid-filter',
				box: {
					roomId: 'room',
					center: [0, 0, 0],
					axisX: [1, 0],
					axisZ: [0, 1],
					halfExtents: [2, 2, 2],
					floorElevation: -2,
					ceilingElevation: 2,
					planArea: 16,
				},
				origin: [0, 0, 0],
				far: 10,
				originChoice: 'center',
			})
			.realize(new AbortController().signal);

		await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
		expect(disposal).not.toBeNull();
		await disposal!;
		expect(gate.pmremRelease).toHaveBeenCalledTimes(1);
		expect(gate.pmremDispose).toHaveBeenCalledTimes(1);
		expect(capture.stats().resources).toMatchObject({
			activeTargets: 0,
			stagingTargets: 0,
			pooledTargets: 0,
			pendingRetirementTargets: 0,
			scratchTargets: 0,
			totalTargets: 0,
			totalBytes: 0,
		});
	});

	it('drains in-flight LocalProduct face reads and all 5 ledger kinds on capture disposal', async () => {
		gate.reset();
		gate.blockFaces = false;
		let reads = 0;
		const renderer = {
			init: async () => undefined,
			readRenderTargetPixelsAsync: async () => {
				reads += 1;
				return new Promise<Uint16Array>(() => undefined);
			},
			backend: { device: { queue: { onSubmittedWorkDone: async () => undefined } } },
		} as unknown as WebGPURenderer;
		const root = new Group();
		const capture = createLocalReflectionCapture({
			renderer: () => renderer,
			backend: () => 'webgpu',
			scene: () => new Scene(),
			captureRoots: () => [root],
			epoch: () => 1,
			captureScope: () => null,
		});
		const product = (await capture
			.request({
				key: 'local:in-flight-read',
				contentKey: 'in-flight-read',
				box: {
					roomId: 'room',
					center: [0, 0, 0],
					axisX: [1, 0],
					axisZ: [0, 1],
					halfExtents: [2, 2, 2],
					floorElevation: -2,
					ceilingElevation: 2,
					planArea: 16,
				},
				origin: [0, 0, 0],
				far: 10,
				originChoice: 'center',
			})
			.realize(new AbortController().signal)) as unknown as LocalProduct;

		const reading = product.readFaces(new AbortController().signal);
		await vi.waitFor(() => expect(reads).toBe(1));
		await capture.dispose();
		await expect(reading).resolves.toBeNull();
		expect(gate.pmremRelease).toHaveBeenCalledTimes(1);
		expect(gate.pmremDispose).toHaveBeenCalledTimes(1);
		expect(capture.stats().resources).toMatchObject({
			activeTargets: 0,
			stagingTargets: 0,
			pooledTargets: 0,
			pendingRetirementTargets: 0,
			scratchTargets: 0,
			totalTargets: 0,
			totalBytes: 0,
		});
	});

	it('bounds GPU residency under delayed onSubmittedWorkDone across repeated cancellations', async () => {
		gate.reset();
		gate.blockFaces = true;
		const workWaiters: (() => void)[] = [];
		const renderer = {
			init: async () => undefined,
			backend: {
				device: {
					queue: {
						onSubmittedWorkDone: () =>
							new Promise<void>((resolve) => {
								workWaiters.push(resolve);
							}),
					},
				},
			},
		} as unknown as WebGPURenderer;
		const root = new Group();
		let epoch = 1;
		const capture = createLocalReflectionCapture({
			renderer: () => renderer,
			backend: () => 'webgpu',
			scene: () => new Scene(),
			captureRoots: () => [root],
			epoch: () => epoch,
			captureScope: () => null,
		});
		const plan = (index: number) => ({
			key: `local:churn-${index}`,
			contentKey: `churn-${index}`,
			box: {
				roomId: 'room',
				center: [0, 0, 0] as const,
				axisX: [1, 0] as const,
				axisZ: [0, 1] as const,
				halfExtents: [2, 2, 2] as const,
				floorElevation: -2,
				ceilingElevation: 2,
				planArea: 16,
			},
			origin: [0, 0, 0] as const,
			far: 10,
			originChoice: 'center',
		});

		// First capture starts and aborts while GPU retirement is delayed.
		const firstController = new AbortController();
		const first = capture.request(plan(1)).realize(firstController.signal);
		await gate.startedPromise;
		firstController.abort();
		gate.release();
		await expect(first).rejects.toMatchObject({ name: 'AbortError' });
		expect(capture.stats().resources.pendingRetirementTargets).toBe(1);

		// A second capture starts while retirement is still pending: it must wait
		// rather than allocating a second staging cube, and aborting it while
		// waiting allocates nothing.
		const secondController = new AbortController();
		const second = capture.request(plan(2)).realize(secondController.signal);
		await Promise.resolve();
		expect(capture.stats().resources.stagingTargets).toBe(0);
		expect(capture.stats().resources.peakTotalTargets).toBe(1);
		secondController.abort();
		await expect(second).rejects.toMatchObject({ name: 'AbortError' });
		expect(capture.stats().resources.peakTotalTargets).toBe(1);

		// Drain delayed GPU work and verify repeated cycles stay strictly bounded.
		await vi.waitFor(() => {
			while (workWaiters.length > 0) workWaiters.shift()!();
			expect(capture.stats().resources.pendingRetirementTargets).toBe(0);
		});

		gate.blockFaces = false;
		for (let cycle = 3; cycle <= 8; cycle += 1) {
			epoch = cycle;
			const product = await capture.request(plan(cycle)).realize(new AbortController().signal);
			product.dispose();
			await vi.waitFor(() => {
				while (workWaiters.length > 0) workWaiters.shift()!();
				expect(capture.stats().resources.pendingRetirementTargets).toBe(0);
			});
		}

		expect(capture.stats().resources.peakStagingTargets).toBeLessThanOrEqual(2);
		expect(capture.stats().resources.peakTotalTargets).toBeLessThanOrEqual(4);
		let disposed = false;
		const disposal = capture.dispose().then(() => {
			disposed = true;
		});
		await vi.waitFor(() => {
			while (workWaiters.length > 0) workWaiters.shift()!();
			expect(disposed).toBe(true);
		});
		await disposal;
		expect(capture.stats().resources).toMatchObject({
			activeTargets: 0,
			stagingTargets: 0,
			pooledTargets: 0,
			pendingRetirementTargets: 0,
			scratchTargets: 0,
			totalTargets: 0,
			totalBytes: 0,
		});
	});
});
