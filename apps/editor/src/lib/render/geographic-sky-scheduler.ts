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
 * E1 directional upgrade: a table that is shipped or was solved before is read by
 * the evaluation worker itself, so its recipe never passes through a preview.
 * Without one, a product evaluated with the labelled isotropic
 * preview transport starts (once per recipe) the asynchronous preparation of
 * the recipe's directional table (`atmosphere-preparation.ts`). When it is
 * ready the table is installed in the evaluation worker and the latest request
 * is evaluated again, so the World moves from preview to the qualified
 * transport without ever waiting on preparation.
 */
import { DIRECTIONAL_GPU_BYTES } from './atmosphere/gpu/memory';
import { borrowDevice } from './optics/lent-device';
import { pageCapacity } from './optics/app-capacity';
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

/**
 * How a prepared table's installation ended: held by the evaluator's realm,
 * refused by it (assembly failed), or never acknowledged (the realm is gone).
 */
export type DirectionalInstallOutcome = 'installed' | 'rejected' | 'unreachable';

type DirectionalInstall = (
	recipe: EarthRecipe,
	blocks: MsBandSolution[],
) => Promise<DirectionalInstallOutcome>;

type OwnedEvaluator = {
	readonly workerBacked: boolean;
	readonly evaluate: GeographicSkyEvaluator;
	/** Hand a prepared directional table to the evaluation worker (transferred). */
	readonly installDirectional: DirectionalInstall | null;
	readonly dispose: () => void;
};

/**
 * An evaluation reply that has not arrived after this long means the realm is
 * hung: a full instant takes about a second there, a recipe's first preview a few.
 */
export const EVALUATION_REPLY_TIMEOUT_MS = 120_000;
/** An installation not acknowledged after this long: the realm is hung (assembly takes well under a second). */
export const INSTALL_ACK_TIMEOUT_MS = 60_000;

type Inflight = {
	readonly resolve: (product: GeographicOpticalProduct) => void;
	readonly reject: (reason: unknown) => void;
	readonly timer: ReturnType<typeof setTimeout>;
};
type PendingInstall = {
	readonly settle: (outcome: DirectionalInstallOutcome) => void;
	readonly timer: ReturnType<typeof setTimeout>;
};

/** A reply the client can act on; anything else means the realm cannot be trusted. */
function readableReply(data: unknown): GeographicSkyWorkerResponse | null {
	if (typeof data !== 'object' || data === null) return null;
	const message = data as Record<string, unknown>;
	if (message.kind === 'held')
		return Array.isArray(message.recipeKeys) ? (data as GeographicSkyWorkerResponse) : null;
	if (message.kind === 'gpu-wanted' || message.kind === 'gpu-returned')
		return data as GeographicSkyWorkerResponse;
	if (typeof message.id !== 'number' || typeof message.ok !== 'boolean') return null;
	if (message.kind === 'installed') return data as GeographicSkyWorkerResponse;
	if (message.kind !== undefined && message.kind !== 'evaluated') return null;
	if (message.ok && (typeof message.product !== 'object' || message.product === null)) return null;
	return data as GeographicSkyWorkerResponse;
}

/**
 * The scheduler's own evaluation worker. Every request it sends ends: with the
 * realm's reply, or, when the realm errors, sends a reply it cannot read, or
 * does not reply within its timeout, by abandoning that realm. Abandoning
 * terminates the worker, rejects every evaluation in flight (each then runs on
 * this thread, as a labelled preview: this realm holds no directional table)
 * and settles every installation as `unreachable`; `onBroken` tells the
 * scheduler so it stops preparing tables nobody can hold. `onHeld` reports the
 * tables the realm holds after it found one by itself (`directional-tables.ts`).
 */
function createWorkerEvaluator(
	onBroken: () => void,
	onHeld: (recipeKeys: readonly string[]) => void,
): OwnedEvaluator {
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
		const inflight = new Map<number, Inflight>();
		/** Installs awaiting the realm's acknowledgement. */
		const installs = new Map<number, PendingInstall>();
		let workerBroken = false;
		let disposed = false;
		let ledger: ReturnType<ReturnType<typeof pageCapacity>['join']> | null = null;
		/** Gives back the device that the realm was lent. */
		let endLoan = () => {};
		const settleAll = (reason: string) => {
			endLoan();
			for (const entry of inflight.values()) {
				clearTimeout(entry.timer);
				entry.reject(new Error(reason));
			}
			inflight.clear();
			for (const install of installs.values()) {
				clearTimeout(install.timer);
				install.settle('unreachable');
			}
			installs.clear();
		};
		const abandonRealm = (reason: string) => {
			if (workerBroken || disposed) return;
			workerBroken = true;
			worker.terminate();
			settleAll(reason);
			onBroken();
		};
		worker.onmessage = (event: MessageEvent<unknown>) => {
			const message = readableReply(event.data);
			if (message === null) {
				abandonRealm('unreadable geographic sky worker reply');
				return;
			}
			if (message.kind === 'gpu-wanted' || message.kind === 'gpu-returned') {
				endLoan();
				endLoan = () => {};
				if (message.kind === 'gpu-wanted')
					endLoan = borrowDevice((port) =>
						worker.postMessage(
							{ kind: 'gpu-device', port } satisfies GeographicSkyWorkerRequest,
							port ? [port] : [],
						),
					);
				return;
			}
			if (message.kind === 'held') {
				onHeld(message.recipeKeys);
				return;
			}
			if (message.kind === 'installed') {
				const install = installs.get(message.id);
				if (install === undefined) return;
				installs.delete(message.id);
				clearTimeout(install.timer);
				install.settle(message.ok ? 'installed' : 'rejected');
				return;
			}
			const entry = inflight.get(message.id);
			if (entry === undefined) return;
			inflight.delete(message.id);
			clearTimeout(entry.timer);
			if (!message.ok) {
				entry.reject(new Error(message.error));
				return;
			}
			try {
				const { field, ...rest } = message.product;
				entry.resolve({ ...rest, field: rehydrateSkyRadianceMap(field) });
			} catch (error) {
				entry.reject(error);
			}
		};
		worker.onmessageerror = () => abandonRealm('unreadable geographic sky worker reply');
		worker.onerror = (event) => abandonRealm(event.message || 'geographic sky worker error');
		return {
			workerBacked: true,
			installDirectional(recipe, blocks) {
				if (workerBroken || disposed) return Promise.resolve('unreachable');
				nextId += 1;
				const id = nextId;
				const request: GeographicSkyWorkerRequest = { kind: 'directional', id, recipe, blocks };
				const transfer = blocks.flatMap((b) => [b.moments.buffer, b.groundIrradiance.buffer]);
				return new Promise<DirectionalInstallOutcome>((settle) => {
					const timer = setTimeout(
						() => abandonRealm('geographic sky worker did not acknowledge an installation'),
						INSTALL_ACK_TIMEOUT_MS,
					);
					installs.set(id, { settle, timer });
					try {
						worker.postMessage(request, transfer);
					} catch {
						clearTimeout(timer);
						installs.delete(id);
						settle('unreachable');
					}
				});
			},
			evaluate(sky, quality) {
				// Strip Svelte $state proxies before structuredClone across the worker boundary.
				const plainSky = JSON.parse(JSON.stringify(sky)) as SceneGeographicSky;
				if (workerBroken || disposed) return defaultAsyncEvaluate(plainSky, quality);
				nextId += 1;
				const id = nextId;
				// The worker may have to solve the sky's table on the GPU. The page has the ledger, so room for
				// that is set aside here until the answer is back; without it the table comes from the CPU.
				ledger ??= pageCapacity().join();
				const room = ledger.capacity.reserve(
					'geographic-sky',
					{ gpu: DIRECTIONAL_GPU_BYTES, cpu: 0 },
					'job-scratch',
				);
				const request: GeographicSkyWorkerRequest = {
					id,
					sky: plainSky,
					quality,
					gpu: room !== null,
				};
				return new Promise<GeographicOpticalProduct>((resolve, reject) => {
					const timer = setTimeout(
						() => abandonRealm('geographic sky worker did not reply'),
						EVALUATION_REPLY_TIMEOUT_MS,
					);
					inflight.set(id, { resolve, reject, timer });
					try {
						worker.postMessage(request);
					} catch (error) {
						clearTimeout(timer);
						inflight.delete(id);
						reject(error);
					}
				})
					.finally(() => room?.release())
					.catch(() => {
						if (disposed) throw new Error('geographic sky worker disposed');
						abandonRealm('geographic sky worker evaluation failed');
						return defaultAsyncEvaluate(plainSky, quality);
					});
			},
			dispose() {
				disposed = true;
				worker.terminate();
				settleAll('geographic sky worker disposed');
				ledger?.leave();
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
		readonly install: DirectionalInstall;
	};
}): GeographicSkyScheduler {
	const owned = options?.evaluate ? null : createWorkerEvaluator(onRealmLost, onRealmHolds);
	const evaluate = options?.evaluate ?? owned!.evaluate;
	const workerBacked = owned?.workerBacked ?? false;
	const install = options?.directional?.install ?? owned?.installDirectional ?? null;
	/**
	 * Recipe keys whose directional table the evaluator's realm holds, in install
	 * order: mirrors that realm's first-in eviction (`DIRECTIONAL_CACHE_MAX`), so
	 * an evicted recipe is again a preview that prepares, never a stale label.
	 */
	const directionalKeys = new Set<string>();
	/** Prepared tables sent to the realm and not yet acknowledged. */
	const installing = new Set<string>();
	/** Recipes whose table the realm refused: preparing them again would repeat the failure. */
	const rejectedKeys = new Set<string>();
	/** The realm is unreachable: preparing anything more would only repeat work. */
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

	/**
	 * The evaluation realm was abandoned: the tables it held are gone and nothing
	 * can be installed, so every later product is the labelled preview from this
	 * thread, and preparation stops.
	 */
	function onRealmLost(): void {
		installRefused = true;
		directionalKeys.clear();
		installing.clear();
		preparation?.abandon();
	}

	/** The realm's own list replaces the mirror; both name its tables in eviction order. */
	function onRealmHolds(recipeKeys: readonly string[]): void {
		directionalKeys.clear();
		for (const key of recipeKeys) directionalKeys.add(key);
	}

	function onDirectionalReady(recipe: EarthRecipe, blocks: MsBandSolution[]): void {
		if (disposed || install === null) return;
		const key = recipeKeyOf(recipe);
		installing.add(key);
		void install(recipe, blocks).then((outcome) => {
			installing.delete(key);
			if (disposed) return;
			if (outcome === 'unreachable') installRefused = true;
			if (outcome === 'rejected') rejectedKeys.add(key);
			if (outcome !== 'installed') return;
			// Acknowledged in install order, so this mirrors the realm's eviction.
			directionalKeys.delete(key);
			while (directionalKeys.size >= DIRECTIONAL_CACHE_MAX)
				directionalKeys.delete(directionalKeys.values().next().value as string);
			directionalKeys.add(key);
			const current = latest;
			if (current === null || recipeKeyOf(earthRecipeOf(current.sky)) !== key) return;
			upgrades += 1;
			request(current.sky, current.quality, current.onResult);
		});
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

	/** Whether a recipe still needs its table: not held, installing or refused. */
	function needsPreparation(key: string): boolean {
		return (
			!installRefused && !directionalKeys.has(key) && !installing.has(key) && !rejectedKeys.has(key)
		);
	}

	function prepareFor(sky: SceneGeographicSky): void {
		const recipe = earthRecipeOf(sky);
		if (preparation !== null && needsPreparation(recipeKeyOf(recipe))) preparation.prepare(recipe);
	}

	/**
	 * A request for another recipe supersedes the running job at once: it prepares
	 * the new recipe, or only abandons the job when the new one needs no table.
	 */
	function switchPreparation(sky: SceneGeographicSky): void {
		const running = preparation?.runningKey;
		if (preparation == null || running == null) return;
		const recipe = earthRecipeOf(sky);
		const key = recipeKeyOf(recipe);
		if (running === key) return;
		if (needsPreparation(key)) preparation.prepare(recipe);
		else preparation.abandon();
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
			// A cleared Sky: no later table may upgrade (resurrect) the cancelled request.
			latest = null;
			preparation?.abandon();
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
