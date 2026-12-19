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
import { transportShading } from '../transport/shading';
import type { Epoch } from '../optics/types';
import type { CausticBudget, CausticJob, CausticOutcome, CausticReport } from './caustic-producer';
import { PRODUCTION_DIFFUSE_OPTIONS } from '../skylight/bounce-d1';
import type { CausticStageRequest } from './publication-binding';

export type CausticControllerClient = {
	caustic(job: CausticJob, dependency: string, signal?: AbortSignal): Promise<CausticOutcome>;
	epoch(): Epoch;
	dependencyKey(): string | null;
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
};

export type CausticControllerEventKind =
	| 'start'
	| 'published'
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
};

type Published = Extract<CausticOutcome, { status: 'published' }>;

const epochKey = (epoch: Epoch) =>
	`${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;

export function createCausticController(options: {
	readonly client: CausticControllerClient;
	readonly settled: () => D1Settled | null;
	readonly roots: () => readonly Object3D[];
	readonly invalidate: () => void;
	readonly budget?: Partial<CausticBudget>;
}) {
	let disposed = false;
	let key: string | null = null;
	let running: AbortController | null = null;
	let current: {
		readonly key: string;
		readonly request: CausticStageRequest;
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
	const observers = new Set<(event: CausticControllerEvent) => void>();

	function emit(
		event: CausticControllerEventKind,
		eventKey: string,
		reason: string | null = null,
	): void {
		if (observers.size === 0) return;
		const at = performance.now();
		const epoch = epochKey(options.client.epoch());
		for (const observer of observers) {
			try {
				observer({ at, event, key: eventKey, epoch, reason });
			} catch {
				// Observation must not change controller state or reject its job promise.
			}
		}
	}

	function stop(): void {
		running?.abort('superseded');
		running = null;
	}

	function requestOf(outcome: Published, sceneRevision: string): CausticStageRequest {
		return {
			candidate: {
				readback: outcome.candidate.readback,
				field: outcome.candidate.field,
				mesh: outcome.candidate.mesh,
				bindings: outcome.candidate.bindings,
			},
			identity: {
				sceneRevision,
				dependencies: {
					lensPresent: true,
					roughness: outcome.maxCasterRoughness,
					sizeM: outcome.report.cellSizeM ?? 0.5,
					spectrumKey: outcome.sourcesKey,
					casterKey: outcome.casterKey,
				},
				expected: outcome.identity,
				reflectance: new Map(outcome.reflectance),
			},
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
					return;
				}
				lastStatus = outcome.status;
				lastReason = 'reason' in outcome ? outcome.reason : null;
				if ('report' in outcome) lastReport = outcome.report;
				const reason = lastReason;
				if (outcome.status === 'published') {
					published++;
					current = { key: nextKey, request: requestOf(outcome, sceneRevision) };
					const labels = lastReport?.labels;
					emit('published', nextKey, Array.isArray(labels) ? labels.join(',') : null);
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
			const d1 = options.settled();
			const dependency = options.client.dependencyKey();
			if (!d1 || dependency === null) {
				// Fail closed immediately across unsettled D1 transitions and capture drops,
				// aborting any obsolete in-flight caustic job.
				stop();
				current = null;
				key = null;
				retryAfter = null;
				return null;
			}
			const epoch = options.client.epoch();
			const scope = JSON.stringify([epochKey(epoch), dependency]);
			const shading = transportShading(participants(options.roots()), d1);
			const nextKey = JSON.stringify([scope, d1.sources.key, shading.key]);
			if (retryAfter !== null) {
				if (d1.serial === retryAfter.serial && nextKey === retryAfter.key) {
					return current && current.key === nextKey ? current.request : null;
				}
				retryAfter = null;
			}
			if (nextKey !== key) {
				key = nextKey;
				// Strict valid→invalid: the old layer is withheld at once.
				current = null;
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
			current = null;
			key = null;
			retryAfter = null;
		},
	};
}

export type CausticController = ReturnType<typeof createCausticController>;
