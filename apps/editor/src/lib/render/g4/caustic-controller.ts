/**
 * G4 Stage 6a · the main-thread side of the production caustic product.
 *
 * It owns no solver and no worker: it asks the one optical client for a
 * caustic update when the update's dependencies change, and hands the last
 * matching result to the G3 stage's publication binding through `read()`.
 *
 * Dependencies are exactly what the physical result depends on: the accepted
 * epoch and capture, D1's settled source key, and the surface response
 * table (reflectance and specular parameters). The camera is not one, so
 * orbiting never starts a solve. A result is installed only while its key is
 * still current; any other result is counted and dropped (stale rejection).
 */
import type { Object3D } from 'three';
import type { D1Settled } from '../skylight/bounce-d1';
import { participants } from '../skylight/participants';
import { createTransportShadingMemo, type TransportShadingMemo } from '../transport/shading';
import type { Epoch } from '../optics/types';
import type { CausticBudget, CausticJob, CausticOutcome, CausticReport } from './caustic-producer';
import type { CausticReleaseAck, CausticResidentOutcome } from './resident-generation';
import { PRODUCTION_DIFFUSE_OPTIONS } from '../skylight/bounce-d1';
import type { CausticStageRequest } from './publication-binding';

export type CausticControllerClient = {
	caustic(
		job: CausticJob,
		dependency: string,
		signal?: AbortSignal,
	): Promise<CausticOutcome | CausticResidentOutcome>;
	epoch(): Epoch;
	dependencyKey(): string | null;
	/** WS3 explicit release of a worker-resident generation by ID (optional in mocks). */
	releaseCausticGeneration?(
		generationId: string,
		epoch?: Epoch,
	): Promise<boolean | CausticReleaseAck> | boolean | CausticReleaseAck | void;
	/** Worker realm/snapshot residency identity; null when residency is lost. */
	residencyKey?(): string | null;
};

export type CausticControllerStats = {
	readonly starts: number;
	readonly published: number;
	readonly absent: number;
	readonly withheld: number;
	readonly cancelled: number;
	readonly superseded: number;
	readonly failed: number;
	readonly staleRejected: number;
	readonly running: boolean;
	readonly key: string | null;
	readonly lastStatus: string | null;
	readonly lastReason: string | null;
	readonly lastReport: CausticReport | null;
	/** Logically current resident generation token on main; null after release even before worker ack. */
	readonly generationId: string | null;
	/** Bytes of the logically current token; 0 after invalidation while the worker ack is pending. */
	readonly residentBytes: number;
	/** Logical main-side invalidations of a resident generation token. */
	readonly releasedGenerations: number;
	/** Worker-acknowledged release recipes (released now or confirmed absent). */
	readonly acknowledgedReleases: number;
	/** Release delivery attempts that were not acknowledged. */
	readonly releaseFailures: number;
	/** Release IDs queued for retry until the worker acknowledges them. */
	readonly pendingReleases: number;
	readonly releaseRequests: number;
	readonly releaseAttempts: number;
	readonly shadingMemo: ReturnType<TransportShadingMemo['stats']>;
};

export type CausticControllerEventKind =
	| 'start'
	| 'published'
	| 'released'
	| 'absent'
	| 'withheld'
	| 'cancelled'
	| 'superseded'
	| 'failed'
	| 'stale-rejected';

export type CausticControllerEvent = {
	readonly at: number;
	readonly event: CausticControllerEventKind;
	readonly key: string;
	readonly epoch: string;
	readonly reason: string | null;
	/** Present on resident published/released lifecycle events (WS3 evidence). */
	readonly generationId?: string | null;
	readonly residentBytes?: number;
};

type Published =
	| Extract<CausticOutcome, { status: 'published' }>
	| Extract<CausticResidentOutcome, { status: 'published' }>;

type ResidentToken = {
	readonly id: string;
	readonly epoch: Epoch;
	readonly bytes: number;
	live: boolean;
	reason: string | null;
};

type PendingRelease = {
	readonly generationId: string;
	readonly epoch: Epoch;
	inFlight: boolean;
};

const epochKey = (epoch: Epoch) =>
	`${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;

export function createCausticController(options: {
	readonly client: CausticControllerClient;
	readonly settled: () => D1Settled | null;
	readonly roots: () => readonly Object3D[];
	readonly invalidate: () => void;
	readonly budget?: Partial<CausticBudget>;
	readonly shadingMemo?: TransportShadingMemo;
}) {
	const shadingMemo = options.shadingMemo ?? createTransportShadingMemo();
	let disposed = false;
	let key: string | null = null;
	let running: AbortController | null = null;
	let current: {
		readonly key: string;
		readonly request: CausticStageRequest;
		readonly token: ResidentToken | null;
		/** Residency identity observed when this outcome published (optional in mocks). */
		readonly residency: string | null | undefined;
	} | null = null;
	/** After a D1-superseded or rejected update, wait for D1 to settle anew (no hot retry). */
	let retryAfter: { readonly serial: number; readonly key: string } | null = null;
	let starts = 0;
	let published = 0;
	let absent = 0;
	let withheld = 0;
	let cancelled = 0;
	let superseded = 0;
	let failed = 0;
	let staleRejected = 0;
	let lastStatus: string | null = null;
	let lastReason: string | null = null;
	let lastReport: CausticReport | null = null;
	let releasedGenerations = 0;
	let releaseRequests = 0;
	let releaseAttempts = 0;
	let acknowledgedReleases = 0;
	let releaseFailures = 0;
	const pendingReleases = new Map<string, PendingRelease>();
	let lastResidency: string | null | undefined = undefined;
	const observers = new Set<(event: CausticControllerEvent) => void>();

	function emit(
		event: CausticControllerEventKind,
		eventKey: string,
		reason: string | null = null,
		detail?: { readonly generationId?: string | null; readonly residentBytes?: number },
	): void {
		if (observers.size === 0) return;
		const at = performance.now();
		const epoch = epochKey(options.client.epoch());
		for (const observer of observers) {
			try {
				observer({ at, event, key: eventKey, epoch, reason, ...detail });
			} catch {
				// Observation must not change controller state or reject its job promise.
			}
		}
	}

	const releaseErrorReason = (error: unknown): string =>
		error instanceof Error && error.message ? error.message : 'release-failed';

	function normalizeReleaseAck(value: boolean | CausticReleaseAck | void): CausticReleaseAck {
		if (value === true) return { acknowledged: true, released: true };
		if (value === false) return { acknowledged: false, reason: 'release-not-acknowledged' };
		if (value && typeof value === 'object' && 'acknowledged' in value) {
			return value.acknowledged
				? { acknowledged: true, released: value.released === true }
				: { acknowledged: false, reason: value.reason };
		}
		// A mock that releases without a result has no worker acknowledgement to wait for.
		return { acknowledged: true, released: false };
	}

	function attemptRelease(entry: PendingRelease): void {
		if (entry.inFlight) return;
		const release = options.client.releaseCausticGeneration;
		if (!release) {
			pendingReleases.delete(entry.generationId);
			return;
		}
		entry.inFlight = true;
		releaseAttempts++;
		const settle = (ack: CausticReleaseAck): void => {
			entry.inFlight = false;
			if (pendingReleases.get(entry.generationId) !== entry) return;
			if (ack.acknowledged) {
				pendingReleases.delete(entry.generationId);
				acknowledgedReleases++;
			} else {
				releaseFailures++;
			}
		};
		let result: boolean | CausticReleaseAck | Promise<boolean | CausticReleaseAck> | void;
		try {
			result = release.call(options.client, entry.generationId, entry.epoch);
		} catch (error) {
			settle({ acknowledged: false, reason: releaseErrorReason(error) });
			return;
		}
		void Promise.resolve(result).then(
			(value) => settle(normalizeReleaseAck(value)),
			(error) => settle({ acknowledged: false, reason: releaseErrorReason(error) }),
		);
	}

	function retryPendingReleases(): void {
		if (pendingReleases.size === 0) return;
		// When residency is lost the transport cannot take the release recipe yet;
		// retry once the worker realm and accepted snapshot are back.
		if (options.client.residencyKey?.() === null) return;
		for (const entry of pendingReleases.values()) if (!entry.inFlight) attemptRelease(entry);
	}

	function requestRelease(generationId: string, epoch: Epoch): void {
		const release = options.client.releaseCausticGeneration;
		if (!release) return;
		let entry = pendingReleases.get(generationId);
		if (!entry) {
			entry = { generationId, epoch, inFlight: false };
			pendingReleases.set(generationId, entry);
			releaseRequests++;
		}
		attemptRelease(entry);
	}

	function releaseCurrent(reason: string): void {
		const entry = current;
		current = null;
		if (!entry?.token || !entry.token.live) return;
		entry.token.live = false;
		entry.token.reason = reason;
		releasedGenerations++;
		emit('released', entry.key, reason, {
			generationId: entry.token.id,
			residentBytes: entry.token.bytes,
		});
		requestRelease(entry.token.id, entry.token.epoch);
	}

	function releaseUninstalled(outcome: Published, reason: string): void {
		if (!('generation' in outcome)) return;
		releasedGenerations++;
		emit('released', key ?? '', reason, {
			generationId: outcome.generation.generationId,
			residentBytes: outcome.generation.residentBytes,
		});
		requestRelease(outcome.generation.generationId, outcome.epoch);
	}

	function stop(): void {
		running?.abort('superseded');
		running = null;
	}

	function requestOf(
		outcome: Published,
		sceneRevision: string,
		residency: string | null | undefined,
	): {
		request: CausticStageRequest;
		token: ResidentToken | null;
	} {
		const reflectance =
			'generation' in outcome ? outcome.generation.reflectance : outcome.reflectance;
		const identity: CausticStageRequest['identity'] = {
			sceneRevision,
			dependencies: {
				lensPresent: true,
				roughness: outcome.maxCasterRoughness,
				sizeM: outcome.report.cellSizeM ?? 0.5,
				spectrumKey: outcome.sourcesKey,
				casterKey: outcome.casterKey,
			},
			expected: outcome.identity,
			reflectance: new Map(reflectance),
		};
		if ('generation' in outcome) {
			const token: ResidentToken = {
				id: outcome.generation.generationId,
				epoch: outcome.epoch,
				bytes: outcome.generation.residentBytes,
				live: true,
				reason: null,
			};
			const expectedResidency = residency;
			return {
				request: {
					candidate: {
						generation: outcome.generation,
						isLive: () => {
							if (!token.live) return { live: false, reason: token.reason ?? 'resident-released' };
							if (
								expectedResidency !== undefined &&
								options.client.residencyKey?.() !== expectedResidency
							)
								return { live: false, reason: 'worker-realm-lost' };
							return { live: true };
						},
					},
					identity,
				},
				token,
			};
		}
		return {
			request: {
				candidate: {
					readback: outcome.candidate.readback,
					field: outcome.candidate.field,
					mesh: outcome.candidate.mesh,
					bindings: outcome.candidate.bindings,
				},
				identity,
			},
			token: null,
		};
	}

	function start(nextKey: string, job: CausticJob, serial: number): void {
		stop();
		const controller = new AbortController();
		running = controller;
		starts++;
		emit('start', nextKey);
		// The update's whole key is its revision: a source, gain or albedo edit keeps the
		// optics dependency but is a new update, which the binding must see as a new
		// revision rather than as a dependency edit under the old one (fail-closed).
		const sceneRevision = nextKey;
		void options.client.caustic(job, nextKey, controller.signal).then(
			(outcome) => {
				if (running === controller) running = null;
				if (disposed || controller.signal.aborted || key !== nextKey) {
					staleRejected++;
					emit('stale-rejected', nextKey, 'stale');
					if (outcome.status === 'published') releaseUninstalled(outcome, 'stale');
					return;
				}
				lastStatus = outcome.status;
				lastReason = 'reason' in outcome ? outcome.reason : null;
				if ('report' in outcome) lastReport = outcome.report;
				const reason = lastReason;
				if (outcome.status === 'published') {
					published++;
					const residency = options.client.residencyKey?.();
					const built = requestOf(outcome, sceneRevision, residency);
					current = { key: nextKey, residency, ...built };
					const labels = lastReport?.labels;
					emit(
						'published',
						nextKey,
						Array.isArray(labels) ? labels.join(',') : null,
						built.token
							? {
									generationId: built.token.id,
									residentBytes: built.token.bytes,
								}
							: undefined,
					);
					options.invalidate();
				} else if (outcome.status === 'absent') {
					absent++;
					emit('absent', nextKey, reason);
				} else if (outcome.status === 'withheld') {
					withheld++;
					emit('withheld', nextKey, reason);
				} else if (outcome.status === 'cancelled') {
					cancelled++;
					emit('cancelled', nextKey, reason);
				}
				// A producer fault withholds G4 until the next dependency change: no hot retry.
				else if (outcome.status === 'failed') {
					failed++;
					emit('failed', nextKey, reason);
				} else {
					superseded++;
					emit('superseded', nextKey, reason);
					// Retry on this key once D1 settles anew (a skylight solve took priority).
					retryAfter = { serial, key: nextKey };
					key = null;
				}
			},
			() => {
				if (running === controller) running = null;
				if (disposed || controller.signal.aborted || key !== nextKey) {
					staleRejected++;
					emit('stale-rejected', nextKey, 'rejected');
					return;
				}
				cancelled++;
				emit('cancelled', nextKey, 'transport-rejected');
				// Worker crash or transport rejection: clear key so recovery retries cleanly
				// once D1 resettles, even when all dependency keys are unchanged.
				retryAfter = { serial, key: nextKey };
				key = null;
			},
		);
	}

	return {
		/** Called by the G3 stage before each frame; never starts work for a camera change. */
		read(): CausticStageRequest | null {
			if (disposed) return null;
			retryPendingReleases();
			const residency = options.client.residencyKey?.();
			if (residency !== undefined) {
				const previous = lastResidency;
				const changed = residency !== previous;
				lastResidency = residency;
				if (
					current &&
					(residency === null ||
						(current.residency !== undefined && current.residency !== residency))
				) {
					// The worker realm or accepted snapshot that owned the resident generation
					// is gone: fail closed at once and release main-side capacity on this frame.
					releaseCurrent('realm-lost');
				}
				if (changed) {
					// Reset retry suppression only on a real realm loss, restoration or replacement.
					// Repeated reads while residency stays null must not start a job per frame.
					const lost = previous !== null && previous !== undefined && residency === null;
					const restored = previous === null && residency !== null;
					const replaced = typeof previous === 'string' && typeof residency === 'string';
					if (lost || restored || replaced) {
						retryAfter = null;
						if (running === null) key = null;
					}
				}
			}
			const d1 = options.settled();
			const dependency = options.client.dependencyKey();
			if (!d1 || dependency === null) {
				// Fail closed immediately across unsettled D1 transitions and capture drops,
				// aborting any obsolete in-flight caustic job and releasing its generation.
				stop();
				releaseCurrent('unsettled');
				key = null;
				retryAfter = null;
				return null;
			}
			const epoch = options.client.epoch();
			const scope = JSON.stringify([epochKey(epoch), dependency]);
			const shading = shadingMemo(participants(options.roots()), d1);
			const nextKey = JSON.stringify([scope, d1.sources.key, shading.key]);
			if (retryAfter !== null) {
				if (d1.serial === retryAfter.serial && nextKey === retryAfter.key) {
					return current && current.key === nextKey ? current.request : null;
				}
				retryAfter = null;
			}
			if (nextKey !== key) {
				// Strict valid→invalid: the old layer is withheld at once and its
				// worker-resident generation is released before the new update starts.
				releaseCurrent('superseded');
				key = nextKey;
				start(
					nextKey,
					{
						revision: `${epochKey(epoch)}|${dependency}`,
						sources: d1.sources,
						reflectance: d1.reflectance as CausticJob['reflectance'],
						options: PRODUCTION_DIFFUSE_OPTIONS,
						shading: shading.table,
						...(options.budget ? { budget: options.budget } : {}),
					},
					d1.serial,
				);
			}
			return current && current.key === key ? current.request : null;
		},
		stats(): CausticControllerStats {
			return {
				starts,
				published,
				absent,
				withheld,
				cancelled,
				superseded,
				failed,
				staleRejected,
				running: running !== null,
				key,
				lastStatus,
				lastReason,
				lastReport,
				generationId: current?.token?.id ?? null,
				residentBytes: current?.token?.bytes ?? 0,
				releasedGenerations,
				acknowledgedReleases,
				releaseFailures,
				pendingReleases: pendingReleases.size,
				releaseRequests,
				releaseAttempts,
				shadingMemo: shadingMemo.stats(),
			};
		},
		/** Opt-in event observer for qualification event timelines. */
		observe(observer: (event: CausticControllerEvent) => void): () => void {
			observers.add(observer);
			return () => observers.delete(observer);
		},
		dispose(): void {
			disposed = true;
			stop();
			releaseCurrent('disposed');
			key = null;
			retryAfter = null;
		},
	};
}

export type CausticController = ReturnType<typeof createCausticController>;
