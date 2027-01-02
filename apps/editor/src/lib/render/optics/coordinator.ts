/**
 * I1 · the per-Canvas optical scheduling authority.
 *
 * Every optical producer on one Canvas (LF3 local reflections, LF5/LF6
 * skylight and bounce, D1 diffuse and G3 view tiles) submits work through this
 * coordinator. A request carries the
 * accepted epoch and F4 revision, dependency signature, producer version,
 * requested coverage/resolution, purpose, cancellation token and device
 * generation. A view-specific request also carries the evaluated Camera,
 * projection, viewport and display purpose it was prepared for.
 *
 * The coordinator owns:
 * - the worker pool (one active tracing slot initially; a second only with
 *   measured interactive headroom);
 * - one global outstanding optical GPU submission group per Canvas;
 * - stable priority ordering and latest-only coalescing;
 * - cooperative cancellation and ABA-safe publication checks;
 * - input-to-presentation throttling for background work;
 * - hidden/suspended/disposed state and renderer-generation invalidation.
 *
 * It never schedules a vsync loop. Work is drained only on submission,
 * completion, cancellation, visibility change, presentation feedback or an
 * explicit idle resume.
 */
import type { GpuRetirement } from './gpu-completion';
import { OPTICAL_FLOOR_POLICY } from './resource-policy';
import { epochKey, sameEpoch, type Epoch } from './types';

export type OpticalPurpose =
	| 'input'
	| 'presentation'
	| 'preview'
	| 'install'
	| 'visibility'
	| 'coarse'
	| 'refined'
	| 'first-valid'
	| 'settled'
	| 'refinement'
	| 'anticipation'
	| 'temporal'
	| 'background';

export type OpticalWorkKind = 'worker' | 'gpu';

export type OpticalViewRequest = {
	/** Identity of the evaluated Camera pose and projection used for this view. */
	readonly cameraKey: string;
	/** Projection matrix identity/version, not a display or grading input. */
	readonly projection: string;
	readonly viewport: readonly [number, number];
	/** Purpose the view was evaluated for (`stage`, `preview`, ...). */
	readonly displayPurpose: string;
};

/**
 * The request identity is compared immediately before publication. A content
 * match alone can never legalize a late ABA callback.
 */
export type OpticalRequestDescriptor = {
	/** Project identity. */
	readonly project: string;
	/** Accepted optical epoch (project, source, assets, acceptance). */
	readonly epoch: Epoch;
	/** Accepted F4 revision identity. */
	readonly acceptedRevision: string;
	/** Dependency signature (scene, sky, materials, geometry, ...). */
	readonly dependencySignature: string;
	/** Producer name and version, so a migrated recipe is a different request. */
	readonly producer: string;
	readonly producerVersion: string;
	/** Requested coverage and resolution. */
	readonly coverage?: string;
	readonly resolution?: string | number;
	readonly purpose: OpticalPurpose;
	/** Single reversible intent/cancellation token for a gesture. */
	readonly cancellationToken?: string;
	/** Renderer generation the request was admitted for. */
	readonly deviceGeneration: number;
	/** Present only when the product depends on the evaluated Camera/view. */
	readonly view?: OpticalViewRequest;
};

export type OpticalWorkToken = {
	readonly id: number;
	readonly descriptor: OpticalRequestDescriptor;
	/** Aborted by Cancel, epoch/dependency/device invalidation or disposal. */
	readonly signal: AbortSignal;
	readonly cancelled: boolean;
	readonly cancelledReason: OpticalCancelReason | null;
};

export type OpticalCancelReason =
	| 'cancelled'
	| 'coalesced'
	| 'superseded'
	| 'obsolete-epoch'
	| 'obsolete-revision'
	| 'obsolete-dependency'
	| 'obsolete-device'
	| 'hidden'
	| 'suspended'
	| 'escape'
	| 'gpu-retirement-unconfirmed'
	| 'gpu-device-lost'
	| 'disposed';

export type OpticalOutcome<T> =
	| { readonly status: 'completed'; readonly value: T }
	| { readonly status: 'cancelled' | 'superseded' | 'deferred'; readonly reason: string };

export type OpticalSubmitOptions<T> = {
	readonly kind?: OpticalWorkKind;
	/** Queued work with the same key is coalesced to the newest request. */
	readonly coalesceKey?: string;
	/** Extra liveness test run immediately before the unit and before publish. */
	readonly current?: () => boolean;
	/** Optional per-producer GPU limit (default: one per Canvas and producer). */
	readonly producer?: string;
	/**
	 * The one thread that a worker unit runs on, where all units pause for each other. A unit that is
	 * `beside` takes no slot of its own while a unit that is no more urgent has that thread: it needs no other.
	 */
	readonly thread?: string;
	readonly beside?: boolean;
	readonly run: (context: {
		signal: AbortSignal;
		assertCurrent: () => void;
		/** Optional cooperative quantum yield point for rank-5 workers (WS5/C21). */
		yieldQuantum?: () => Promise<void>;
	}) => T | Promise<T>;
	/**
	 * What a queued GPU unit is for as of now. A worker sends its work in one order, so what waits at
	 * its head is as urgent as the most urgent unit behind it; `wake` tells that this has changed.
	 */
	readonly purposeNow?: () => OpticalPurpose;
	/** Keep the token live for more bounded units (sliced jobs, page streams). */
	readonly keepAlive?: boolean;
};

export type OpticalCoordinatorStats = {
	readonly requested: number;
	readonly started: number;
	readonly completed: number;
	readonly cancelled: number;
	readonly superseded: number;
	readonly coalesced: number;
	readonly deferred: number;
	readonly queuedWorker: number;
	readonly queuedGpu: number;
	readonly activeWorkers: number;
	readonly activeGpuGroups: number;
	readonly peakQueued: number;
	readonly peakActiveWorkers: number;
	readonly peakActiveGpuGroups: number;
	readonly gpuGroups: number;
	readonly staleInstalls: number;
	readonly workerPoolLimit: number;
	readonly throttled: boolean;
	readonly hidden: boolean;
	readonly suspended: boolean;
	readonly disposed: boolean;
	readonly deviceGeneration: number;
	readonly lastInputToPresentationMs: number | null;
	readonly activeTokens: number;
	readonly retiredTokens: number;
	readonly gpuCompletions: number;
	readonly gpuCompletionWaitMs: number;
	readonly gpuConfirmedRetirements: number;
	readonly gpuUnconfirmedRetirements: number;
	readonly gpuDeviceLosses: number;
	readonly gpuAdmissionBlocked: boolean;
	readonly gpuAdmissionBlockReason: string | null;
	readonly idleRecoveries: number;
	readonly backgroundResumes: number;
	/** WS5 scheduler policy telemetry (C21–C24). */
	readonly suspendedHeavyCount: number;
	readonly navigationDeferrals: number;
	readonly inNavigationCooldown: boolean;
	readonly sustainedLatencyBreach: boolean;
	readonly wrrG3Quanta: number;
	readonly wrrG4Quanta: number;
};

export type OpticalCoordinatorEventKind =
	| 'submitted'
	| 'started'
	| 'completed'
	| 'cancelled'
	| 'superseded'
	| 'coalesced'
	| 'deferred';

/** One coordinator action, recorded only while an opt-in observer is attached. */
export type OpticalCoordinatorEvent = {
	readonly at: number;
	readonly event: OpticalCoordinatorEventKind;
	readonly token: number;
	readonly producer: string;
	readonly purpose: OpticalPurpose;
	readonly workKind: OpticalWorkKind;
	readonly epoch: string;
	readonly project: string;
	readonly acceptedRevision: string;
	readonly reason?: string;
	readonly activeWorkers: number;
	readonly activeGpu: number;
	readonly queuedWorker: number;
	readonly queuedGpu: number;
	readonly workerLimit: number;
	readonly throttled: boolean;
};

export type OpticalCoordinatorOptions = {
	/** Idle budget for one input-to-presentation interval (ms). */
	readonly interactionTargetMs?: number;
	/** One-shot idle window before a throttled queue resumes without frames. */
	readonly idleResumeMs?: number;
	/** Default 1. A second slot requires `secondWorkerHeadroom` to be true. */
	readonly workerPoolLimit?: 1 | 2;
	/** Measured interactive headroom for a second tracing worker. */
	readonly secondWorkerHeadroom?: () => boolean;
	readonly now?: () => number;
	/**
	 * Resolves after the GPU work just submitted by a `gpu` unit has actually
	 * retired. The coordinator holds its global GPU slot until this settles, so
	 * cancellation never releases an outstanding submission early. A structured
	 * result distinguishes confirmed retirement, confirmed device loss and
	 * unconfirmed completion; the latter two close GPU admission for this
	 * device generation. A plain resolved callback means confirmed retirement.
	 */
	readonly gpuCompletion?: () => Promise<void | GpuRetirement> | void | GpuRetirement;
	readonly setTimer?: (callback: () => void, ms: number) => unknown;
	readonly clearTimer?: (handle: unknown) => void;
	/** Retire device-generation GPU residency after the last submitted draw. */
	readonly onDeviceRetire?: (generation: number) => void;
	/** WS5/C24 camera-motion cooldown pausing rank >= 5 world sampling (ms). */
	readonly navigationCooldownMs?: number;
	/** WS5/C23 floored ageing interval (ms). */
	readonly ageingIntervalMs?: number;
	/** WS5/C22 rank 5b weighted round-robin weights. */
	readonly wrrG3Weight?: number;
	readonly wrrG4Weight?: number;
	/** WS5/C15 sustained presentation-latency watchdog window & min samples. */
	readonly sustainedLatencyWindowMs?: number;
	readonly sustainedLatencyMinSamples?: number;
};

type Queued<T> = {
	readonly token: TokenState;
	readonly kind: OpticalWorkKind;
	readonly options: OpticalSubmitOptions<T>;
	readonly resolve: (outcome: OpticalOutcome<T>) => void;
	readonly order: number;
	readonly rank: number;
	readonly submittedAt: number;
	started: boolean;
	/** Internal identity of the device generation that admitted this GPU unit. */
	originGeneration: number | null;
};

type TokenState = {
	id: number;
	descriptor: OpticalRequestDescriptor;
	controller: AbortController;
	cancelled: boolean;
	cancelledReason: OpticalCancelReason | null;
	closed: boolean;
	keepAlive: boolean;
	/** The work slot kind declared at submit; diagnostics only. */
	workKind: OpticalWorkKind;
	/** The one public token wrapper for this record; never recreated. */
	token: OpticalWorkToken;
};

const RANKS: Record<OpticalPurpose, number> = {
	input: 0,
	presentation: 0,
	preview: 1,
	install: 2,
	visibility: 3,
	coarse: 4,
	// Rank 5 split (WS5/C21): 5a refined / first-valid, 5b settled / refinement.
	refined: 5.0,
	'first-valid': 5.0,
	settled: 5.5,
	refinement: 5.5,
	anticipation: 6,
	temporal: 7,
	background: 8,
};

/** Of several purposes the one that is served first; `null` of none. */
export const mostUrgent = (purposes: readonly OpticalPurpose[]): OpticalPurpose | null =>
	purposes.reduce<OpticalPurpose | null>(
		(first, next) => (first === null || RANKS[next] < RANKS[first] ? next : first),
		null,
	);

/** Purposes that are speculative/background and wait behind interaction budget. */
const BACKGROUND: ReadonlySet<OpticalPurpose> = new Set([
	'refined',
	'first-valid',
	'settled',
	'refinement',
	'anticipation',
	'temporal',
	'background',
]);

/** The request's public, non-mutating snapshot for diagnostics and tests. */
export function tokenDescriptor(token: OpticalWorkToken): OpticalRequestDescriptor {
	return token.descriptor;
}

export function createOpticalCoordinator(options: OpticalCoordinatorOptions = {}) {
	const now = options.now ?? (() => performance.now());
	const interactionTargetMs = options.interactionTargetMs ?? 24;
	const idleResumeMs = options.idleResumeMs ?? Math.max(interactionTargetMs, 80);
	const navigationCooldownMs =
		options.navigationCooldownMs ?? OPTICAL_FLOOR_POLICY.navigationCooldownMs;
	const ageingIntervalMs = options.ageingIntervalMs ?? OPTICAL_FLOOR_POLICY.ageingIntervalMs;
	const wrrG3Weight = Math.max(1, options.wrrG3Weight ?? OPTICAL_FLOOR_POLICY.wrrG3Weight);
	const wrrG4Weight = Math.max(1, options.wrrG4Weight ?? OPTICAL_FLOOR_POLICY.wrrG4Weight);
	const sustainedLatencyWindowMs =
		options.sustainedLatencyWindowMs ?? OPTICAL_FLOOR_POLICY.sustainedLatencyWindowMs;
	const sustainedLatencyMinSamples =
		options.sustainedLatencyMinSamples ?? OPTICAL_FLOOR_POLICY.sustainedLatencyMinSamples;
	const setTimer =
		options.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
	const clearTimer =
		options.clearTimer ??
		((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
	const configuredWorkers = options.workerPoolLimit ?? 1;
	let serial = 0;
	let order = 0;
	let disposed = false;
	let hidden = false;
	let suspended = false;
	let throttled = false;
	let deviceGeneration = 0;
	let currentEpoch: Epoch | null = null;
	let currentRevision: string | null = null;
	let currentProject: string | null = null;
	const dependencies = new Map<string, string>();
	let lastInputAt: number | null = null;
	let lastInputToPresentationMs: number | null = null;
	let idleTimer: unknown = null;
	let idleTimerArmed = false;
	let navTimer: unknown = null;
	let navTimerArmed = false;
	let navigationCooldownUntil = -Infinity;
	let wrrStreak = 0;
	let wrrPreferred: 'g3' | 'g4' = 'g3';
	const latencySamples: { readonly at: number; readonly delay: number }[] = [];
	const activeWorkerEntries = new Set<Queued<unknown>>();
	let suspendedHeavy: {
		readonly entry: Queued<unknown>;
		readonly resume: () => void;
	} | null = null;

	let activeWorkers = 0;
	let activeGpu = 0;
	let activeGpuOwner: Queued<unknown> | null = null;
	let generationSerial = 0;
	let gpuAdmissionBlocked = false;
	let gpuAdmissionBlockReason: string | null = null;
	const workerQueue: Queued<unknown>[] = [];
	const gpuQueue: Queued<unknown>[] = [];
	/** Only live records are held strongly; terminal reasons live in a WeakMap. */
	const active = new Map<number, TokenState>();
	const terminal = new WeakMap<OpticalWorkToken, OpticalCancelReason | 'closed'>();
	const observers = new Set<(event: OpticalCoordinatorEvent) => void>();

	function emit(state: TokenState, event: OpticalCoordinatorEventKind, reason?: string): void {
		if (observers.size === 0) return;
		const d = state.descriptor;
		const full: OpticalCoordinatorEvent = {
			at: now(),
			event,
			token: state.id,
			producer: d.producer,
			purpose: d.purpose,
			workKind: state.workKind,
			epoch: epochKey(d.epoch),
			project: d.project,
			acceptedRevision: d.acceptedRevision,
			...(reason === undefined ? {} : { reason }),
			activeWorkers,
			activeGpu,
			queuedWorker: workerQueue.length,
			queuedGpu: gpuQueue.length,
			workerLimit: workerLimit(),
			throttled,
		};
		for (const observer of observers) observer(full);
	}

	const counts = {
		requested: 0,
		started: 0,
		completed: 0,
		cancelled: 0,
		superseded: 0,
		coalesced: 0,
		deferred: 0,
		peakQueued: 0,
		peakActiveWorkers: 0,
		peakActiveGpuGroups: 0,
		gpuGroups: 0,
		gpuCompletions: 0,
		gpuCompletionWaitMs: 0,
		gpuConfirmedRetirements: 0,
		gpuUnconfirmedRetirements: 0,
		gpuDeviceLosses: 0,
		staleInstalls: 0,
		retiredTokens: 0,
		idleRecoveries: 0,
		backgroundResumes: 0,
		suspendedHeavyCount: 0,
		navigationDeferrals: 0,
		wrrG3Quanta: 0,
		wrrG4Quanta: 0,
	};

	function workerLimit(): number {
		if (configuredWorkers < 2) return 1;
		return options.secondWorkerHeadroom?.() === true ? 2 : 1;
	}

	function retireToken(state: TokenState, reason: OpticalCancelReason | 'closed'): void {
		if (!active.has(state.id) || active.get(state.id) !== state) return;
		active.delete(state.id);
		terminal.set(state.token, reason);
		counts.retiredTokens += 1;
	}

	function abortToken(state: TokenState, reason: OpticalCancelReason): void {
		if (state.cancelled) return;
		state.cancelled = true;
		state.cancelledReason = reason;
		state.controller.abort(reason);
		counts.cancelled += 1;
		retireToken(state, reason);
		emit(state, 'cancelled', reason);
	}

	/**
	 * Admit a request. The token is authoritative even when two requests carry
	 * identical descriptors: the numeric id prevents an ABA callback from
	 * masquerading as a fresh one.
	 */
	function open(descriptor: OpticalRequestDescriptor): OpticalWorkToken {
		serial += 1;
		const controller = new AbortController();
		const state: TokenState = {
			id: serial,
			descriptor,
			controller,
			cancelled: false,
			cancelledReason: null,
			closed: false,
			keepAlive: false,
			workKind: 'worker',
			token: null as unknown as OpticalWorkToken,
		};
		let token: OpticalWorkToken;
		const mutableState = state;
		token = {
			id: serial,
			descriptor,
			signal: controller.signal,
			get cancelled() {
				return mutableState.cancelled;
			},
			get cancelledReason() {
				return mutableState.cancelledReason;
			},
		};
		mutableState.token = token;
		active.set(state.id, state);
		counts.requested += 1;
		if (disposed) abortToken(state, 'disposed');
		else if (hidden) abortToken(state, 'hidden');
		else if (suspended && BACKGROUND.has(descriptor.purpose)) abortToken(state, 'suspended');
		else {
			// Existing accepted state immediately invalidates a request opened for
			// an obsolete epoch/revision/dependency/device generation.
			if (currentProject !== null && descriptor.project !== currentProject)
				abortToken(state, 'obsolete-epoch');
			else if (currentEpoch !== null && !sameEpoch(descriptor.epoch, currentEpoch))
				abortToken(state, 'obsolete-epoch');
			else if (currentRevision !== null && descriptor.acceptedRevision !== currentRevision)
				abortToken(state, 'obsolete-revision');
			else {
				const expected = dependencies.get(descriptor.producer);
				if (expected !== undefined && descriptor.dependencySignature !== expected)
					abortToken(state, 'obsolete-dependency');
				else if (
					deviceGeneration !== 0 &&
					descriptor.deviceGeneration !== 0 &&
					descriptor.deviceGeneration !== deviceGeneration
				)
					abortToken(state, 'obsolete-device');
			}
		}
		if (state.cancelled) {
			// Keep the token observable but never enqueue it.
			state.closed = true;
		}
		return token;
	}

	function stateOf(token: OpticalWorkToken): TokenState | null {
		const state = active.get(token.id);
		if (state !== undefined && state.token === token && state.descriptor === token.descriptor)
			return state;
		return null;
	}

	function tokenCurrent(state: TokenState, extra?: () => boolean): boolean {
		if (disposed || state.cancelled || state.closed) return false;
		const d = state.descriptor;
		if (hidden) return false;
		if (suspended && BACKGROUND.has(d.purpose)) return false;
		if (currentProject !== null && d.project !== currentProject) return false;
		if (currentEpoch !== null && !sameEpoch(d.epoch, currentEpoch)) return false;
		if (currentRevision !== null && d.acceptedRevision !== currentRevision) return false;
		const expected = dependencies.get(d.producer);
		if (expected !== undefined && d.dependencySignature !== expected) return false;
		if (
			deviceGeneration !== 0 &&
			d.deviceGeneration !== 0 &&
			d.deviceGeneration !== deviceGeneration
		)
			return false;
		return extra === undefined || extra();
	}

	/** True only for the exact live token and its still-current inputs. */
	function isCurrent(token: OpticalWorkToken, extra?: () => boolean): boolean {
		const state = active.get(token.id);
		if (state === undefined) return false;
		// The exact live token wrapper and its admission descriptor must match;
		// a late callback from a retired request can never pass even by id.
		if (state.token !== token || state.descriptor !== token.descriptor) {
			counts.staleInstalls += 1;
			return false;
		}
		return tokenCurrent(state, extra);
	}

	function assertCurrent(token: OpticalWorkToken, extra?: () => boolean): void {
		if (!isCurrent(token, extra)) {
			const state = active.get(token.id);
			const recorded = state?.cancelledReason ?? terminal.get(token);
			throw new OpticalStaleError(
				recorded !== undefined && recorded !== 'closed'
					? recorded
					: hidden
						? 'hidden'
						: suspended
							? 'suspended'
							: disposed
								? 'disposed'
								: 'superseded',
			);
		}
	}

	function settleQueued(entry: Queued<unknown>, reason: OpticalCancelReason): void {
		entry.resolve({ status: 'cancelled', reason });
	}

	function inNavigationCooldown(at = now()): boolean {
		return at < navigationCooldownUntil;
	}

	function clearNavTimer(): void {
		if (!navTimerArmed) return;
		clearTimer(navTimer);
		navTimer = null;
		navTimerArmed = false;
	}

	function armNavTimer(remainingMs: number): void {
		clearNavTimer();
		if (disposed || hidden) return;
		navTimerArmed = true;
		navTimer = setTimer(
			() => {
				navTimer = null;
				navTimerArmed = false;
				if (disposed || hidden) return;
				drain();
			},
			Math.max(0, remainingMs),
		);
	}

	function noteNavigation(at = now()): void {
		if (disposed) return;
		navigationCooldownUntil = Math.max(navigationCooldownUntil, at + navigationCooldownMs);
		if (!hidden) armNavTimer(navigationCooldownUntil - at);
	}

	function recordLatencySample(at: number, delay: number): void {
		latencySamples.push({ at, delay });
		const cutoff = at - sustainedLatencyWindowMs;
		while (latencySamples.length > 0 && latencySamples[0]!.at < cutoff) {
			latencySamples.shift();
		}
	}

	function sustainedLatencyBreach(at = now()): boolean {
		const cutoff = at - sustainedLatencyWindowMs;
		let count = 0;
		for (let i = latencySamples.length - 1; i >= 0; i--) {
			const sample = latencySamples[i]!;
			if (sample.at < cutoff) break;
			if (sample.delay <= interactionTargetMs) return false;
			count += 1;
		}
		return count >= sustainedLatencyMinSamples;
	}

	function isCausticFirstValid(entry: Queued<unknown>): boolean {
		const d = entry.token.descriptor;
		return d.producer === 'caustic-g4' && d.purpose === 'first-valid';
	}

	function hasSameEpochFirstValid(epoch: Epoch): boolean {
		for (const activeEntry of activeWorkerEntries) {
			if (isCausticFirstValid(activeEntry) && sameEpoch(activeEntry.token.descriptor.epoch, epoch))
				return true;
		}
		if (
			suspendedHeavy !== null &&
			isCausticFirstValid(suspendedHeavy.entry) &&
			sameEpoch(suspendedHeavy.entry.token.descriptor.epoch, epoch)
		)
			return true;
		for (const queued of workerQueue) {
			if (isCausticFirstValid(queued) && sameEpoch(queued.token.descriptor.epoch, epoch))
				return true;
		}
		return false;
	}

	const purposeOf = (entry: Queued<unknown>): OpticalPurpose =>
		entry.options.purposeNow?.() ?? entry.token.descriptor.purpose;

	function effectiveRank(entry: Queued<unknown>, at: number): number {
		const base = RANKS[purposeOf(entry)];
		if (ageingIntervalMs <= 0 || base < 5) return base;
		const waited = Math.max(0, at - entry.submittedAt);
		const boost = Math.floor(waited / ageingIntervalMs) * 0.25;
		if (boost <= 0) return base;
		// Floored ageing (WS5/C23): rank 5 never preempts 0-4 (floor 4.5);
		// ranks 6-8 never preempt rank 5 (floor 5.75).
		const floor = base < 6 ? 4.5 : 5.75;
		return Math.max(floor, base - boost);
	}

	function wrrClassOf(entry: Queued<unknown>): 'g3' | 'g4' | null {
		if (entry.rank !== 5.5) return null;
		const d = entry.token.descriptor;
		if (d.producer === 'trace-g3' && d.purpose === 'settled') return 'g3';
		if (d.producer === 'caustic-g4' && d.purpose === 'refinement') return 'g4';
		return null;
	}

	function advanceWrr(cls: 'g3' | 'g4'): void {
		if (cls === 'g3') counts.wrrG3Quanta += 1;
		else counts.wrrG4Quanta += 1;
		if (cls !== wrrPreferred) {
			wrrPreferred = cls === 'g3' ? 'g4' : 'g3';
			wrrStreak = 0;
			return;
		}
		wrrStreak += 1;
		const limit = wrrPreferred === 'g3' ? wrrG3Weight : wrrG4Weight;
		if (wrrStreak >= limit) {
			wrrPreferred = wrrPreferred === 'g3' ? 'g4' : 'g3';
			wrrStreak = 0;
		}
	}

	function clearSuspendedHeavyIfMatches(predicate: (d: OpticalRequestDescriptor) => boolean): void {
		if (suspendedHeavy === null) return;
		if (!predicate(suspendedHeavy.entry.token.descriptor)) return;
		const prev = suspendedHeavy;
		suspendedHeavy = null;
		counts.suspendedHeavyCount = 0;
		prev.resume();
	}

	function cancelWhere(
		predicate: (descriptor: OpticalRequestDescriptor) => boolean,
		reason: OpticalCancelReason,
	): boolean {
		let changed = false;
		// Remove queued entries before aborting records so a drain triggered by
		// cancellation can never start a cancelled entry.
		for (const queue of [workerQueue, gpuQueue] as Queued<unknown>[][]) {
			for (const entry of [...queue]) {
				if (!predicate(entry.token.descriptor)) continue;
				const index = queue.indexOf(entry);
				if (index < 0) continue;
				queue.splice(index, 1);
				abortToken(entry.token, reason);
				settleQueued(entry, reason);
				changed = true;
			}
		}
		for (const state of [...active.values()]) {
			if (!predicate(state.descriptor)) continue;
			abortToken(state, reason);
			changed = true;
		}
		clearSuspendedHeavyIfMatches(predicate);
		if (changed) drain();
		return changed;
	}

	function submit<T>(
		token: OpticalWorkToken,
		options: OpticalSubmitOptions<T>,
	): Promise<OpticalOutcome<T>> {
		const state = stateOf(token);
		if (state === null) {
			counts.superseded += 1;
			const reason = terminal.get(token) ?? 'cancelled';
			return Promise.resolve({ status: 'cancelled', reason });
		}
		if (options.keepAlive === true) state.keepAlive = true;
		if (!tokenCurrent(state, options.current)) {
			counts.superseded += 1;
			const reason =
				state.cancelledReason ?? (disposed ? 'disposed' : hidden ? 'hidden' : 'superseded');
			if (!state.cancelled) emit(state, 'superseded', reason);
			return Promise.resolve({
				status: state.cancelled ? 'cancelled' : 'superseded',
				reason,
			});
		}
		const kind = options.kind ?? 'worker';
		state.workKind = kind;
		if (kind === 'gpu' && gpuAdmissionBlocked) {
			const reason = gpuAdmissionBlockReason ?? 'gpu-retirement-unconfirmed:blocked';
			const cancelReason: OpticalCancelReason = reason.startsWith('gpu-device-lost')
				? 'gpu-device-lost'
				: 'gpu-retirement-unconfirmed';
			abortToken(state, cancelReason);
			state.closed = true;
			retireToken(state, cancelReason);
			return Promise.resolve({ status: 'cancelled', reason });
		}
		const rank = RANKS[state.descriptor.purpose];
		if (BACKGROUND.has(state.descriptor.purpose) && throttled) {
			counts.deferred += 1;
			emit(state, 'deferred', 'interaction-budget');
			// Stay queued: a later on-time presentation or the one-shot idle
			// recovery timer drains it from its checkpoint. Never a vsync loop.
			if (!hidden) armIdleTimer();
		}
		return new Promise<OpticalOutcome<T>>((resolve) => {
			const entry: Queued<T> = {
				token: state,
				kind,
				options,
				resolve,
				order: (order += 1),
				rank,
				submittedAt: now(),
				started: false,
				originGeneration: null,
			} as Queued<T>;
			const queue = kind === 'gpu' ? gpuQueue : workerQueue;
			if (options.coalesceKey !== undefined) {
				const previousIndex = queue.findIndex(
					(candidate) =>
						candidate.token.descriptor.purpose === state.descriptor.purpose &&
						candidate.options.coalesceKey === options.coalesceKey &&
						!candidate.started,
				);
				if (previousIndex >= 0) {
					const previous = queue[previousIndex]!;
					queue.splice(previousIndex, 1);
					counts.coalesced += 1;
					// The newer request supersedes the queued one immediately.
					abortToken(previous.token, 'coalesced');
					emit(previous.token, 'coalesced', 'coalesced');
					(previous.resolve as (outcome: OpticalOutcome<T>) => void)({
						status: 'cancelled',
						reason: 'coalesced',
					});
				}
			}
			queue.push(entry as Queued<unknown>);
			counts.peakQueued = Math.max(counts.peakQueued, workerQueue.length + gpuQueue.length);
			emit(state, 'submitted');
			drain();
		});
	}

	function isEligibleWorkerEntry(entry: Queued<unknown>, at: number): boolean {
		const d = entry.token.descriptor;
		if (BACKGROUND.has(d.purpose) && throttled) return false;
		if (entry.rank >= 5 && inNavigationCooldown(at)) return false;
		// Same-epoch deferral (WS5/C21): trace-g3 settled yields while caustic-g4
		// first-valid for the same epoch is queued, active, or suspended.
		if (d.producer === 'trace-g3' && d.purpose === 'settled' && hasSameEpochFirstValid(d.epoch)) {
			return false;
		}
		return true;
	}

	/** WS5/C24 holds for what samples the World on the GPU as it does for what does on a thread. */
	function isEligibleGpuEntry(entry: Queued<unknown>, at: number): boolean {
		const purpose = purposeOf(entry);
		if (BACKGROUND.has(purpose) && throttled) return false;
		return RANKS[purpose] < 5 || !inNavigationCooldown(at);
	}

	function nextEntry(
		queue: Queued<unknown>[],
		eligible: (entry: Queued<unknown>, at: number) => boolean,
	): Queued<unknown> | null {
		if (queue.length === 0) return null;
		const at = now();
		let bestIdx = -1;
		let bestEff = Number.POSITIVE_INFINITY;
		let bestWrr: 'g3' | 'g4' | null = null;
		for (let index = 0; index < queue.length; index += 1) {
			const candidate = queue[index]!;
			if (!eligible(candidate, at)) continue;
			const candEff = effectiveRank(candidate, at);
			const candWrr = wrrClassOf(candidate);
			if (bestIdx < 0) {
				bestIdx = index;
				bestEff = candEff;
				bestWrr = candWrr;
				continue;
			}
			const current = queue[bestIdx]!;
			if (candEff < bestEff) {
				bestIdx = index;
				bestEff = candEff;
				bestWrr = candWrr;
			} else if (candEff === bestEff) {
				if (candWrr !== null && bestWrr !== null && candWrr !== bestWrr) {
					if (candWrr === wrrPreferred) {
						bestIdx = index;
						bestEff = candEff;
						bestWrr = candWrr;
					}
				} else if (candidate.order < current.order) {
					bestIdx = index;
					bestEff = candEff;
					bestWrr = candWrr;
				}
			}
		}
		return bestIdx >= 0 ? queue[bestIdx]! : null;
	}

	function normalizeGpuCompletion(value: unknown): GpuRetirement {
		if (value === undefined || value === null) return { status: 'retired' };
		if (typeof value === 'object' && 'status' in value) {
			const record = value as { status?: unknown; reason?: unknown };
			if (record.status === 'retired') return { status: 'retired' };
			if (record.status === 'device-lost') {
				return {
					status: 'device-lost',
					reason:
						typeof record.reason === 'string' && record.reason.length > 0
							? record.reason
							: 'device-lost',
				};
			}
			if (record.status === 'unconfirmed') {
				return {
					status: 'unconfirmed',
					reason:
						typeof record.reason === 'string' && record.reason.length > 0
							? record.reason
							: 'unconfirmed',
				};
			}
		}
		return { status: 'unconfirmed', reason: 'invalid-gpu-completion-result' };
	}

	async function waitForGpuCompletion(entry: Queued<unknown>): Promise<GpuRetirement> {
		if (entry.kind !== 'gpu') return { status: 'retired' };
		const wait = options.gpuCompletion;
		if (wait === undefined) {
			counts.gpuCompletions += 1;
			return { status: 'retired' };
		}
		const started = now();
		try {
			return normalizeGpuCompletion(await wait());
		} catch (error) {
			return {
				status: 'unconfirmed',
				reason: `gpu-completion-callback-failed:${error instanceof Error ? error.message : String(error)}`,
			};
		} finally {
			counts.gpuCompletions += 1;
			counts.gpuCompletionWaitMs += Math.max(0, now() - started);
		}
	}

	function blockGpuAdmission(
		entry: Queued<unknown>,
		state: TokenState,
		retirement: Exclude<GpuRetirement, { status: 'retired' }>,
	): void {
		const cancelReason: OpticalCancelReason =
			retirement.status === 'device-lost' ? 'gpu-device-lost' : 'gpu-retirement-unconfirmed';
		const reason = `${cancelReason}:${retirement.reason}`;
		if (retirement.status === 'device-lost') counts.gpuDeviceLosses += 1;
		else counts.gpuUnconfirmedRetirements += 1;
		gpuAdmissionBlocked = true;
		gpuAdmissionBlockReason = reason;
		// Queued GPU work must not wait forever behind a closed gate. Fail it
		// explicitly so producers use their existing fallback/abort paths.
		for (const queued of gpuQueue.splice(0)) {
			abortToken(queued.token, cancelReason);
			queued.resolve({ status: 'cancelled', reason });
		}
		abortToken(state, cancelReason);
		state.closed = true;
		entry.resolve({ status: 'cancelled', reason });
		// The global GPU slot stays held for this device generation. Only a new
		// renderer/context generation (setDeviceGeneration) reopens admission.
	}

	async function settleEntry(
		entry: Queued<unknown>,
		state: TokenState,
		extra: (() => boolean) | undefined,
		result:
			| { readonly ok: true; readonly value: unknown }
			| { readonly ok: false; readonly error: unknown },
	): Promise<void> {
		if (entry.kind === 'gpu' && entry.originGeneration !== generationSerial) {
			// Its renderer generation was replaced before settlement. The slot was
			// detached then, so neither a probe of the replacement renderer nor a
			// delayed outcome may affect newer generation work.
			state.closed = true;
			retireToken(state, state.cancelledReason ?? 'closed');
			if (result.ok) {
				counts.superseded += 1;
				counts.staleInstalls += 1;
			}
			emit(state, 'superseded', 'obsolete-device');
			entry.resolve({
				status: state.cancelled ? 'cancelled' : 'superseded',
				reason: state.cancelledReason ?? 'superseded',
			});
			return;
		}
		// Completion-aware admission: a cancelled or invalidated token still owns
		// the GPU slot until its submitted commands have actually retired.
		const retirement = await waitForGpuCompletion(entry);
		if (retirement.status !== 'retired') {
			if (entry.kind === 'gpu' && entry.originGeneration !== generationSerial) {
				// Record the outcome for its originating generation, but never close
				// admission or abort queues that now belong to a newer generation.
				if (retirement.status === 'device-lost') counts.gpuDeviceLosses += 1;
				else counts.gpuUnconfirmedRetirements += 1;
				state.closed = true;
				retireToken(state, state.cancelledReason ?? 'closed');
				const reason = `${retirement.status === 'device-lost' ? 'gpu-device-lost' : 'gpu-retirement-unconfirmed'}:${retirement.reason}`;
				entry.resolve({
					status: state.cancelled ? 'cancelled' : 'superseded',
					reason: state.cancelledReason ?? reason,
				});
				return;
			}
			// Never grant subsequent submission authority for this generation
			// because retirement verification failed or the device was lost.
			blockGpuAdmission(entry, state, retirement);
			return;
		}
		if (entry.kind === 'gpu') counts.gpuConfirmedRetirements += 1;
		if (disposed) {
			if (!state.keepAlive || !tokenCurrent(state, extra)) {
				state.closed = true;
				retireToken(state, state.cancelledReason ?? 'closed');
			}
			if (state.cancelled) {
				entry.resolve({ status: 'cancelled', reason: state.cancelledReason ?? 'cancelled' });
			} else if (result.ok) {
				counts.completed += 1;
				emit(state, 'completed');
				entry.resolve({ status: 'completed', value: result.value });
			} else {
				entry.resolve({
					status: 'cancelled',
					reason: result.error instanceof Error ? result.error.message : String(result.error),
				});
			}
			releaseSlot(entry);
			return;
		}
		if (result.ok) {
			if (!tokenCurrent(state, extra)) {
				state.closed = true;
				retireToken(state, state.cancelledReason ?? 'closed');
				counts.superseded += 1;
				counts.staleInstalls += 1;
				emit(state, 'superseded', 'superseded');
				entry.resolve({
					status: state.cancelled ? 'cancelled' : 'superseded',
					reason: state.cancelledReason ?? 'superseded',
				});
			} else {
				counts.completed += 1;
				emit(state, 'completed');
				if (!state.keepAlive) {
					state.closed = true;
					retireToken(state, 'closed');
				}
				entry.resolve({ status: 'completed', value: result.value });
			}
		} else {
			if (!state.keepAlive || !tokenCurrent(state, extra)) {
				state.closed = true;
				retireToken(state, state.cancelledReason ?? 'closed');
			}
			if (state.cancelled) {
				entry.resolve({ status: 'cancelled', reason: state.cancelledReason ?? 'cancelled' });
			} else {
				// Surface producer errors to the submitter; cancellation is already
				// an ordinary outcome and never an unhandled rejection.
				emit(
					state,
					'cancelled',
					result.error instanceof Error ? result.error.message : String(result.error),
				);
				entry.resolve({
					status: 'cancelled',
					reason: result.error instanceof Error ? result.error.message : String(result.error),
				});
			}
		}
		releaseSlot(entry);
	}

	function shouldYieldHeavy(entry: Queued<unknown>): boolean {
		if (
			disposed ||
			hidden ||
			entry.token.cancelled ||
			!tokenCurrent(entry.token, entry.options.current)
		)
			return false;
		if (entry.rank < 5 || suspendedHeavy !== null) return false;
		const at = now();
		if (inNavigationCooldown(at)) return true;
		if (throttled && BACKGROUND.has(entry.token.descriptor.purpose)) return true;
		const d = entry.token.descriptor;
		if (d.producer === 'trace-g3' && d.purpose === 'settled' && hasSameEpochFirstValid(d.epoch))
			return true;
		const myEff = effectiveRank(entry, at);
		for (const candidate of workerQueue) {
			if (!isEligibleWorkerEntry(candidate, at)) continue;
			if (effectiveRank(candidate, at) < myEff) return true;
			const myWrr = wrrClassOf(entry);
			const candWrr = wrrClassOf(candidate);
			if (myWrr !== null && candWrr !== null && myWrr !== candWrr && candWrr === wrrPreferred) {
				return true;
			}
		}
		return false;
	}

	/** Slots in use: units on one thread take turns there and need one between them. */
	function countWorkers(): void {
		const threads = new Set<unknown>();
		for (const entry of activeWorkerEntries) threads.add(entry.options.thread ?? entry);
		activeWorkers = threads.size;
	}

	/** A queued unit that may join the thread of the only active one there, if that is no more urgent. */
	function nextBeside(at: number): Queued<unknown> | null {
		for (const { options, rank } of activeWorkerEntries) {
			if (options.thread === undefined) continue;
			const there = [...activeWorkerEntries].filter((o) => o.options.thread === options.thread);
			if (there.length > 1) continue;
			const joining = workerQueue.find(
				(entry) =>
					entry.options.beside === true &&
					entry.options.thread === options.thread &&
					// Newer work of the same kind waits, so that the newest can still replace it.
					(entry.options.coalesceKey === undefined ||
						entry.options.coalesceKey !== options.coalesceKey) &&
					entry.rank <= rank &&
					isEligibleWorkerEntry(entry, at),
			);
			if (joining) return joining;
		}
		return null;
	}

	function runEntry(entry: Queued<unknown>): void {
		const state = entry.token;
		entry.started = true;
		counts.started += 1;
		emit(state, 'started');
		const extra = entry.options.current;
		if (!tokenCurrent(state, extra)) {
			state.closed = true;
			retireToken(state, state.cancelledReason ?? 'closed');
			counts.superseded += 1;
			emit(state, 'superseded', state.cancelledReason ?? 'superseded');
			entry.resolve({ status: 'superseded', reason: state.cancelledReason ?? 'superseded' });
			releaseSlot(entry);
			return;
		}
		const yieldQuantum = async (): Promise<void> => {
			if (entry.kind !== 'worker') return;
			const cls = wrrClassOf(entry);
			if (cls !== null) advanceWrr(cls);
			if (!shouldYieldHeavy(entry)) return;
			await new Promise<void>((resolve) => {
				suspendedHeavy = { entry, resume: resolve };
				counts.suspendedHeavyCount = 1;
				activeWorkerEntries.delete(entry);
				countWorkers();
				drain();
			});
			// Slot re-acquired by drain() when resuming.
		};
		let result: unknown;
		try {
			result = entry.options.run({
				signal: state.controller.signal,
				assertCurrent: () => assertCurrent(state.token, extra),
				yieldQuantum,
			});
		} catch (error) {
			void settleEntry(entry, state, extra, { ok: false, error });
			return;
		}
		void Promise.resolve(result).then(
			(value) => void settleEntry(entry, state, extra, { ok: true, value }),
			(error) => void settleEntry(entry, state, extra, { ok: false, error }),
		);
	}

	function releaseSlot(entry: Queued<unknown>): void {
		if (entry.kind === 'gpu') {
			if (activeGpuOwner !== entry) return;
			activeGpuOwner = null;
			activeGpu = Math.max(0, activeGpu - 1);
		} else {
			if (suspendedHeavy !== null && suspendedHeavy.entry === entry) {
				const target = suspendedHeavy;
				suspendedHeavy = null;
				counts.suspendedHeavyCount = 0;
				target.resume();
			}
			// Guard against double-decrement when a suspendedHeavy entry is cancelled
			// while suspended (its slot was already yielded before suspension).
			if (!activeWorkerEntries.delete(entry)) {
				drain();
				return;
			}
			countWorkers();
		}
		drain();
	}

	function startWorker(entry: Queued<unknown>): void {
		workerQueue.splice(workerQueue.indexOf(entry), 1);
		activeWorkerEntries.add(entry);
		countWorkers();
		counts.peakActiveWorkers = Math.max(counts.peakActiveWorkers, activeWorkers);
		active.set(entry.token.id, entry.token);
		runEntry(entry);
	}

	function drain(): void {
		if (disposed) return;
		if (!hidden && activeGpu === 0 && !gpuAdmissionBlocked) {
			const entry = nextEntry(gpuQueue, isEligibleGpuEntry);
			if (entry !== null) {
				gpuQueue.splice(gpuQueue.indexOf(entry), 1);
				entry.originGeneration = generationSerial;
				activeGpuOwner = entry;
				activeGpu += 1;
				counts.gpuGroups += 1;
				counts.peakActiveGpuGroups = Math.max(counts.peakActiveGpuGroups, activeGpu);
				active.set(entry.token.id, entry.token);
				runEntry(entry);
			} else if (gpuQueue.length > 0) {
				// The timer of the cooldown, or that of the budget, comes back for it.
				if (inNavigationCooldown()) counts.navigationDeferrals += 1;
				else if (throttled) armIdleTimer();
			}
		}
		const limit = workerLimit();
		const at = now();
		while (!hidden && activeWorkers < limit) {
			const entry = nextEntry(workerQueue, isEligibleWorkerEntry);
			if (suspendedHeavy !== null && isEligibleWorkerEntry(suspendedHeavy.entry, at)) {
				const suspendedRank = effectiveRank(suspendedHeavy.entry, at);
				const queuedRank = entry === null ? Number.POSITIVE_INFINITY : effectiveRank(entry, at);
				const suspendedWrr = wrrClassOf(suspendedHeavy.entry);
				const queuedWrr = entry === null ? null : wrrClassOf(entry);
				const wrrPrefersQueued =
					entry !== null &&
					suspendedRank === queuedRank &&
					suspendedWrr !== null &&
					queuedWrr !== null &&
					suspendedWrr !== queuedWrr &&
					queuedWrr === wrrPreferred;
				if (suspendedRank <= queuedRank && !wrrPrefersQueued) {
					const resumeTarget = suspendedHeavy;
					suspendedHeavy = null;
					counts.suspendedHeavyCount = 0;
					activeWorkerEntries.add(resumeTarget.entry);
					countWorkers();
					counts.peakActiveWorkers = Math.max(counts.peakActiveWorkers, activeWorkers);
					resumeTarget.resume();
					continue;
				}
			}
			if (entry === null) {
				const hasDeferredNav =
					inNavigationCooldown(at) &&
					(workerQueue.some((candidate) => candidate.rank >= 5) ||
						(suspendedHeavy !== null && suspendedHeavy.entry.rank >= 5));
				if (hasDeferredNav) {
					counts.navigationDeferrals += 1;
					if (!navTimerArmed) armNavTimer(navigationCooldownUntil - at);
				}
				const hasDeferredBg =
					throttled &&
					(workerQueue.some((candidate) => BACKGROUND.has(candidate.token.descriptor.purpose)) ||
						(suspendedHeavy !== null &&
							BACKGROUND.has(suspendedHeavy.entry.token.descriptor.purpose)));
				if (hasDeferredBg && !idleTimerArmed) {
					armIdleTimer();
				}
				break;
			}
			const cls = wrrClassOf(entry);
			if (cls !== null) advanceWrr(cls);
			startWorker(entry);
		}
		for (let joining = nextBeside(at); !hidden && joining; joining = nextBeside(at))
			startWorker(joining);
	}

	function clearIdleTimer(): void {
		if (!idleTimerArmed) return;
		clearTimer(idleTimer);
		idleTimer = null;
		idleTimerArmed = false;
	}

	/** Exactly one event-driven timer while throttled; no vsync or poll loop. */
	function armIdleTimer(): void {
		if (disposed || hidden || idleTimerArmed) return;
		idleTimerArmed = true;
		idleTimer = setTimer(
			() => {
				idleTimer = null;
				idleTimerArmed = false;
				if (disposed || hidden || !throttled) return;
				counts.idleRecoveries += 1;
				resumeBackground('idle');
			},
			Math.max(0, idleResumeMs),
		);
	}

	function noteInput(at = now()): void {
		if (disposed) return;
		lastInputAt = at;
		if (throttled && !hidden) {
			// New pointer activity pushes the one-shot recovery deadline out;
			// a continuing gesture cannot be resumed from under itself.
			clearIdleTimer();
			armIdleTimer();
		}
	}

	function notePresentation(at = now()): void {
		if (disposed || lastInputAt === null) return;
		const delay = Math.max(0, at - lastInputAt);
		// One input event is measured once; later presentations cannot keep
		// measuring an increasingly stale input timestamp.
		lastInputAt = null;
		lastInputToPresentationMs = delay;
		recordLatencySample(at, delay);
		const wasThrottled = throttled;
		throttled = delay > interactionTargetMs;
		if (throttled) {
			if (!wasThrottled || !idleTimerArmed) armIdleTimer();
		} else {
			clearIdleTimer();
			if (wasThrottled) drain();
		}
	}

	/** Called by a settled consumer, timer, or explicit idle probe. */
	function resumeBackground(trigger: 'idle' | 'explicit' = 'explicit'): void {
		clearIdleTimer();
		if (disposed || !throttled) return;
		throttled = false;
		if (trigger === 'explicit') counts.backgroundResumes += 1;
		drain();
	}

	function setHidden(next: boolean): void {
		if (disposed || hidden === next) return;
		hidden = next;
		if (hidden) {
			clearIdleTimer();
			lastInputAt = null;
			cancelWhere(() => true, 'hidden');
		} else {
			// Visibility return is an explicit production resume event.
			resumeBackground('explicit');
			drain();
		}
	}

	function setSuspended(next: boolean): void {
		if (disposed || suspended === next) return;
		suspended = next;
		if (suspended) cancelWhere((d) => BACKGROUND.has(d.purpose), 'suspended');
		else {
			if (throttled) armIdleTimer();
			drain();
		}
	}

	/** Escape: drop speculative work; accepted installed leases stay untouched. */
	function cancelSpeculative(): void {
		cancelWhere(
			(d) =>
				d.purpose === 'preview' ||
				d.purpose === 'anticipation' ||
				d.purpose === 'temporal' ||
				d.purpose === 'background',
			'escape',
		);
	}

	function bindAccepted(input: {
		project?: string;
		epoch?: Epoch;
		acceptedRevision?: string;
	}): void {
		if (disposed) return;
		if (input.project !== undefined && input.project !== currentProject) {
			currentProject = input.project;
			cancelWhere((d) => d.project !== currentProject, 'obsolete-epoch');
		}
		if (input.epoch !== undefined) {
			const changed = currentEpoch === null || !sameEpoch(currentEpoch, input.epoch);
			currentEpoch = input.epoch;
			if (changed) cancelWhere((d) => !sameEpoch(d.epoch, currentEpoch!), 'obsolete-epoch');
		}
		if (input.acceptedRevision !== undefined) {
			const changed = currentRevision !== null && currentRevision !== input.acceptedRevision;
			currentRevision = input.acceptedRevision;
			if (changed) {
				cancelWhere((d) => d.acceptedRevision !== currentRevision, 'obsolete-revision');
			}
		}
	}

	function setDependency(producer: string, signature: string): void {
		if (disposed) return;
		const previous = dependencies.get(producer);
		dependencies.set(producer, signature);
		if (previous !== undefined && previous !== signature) {
			cancelWhere(
				(d) => d.producer === producer && d.dependencySignature !== signature,
				'obsolete-dependency',
			);
		}
	}

	function setDeviceGeneration(generation: number): void {
		if (disposed || generation === deviceGeneration) return;
		generationSerial += 1;
		gpuAdmissionBlocked = false;
		gpuAdmissionBlockReason = null;
		// Old-generation slot ownership and any block it caused end with the
		// generation; delayed outcomes compare against the old serial and ignore
		// the replacement generation.
		activeGpu = 0;
		activeGpuOwner = null;
		deviceGeneration = generation;
		// Requests from an older generation can never publish into the new renderer.
		cancelWhere((d) => d.deviceGeneration !== generation, 'obsolete-device');
		options.onDeviceRetire?.(generation);
		drain();
	}

	function dispose(): void {
		if (disposed) return;
		disposed = true;
		clearIdleTimer();
		clearNavTimer();
		cancelWhere(() => true, 'disposed');
		for (const queue of [workerQueue, gpuQueue] as Queued<unknown>[][]) {
			for (const entry of queue.splice(0)) settleQueued(entry, 'disposed');
		}
		active.clear();
		throttled = false;
		lastInputAt = null;
	}

	return {
		open,
		submit,
		cancel(
			token: OpticalWorkToken | number | string,
			reason: OpticalCancelReason = 'cancelled',
		): boolean {
			if (typeof token !== 'string' && typeof token !== 'number') {
				const state = active.get(token.id);
				if (state === undefined || state.token !== token) {
					counts.staleInstalls += 1;
					return false;
				}
				let queued = false;
				for (const queue of [workerQueue, gpuQueue] as Queued<unknown>[][]) {
					const index = queue.findIndex((entry) => entry.token === state);
					if (index < 0) continue;
					const [entry] = queue.splice(index, 1);
					abortToken(state, reason);
					entry!.resolve({ status: 'cancelled', reason });
					queued = true;
				}
				if (!queued) abortToken(state, reason);
				if (suspendedHeavy !== null && suspendedHeavy.entry.token === state) {
					const prev = suspendedHeavy;
					suspendedHeavy = null;
					counts.suspendedHeavyCount = 0;
					prev.resume();
				}
				drain();
				return true;
			}
			return cancelWhere(
				(d) =>
					d.cancellationToken === token ||
					`${d.project}:${d.acceptedRevision}:${d.producer}` === token,
				reason,
			);
		},
		cancelSpeculative,
		cancelWhere,
		/** Finish a keep-alive token after its last bounded unit completed. */
		close(token: OpticalWorkToken): void {
			const state = active.get(token.id);
			if (state === undefined || state.token !== token) {
				counts.staleInstalls += 1;
				return;
			}
			state.closed = true;
			retireToken(state, 'closed');
			drain();
		},
		bindAccepted,
		setDependency,
		setDeviceGeneration,
		setHidden,
		setSuspended,
		noteInput,
		noteNavigation,
		/** What waits for the GPU may have become more urgent. */
		wake: drain,
		notePresentation,
		sustainedLatencyBreach,
		resumeBackground,
		/** Bound accepted identity for producers that open their own tokens. */
		acceptedIdentity(): {
			readonly project: string;
			readonly epoch: Epoch;
			readonly acceptedRevision: string;
		} | null {
			if (currentProject === null || currentEpoch === null || currentRevision === null) return null;
			return { project: currentProject, epoch: currentEpoch, acceptedRevision: currentRevision };
		},
		isCurrent,
		assertCurrent,
		workerLimit,
		stats(): OpticalCoordinatorStats {
			return {
				...counts,
				queuedWorker: workerQueue.length,
				queuedGpu: gpuQueue.length,
				activeWorkers,
				activeGpuGroups: activeGpu,
				workerPoolLimit: workerLimit(),
				throttled,
				hidden,
				suspended,
				disposed,
				deviceGeneration,
				gpuAdmissionBlocked,
				gpuAdmissionBlockReason,
				lastInputToPresentationMs,
				activeTokens: active.size,
				inNavigationCooldown: inNavigationCooldown(),
				sustainedLatencyBreach: sustainedLatencyBreach(),
			};
		},
		/** Opt-in event observer: no allocation or callback when unused. */
		observe(observer: (event: OpticalCoordinatorEvent) => void): () => void {
			observers.add(observer);
			return () => observers.delete(observer);
		},
		/** Test/qualification introspection: requests still queued or active. */
		activeDescriptors(): OpticalRequestDescriptor[] {
			return [...active.values()].map((state) => state.descriptor);
		},
		dispose,
	} as const;
}

export type OpticalCoordinator = ReturnType<typeof createOpticalCoordinator>;

export class OpticalStaleError extends Error {
	readonly reason: string;
	constructor(reason: string) {
		super(`optical work is no longer current: ${reason}`);
		this.name = 'OpticalStaleError';
		this.reason = reason;
	}
}

/** Descriptor helper so consumers cannot omit the mandatory identity fields. */
export function opticalRequest(descriptor: OpticalRequestDescriptor): OpticalRequestDescriptor {
	return Object.freeze({
		...descriptor,
		...(descriptor.view === undefined
			? {}
			: {
					view: Object.freeze({
						...descriptor.view,
						viewport: [...descriptor.view.viewport] as [number, number],
					}),
				}),
	});
}

export type { OpticalWorkToken as OpticalToken };
