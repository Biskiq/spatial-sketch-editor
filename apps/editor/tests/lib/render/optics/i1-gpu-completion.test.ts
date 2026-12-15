import { describe, expect, it, vi } from 'vitest';
import type { WebGPURenderer } from 'three/webgpu';
import { waitForGpuSubmission } from '$lib/render/optics/gpu-completion';

describe('I1 completion-aware GPU admission helper', () => {
	it('waits on the WebGPU queue submission and propagates device loss', async () => {
		let resolve!: () => void;
		const submitted = new Promise<void>((done) => {
			resolve = done;
		});
		let calls = 0;
		const renderer = {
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
		} as unknown as WebGPURenderer;
		let finished = false;
		const waiting = waitForGpuSubmission(renderer).then(() => {
			finished = true;
		});
		await Promise.resolve();
		expect(calls).toBe(1);
		expect(finished).toBe(false);
		resolve();
		await waiting;
		expect(finished).toBe(true);

		const lost = {
			backend: {
				device: {
					queue: {
						onSubmittedWorkDone: () => Promise.reject(new Error('device-lost')),
					},
				},
			},
		} as unknown as WebGPURenderer;
		await expect(waitForGpuSubmission(lost)).rejects.toThrow('device-lost');
	});

	it('polls a WebGL2 fence asynchronously without a blocking wait', async () => {
		vi.useFakeTimers();
		try {
			let signaled = false;
			const deleted: unknown[] = [];
			let blockingTimeoutSeen = false;
			const sync = { fence: true };
			const gl = {
				SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
				WAIT_FAILED: 0x911d,
				TIMEOUT_EXPIRED: 0x911a,
				CONDITION_SATISFIED: 0x911b,
				ALREADY_SIGNALED: 0x911c,
				fenceSync: vi.fn(() => sync),
				flush: vi.fn(),
				clientWaitSync: vi.fn((_sync: unknown, _flags: number, timeout: number) => {
					if (timeout !== 0) blockingTimeoutSeen = true;
					return signaled ? 0x911b : 0x911a;
				}),
				deleteSync: vi.fn((handle: unknown) => deleted.push(handle)),
				isContextLost: () => false,
			};
			const renderer = { backend: { gl } } as unknown as WebGPURenderer;
			let finished = false;
			const waiting = waitForGpuSubmission(renderer).then(() => {
				finished = true;
			});
			await vi.advanceTimersByTimeAsync(1);
			expect(finished).toBe(false);
			expect(gl.fenceSync).toHaveBeenCalledTimes(1);
			expect(gl.flush).toHaveBeenCalledTimes(1);
			expect(blockingTimeoutSeen).toBe(false);
			signaled = true;
			await vi.advanceTimersByTimeAsync(32);
			await waiting;
			expect(finished).toBe(true);
			expect(deleted).toEqual([sync]);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});
});
