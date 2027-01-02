/**
 * G4 Stage 6b WS5 · real worker cancellation-to-scratch-release latency.
 *
 * Measures from a superseding request (issued on the main thread) until the
 * caustic WORKER reports that the armed job exited aborted with its own
 * `job-scratch` CPU lease released (`exit.tokenScratchAtExit.cpu === 0`).
 *
 * Token-specific ownership evidence (`active.scratch` at arming and
 * `exit.tokenScratchAtExit` at exit) is strictly required — missing or stale
 * token evidence NEVER falls back to worker-wide `jobScratch`.
 *
 * The exit sample is taken inside the worker's `finally` before the next job
 * may start, so a replacement job that acquires fresh scratch after the exit
 * does not block (or fake) confirmation. Unrelated worker-wide `job-scratch`
 * (e.g. a resident G3 display tile) neither arms a solve nor blocks
 * confirmation of an armed solve's own release.
 */
import type {
	CausticWorkerJobKind,
	CausticWorkerStatus,
} from '../../../src/lib/render/optics/scene-recipes';

export type ScratchBytes = { readonly gpu: number; readonly cpu: number };
export type ScratchOwnerMap = Readonly<Record<string, ScratchBytes>>;

export type PostExitObservation = {
	readonly cleared: boolean;
	readonly clearedAfterExitMs: number | null;
	readonly remainingScratch: ScratchBytes;
	readonly subsequentExits: readonly {
		readonly tokenId: number;
		readonly kind: CausticWorkerJobKind | null;
		readonly aborted: boolean;
		readonly tokenScratchCpuAtExit: number | null;
	}[];
};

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
	/** Max time to wait for an in-flight job holding CPU scratch. */
	readonly armTimeoutMs?: number;
	/** Max time from trigger to confirmed release. */
	readonly releaseTimeoutMs?: number;
	readonly pollMs?: number;
	/**
	 * Optional window (ms) after exit to observe when the armed token's
	 * remaining GPU scratch finishes retiring (for confirmed aborts) or when a
	 * naturally completed token's carried scratch is adopted/released.
	 * Does not affect CPU cancellation latency or confirmation.
	 */
	readonly gpuRetirementTimeoutMs?: number;
};

export type CancellationLatencyResult =
	| {
			readonly armed: false;
			readonly aborted: false;
			readonly confirmed: false;
			readonly reason: 'status-unavailable' | 'no-active-scratch' | 'missing-token-scratch';
			readonly lastWorkerScratch?: ScratchBytes;
			readonly lastWorkerScratchOwners?: ScratchOwnerMap;
	  }
	| {
			readonly armed: true;
			readonly aborted: true;
			readonly confirmed: true;
			readonly tokenId: number;
			readonly kind: CausticWorkerJobKind | null;
			/** Armed token's own `job-scratch` at arming. */
			readonly armedScratch: ScratchBytes;
			readonly armedScratchOwners?: ScratchOwnerMap;
			/** Worker-wide `job-scratch` at arming (for audit alongside token scratch). */
			readonly armedWorkerScratch: ScratchBytes;
			/** Armed token's own `job-scratch` at exit (`cpu === 0`; `gpu` may still be retiring). */
			readonly exitScratch: ScratchBytes;
			readonly exitScratchOwners?: ScratchOwnerMap;
			/** Worker-wide `job-scratch` at exit. */
			readonly exitWorkerScratch: ScratchBytes;
			readonly exitWorkerScratchOwners?: ScratchOwnerMap;
			/** Poll-observed trigger -> confirmed release (conservative upper bound). */
			readonly latencyMs: number;
			/** Worker `producerExitedAtMs` minus main-thread trigger epoch. */
			readonly workerReportedMs: number;
			readonly stopObservedMs: number | null;
			readonly requestEpochMs: number;
			readonly stopObservedAtMs: number | null;
			readonly producerExitedAtMs: number;
			readonly exitSerial: number;
			/**
			 * Independently observed ms from `producerExitedAtMs` until the armed
			 * token's GPU scratch retired (`0` if already retired at exit, `null` if
			 * not observed within `gpuRetirementTimeoutMs` or observation disabled).
			 */
			readonly gpuRetiredMs: number | null;
	  }
	| {
			readonly armed: true;
			readonly aborted: boolean;
			readonly confirmed: false;
			readonly tokenId: number;
			readonly kind: CausticWorkerJobKind | null;
			readonly armedScratch: ScratchBytes;
			readonly armedScratchOwners?: ScratchOwnerMap;
			readonly armedWorkerScratch: ScratchBytes;
			readonly exitScratch?: ScratchBytes;
			readonly exitScratchOwners?: ScratchOwnerMap;
			readonly exitWorkerScratch?: ScratchBytes;
			readonly exitWorkerScratchOwners?: ScratchOwnerMap;
			readonly requestEpochMs: number;
			readonly stopObservedAtMs?: number | null;
			readonly producerExitedAtMs?: number;
			readonly workerReportedMs?: number;
			readonly stopObservedMs?: number | null;
			readonly exitSerial?: number;
			readonly postExit?: PostExitObservation;
			readonly reason:
				| 'timeout-no-exit'
				| 'scratch-not-released'
				| 'exit-not-aborted'
				| 'missing-token-scratch';
			readonly waitedMs: number;
	  };

export async function measureWorkerCancellation(
	deps: CancellationLatencyDeps,
	options: CancellationLatencyOptions = {},
): Promise<CancellationLatencyResult> {
	const armTimeoutMs = options.armTimeoutMs ?? 8000;
	const releaseTimeoutMs = options.releaseTimeoutMs ?? 5000;
	const pollMs = options.pollMs ?? 1;
	const gpuRetirementTimeoutMs = options.gpuRetirementTimeoutMs ?? 0;

	// 1. Arm: wait for a worker job that is executing AND explicitly reports its own CPU job scratch.
	//    NEVER fall back to worker-wide `jobScratch`.
	let armed: CausticWorkerStatus | null = null;
	let armedOwnScratch: ScratchBytes | null = null;
	let lastStatus: CausticWorkerStatus | null = null;
	let sawStatus = false;
	let sawActiveWithTokenScratch = false;
	let sawActiveMissingTokenScratch = false;
	const armStart = deps.now();
	while (deps.now() - armStart <= armTimeoutMs) {
		const status = await deps.queryStatus();
		if (status) {
			sawStatus = true;
			lastStatus = status;
			if (status.active !== null) {
				const own = status.active.scratch;
				if (own === undefined) {
					sawActiveMissingTokenScratch = true;
				} else {
					sawActiveWithTokenScratch = true;
					if (own.cpu > 0) {
						armed = status;
						armedOwnScratch = { gpu: own.gpu, cpu: own.cpu };
						break;
					}
				}
			}
		}
		await deps.sleep(pollMs);
	}
	if (!armed || !armed.active || !armedOwnScratch) {
		return {
			armed: false,
			aborted: false,
			confirmed: false,
			reason: !sawStatus
				? 'status-unavailable'
				: sawActiveMissingTokenScratch && !sawActiveWithTokenScratch
					? 'missing-token-scratch'
					: 'no-active-scratch',
			...(lastStatus
				? {
						lastWorkerScratch: { gpu: lastStatus.jobScratch.gpu, cpu: lastStatus.jobScratch.cpu },
						...(lastStatus.scratchOwners
							? { lastWorkerScratchOwners: lastStatus.scratchOwners }
							: {}),
					}
				: {}),
		};
	}
	const tokenId = armed.active.tokenId;
	const armedKind = armed.active.kind ?? null;
	const armedScratch = armedOwnScratch;
	const armedScratchOwners = armed.active.scratchOwners;
	const armedWorkerScratch = { gpu: armed.jobScratch.gpu, cpu: armed.jobScratch.cpu };

	// 2. Trigger the superseding request.
	const t0 = deps.now();
	const triggerEpochMs = deps.epochNow();
	deps.trigger();

	// 3. Confirm: the armed token's exit must be aborted with explicit token CPU scratch == 0.
	//    Live worker-wide `jobScratch` is deliberately ignored; missing `tokenScratchAtExit`
	//    is refused and NEVER falls back to `jobScratchAtExit`.
	let lastReason:
		| 'timeout-no-exit'
		| 'scratch-not-released'
		| 'exit-not-aborted'
		| 'missing-token-scratch' = 'timeout-no-exit';
	let exitAborted = false;
	let exitKind: CausticWorkerJobKind | null = armedKind;
	let exitScratch: ScratchBytes | undefined;
	let exitScratchOwners: ScratchOwnerMap | undefined;
	let exitWorkerScratch: ScratchBytes | undefined;
	let exitWorkerScratchOwners: ScratchOwnerMap | undefined;
	let exitStopObservedAtMs: number | null | undefined;
	let exitProducerExitedAtMs: number | undefined;
	let exitWorkerReportedMs: number | undefined;
	let exitStopObservedMs: number | null | undefined;
	let exitSerial: number | undefined;
	let postExit: PostExitObservation | undefined;

	while (deps.now() - t0 <= releaseTimeoutMs) {
		const status = await deps.queryStatus();
		// Later jobs may already have replaced `lastExit`; search the bounded history.
		const exit =
			status?.recentExits?.find((e) => e.tokenId === tokenId) ??
			(status?.lastExit?.tokenId === tokenId ? status.lastExit : undefined);
		if (exit) {
			const ownExit = exit.tokenScratchAtExit;
			exitAborted = exit.aborted;
			exitKind = exit.kind ?? armedKind;
			exitWorkerScratch = { gpu: exit.jobScratchAtExit.gpu, cpu: exit.jobScratchAtExit.cpu };
			exitWorkerScratchOwners = exit.scratchOwnersAtExit;
			exitStopObservedAtMs = exit.stopObservedAtMs;
			exitProducerExitedAtMs = exit.producerExitedAtMs;
			exitWorkerReportedMs = exit.producerExitedAtMs - triggerEpochMs;
			exitStopObservedMs =
				exit.stopObservedAtMs === null ? null : exit.stopObservedAtMs - triggerEpochMs;
			exitSerial = exit.serial;

			if (ownExit === undefined) {
				lastReason = 'missing-token-scratch';
			} else {
				exitScratch = { gpu: ownExit.gpu, cpu: ownExit.cpu };
				exitScratchOwners = exit.tokenScratchOwnersAtExit;

				if (!exit.aborted) {
					lastReason = 'exit-not-aborted';
					// For a naturally completed allocation/milestone carrying scratch, observe
					// whether subsequent adoption or superseding release clears its tag.
					if (ownExit.cpu > 0 && gpuRetirementTimeoutMs > 0) {
						let cleared = false;
						let clearedAfterExitMs: number | null = null;
						let remainingScratch: ScratchBytes = { gpu: ownExit.gpu, cpu: ownExit.cpu };
						let latestStatus = status;
						const obsStart = deps.now();
						while (deps.now() - obsStart <= gpuRetirementTimeoutMs) {
							const after = await deps.queryStatus();
							if (after) {
								latestStatus = after;
								if (after.pendingRetirement) {
									const pending = after.pendingRetirement[tokenId];
									remainingScratch = pending
										? { gpu: pending.gpu, cpu: pending.cpu }
										: { gpu: 0, cpu: 0 };
									if (remainingScratch.cpu === 0) {
										cleared = true;
										clearedAfterExitMs = Math.max(0, after.sampledAtMs - exit.producerExitedAtMs);
										break;
									}
								}
							}
							await deps.sleep(Math.max(pollMs, 5));
						}
						const subsequentExits = (latestStatus?.recentExits ?? [])
							.filter((e) => e.serial > exit.serial)
							.map((e) => ({
								tokenId: e.tokenId,
								kind: e.kind ?? null,
								aborted: e.aborted,
								tokenScratchCpuAtExit: e.tokenScratchAtExit?.cpu ?? null,
							}));
						postExit = { cleared, clearedAfterExitMs, remainingScratch, subsequentExits };
					}
				} else if (ownExit.cpu !== 0) {
					lastReason = 'scratch-not-released';
				} else {
					const latencyMs = deps.now() - t0;

					// 4. Optional independent observation of GPU retirement for `tokenId`.
					let gpuRetiredMs: number | null = ownExit.gpu === 0 ? 0 : null;
					if (ownExit.gpu > 0 && gpuRetirementTimeoutMs > 0) {
						const retireStart = deps.now();
						while (deps.now() - retireStart <= gpuRetirementTimeoutMs) {
							const after = await deps.queryStatus();
							if (after?.pendingRetirement) {
								const pending = after.pendingRetirement[tokenId];
								if (!pending || pending.gpu === 0) {
									gpuRetiredMs = Math.max(0, after.sampledAtMs - exit.producerExitedAtMs);
									break;
								}
							}
							await deps.sleep(Math.max(pollMs, 5));
						}
					}

					return {
						armed: true,
						aborted: true,
						confirmed: true,
						tokenId,
						kind: exitKind,
						armedScratch,
						...(armedScratchOwners ? { armedScratchOwners } : {}),
						armedWorkerScratch,
						exitScratch,
						...(exitScratchOwners ? { exitScratchOwners } : {}),
						exitWorkerScratch,
						...(exitWorkerScratchOwners ? { exitWorkerScratchOwners } : {}),
						latencyMs,
						workerReportedMs: exitWorkerReportedMs,
						stopObservedMs: exitStopObservedMs,
						requestEpochMs: triggerEpochMs,
						stopObservedAtMs: exitStopObservedAtMs,
						producerExitedAtMs: exitProducerExitedAtMs,
						exitSerial,
						gpuRetiredMs,
					};
				}
			}
			// The armed token's exit is final; it will not be rewritten.
			break;
		}
		await deps.sleep(pollMs);
	}
	return {
		armed: true,
		aborted: exitAborted,
		confirmed: false,
		tokenId,
		kind: exitKind,
		armedScratch,
		...(armedScratchOwners ? { armedScratchOwners } : {}),
		armedWorkerScratch,
		...(exitScratch ? { exitScratch } : {}),
		...(exitScratchOwners ? { exitScratchOwners } : {}),
		...(exitWorkerScratch ? { exitWorkerScratch } : {}),
		...(exitWorkerScratchOwners ? { exitWorkerScratchOwners } : {}),
		requestEpochMs: triggerEpochMs,
		...(exitStopObservedAtMs !== undefined ? { stopObservedAtMs: exitStopObservedAtMs } : {}),
		...(exitProducerExitedAtMs !== undefined ? { producerExitedAtMs: exitProducerExitedAtMs } : {}),
		...(exitWorkerReportedMs !== undefined ? { workerReportedMs: exitWorkerReportedMs } : {}),
		...(exitStopObservedMs !== undefined ? { stopObservedMs: exitStopObservedMs } : {}),
		...(exitSerial !== undefined ? { exitSerial } : {}),
		...(postExit ? { postExit } : {}),
		reason: lastReason,
		waitedMs: deps.now() - t0,
	};
}
