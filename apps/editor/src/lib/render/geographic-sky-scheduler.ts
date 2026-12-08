/**
 * Bounded asynchronous geographic sky evaluator.
 *
 * Implements the Constructive Optics LF4 scheduling contract:
 * - bounded concurrency (at most 1 evaluation in flight);
 * - latest-only coalescing during continuous dial scrubbing (`quality: 'coarse'`);
 * - full accepted evaluation (`quality: 'full'`, 128 × 64 × 16) on release/commit;
 * - monotonic token cancellation so a late or cancelled result never installs
 *   over a newer accepted instant or rollback.
 */
import type { SceneGeographicSky } from '@portfolio/project-model/units';
import { rehydrateSkyRadianceMap } from './atmosphere';
import {
	cachedGeographicOpticalProduct,
	installGeographicOpticalProduct,
	resolveGeographicOpticalProduct,
	type GeographicOpticalProduct,
	type GeographicSkyQuality,
} from './geographic-environment';
import type {
	GeographicSkyWorkerRequest,
	GeographicSkyWorkerResponse,
} from './geographic-sky.worker';

export type GeographicSkySchedulerStats = {
	readonly workerBacked: boolean;
	readonly requested: number;
	readonly started: number;
	readonly completed: number;
	readonly coalesced: number;
	readonly cancelled: number;
	readonly coarseCompleted: number;
	readonly fullCompleted: number;
	readonly lastDurationMs: number;
	readonly maxDurationMs: number;
};

export type GeographicSkyEvaluator = (
	sky: SceneGeographicSky,
	quality: GeographicSkyQuality,
) => Promise<GeographicOpticalProduct>;

export type GeographicSkyScheduler = {
	/**
	 * Request an optical product at the given quality.
	 * Returns the monotonic request token. If an equivalent or higher-quality
	 * product is already cached, `onResult` is invoked immediately.
	 */
	request(
		sky: SceneGeographicSky,
		quality: GeographicSkyQuality,
		onResult: (product: GeographicOpticalProduct) => void,
	): number;
	/** Cancel any queued or in-flight request so its result is never installed. */
	cancel(): void;
	/** Read bounded responsiveness and coalescing counters. */
	stats(): GeographicSkySchedulerStats;
	/** Cancel and release any owned worker. */
	dispose(): void;
};

function defaultAsyncEvaluate(
	sky: SceneGeographicSky,
	quality: GeographicSkyQuality,
): Promise<GeographicOpticalProduct> {
	return new Promise((resolve, reject) => {
		const run = () => {
			try {
				resolve(resolveGeographicOpticalProduct(sky, quality));
			} catch (error) {
				reject(error);
			}
		};
		if (typeof setTimeout === 'function') {
			setTimeout(run, 0);
		} else {
			queueMicrotask(run);
		}
	});
}

type PendingRequest = {
	readonly sky: SceneGeographicSky;
	readonly quality: GeographicSkyQuality;
	readonly token: number;
	readonly onResult: (product: GeographicOpticalProduct) => void;
};

function createWorkerEvaluator(): {
	readonly workerBacked: boolean;
	readonly evaluate: GeographicSkyEvaluator;
	readonly dispose: () => void;
} {
	if (typeof Worker === 'undefined') {
		return {
			workerBacked: false,
			evaluate: defaultAsyncEvaluate,
			dispose: () => {},
		};
	}
	try {
		const worker = new Worker(new URL('./geographic-sky.worker.ts', import.meta.url), {
			type: 'module',
		});
		let nextId = 0;
		const inflight = new Map<
			number,
			{
				readonly resolve: (product: GeographicOpticalProduct) => void;
				readonly reject: (reason: unknown) => void;
			}
		>();
		worker.onmessage = (event: MessageEvent<GeographicSkyWorkerResponse>) => {
			const message = event.data;
			const entry = inflight.get(message.id);
			if (entry === undefined) return;
			inflight.delete(message.id);
			if (!message.ok) {
				entry.reject(new Error(message.error));
				return;
			}
			const { field, ...rest } = message.product;
			const product: GeographicOpticalProduct = {
				...rest,
				field: rehydrateSkyRadianceMap(field),
			};
			entry.resolve(product);
		};
		let workerBroken = false;
		worker.onerror = (event) => {
			workerBroken = true;
			for (const entry of inflight.values()) {
				entry.reject(new Error(event.message || 'geographic sky worker error'));
			}
			inflight.clear();
		};
		return {
			workerBacked: true,
			evaluate(sky, quality) {
				// Strip Svelte $state proxies before structuredClone across the worker boundary.
				const plainSky = JSON.parse(JSON.stringify(sky)) as SceneGeographicSky;
				if (workerBroken) return defaultAsyncEvaluate(plainSky, quality);
				nextId += 1;
				const id = nextId;
				const request: GeographicSkyWorkerRequest = { id, sky: plainSky, quality };
				return new Promise<GeographicOpticalProduct>((resolve, reject) => {
					inflight.set(id, { resolve, reject });
					try {
						worker.postMessage(request);
					} catch (error) {
						inflight.delete(id);
						reject(error);
					}
				}).catch(() => {
					workerBroken = true;
					return defaultAsyncEvaluate(plainSky, quality);
				});
			},
			dispose() {
				for (const entry of inflight.values()) {
					entry.reject(new Error('geographic sky worker disposed'));
				}
				inflight.clear();
				worker.terminate();
			},
		};
	} catch {
		return {
			workerBacked: false,
			evaluate: defaultAsyncEvaluate,
			dispose: () => {},
		};
	}
}

export function createGeographicSkyScheduler(options?: {
	readonly evaluate?: GeographicSkyEvaluator;
	readonly onDispose?: () => void;
}): GeographicSkyScheduler {
	const owned = options?.evaluate ? null : createWorkerEvaluator();
	const evaluate = options?.evaluate ?? owned!.evaluate;
	const workerBacked = owned?.workerBacked ?? false;
	let latestToken = 0;
	let inFlight = false;
	let disposed = false;
	let pending: PendingRequest | null = null;

	let requested = 0;
	let started = 0;
	let completed = 0;
	let coalesced = 0;
	let cancelled = 0;
	let coarseCompleted = 0;
	let fullCompleted = 0;
	let lastDurationMs = 0;
	let maxDurationMs = 0;

	function drain(): void {
		if (disposed || inFlight || pending === null) return;
		const next = pending;
		pending = null;
		if (next.token !== latestToken) {
			cancelled += 1;
			return;
		}
		inFlight = true;
		started += 1;
		const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
		void evaluate(next.sky, next.quality)
			.then((product) => {
				const duration = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
				inFlight = false;
				if (disposed || next.token !== latestToken) {
					cancelled += 1;
				} else {
					completed += 1;
					if (next.quality === 'coarse') coarseCompleted += 1;
					else fullCompleted += 1;
					lastDurationMs = duration;
					if (duration > maxDurationMs) maxDurationMs = duration;
					next.onResult(product);
					installGeographicOpticalProduct(product);
				}
				drain();
			})
			.catch(() => {
				inFlight = false;
				cancelled += 1;
				drain();
			});
	}

	return {
		request(sky, quality, onResult) {
			if (disposed) return latestToken;
			requested += 1;
			latestToken += 1;
			const token = latestToken;

			// Fast path: if the requested quality (or full when coarse is asked) is
			// already in the optical cache, deliver without scheduling async work.
			const cached =
				cachedGeographicOpticalProduct(sky, quality) ??
				(quality === 'coarse' ? cachedGeographicOpticalProduct(sky, 'full') : undefined);
			if (cached !== undefined) {
				if (pending !== null) {
					coalesced += 1;
					pending = null;
				}
				onResult(cached);
				return token;
			}

			if (pending !== null) coalesced += 1;
			pending = { sky, quality, token, onResult };
			drain();
			return token;
		},
		cancel() {
			if (pending !== null || inFlight) {
				latestToken += 1;
				if (pending !== null) {
					cancelled += 1;
					pending = null;
				}
			}
		},
		stats() {
			return {
				workerBacked,
				requested,
				started,
				completed,
				coalesced,
				cancelled,
				coarseCompleted,
				fullCompleted,
				lastDurationMs,
				maxDurationMs,
			};
		},
		dispose() {
			disposed = true;
			latestToken += 1;
			pending = null;
			owned?.dispose();
			options?.onDispose?.();
		},
	};
}
