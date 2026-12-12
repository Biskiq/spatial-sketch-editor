/**
 * Asynchronous preparation of the E1 directional atmosphere (recipe level).
 *
 * The directional multiple-scattering table takes seconds to solve, so it is
 * prepared in a small pool of dedicated workers, one band block each, while
 * the World keeps evaluating instants with the labelled isotropic preview.
 * Contract:
 * - one recipe at a time, latest-only: a newer recipe abandons the older job
 *   (its busy workers are terminated, so no stale block is ever delivered);
 * - bounded residency: at most `poolSize` workers exist, only while a job
 *   runs; they are terminated when it completes, fails or is abandoned;
 * - a recipe whose preparation failed is not retried until a different recipe
 *   has been requested (the product stays an explicitly unqualified preview).
 * Instants never wait on this: the camera, the time dial and exposure only
 * read tables that already exist.
 */

import { createSpectralMedium, type EarthRecipe } from '$lib/render/atmosphere/spectral/medium';
import type { MsBandSolution } from '$lib/render/atmosphere/spectral/ms-chords';
import { directionalBlocks } from '$lib/render/atmosphere/spectral/ms-recipe';
import { worldBasis } from '$lib/render/atmosphere/spectral/world';
import type {
	AtmospherePreparationRequest,
	AtmospherePreparationResponse,
} from './atmosphere-preparation.worker';

export type DirectionalPreparationStats = {
	readonly supported: boolean;
	readonly started: number;
	readonly completed: number;
	readonly abandoned: number;
	readonly failed: number;
	readonly liveWorkers: number;
	readonly peakWorkers: number;
	readonly lastDurationMs: number;
	/** The running job's band blocks solved and in all (0 and 0 when idle). */
	readonly blocksDone: number;
	readonly blocksTotal: number;
	/**
	 * Steps the running job's workers have solved so far: first-order radii and
	 * later scattering orders. It advances every fraction of a second within a block.
	 */
	readonly stepsSolved: number;
};

export type DirectionalPreparation = {
	/** Prepare the recipe's table unless it is ready, running or failed. */
	prepare(recipe: EarthRecipe): void;
	/** Abandon the running job, if any (a cleared Sky; an installed recipe requested again). */
	abandon(): void;
	/** The recipe whose job is running, if any. */
	readonly runningKey: string | null;
	stats(): DirectionalPreparationStats;
	dispose(): void;
};

export type DirectionalReady = (recipe: EarthRecipe, blocks: MsBandSolution[]) => void;

type WorkerLike = Pick<Worker, 'postMessage' | 'terminate'> & {
	onmessage: ((event: MessageEvent<AtmospherePreparationResponse>) => void) | null;
	onerror: ((event: ErrorEvent) => void) | null;
	onmessageerror?: ((event: MessageEvent) => void) | null;
};

/** A worker that reports no step and no result for this long fails its job (a silently dead worker). */
export const PREPARATION_BLOCK_TIMEOUT_MS = 300_000;

export function recipeKeyOf(recipe: EarthRecipe): string {
	return createSpectralMedium(recipe, worldBasis()).recipeKey;
}

function defaultPoolSize(): number {
	const cores = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency ?? 2) : 2;
	return Math.max(1, Math.min(4, cores - 2));
}

function defaultWorker(): WorkerLike | null {
	if (typeof Worker === 'undefined') return null;
	try {
		return new Worker(new URL('./atmosphere-preparation.worker.ts', import.meta.url), {
			type: 'module',
		}) as WorkerLike;
	} catch {
		return null;
	}
}

type Job = {
	readonly key: string;
	readonly recipe: EarthRecipe;
	readonly queue: number[][];
	readonly results: MsBandSolution[];
	readonly total: number;
	readonly startedAt: number;
	steps: number;
};

export function createDirectionalPreparation(options: {
	readonly onReady: DirectionalReady;
	readonly poolSize?: number;
	readonly createWorker?: () => WorkerLike | null;
	readonly blockTimeoutMs?: number;
}): DirectionalPreparation {
	const blockTimeoutMs = options.blockTimeoutMs ?? PREPARATION_BLOCK_TIMEOUT_MS;
	const watchdogs = new Map<WorkerLike, ReturnType<typeof setTimeout>>();
	const poolSize = options.poolSize ?? defaultPoolSize();
	const createWorker = options.createWorker ?? defaultWorker;
	let supported = createWorker !== defaultWorker || typeof Worker !== 'undefined';
	const workers = new Set<WorkerLike>();
	let job: Job | null = null;
	let failedKey: string | null = null;
	let nextId = 0;
	let disposed = false;
	let started = 0;
	let completed = 0;
	let abandoned = 0;
	let failed = 0;
	let peakWorkers = 0;
	let lastDurationMs = 0;

	function release(): void {
		for (const timer of watchdogs.values()) clearTimeout(timer);
		watchdogs.clear();
		for (const worker of workers) worker.terminate();
		workers.clear();
	}

	function abandonRunning(): void {
		if (job === null) return;
		abandoned += 1;
		job = null;
		release();
	}

	function fail(): void {
		if (job === null) return;
		failed += 1;
		failedKey = job.key;
		job = null;
		release();
	}

	function feed(worker: WorkerLike): void {
		const current = job;
		if (current === null) return;
		const bands = current.queue.shift();
		if (bands === undefined) {
			clearTimeout(watchdogs.get(worker));
			watchdogs.delete(worker);
			workers.delete(worker);
			worker.terminate();
			return;
		}
		nextId += 1;
		const request: AtmospherePreparationRequest = { id: nextId, recipe: current.recipe, bands };
		const arm = () => {
			clearTimeout(watchdogs.get(worker));
			watchdogs.set(
				worker,
				setTimeout(() => {
					if (job === current) fail();
				}, blockTimeoutMs),
			);
		};
		arm();
		worker.onmessage = (event) => {
			if (job !== current) return;
			const message = event.data as AtmospherePreparationResponse | null | undefined;
			// An unreadable reply fails the job at once rather than at the watchdog.
			if (typeof message !== 'object' || message === null) {
				fail();
				return;
			}
			if ('progress' in message) {
				current.steps += 1;
				arm();
				return;
			}
			clearTimeout(watchdogs.get(worker));
			watchdogs.delete(worker);
			if (
				!('ok' in message) ||
				message.ok !== true ||
				typeof message.solution !== 'object' ||
				message.solution === null
			) {
				fail();
				return;
			}
			current.results.push(message.solution);
			if (current.results.length === current.total) {
				completed += 1;
				lastDurationMs = now() - current.startedAt;
				job = null;
				release();
				options.onReady(current.recipe, current.results);
				return;
			}
			feed(worker);
		};
		worker.onerror = () => {
			if (job === current) fail();
		};
		worker.onmessageerror = () => {
			if (job === current) fail();
		};
		try {
			worker.postMessage(request);
		} catch {
			// An uncloneable request would otherwise leave the job waiting forever.
			fail();
		}
	}

	return {
		prepare(recipe) {
			if (disposed || !supported) return;
			const key = recipeKeyOf(recipe);
			if (job?.key === key || failedKey === key) return;
			abandonRunning();
			failedKey = null;
			const medium = createSpectralMedium(recipe, worldBasis());
			const queue = directionalBlocks(medium);
			job = { key, recipe, queue, results: [], total: queue.length, startedAt: now(), steps: 0 };
			started += 1;
			const count = Math.min(poolSize, queue.length);
			for (let i = 0; i < count; i += 1) {
				const worker = createWorker();
				if (worker === null) {
					supported = false;
					job = null;
					release();
					return;
				}
				workers.add(worker);
			}
			peakWorkers = Math.max(peakWorkers, workers.size);
			for (const worker of [...workers]) feed(worker);
		},
		abandon: abandonRunning,
		get runningKey() {
			return job?.key ?? null;
		},
		stats() {
			return {
				supported,
				started,
				completed,
				abandoned,
				failed,
				liveWorkers: workers.size,
				peakWorkers,
				lastDurationMs,
				blocksDone: job?.results.length ?? 0,
				blocksTotal: job?.total ?? 0,
				stepsSolved: job?.steps ?? 0,
			};
		},
		dispose() {
			disposed = true;
			job = null;
			release();
		},
	};
}

function now(): number {
	return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
