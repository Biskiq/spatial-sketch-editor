import { describe, expect, it, vi } from 'vitest';
import type { WebGPURenderer } from 'three/webgpu';
import { waitForGpuSubmission } from '$lib/render/optics/gpu-completion';

function rendererOf(value: unknown): WebGPURenderer {
	return value as WebGPURenderer;
}

describe('I1 completion-aware GPU admission helper', () => {
	it('reports confirmed retirement for a WebGPU queue submission', async () => {
		let resolve!: () => void;
		const submitted = new Promise<void>((done) => {
			resolve = done;
		});
		let calls = 0;
		const renderer = rendererOf({
			backend: {
				device: {
					queue: {
						onSubmittedWorkDone: () => {
							calls += 1;
							return submitted;
						},
					},
				},
			},
		});
		let settled = false;
		const waiting = waitForGpuSubmission(renderer).then((result) => {
			settled = true;
			return result;
		});
		await Promise.resolve();
		expect(calls).toBe(1);
		expect(settled).toBe(false);
		resolve();
		await expect(waiting).resolves.toEqual({ status: 'retired' });
		expect(settled).toBe(true);
	});

	it('classifies confirmed WebGPU device loss as device-lost', async () => {
		let rejectLost!: (info: unknown) => void;
		const lost = new Promise<unknown>((resolve) => {
			rejectLost = resolve;
		});
		const never = new Promise<void>(() => {});
		const renderer = rendererOf({
			backend: {
				device: {
					lost,
					queue: { onSubmittedWorkDone: () => never },
				},
			},
		});
		const waiting = waitForGpuSubmission(renderer);
		rejectLost({ reason: 'destroyed', message: 'context destroyed' });
		await expect(waiting).resolves.toEqual({
			status: 'device-lost',
			reason: 'destroyed:context destroyed',
		});
		// Loss stays confirmed for the same device after the first wait.
		await expect(waitForGpuSubmission(renderer)).resolves.toEqual({
			status: 'device-lost',
			reason: 'destroyed:context destroyed',
		});
	});

	it('classifies WebGPU completion rejection without loss as unconfirmed', async () => {
		const renderer = rendererOf({
			backend: {
				device: {
					queue: {
						onSubmittedWorkDone: () => Promise.reject(new Error('validation failed')),
					},
				},
			},
		});
		await expect(waitForGpuSubmission(renderer)).resolves.toEqual({
			status: 'unconfirmed',
			reason: 'webgpu-completion-failed:validation failed',
		});

		const lostInfo = rendererOf({
			backend: {
				device: {
					queue: {
						onSubmittedWorkDone: () =>
							Promise.reject({ name: 'GPUDeviceLostInfo', message: 'adapter reset' }),
					},
				},
			},
		});
		await expect(waitForGpuSubmission(lostInfo)).resolves.toEqual({
			status: 'device-lost',
			reason: 'adapter reset',
		});
	});

	it('classifies missing completion mechanisms as unconfirmed, never retired', async () => {
		await expect(waitForGpuSubmission(null)).resolves.toEqual({ status: 'retired' });
		await expect(waitForGpuSubmission(rendererOf({}))).resolves.toEqual({
			status: 'unconfirmed',
			reason: 'renderer-backend-unavailable',
		});
		await expect(waitForGpuSubmission(rendererOf({ backend: {} }))).resolves.toEqual({
			status: 'unconfirmed',
			reason: 'no-gpu-completion-mechanism',
		});
		await expect(
			waitForGpuSubmission(rendererOf({ backend: { device: {} } })),
		).resolves.toEqual({
			status: 'unconfirmed',
			reason: 'webgpu-queue-unavailable',
		});
		await expect(
			waitForGpuSubmission(rendererOf({ backend: { device: { queue: {} } } })),
		).resolves.toEqual({
			status: 'unconfirmed',
			reason: 'webgpu-queue-completion-unavailable',
		});
		await expect(
			waitForGpuSubmission(
				rendererOf({ backend: { device: { queue: { onSubmittedWorkDone: () => undefined } } } }),
			),
		).resolves.toEqual({
			status: 'unconfirmed',
			reason: 'webgpu-queue-completion-unavailable',
		});
		await expect(waitForGpuSubmission(rendererOf({ backend: { gl: {} } }))).resolves.toEqual({
			status: 'unconfirmed',
			reason: 'webgl2-fence-api-unavailable',
		});
	});

	it('polls a WebGL2 fence asynchronously without a blocking wait', async () => {
		vi.useFakeTimers();
		try {
			let signaled = false;
			const deleted: unknown[] = [];
			let blockingTimeoutSeen = false;
			const sync = { fence: true };
			const gl = {
				fenceSync: vi.fn(() => sync),
				flush: vi.fn(),
				clientWaitSync: vi.fn((_sync: unknown, _flags: number, timeout: number) => {
					if (timeout !== 0) blockingTimeoutSeen = true;
					return signaled ? 0x911b : 0x911a;
				}),
				deleteSync: vi.fn((handle: unknown) => deleted.push(handle)),
				isContextLost: () => false,
			};
			const renderer = rendererOf({ backend: { gl } });
			let settled = false;
			const waiting = waitForGpuSubmission(renderer).then((result) => {
				settled = true;
				return result;
			});
			await vi.advanceTimersByTimeAsync(1);
			expect(settled).toBe(false);
			expect(gl.fenceSync).toHaveBeenCalledTimes(1);
			expect(gl.flush).toHaveBeenCalledTimes(1);
			expect(blockingTimeoutSeen).toBe(false);
			signaled = true;
			await vi.advanceTimersByTimeAsync(32);
			await expect(waiting).resolves.toEqual({ status: 'retired' });
			expect(settled).toBe(true);
			expect(deleted).toEqual([sync]);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('never treats failed WebGL2 fence creation or WAIT_FAILED as retirement', async () => {
		const deleteSync = vi.fn();
		const nullFence = rendererOf({
			backend: {
				gl: {
					fenceSync: () => null,
					flush: vi.fn(),
					clientWaitSync: vi.fn(),
					deleteSync,
					isContextLost: () => false,
				},
			},
		});
		await expect(waitForGpuSubmission(nullFence)).resolves.toEqual({
			status: 'unconfirmed',
			reason: 'fence-create-failed',
		});

		const throwingFence = rendererOf({
			backend: {
				gl: {
					fenceSync: () => {
						throw new Error('out of memory');
					},
					flush: vi.fn(),
					clientWaitSync: vi.fn(),
					deleteSync,
					isContextLost: () => false,
				},
			},
		});
		await expect(waitForGpuSubmission(throwingFence)).resolves.toEqual({
			status: 'unconfirmed',
			reason: 'fence-create-failed:out of memory',
		});

		const sync = { fence: true };
		const lostContext = { lost: false };
		const waitFailed = rendererOf({
			backend: {
				gl: {
					fenceSync: () => sync,
					flush: vi.fn(),
					clientWaitSync: () => 0x911d,
					deleteSync,
					isContextLost: () => lostContext.lost,
				},
			},
		});
		await expect(waitForGpuSubmission(waitFailed)).resolves.toEqual({
			status: 'unconfirmed',
			reason: 'webgl-client-wait-failed',
		});
		lostContext.lost = true;
		await expect(waitForGpuSubmission(waitFailed)).resolves.toEqual({
			status: 'device-lost',
			reason: 'webgl-context-lost',
		});
		expect(deleteSync).toHaveBeenCalledWith(sync);

		const unexpected = rendererOf({
			backend: {
				gl: {
					fenceSync: () => sync,
					flush: vi.fn(),
					clientWaitSync: () => 0x1234,
					deleteSync,
					isContextLost: () => false,
				},
			},
		});
		await expect(waitForGpuSubmission(unexpected)).resolves.toEqual({
			status: 'unconfirmed',
			reason: 'unexpected-fence-status:4660',
		});
	});

	it('times out an unsignaled WebGL2 fence as unconfirmed and stops polling', async () => {
		vi.useFakeTimers();
		try {
			const sync = { fence: true };
			const deleteSync = vi.fn();
			const clientWaitSync = vi.fn(() => 0x911a);
			const renderer = rendererOf({
				backend: {
					gl: {
						fenceSync: () => sync,
						flush: vi.fn(),
						clientWaitSync,
						deleteSync,
						isContextLost: () => false,
					},
				},
			});
			const waiting = waitForGpuSubmission(renderer, { webglFenceTimeoutMs: 20 });
			await vi.advanceTimersByTimeAsync(100);
			await expect(waiting).resolves.toEqual({
				status: 'unconfirmed',
				reason: 'fence-timeout:20ms',
			});
			expect(deleteSync).toHaveBeenCalledWith(sync);
			expect(vi.getTimerCount()).toBe(0);
			const callsAtTimeout = clientWaitSync.mock.calls.length;
			await vi.advanceTimersByTimeAsync(100);
			expect(clientWaitSync.mock.calls.length).toBe(callsAtTimeout);
		} finally {
			vi.useRealTimers();
		}
	});
});
