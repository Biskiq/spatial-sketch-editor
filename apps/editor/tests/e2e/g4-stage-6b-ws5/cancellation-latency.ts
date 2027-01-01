/**
 * G4 Stage 6b WS5 · real worker cancellation-to-scratch-release latency.
 *
 * Measures from a superseding request (issued on the main thread) until the
 * caustic WORKER reports that the armed job exited aborted with its own
 * `job-scratch` CPU lease released (`exit.tokenScratchAtExit.cpu === 0`,
 * falling back to `exit.jobScratchAtExit.cpu === 0` only when token-scoped
 * telemetry is absent).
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
	 * Optional window (ms) after confirmed CPU release to observe when the armed
	 * token's remaining GPU scratch finishes retiring (`pendingRetirement[tokenId]`).
	 * Does not affect CPU cancellation latency or confirmation.
	 */
	readonly gpuRetirementTimeoutMs?: number;
};

export type CancellationLatencyResult =
	| {
			readonly armed: false;
			readonly aborted: false;
			readonly confirmed: false;
			readonly reason: 'status-unavailable' | 'no-active-scratch';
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
	const gpuRetirementTimeoutMs = options.gpuRetirementTimeoutMs ?? 0;

	// 1. Arm: wait for a worker job that is executing AND demonstrably owns CPU job scratch.
	let armed: CausticWorkerStatus | null = null;
	let armedOwnScratch: ScratchBytes | null = null;
	let lastStatus: CausticWorkerStatus | null = null;
	let sawStatus = false;
	const armStart = deps.now();
	while (deps.now() - armStart <= armTimeoutMs) {
		const status = await deps.queryStatus();
		if (status) {
			sawStatus = true;
			lastStatus = status;
			if (status.active !== null) {
				const own = status.active.scratch ?? status.jobScratch;
				if (own.cpu > 0) {
					armed = status;
					armedOwnScratch = { gpu: own.gpu, cpu: own.cpu };
					break;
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
			reason: sawStatus ? 'no-active-scratch' : 'status-unavailable',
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

	// 3. Confirm: the armed token's exit must be aborted with its own CPU scratch released.
	//    Live worker-wide `jobScratch` is deliberately ignored: unrelated resident
	//    display tiles or a replacement job may legitimately hold their own leases.
	let lastReason: 'timeout-no-exit' | 'scratch-not-released' | 'exit-not-aborted' =
		'timeout-no-exit';
	let exitAborted = false;
	let exitKind: CausticWorkerJobKind | null = armedKind;
	let exitScratch: ScratchBytes | undefined;
	let exitScratchOwners: ScratchOwnerMap | undefined;
	let exitWorkerScratch: ScratchBytes | undefined;
	let exitWorkerScratchOwners: ScratchOwnerMap | undefined;

	while (deps.now() - t0 <= releaseTimeoutMs) {
		const status = await deps.queryStatus();
		// Later jobs may already have replaced `lastExit`; search the bounded history.
		const exit =
			status?.recentExits?.find((e) => e.tokenId === tokenId) ??
			(status?.lastExit?.tokenId === tokenId ? status.lastExit : undefined);
		if (exit) {
			const ownExit = exit.tokenScratchAtExit ?? exit.jobScratchAtExit;
			exitAborted = exit.aborted;
			exitKind = exit.kind ?? armedKind;
			exitScratch = { gpu: ownExit.gpu, cpu: ownExit.cpu };
			exitScratchOwners = exit.tokenScratchOwnersAtExit;
			exitWorkerScratch = { gpu: exit.jobScratchAtExit.gpu, cpu: exit.jobScratchAtExit.cpu };
			exitWorkerScratchOwners = exit.scratchOwnersAtExit;

			if (!exit.aborted) {
				lastReason = 'exit-not-aborted';
			} else if (ownExit.cpu !== 0) {
				lastReason = 'scratch-not-released';
			} else {
				const latencyMs = deps.now() - t0;
				const workerReportedMs = exit.producerExitedAtMs - triggerEpochMs;
				const stopObservedMs =
					exit.stopObservedAtMs === null ? null : exit.stopObservedAtMs - triggerEpochMs;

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
					workerReportedMs,
					stopObservedMs,
					requestEpochMs: triggerEpochMs,
					stopObservedAtMs: exit.stopObservedAtMs,
					producerExitedAtMs: exit.producerExitedAtMs,
					exitSerial: exit.serial,
					gpuRetiredMs,
				};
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
		reason: lastReason,
		waitedMs: deps.now() - t0,
	};
}
