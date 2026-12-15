/**
 * Completion-aware GPU admission for the optical coordinator.
 *
 * Submission of JS commands is not retirement: the coordinator must hold its
 * one outstanding GPU group until the backend reports the submitted work done.
 * WebGPU uses `GPUQueue.onSubmittedWorkDone` (asynchronous, no input stall).
 * WebGL2 uses an async fence poll with non-blocking `clientWaitSync(..., 0)`;
 * it never blocks the input thread and stops as soon as the fence signals.
 */
import type { WebGPURenderer } from 'three/webgpu';

type GpuQueueLike = {
	onSubmittedWorkDone?: () => Promise<void>;
};

type WebGLFenceLike = {
	fenceSync?: (condition: number, flags: number) => unknown;
	flush?: () => void;
	clientWaitSync?: (sync: unknown, flags: number, timeout: number) => number;
	deleteSync?: (sync: unknown) => void;
	isContextLost?: () => boolean;
};

const SYNC_GPU_COMMANDS_COMPLETE = 0x9117;
const WAIT_FAILED = 0x911d;
const TIMEOUT_EXPIRED = 0x911a;
const CONDITION_SATISFIED = 0x911b;
const ALREADY_SIGNALED = 0x911c;

function waitForWebGLFence(gl: WebGLFenceLike): Promise<void> {
	const fenceSync = gl.fenceSync;
	if (fenceSync === undefined) return Promise.resolve();
	let sync: unknown;
	try {
		// Create the fence in the submission turn, immediately after the draw.
		sync = fenceSync.call(gl, SYNC_GPU_COMMANDS_COMPLETE, 0);
		if (sync === null || sync === undefined) return Promise.resolve();
		gl.flush?.();
	} catch {
		return Promise.resolve();
	}
	return new Promise<void>((resolve) => {
		let settled = false;
		let delay = 0;
		const finish = () => {
			if (settled) return;
			settled = true;
			try {
				gl.deleteSync?.(sync);
			} catch {
				// Device loss may make the sync object invalid.
			}
			resolve();
		};
		const check = () => {
			if (settled) return;
			if (gl.isContextLost?.() === true) {
				finish();
				return;
			}
			let status: number;
			try {
				status = gl.clientWaitSync?.(sync, 0, 0) ?? WAIT_FAILED;
			} catch {
				finish();
				return;
			}
			if (status === WAIT_FAILED) {
				finish();
				return;
			}
			if (
				status === CONDITION_SATISFIED ||
				status === ALREADY_SIGNALED ||
				status !== TIMEOUT_EXPIRED
			) {
				finish();
				return;
			}
			// Asynchronous poll; never clientWaitSync with a blocking timeout.
			delay = delay === 0 ? 2 : Math.min(16, delay * 2);
			setTimeout(check, delay);
		};
		setTimeout(check, 0);
	});
}

/** Wait for the work just submitted to this renderer to retire. */
export function waitForGpuSubmission(renderer: WebGPURenderer | null): Promise<void> {
	if (renderer === null) return Promise.resolve();
	const backend = (
		renderer as unknown as {
			backend?: {
				device?: { queue?: GpuQueueLike };
				gl?: WebGLFenceLike;
			};
		}
	).backend;
	const queue = backend?.device?.queue;
	if (queue?.onSubmittedWorkDone !== undefined) {
		try {
			return Promise.resolve(queue.onSubmittedWorkDone());
		} catch (error) {
			return Promise.reject(error);
		}
	}
	const gl = backend?.gl;
	if (gl?.fenceSync !== undefined) return waitForWebGLFence(gl);
	return Promise.resolve();
}
