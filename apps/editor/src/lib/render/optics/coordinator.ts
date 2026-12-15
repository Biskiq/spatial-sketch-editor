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
import { sameEpoch, type Epoch } from './types';

export type OpticalPurpose =
	| 'input'
	| 'presentation'
	| 'preview'
	| 'install'
	| 'visibility'
	| 'coarse'
	| 'refined'
	| 'settled'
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
	readonly run: (context: { signal: AbortSignal; assertCurrent: () => void }) => T | Promise<T>;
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
};

export type OpticalCoordinatorOptions = {
	/** Idle budget for one input-to-presentation interval (ms). */
	readonly interactionTargetMs?: number;
	/** Default 1. A second slot requires `secondWorkerHeadroom` to be true. */
	readonly workerPoolLimit?: 1 | 2;
	/** Measured interactive headroom for a second tracing worker. */
	readonly secondWorkerHeadroom?: () => boolean;
	readonly now?: () => number;
	/** Retire device-generation GPU residency after the last submitted draw. */
	readonly onDeviceRetire?: (generation: number) => void;
};

type Queued<T> = {
	readonly token: TokenState;
	readonly kind: OpticalWorkKind;
	readonly options: OpticalSubmitOptions<T>;
	readonly resolve: (outcome: OpticalOutcome<T>) => void;
	readonly order: number;
	readonly rank: number;
	started: boolean;
};

type TokenState = {
	id: number;
	descriptor: OpticalRequestDescriptor;
	controller: AbortController;
	cancelled: boolean;
	cancelledReason: OpticalCancelReason | null;
	closed: boolean;
	keepAlive: boolean;
};

const RANKS: Record<OpticalPurpose, number> = {
	input: 0,
	presentation: 0,
	preview: 1,
	install: 2,
	visibility: 3,
	coarse: 4,
	refined: 5,
	settled: 5,
	anticipation: 6,
	temporal: 7,
	background: 8,
};

/** Purposes that are speculative/background and wait behind interaction budget. */
const BACKGROUND: ReadonlySet<OpticalPurpose> = new Set([
	'refined',
	'settled',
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

	let activeWorkers = 0;
	let activeGpu = 0;
	const workerQueue: Queued<unknown>[] = [];
	const gpuQueue: Queued<unknown>[] = [];
	const active = new Map<number, TokenState>();
	const allTokens = new Map<number, OpticalWorkToken>();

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
		staleInstalls: 0,
	};

	function workerLimit(): number {
		if (configuredWorkers < 2) return 1;
		return options.secondWorkerHeadroom?.() === true ? 2 : 1;
	}

	function abortToken(state: TokenState, reason: OpticalCancelReason): void {
		if (state.cancelled) return;
		state.cancelled = true;
		state.cancelledReason = reason;
		state.controller.abort(reason);
		counts.cancelled += 1;
		active.delete(state.id);
		drain();
	}

	function readToken(state: TokenState): OpticalWorkToken {
		return {
			id: state.id,
			descriptor: state.descriptor,
			signal: state.controller.signal,
			get cancelled() {
				return state.cancelled;
			},
			get cancelledReason() {
				return state.cancelledReason;
			},
		};
	}

	/**
	 * Admit a request. The token is authoritative even when two requests carry
	 * identical descriptors: the numeric id prevents an ABA callback from
	 * masquerading as a fresh one.
	 */
	function open(descriptor: OpticalRequestDescriptor): OpticalWorkToken {
		serial += 1;
		const state: TokenState = {
			id: serial,
			descriptor,
			controller: new AbortController(),
			cancelled: false,
			cancelledReason: null,
			closed: false,
			keepAlive: false,
		};
		allTokens.set(state.id, readToken(state));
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
		return readToken(state);
	}

	function stateOf(token: OpticalWorkToken): TokenState | null {
		const state = active.get(token.id);
		if (state !== undefined) return state;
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
		// The descriptor stored at admission is compared to the token object the
		// caller holds by id; a late callback from an old request cannot pass.
		if (allTokens.get(token.id)?.descriptor !== token.descriptor) {
			counts.staleInstalls += 1;
			return false;
		}
		return tokenCurrent(state, extra);
	}

	function assertCurrent(token: OpticalWorkToken, extra?: () => boolean): void {
		if (!isCurrent(token, extra)) {
			const state = active.get(token.id);
			throw new OpticalStaleError(state?.cancelledReason ?? (hidden ? 'hidden' : 'superseded'));
		}
	}

	function settleQueued(entry: Queued<unknown>, reason: OpticalCancelReason): void {
		entry.resolve({ status: 'cancelled', reason });
	}

	function cancelEntry(entry: Queued<unknown>, reason: OpticalCancelReason): void {
		abortToken(entry.token, reason);
		settleQueued(entry, reason);
	}

	function cancelWhere(
		predicate: (descriptor: OpticalRequestDescriptor) => boolean,
		reason: OpticalCancelReason,
	): void {
		for (const state of [...active.values()]) {
			if (predicate(state.descriptor)) abortToken(state, reason);
		}
		for (const queue of [workerQueue, gpuQueue] as Queued<unknown>[][]) {
			for (const entry of [...queue]) {
				if (!predicate(entry.token.descriptor)) continue;
				const index = queue.indexOf(entry);
				if (index >= 0) queue.splice(index, 1);
				cancelEntry(entry, reason);
			}
		}
	}

	function submit<T>(
		token: OpticalWorkToken,
		options: OpticalSubmitOptions<T>,
	): Promise<OpticalOutcome<T>> {
		const state = stateOf(token);
		if (state === null) {
			counts.superseded += 1;
			return Promise.resolve({ status: 'cancelled', reason: 'cancelled' });
		}
		if (options.keepAlive === true) state.keepAlive = true;
		if (!tokenCurrent(state, options.current)) {
			counts.superseded += 1;
			const reason = state.cancelledReason ?? (disposed ? 'disposed' : hidden ? 'hidden' : 'superseded');
			return Promise.resolve({
				status: state.cancelled ? 'cancelled' : 'superseded',
				reason,
			});
		}
		const kind = options.kind ?? 'worker';
		const rank = RANKS[state.descriptor.purpose];
		if (BACKGROUND.has(state.descriptor.purpose) && throttled) {
			counts.deferred += 1;
			// Stay queued: a later on-time presentation or idle resume drains it
			// from its checkpoint. Never arming a vsync loop to poll.
		}
		return new Promise<OpticalOutcome<T>>((resolve) => {
			const entry: Queued<T> = {
				token: state,
				kind,
				options,
				resolve,
				order: order += 1,
				rank,
				started: false,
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
					(previous.resolve as (outcome: OpticalOutcome<T>) => void)({
						status: 'cancelled',
						reason: 'coalesced',
					});
				}
			}
			queue.push(entry as Queued<unknown>);
			counts.peakQueued = Math.max(counts.peakQueued, workerQueue.length + gpuQueue.length);
			drain();
		});
	}

	function nextEntry(queue: Queued<unknown>[]): Queued<unknown> | null {
		if (queue.length === 0) return null;
		let best = 0;
		for (let index = 1; index < queue.length; index += 1) {
			const candidate = queue[index]!;
			const current = queue[best]!;
			if (candidate.rank < current.rank || (candidate.rank === current.rank && candidate.order < current.order)) {
				best = index;
			}
		}
		return queue[best]!;
	}

	function runEntry(entry: Queued<unknown>): void {
		const state = entry.token;
		entry.started = true;
		counts.started += 1;
		const extra = entry.options.current;
		if (!tokenCurrent(state, extra)) {
			state.closed = true;
			active.delete(state.id);
			counts.superseded += 1;
			entry.resolve({ status: 'superseded', reason: state.cancelledReason ?? 'superseded' });
			releaseSlot(entry);
			return;
		}
		let result: unknown;
		try {
			// Synchronous GPU units and worker units start on the same call; any
			// promise they return is awaited below while its slot stays occupied.
			result = entry.options.run({
				signal: state.controller.signal,
				assertCurrent: () => assertCurrent(readToken(state), extra),
			});
		} catch (error) {
			// A keepAlive producer may recover inside its own slice (for example a
			// sliced-filter failure falling back to the monolithic incumbent), so
			// only stale/cancelled or non-keepAlive tokens close on a failed unit.
			if (!state.keepAlive || !tokenCurrent(state, extra)) state.closed = true;
			if (state.cancelled) {
				entry.resolve({ status: 'cancelled', reason: state.cancelledReason ?? 'cancelled' });
			} else {
				// Surface producer errors to the submitter; cancellation is already
				// an ordinary outcome and never an unhandled rejection.
				entry.resolve({ status: 'cancelled', reason: error instanceof Error ? error.message : String(error) });
			}
			releaseSlot(entry);
			return;
		}
		void Promise.resolve(result).then(
			(value) => {
				// Liveness is tested before the token is retired: a normal completion
				// is current, while a cancelled or invalidated token still rejects.
				if (!tokenCurrent(state, extra)) {
					state.closed = true;
					counts.superseded += 1;
					counts.staleInstalls += 1;
					entry.resolve({
						status: state.cancelled ? 'cancelled' : 'superseded',
						reason: state.cancelledReason ?? 'superseded',
					});
				} else {
					counts.completed += 1;
					entry.resolve({ status: 'completed', value });
					state.closed = !state.keepAlive;
				}
				releaseSlot(entry);
			},
			(error) => {
				if (!state.keepAlive || !tokenCurrent(state, extra)) state.closed = true;
				if (state.cancelled) {
					entry.resolve({ status: 'cancelled', reason: state.cancelledReason ?? 'cancelled' });
				} else {
					entry.resolve({
						status: 'cancelled',
						reason: error instanceof Error ? error.message : String(error),
					});
				}
				releaseSlot(entry);
			},
		);
	}

	function releaseSlot(entry: Queued<unknown>): void {
		stateFinished(entry.token);
		if (entry.kind === 'gpu') {
			activeGpu = Math.max(0, activeGpu - 1);
		} else {
			activeWorkers = Math.max(0, activeWorkers - 1);
		}
		drain();
	}

	function stateFinished(state: TokenState): void {
		if (!state.keepAlive || state.closed) active.delete(state.id);
	}

	function drain(): void {
		if (disposed) return;
		// GPU: one outstanding optical submission group per Canvas, one per producer.
		if (!hidden && activeGpu === 0) {
			const entry = nextEntry(gpuQueue);
			if (entry !== null) {
				const purpose = entry.token.descriptor.purpose;
				if (!BACKGROUND.has(purpose) || !throttled) {
					gpuQueue.splice(gpuQueue.indexOf(entry), 1);
					activeGpu += 1;
					counts.gpuGroups += 1;
					counts.peakActiveGpuGroups = Math.max(counts.peakActiveGpuGroups, activeGpu);
					active.set(entry.token.id, entry.token);
					runEntry(entry);
				}
			}
		}
		// Worker: configured slot count, one by default, second only with measured
		// interactive headroom.
		const limit = workerLimit();
		while (!hidden && activeWorkers < limit) {
			const entry = nextEntry(workerQueue);
			if (entry === null) break;
			const purpose = entry.token.descriptor.purpose;
			if (BACKGROUND.has(purpose) && throttled) break;
			workerQueue.splice(workerQueue.indexOf(entry), 1);
			activeWorkers += 1;
			counts.peakActiveWorkers = Math.max(counts.peakActiveWorkers, activeWorkers);
			active.set(entry.token.id, entry.token);
			runEntry(entry);
		}
		// Every token that reached a terminal state left `active`; nothing polls
		// here. Installed leases remain owned by their producers.
	}

	function noteInput(at = now()): void {
		if (disposed) return;
		lastInputAt = at;
	}

	function notePresentation(at = now()): void {
		if (disposed || lastInputAt === null) return;
		const delay = Math.max(0, at - lastInputAt);
		lastInputToPresentationMs = delay;
		const wasThrottled = throttled;
		throttled = delay > interactionTargetMs;
		if (wasThrottled && !throttled) drain();
	}

	/** Called by a settled consumer (or explicit idle probe) to resume background. */
	function resumeBackground(): void {
		if (disposed || !throttled) return;
		throttled = false;
		drain();
	}

	function setHidden(next: boolean): void {
		if (disposed || hidden === next) return;
		hidden = next;
		if (hidden) {
			cancelWhere(() => true, 'hidden');
		} else {
			drain();
		}
	}

	function setSuspended(next: boolean): void {
		if (disposed || suspended === next) return;
		suspended = next;
		if (suspended) cancelWhere((d) => BACKGROUND.has(d.purpose), 'suspended');
		else drain();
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
		deviceGeneration = generation;
		// Requests from an older generation can never publish into the new renderer.
		cancelWhere((d) => d.deviceGeneration !== generation, 'obsolete-device');
		options.onDeviceRetire?.(generation);
		drain();
	}

	function dispose(): void {
		if (disposed) return;
		disposed = true;
		cancelWhere(() => true, 'disposed');
		for (const queue of [workerQueue, gpuQueue] as Queued<unknown>[][]) {
			for (const entry of queue.splice(0)) settleQueued(entry, 'disposed');
		}
		allTokens.clear();
		active.clear();
		throttled = false;
	}

	return {
		open,
		submit,
		cancel(token: OpticalWorkToken | number | string, reason: OpticalCancelReason = 'cancelled'): boolean {
			if (typeof token !== 'string' && typeof token !== 'number') {
				const state = active.get(token.id);
				if (state === undefined) {
					counts.staleInstalls += 1;
					return false;
				}
				const hadQueue = [...workerQueue, ...gpuQueue].filter((entry) => entry.token.id === state.id);
				abortToken(state, reason);
				for (const entry of hadQueue) {
					const queue = entry.kind === 'gpu' ? gpuQueue : workerQueue;
					const index = queue.indexOf(entry as Queued<unknown>);
					if (index >= 0) queue.splice(index, 1);
					entry.resolve({ status: 'cancelled', reason });
				}
				return true;
			}
			let found = false;
			cancelWhere(
				(d) =>
					d.cancellationToken === token ||
					(`${d.project}:${d.acceptedRevision}:${d.producer}` === token),
				reason,
			);
			for (const entry of [...workerQueue, ...gpuQueue]) {
				if (
					entry.token.descriptor.cancellationToken === token ||
					`${entry.token.descriptor.project}:${entry.token.descriptor.acceptedRevision}:${entry.token.descriptor.producer}` ===
						token
				) {
					found = true;
				}
			}
			return found;
		},
		cancelSpeculative,
		cancelWhere,
		/** Finish a keep-alive token after its last bounded unit completed. */
		close(token: OpticalWorkToken): void {
			const state = active.get(token.id);
			if (state === undefined) return;
			state.closed = true;
			active.delete(state.id);
			drain();
		},
		bindAccepted,
		setDependency,
		setDeviceGeneration,
		setHidden,
		setSuspended,
		noteInput,
		notePresentation,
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
				lastInputToPresentationMs,
				activeTokens: active.size,
			};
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
export function opticalRequest(
	descriptor: OpticalRequestDescriptor,
): OpticalRequestDescriptor {
	return Object.freeze({
		...descriptor,
		...(descriptor.view === undefined
			? {}
			: { view: Object.freeze({ ...descriptor.view, viewport: [...descriptor.view.viewport] as [number, number] }) }),
	});
}

export type { OpticalWorkToken as OpticalToken };
