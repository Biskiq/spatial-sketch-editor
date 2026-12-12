/**
 * Bounded asynchronous geographic sky evaluator.
 *
 * Implements the Constructive Optics LF4 scheduling contract:
 * - bounded concurrency (at most 1 evaluation in flight);
 * - latest-only coalescing during continuous dial scrubbing (`quality: 'coarse'`);
 * - full accepted evaluation (`quality: 'full'`, 128 × 64 × 16) on release/commit;
 * - monotonic token cancellation so a late or cancelled result never installs
 *   over a newer accepted instant or rollback.
 *
 * E1 directional upgrade: a product evaluated with the labelled isotropic
 * preview transport starts (once per recipe) the asynchronous preparation of
 * the recipe's directional table (`atmosphere-preparation.ts`). When it is
 * ready the table is installed in the evaluation worker and the latest request
 * is evaluated again, so the World moves from preview to the qualified
 * transport without ever waiting on preparation.
 */
import type { SceneGeographicSky } from '@portfolio/project-model/units';
import { rehydrateSkyRadianceMap } from './atmosphere';
import type { EarthRecipe } from './atmosphere/spectral/medium';
import { DIRECTIONAL_CACHE_MAX } from './atmosphere/spectral/world';
import type { MsBandSolution } from './atmosphere/spectral/ms-chords';
import {
	createDirectionalPreparation,
	recipeKeyOf,
	type DirectionalPreparation,
	type DirectionalPreparationStats,
} from './atmosphere-preparation';
import {
	cachedGeographicOpticalProduct,
	earthRecipeOf,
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
	/** Recipes whose directional table the evaluator holds. */
	readonly directionalRecipes: number;
	/** Products re-evaluated after their recipe's directional table arrived. */
	readonly upgrades: number;
	readonly preparation: DirectionalPreparationStats | null;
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

type OwnedEvaluator = {
	readonly workerBacked: boolean;
	readonly evaluate: GeographicSkyEvaluator;
	/** Hand a prepared directional table to the evaluation worker (transferred). */
	readonly installDirectional: ((recipe: EarthRecipe, blocks: MsBandSolution[]) => boolean) | null;
	readonly dispose: () => void;
};

function createWorkerEvaluator(): OwnedEvaluator {
	if (typeof Worker === 'undefined') {
		return {
			workerBacked: false,
			evaluate: defaultAsyncEvaluate,
			installDirectional: null,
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
			installDirectional(recipe, blocks) {
				if (workerBroken) return false;
				const request: GeographicSkyWorkerRequest = { kind: 'directional', recipe, blocks };
				const transfer = blocks.flatMap((b) => [
					b.rayleigh.buffer,
					b.aerosol.buffer,
					b.groundIrradiance.buffer,
				]);
				try {
					worker.postMessage(request, transfer);
					return true;
				} catch {
					return false;
				}
			},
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
			installDirectional: null,
			dispose: () => {},
		};
	}
}

export function createGeographicSkyScheduler(options?: {
	readonly evaluate?: GeographicSkyEvaluator;
	readonly onDispose?: () => void;
	/**
	 * Directional preparation with an injected evaluator: `install` hands the
	 * blocks to that evaluator's realm. Owned workers wire this themselves.
	 */
	readonly directional?: {
		readonly preparation: (
			onReady: (recipe: EarthRecipe, blocks: MsBandSolution[]) => void,
		) => DirectionalPreparation;
		readonly install: (recipe: EarthRecipe, blocks: MsBandSolution[]) => boolean;
	};
}): GeographicSkyScheduler {
	const owned = options?.evaluate ? null : createWorkerEvaluator();
	const evaluate = options?.evaluate ?? owned!.evaluate;
	const workerBacked = owned?.workerBacked ?? false;
	const install = options?.directional?.install ?? owned?.installDirectional ?? null;
	/**
	 * Recipe keys whose directional table the evaluator's realm holds, in install
	 * order: mirrors that realm's first-in eviction (`DIRECTIONAL_CACHE_MAX`), so
	 * an evicted recipe is again a preview that prepares, never a stale label.
	 */
	const directionalKeys = new Set<string>();
	/** The realm refused an install (broken or unreachable): preparing more would only repeat work. */
	let installRefused = false;
	let upgrades = 0;
	let latest: Omit<PendingRequest, 'token'> | null = null;
	const preparation: DirectionalPreparation | null =
		install === null
			? null
			: (
					options?.directional?.preparation ??
					((onReady) => createDirectionalPreparation({ onReady }))
				)(onDirectionalReady);

	function onDirectionalReady(recipe: EarthRecipe, blocks: MsBandSolution[]): void {
		if (disposed || install === null) return;
		if (!install(recipe, blocks)) {
			installRefused = true;
			return;
		}
		const key = recipeKeyOf(recipe);
		directionalKeys.delete(key);
		while (directionalKeys.size >= DIRECTIONAL_CACHE_MAX)
			directionalKeys.delete(directionalKeys.values().next().value as string);
		directionalKeys.add(key);
		const current = latest;
		if (current === null || recipeKeyOf(earthRecipeOf(current.sky)) !== key) return;
		upgrades += 1;
		request(current.sky, current.quality, current.onResult);
	}

	function cachedFor(sky: SceneGeographicSky, quality: GeographicSkyQuality) {
		const transport = directionalKeys.has(recipeKeyOf(earthRecipeOf(sky)))
			? ('directional' as const)
			: undefined;
		return (
			cachedGeographicOpticalProduct(sky, quality, transport) ??
			(quality === 'coarse' ? cachedGeographicOpticalProduct(sky, 'full', transport) : undefined)
		);
	}

	/**
	 * Prepare a recipe's directional table. An installed recipe (or a realm that
	 * refused an install) never prepares again.
	 */
	function prepareFor(sky: SceneGeographicSky): void {
		if (preparation === null || installRefused) return;
		const recipe = earthRecipeOf(sky);
		if (!directionalKeys.has(recipeKeyOf(recipe))) preparation.prepare(recipe);
	}

	/** A request for another recipe abandons the running job at once (latest only). */
	function switchPreparation(sky: SceneGeographicSky): void {
		if (preparation?.runningKey == null) return;
		if (preparation.runningKey !== recipeKeyOf(earthRecipeOf(sky))) prepareFor(sky);
	}

	/** Otherwise a preview starts preparation once delivered, so it never slows the first preview. */
	function delivered(product: GeographicOpticalProduct): void {
		if (product.validity.transport !== 'preview') return;
		// A progressive result of an older recipe never displaces the latest one's job.
		const key = recipeKeyOf(earthRecipeOf(product.source));
		if (latest !== null && recipeKeyOf(earthRecipeOf(latest.sky)) !== key) return;
		prepareFor(product.source);
	}

	let latestToken = 0;
	/** Tokens at or below this were cancelled (Escape, Sky cleared): never delivered. */
	let cancelFloor = 0;
	/** Token of the newest product handed to a caller. */
	let deliveredToken = 0;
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
				// Progressive scrubbing: while the latest request is still a coarse
				// preview, a finished coarse result newer than the one shown is
				// delivered even though the dial has moved on (otherwise a
				// continuous drag shows nothing until release). Accepted (full)
				// requests and cancellation keep strict latest-only semantics.
				const progressive =
					next.quality === 'coarse' &&
					latest?.quality === 'coarse' &&
					next.token > cancelFloor &&
					next.token > deliveredToken;
				if (disposed || (next.token !== latestToken && !progressive)) {
					cancelled += 1;
				} else {
					deliveredToken = next.token;
					completed += 1;
					if (next.quality === 'coarse') coarseCompleted += 1;
					else fullCompleted += 1;
					lastDurationMs = duration;
					if (duration > maxDurationMs) maxDurationMs = duration;
					next.onResult(product);
					installGeographicOpticalProduct(product);
					delivered(product);
				}
				drain();
			})
			.catch(() => {
				inFlight = false;
				cancelled += 1;
				drain();
			});
	}

	function request(
		sky: SceneGeographicSky,
		quality: GeographicSkyQuality,
		onResult: (product: GeographicOpticalProduct) => void,
	): number {
		if (disposed) return latestToken;
		requested += 1;
		latestToken += 1;
		const token = latestToken;
		latest = { sky, quality, onResult };
		switchPreparation(sky);

		// Fast path: if the requested quality (or full when coarse is asked) is
		// already in the optical cache, deliver without scheduling async work.
		// Once the recipe's directional table exists only directional products count.
		const cached = cachedFor(sky, quality);
		if (cached !== undefined) {
			if (pending !== null) {
				coalesced += 1;
				pending = null;
			}
			deliveredToken = token;
			onResult(cached);
			delivered(cached);
			return token;
		}

		if (pending !== null) coalesced += 1;
		pending = { sky, quality, token, onResult };
		drain();
		return token;
	}

	return {
		request,
		cancel() {
			if (pending !== null || inFlight) {
				latestToken += 1;
				cancelFloor = latestToken;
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
				directionalRecipes: directionalKeys.size,
				upgrades,
				preparation: preparation?.stats() ?? null,
			};
		},
		dispose() {
			disposed = true;
			latestToken += 1;
			pending = null;
			latest = null;
			preparation?.dispose();
			owned?.dispose();
			options?.onDispose?.();
		},
	};
}
