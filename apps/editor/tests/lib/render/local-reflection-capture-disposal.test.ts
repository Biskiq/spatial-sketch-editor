import { Group, Scene } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import { createLocalReflectionCapture } from '$lib/render/resources/local-reflection-capture';

const gate = vi.hoisted(() => {
	let release!: () => void;
	let started!: () => void;
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	const startedPromise = new Promise<void>((resolve) => {
		started = resolve;
	});
	return { release, started, released, startedPromise };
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
		gate.started();
		await gate.released;
		if (signal.aborted) {
			onCancelledFace();
			throw Object.assign(new Error('capture aborted'), { name: 'AbortError' });
		}
	},
}));

describe('LF3 capture disposal', () => {
	it('aborts an in-flight realization and drains its staging cube before resolving', async () => {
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
});
