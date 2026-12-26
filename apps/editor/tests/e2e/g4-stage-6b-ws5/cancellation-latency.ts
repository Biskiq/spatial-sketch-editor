/**
 * G4 Stage 6b WS5 · real worker cancellation-to-scratch-release latency.
 *
 * Measures from a superseding request (issued on the main thread) until the
 * caustic WORKER reports that the armed job exited aborted with its
 * `job-scratch` lease released (`lastExit.jobScratchAtExit.cpu === 0`).
 *
 * The exit sample is taken inside the worker's `finally` before the next job
 * may start, so a replacement job that acquires fresh scratch after the exit
 * does not block (or fake) confirmation. All dependencies are injected so the
 * algorithm is unit-testable with a fake clock and fake status stream.
 */
import type { CausticWorkerStatus } from '../../../src/lib/render/optics/scene-recipes';

export type CancellationLatencyDeps = {
	/** Monotonic ms on the caller's thread (e.g. `performance.now`). */
	readonly now: () => number;
	/** Wall-clock epoch ms comparable with worker epoch ms (`timeOrigin + now`). */
	readonly epochNow: () => number;
	readonly sleep: (ms: number) => Promise<void>;
	readonly queryStatus: () => Promise<CausticWorkerStatus | null>;
	/** Issues the superseding edit / cancellation. */
	readonly trigger: () => void;
};

export type CancellationLatencyOptions = {
	/** Max time to wait for an in-flight job holding scratch. */
	readonly armTimeoutMs?: number;
	/** Max time from trigger to confirmed release. */
	readonly releaseTimeoutMs?: number;
	readonly pollMs?: number;
};

export type CancellationLatencyResult =
	| {
			readonly armed: false;
			readonly confirmed: false;
			readonly reason: 'status-unavailable' | 'no-active-scratch';
	  }
	| {
			readonly armed: true;
			readonly confirmed: true;
			readonly tokenId: number;
			readonly armedScratch: { readonly gpu: number; readonly cpu: number };
			/** Poll-observed trigger -> confirmed release (conservative upper bound). */
			readonly latencyMs: number;
			/** Worker `producerExitedAtMs` minus main-thread trigger epoch. */
			readonly workerReportedMs: number;
			readonly stopObservedMs: number | null;
			readonly exitSerial: number;
	  }
	| {
			readonly armed: true;
			readonly confirmed: false;
			readonly tokenId: number;
			readonly armedScratch: { readonly gpu: number; readonly cpu: number };
			readonly reason: 'timeout-no-exit' | 'scratch-not-released' | 'exit-not-aborted';
			readonly waitedMs: number;
	  };

export async function measureWorkerCancellation(
	deps: CancellationLatencyDeps,
	options: CancellationLatencyOptions = {},
): Promise<CancellationLatencyResult> {
	const armTimeoutMs = options.armTimeoutMs ?? 8000;
	const releaseTimeoutMs = options.releaseTimeoutMs ?? 5000;
	const pollMs = options.pollMs ?? 1;

	// 1. Arm: wait for a worker job that is executing AND holds CPU job scratch.
	let armed: CausticWorkerStatus | null = null;
	let sawStatus = false;
	const armStart = deps.now();
	while (deps.now() - armStart <= armTimeoutMs) {
		const status = await deps.queryStatus();
		if (status) {
			sawStatus = true;
			if (status.active !== null && status.jobScratch.cpu > 0) {
				armed = status;
				break;
			}
		}
		await deps.sleep(pollMs);
	}
	if (!armed || !armed.active) {
		return {
			armed: false,
			confirmed: false,
			reason: sawStatus ? 'no-active-scratch' : 'status-unavailable',
		};
	}
	const tokenId = armed.active.tokenId;
	const armedScratch = { gpu: armed.jobScratch.gpu, cpu: armed.jobScratch.cpu };

	// 2. Trigger the superseding request.
	const t0 = deps.now();
	const triggerEpochMs = deps.epochNow();
	deps.trigger();

	// 3. Confirm: the armed token's exit must be aborted with scratch released.
	//    Live `jobScratch` is deliberately ignored: a replacement job may already
	//    hold a fresh lease.
	let lastReason: 'timeout-no-exit' | 'scratch-not-released' | 'exit-not-aborted' =
		'timeout-no-exit';
	while (deps.now() - t0 <= releaseTimeoutMs) {
		const status = await deps.queryStatus();
		// Later jobs may already have replaced `lastExit`; search the bounded history.
		const exit =
			status?.recentExits?.find((e) => e.tokenId === tokenId) ??
			(status?.lastExit?.tokenId === tokenId ? status.lastExit : undefined);
		if (exit) {
			if (!exit.aborted) lastReason = 'exit-not-aborted';
			else if (exit.jobScratchAtExit.cpu !== 0) lastReason = 'scratch-not-released';
			else {
				return {
					armed: true,
					confirmed: true,
					tokenId,
					armedScratch,
					latencyMs: deps.now() - t0,
					workerReportedMs: exit.producerExitedAtMs - triggerEpochMs,
					stopObservedMs:
						exit.stopObservedAtMs === null ? null : exit.stopObservedAtMs - triggerEpochMs,
					exitSerial: exit.serial,
				};
			}
			// The armed token's exit is final; it will not be rewritten.
			break;
		}
		await deps.sleep(pollMs);
	}
	return {
		armed: true,
		confirmed: false,
		tokenId,
		armedScratch,
		reason: lastReason,
		waitedMs: deps.now() - t0,
	};
}
