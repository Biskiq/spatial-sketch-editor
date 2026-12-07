/**
 * Queue-ordered retirement for local-reflection GPU targets.
 *
 * A target can be replaced at any point after its last accepted draw was
 * submitted. Destroying it before that submission completes is a validation
 * error on WebGPU, so retirement waits for the renderer's own submitted-work
 * completion, not for a wall-clock delay. Work is batched and bounded by the
 * caller's finite product lifecycle; there is no repeating timer and no private
 * renderer or generator hook.
 */
import type { WebGPURenderer } from 'three/webgpu';

type SubmittedWork = { queue?: { onSubmittedWorkDone?: () => Promise<void> } };

function submittedWorkOf(renderer: WebGPURenderer): (() => Promise<void>) | null {
	const work = (renderer as unknown as { backend?: { device?: SubmittedWork } }).backend?.device
		?.queue?.onSubmittedWorkDone;
	return work === undefined
		? null
		: work.bind(
				(
					renderer as unknown as {
						backend: { device: { queue: object } };
					}
				).backend.device.queue,
			);
}

export function createGpuRetirement(renderer: WebGPURenderer) {
	const work = submittedWorkOf(renderer);
	const pending: (() => void)[] = [];
	const settleWaiters: (() => void)[] = [];
	let draining = false;
	let inFlight = 0;

	function settleIfIdle(): void {
		if (draining || pending.length > 0 || inFlight > 0) return;
		for (const resolve of settleWaiters.splice(0)) resolve();
	}

	async function drain(): Promise<void> {
		if (draining) return;
		draining = true;
		try {
			while (pending.length > 0) {
				const batch = pending.splice(0);
				inFlight = batch.length;
				// Wait for work submitted before this call. A replacement binding is
				// installed synchronously before retirement, so the next accepted draw
				// samples the replacement rather than a target in this batch.
				if (work !== null) {
					try {
						await work();
					} catch {
						// A lost device has already taken the GPU resources with it.
					}
				}
				for (const release of batch) {
					try {
						release();
					} finally {
						inFlight -= 1;
					}
				}
				inFlight = 0;
			}
		} finally {
			draining = false;
			if (pending.length > 0) void drain();
			settleIfIdle();
		}
	}

	return {
		retire(release: () => void): void {
			pending.push(release);
			void drain();
		},
		pending(): number {
			return pending.length + inFlight;
		},
		/** Resolves when every queued release has run, without a wall-clock wait. */
		settled(): Promise<void> {
			if (!draining && pending.length === 0 && inFlight === 0) return Promise.resolve();
			return new Promise((resolve) => settleWaiters.push(resolve));
		},
	};
}
