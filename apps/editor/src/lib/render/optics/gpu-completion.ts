/**
 * Completion-aware GPU admission for the optical coordinator.
 *
 * Submission of JS commands is not retirement: the coordinator must hold its
 * one outstanding GPU group until the backend reports the submitted work done.
 * The result distinguishes:
 * - `retired`: the backend confirmed the submitted work retired;
 * - `device-lost`: device/context loss was confirmed, so the old generation
 *   must be replaced before any new submission authority exists;
 * - `unconfirmed`: no trustworthy completion evidence exists (missing API,
 *   failed fence creation, `WAIT_FAILED` without context loss, timeout or an
 *   unexpected completion error). Callers must not grant further submission
 *   authority for that generation merely because the wait ended.
 *
 * WebGPU uses `GPUQueue.onSubmittedWorkDone` (asynchronous, no input stall) and
 * `GPUDevice.lost` to classify loss. WebGL2 uses an asynchronous fence poll
 * with non-blocking `clientWaitSync(..., 0)`; it never blocks the input thread
 * and stops as soon as the fence signals, fails or the context is lost.
 */
import type { WebGPURenderer } from 'three/webgpu';

export type GpuRetirement =
	| { readonly status: 'retired' }
	| { readonly status: 'device-lost'; readonly reason: string }
	| { readonly status: 'unconfirmed'; readonly reason: string };

type GpuQueueLike = {
	onSubmittedWorkDone?: () => Promise<void>;
};

type GpuDeviceLike = {
	queue?: GpuQueueLike;
	lost?: unknown;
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
const DEFAULT_WEBGL_FENCE_TIMEOUT_MS = 30_000;

type DeviceLossState = {
	settled: boolean;
	reason: string | null;
	promise: Promise<GpuRetirement> | null;
};

const lossStates = new WeakMap<object, DeviceLossState>();

function messageOf(value: unknown, fallback: string): string {
	if (value instanceof Error && value.message.length > 0) return value.message;
	if (typeof value === 'string' && value.length > 0) return value;
	if (value !== null && typeof value === 'object') {
		const record = value as { reason?: unknown; message?: unknown; name?: unknown };
		const reason = typeof record.reason === 'string' ? record.reason : null;
		const message = typeof record.message === 'string' ? record.message : null;
		if (reason !== null && message !== null) return `${reason}:${message}`;
		if (reason !== null) return reason;
		if (message !== null) return message;
		if (typeof record.name === 'string' && record.name.length > 0) return record.name;
	}
	return fallback;
}

function deviceLost(reason: string | null): GpuRetirement {
	return { status: 'device-lost', reason: reason ?? 'device-lost' };
}

function unconfirmed(reason: string): GpuRetirement {
	return { status: 'unconfirmed', reason };
}

function deviceLossOf(device: object): DeviceLossState {
	const existing = lossStates.get(device);
	if (existing !== undefined) return existing;
	const state: DeviceLossState = { settled: false, reason: null, promise: null };
	lossStates.set(device, state);
	const lost = (device as GpuDeviceLike).lost;
	if (
		lost !== null &&
		typeof lost === 'object' &&
		typeof (lost as Promise<unknown>).then === 'function'
	) {
		state.promise = (lost as Promise<unknown>).then(
			(info): GpuRetirement => {
				const reason = messageOf(info, 'device-lost');
				state.settled = true;
				state.reason = reason;
				return deviceLost(reason);
			},
			(error): GpuRetirement => {
				const reason = messageOf(error, 'device-lost');
				state.settled = true;
				state.reason = reason;
				return deviceLost(reason);
			},
		);
	}
	return state;
}

function isDeviceLostError(error: unknown): boolean {
	if (error === null || typeof error !== 'object') return false;
	const record = error as { name?: unknown; reason?: unknown };
	return (
		record.name === 'GPUDeviceLostInfo' ||
		record.reason === 'unknown' ||
		record.reason === 'destroyed'
	);
}

async function waitForWebGPUQueue(device: object, queue: GpuQueueLike): Promise<GpuRetirement> {
	const loss = deviceLossOf(device);
	if (loss.settled) return deviceLost(loss.reason);
	const done = queue.onSubmittedWorkDone;
	if (typeof done !== 'function') {
		const missing = unconfirmed('webgpu-queue-completion-unavailable');
		return loss.promise === null ? missing : Promise.race([loss.promise, Promise.resolve(missing)]);
	}
	let completion: Promise<GpuRetirement>;
	try {
		const pending = done.call(queue);
		if (
			pending === null ||
			typeof pending !== 'object' ||
			typeof (pending as { then?: unknown }).then !== 'function'
		) {
			return unconfirmed('webgpu-queue-completion-unavailable');
		}
		completion = (pending as Promise<void>).then(
			(): GpuRetirement => {
				if (loss.settled) return deviceLost(loss.reason);
				return { status: 'retired' };
			},
			(error: unknown): GpuRetirement => {
				if (loss.settled || isDeviceLostError(error)) {
					return deviceLost(loss.reason ?? messageOf(error, 'device-lost'));
				}
				return unconfirmed(`webgpu-completion-failed:${messageOf(error, 'error')}`);
			},
		);
	} catch (error) {
		if (loss.settled || isDeviceLostError(error)) {
			return deviceLost(loss.reason ?? messageOf(error, 'device-lost'));
		}
		return unconfirmed(`webgpu-completion-failed:${messageOf(error, 'error')}`);
	}
	return loss.promise === null ? completion : Promise.race([completion, loss.promise]);
}

function waitForWebGLFence(gl: WebGLFenceLike, timeoutMs: number): Promise<GpuRetirement> {
	const contextLost = (): GpuRetirement | null =>
		gl.isContextLost?.() === true ? deviceLost('webgl-context-lost') : null;
	const pre = contextLost();
	if (pre !== null) return Promise.resolve(pre);
	const fenceSync = gl.fenceSync;
	const clientWaitSync = gl.clientWaitSync;
	if (typeof fenceSync !== 'function' || typeof clientWaitSync !== 'function') {
		return Promise.resolve(unconfirmed('webgl2-fence-api-unavailable'));
	}
	let sync: unknown;
	try {
		// Create the fence in the submission turn, immediately after the draw.
		sync = fenceSync.call(gl, SYNC_GPU_COMMANDS_COMPLETE, 0);
	} catch (error) {
		return Promise.resolve(
			contextLost() ?? unconfirmed(`fence-create-failed:${messageOf(error, 'error')}`),
		);
	}
	if (sync === null || sync === undefined) {
		return Promise.resolve(contextLost() ?? unconfirmed('fence-create-failed'));
	}
	try {
		gl.flush?.();
	} catch (error) {
		try {
			gl.deleteSync?.(sync);
		} catch {
			// Device loss may make the sync object invalid.
		}
		return Promise.resolve(
			contextLost() ?? unconfirmed(`fence-flush-failed:${messageOf(error, 'error')}`),
		);
	}
	return new Promise<GpuRetirement>((resolve) => {
		let settled = false;
		let delay = 0;
		let elapsed = 0;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (result: GpuRetirement) => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			try {
				gl.deleteSync?.(sync);
			} catch {
				// Device loss may make the sync object invalid.
			}
			resolve(result);
		};
		const check = () => {
			if (settled) return;
			const lost = contextLost();
			if (lost !== null) {
				finish(lost);
				return;
			}
			let status: number;
			try {
				status = clientWaitSync.call(gl, sync, 0, 0);
			} catch (error) {
				finish(contextLost() ?? unconfirmed(`client-wait-failed:${messageOf(error, 'error')}`));
				return;
			}
			if (status === CONDITION_SATISFIED || status === ALREADY_SIGNALED) {
				finish({ status: 'retired' });
				return;
			}
			if (status === WAIT_FAILED) {
				finish(contextLost() ?? unconfirmed('webgl-client-wait-failed'));
				return;
			}
			if (status !== TIMEOUT_EXPIRED) {
				finish(unconfirmed(`unexpected-fence-status:${String(status)}`));
				return;
			}
			if (elapsed >= timeoutMs) {
				finish(unconfirmed(`fence-timeout:${timeoutMs}ms`));
				return;
			}
			// Asynchronous poll; never clientWaitSync with a blocking timeout.
			delay = delay === 0 ? 2 : Math.min(16, delay * 2);
			elapsed += delay;
			timer = setTimeout(check, delay);
		};
		timer = setTimeout(check, 0);
	});
}

/**
 * Wait for the work just submitted to this renderer to retire.
 *
 * A null renderer means no GPU draw was submitted for this unit; there is
 * nothing to retire. Every other missing or failed verification mechanism is
 * reported as `unconfirmed`, never as a successful retirement.
 */
export function waitForGpuSubmission(
	renderer: WebGPURenderer | null,
	options: { readonly webglFenceTimeoutMs?: number } = {},
): Promise<GpuRetirement> {
	if (renderer === null) return Promise.resolve({ status: 'retired' });
	const backend = (
		renderer as unknown as {
			backend?: {
				device?: GpuDeviceLike;
				gl?: WebGLFenceLike;
			};
		}
	).backend;
	if (backend === undefined || backend === null) {
		return Promise.resolve(unconfirmed('renderer-backend-unavailable'));
	}
	const device = backend.device;
	if (device !== null && typeof device === 'object') {
		const queue = device.queue;
		if (queue !== undefined && queue !== null) return waitForWebGPUQueue(device, queue);
		const loss = deviceLossOf(device);
		if (loss.settled) return Promise.resolve(deviceLost(loss.reason));
		return Promise.resolve(unconfirmed('webgpu-queue-unavailable'));
	}
	const gl = backend.gl;
	if (gl !== undefined && gl !== null) {
		return waitForWebGLFence(gl, options.webglFenceTimeoutMs ?? DEFAULT_WEBGL_FENCE_TIMEOUT_MS);
	}
	return Promise.resolve(unconfirmed('no-gpu-completion-mechanism'));
}
