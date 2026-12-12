/**
 * E1 asynchronous directional preparation: bounded worker residency,
 * latest-only abandonment, no retry storm after failure, and the scheduler's
 * preview → directional upgrade without the instant ever waiting on it.
 */
import { describe, expect, it, vi } from 'vitest';
import { geographicSkyFrom } from '@portfolio/project-model/units';
import { createDirectionalPreparation, recipeKeyOf } from '$lib/render/atmosphere-preparation';
import type {
	AtmospherePreparationRequest,
	AtmospherePreparationResponse,
} from '$lib/render/atmosphere-preparation.worker';
import { NATURAL_EARTH_RECIPE, type EarthRecipe } from '$lib/render/atmosphere/spectral/medium';
import type { MsBandSolution } from '$lib/render/atmosphere/spectral/ms-chords';
import { earthRecipeOf, type GeographicOpticalProduct } from '$lib/render/geographic-environment';
import { createGeographicSkyScheduler } from '$lib/render/geographic-sky-scheduler';
import { DIRECTIONAL_CACHE_MAX } from '$lib/render/atmosphere/spectral/world';

class FakeWorker {
	static live = new Set<FakeWorker>();
	onmessage: ((event: MessageEvent<AtmospherePreparationResponse>) => void) | null = null;
	onerror: ((event: ErrorEvent) => void) | null = null;
	request: AtmospherePreparationRequest | null = null;
	constructor() {
		FakeWorker.live.add(this);
	}
	postMessage(request: AtmospherePreparationRequest): void {
		this.request = request;
	}
	terminate(): void {
		FakeWorker.live.delete(this);
	}
	/** Complete the current block (or fail it). */
	reply(ok = true): void {
		const request = this.request!;
		this.request = null;
		const solution = { bands: request.bands } as unknown as MsBandSolution;
		this.onmessage?.({
			data: ok ? { id: request.id, ok: true, solution, ms: 1 } : { id: request.id, ok: false, error: 'x' },
		} as MessageEvent<AtmospherePreparationResponse>);
	}
}

const busy = () => [...FakeWorker.live].filter((w) => w.request !== null);
const hazy: EarthRecipe = { ...NATURAL_EARTH_RECIPE, aerosolOpticalDepth: 0.6 };

describe('E1 directional preparation pool', () => {
	it('bounds its workers, completes once and releases every worker', () => {
		FakeWorker.live.clear();
		const ready: [EarthRecipe, MsBandSolution[]][] = [];
		const prep = createDirectionalPreparation({
			poolSize: 2,
			createWorker: () => new FakeWorker(),
			onReady: (recipe, blocks) => ready.push([recipe, blocks]),
		});
		prep.prepare(NATURAL_EARTH_RECIPE);
		prep.prepare(NATURAL_EARTH_RECIPE); // idempotent while running
		expect(FakeWorker.live.size).toBe(2);
		while (busy().length > 0) busy()[0]!.reply();
		expect(ready).toHaveLength(1);
		expect(ready[0]![1].flatMap((b) => b.bands).sort((a, b) => a - b)).toEqual([...Array(12).keys()]);
		expect(FakeWorker.live.size).toBe(0);
		expect(prep.stats()).toMatchObject({ started: 1, completed: 1, liveWorkers: 0, peakWorkers: 2 });
	});

	it('abandons an older recipe for the latest, delivering no stale blocks', () => {
		FakeWorker.live.clear();
		const ready: string[] = [];
		const prep = createDirectionalPreparation({
			poolSize: 3,
			createWorker: () => new FakeWorker(),
			onReady: (recipe) => ready.push(recipeKeyOf(recipe)),
		});
		prep.prepare(NATURAL_EARTH_RECIPE);
		const stale = busy();
		prep.prepare(hazy);
		for (const w of stale) w.reply(); // terminated workers' late replies
		expect(prep.stats().abandoned).toBe(1);
		expect(FakeWorker.live.size).toBe(3);
		while (busy().length > 0) busy()[0]!.reply();
		expect(ready).toEqual([recipeKeyOf(hazy)]);
		expect(FakeWorker.live.size).toBe(0);
	});

	it('stops after a failure and does not retry the same recipe', () => {
		FakeWorker.live.clear();
		const prep = createDirectionalPreparation({
			poolSize: 2,
			createWorker: () => new FakeWorker(),
			onReady: () => {},
		});
		prep.prepare(NATURAL_EARTH_RECIPE);
		busy()[0]!.reply(false);
		expect(FakeWorker.live.size).toBe(0);
		prep.prepare(NATURAL_EARTH_RECIPE);
		expect(prep.stats()).toMatchObject({ started: 1, failed: 1, liveWorkers: 0 });
		prep.prepare(hazy);
		expect(prep.stats().started).toBe(2);
		prep.dispose();
		expect(FakeWorker.live.size).toBe(0);
	});

	it('fails the job (no silent wait) when a request cannot be posted', () => {
		FakeWorker.live.clear();
		const prep = createDirectionalPreparation({
			poolSize: 2,
			createWorker: () =>
				Object.assign(new FakeWorker(), {
					postMessage() {
						throw new DOMException('uncloneable', 'DataCloneError');
					},
				}),
			onReady: () => {},
		});
		prep.prepare(NATURAL_EARTH_RECIPE);
		expect(prep.stats()).toMatchObject({ failed: 1, liveWorkers: 0 });
		expect(prep.runningKey).toBeNull();
	});

	it('fails the job when a worker goes silent or a reply cannot be read', () => {
		vi.useFakeTimers();
		try {
			FakeWorker.live.clear();
			const silent = createDirectionalPreparation({
				poolSize: 1,
				blockTimeoutMs: 1000,
				createWorker: () => new FakeWorker(),
				onReady: () => {},
			});
			silent.prepare(hazy);
			busy()[0]!.reply();
			vi.advanceTimersByTime(999);
			expect(silent.stats().failed).toBe(0);
			vi.advanceTimersByTime(1);
			expect(silent.stats()).toMatchObject({ failed: 1, liveWorkers: 0 });
			expect(silent.runningKey).toBeNull();

			const garbled = createDirectionalPreparation({
				poolSize: 1,
				createWorker: () => new FakeWorker(),
				onReady: () => {},
			});
			garbled.prepare(hazy);
			const worker = busy()[0]! as FakeWorker & { onmessageerror?: (event: MessageEvent) => void };
			expect(worker.onmessageerror).toBeTypeOf('function');
			worker.onmessageerror!({} as MessageEvent);
			expect(garbled.stats()).toMatchObject({ failed: 1, liveWorkers: 0 });
			expect(vi.getTimerCount()).toBe(0);

			// A reply that arrives but is not a response, or a result without a solution,
			// fails at once rather than waiting out the watchdog.
			for (const data of [null, 'x', { id: 1, ok: true, ms: 1 }]) {
				const malformed = createDirectionalPreparation({
					poolSize: 1,
					createWorker: () => new FakeWorker(),
					onReady: () => {
						throw new Error('a malformed reply must not complete a table');
					},
				});
				malformed.prepare(hazy);
				busy()[0]!.onmessage!({ data } as MessageEvent<AtmospherePreparationResponse>);
				expect(malformed.stats()).toMatchObject({ failed: 1, liveWorkers: 0 });
			}
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('derives a plain, cloneable recipe from reactive-looking sky state', () => {
		const sky = geographicSkyFrom({
			site: { latitude: 43.65, longitude: -79.38, elevation: 76, northBearing: 0 },
			instant: { utcSeconds: 1742487600, offsetMinutes: -240 },
		});
		const albedo = new Proxy<[number, number, number]>([0.3, 0.2, 0.1], {});
		const recipe = earthRecipeOf({ ...sky, ground: { ...sky.ground, albedo } } as typeof sky);
		expect(Array.isArray(recipe.groundAlbedo) && !Object.is(recipe.groundAlbedo, albedo)).toBe(true);
		expect(structuredClone(recipe).groundAlbedo).toEqual([0.3, 0.2, 0.1]);
	});

	it('stays an explicit preview when workers are unavailable', () => {
		const prep = createDirectionalPreparation({ createWorker: () => null, onReady: () => {} });
		prep.prepare(NATURAL_EARTH_RECIPE);
		expect(prep.stats()).toMatchObject({ supported: false, started: 1, liveWorkers: 0 });
		prep.prepare(hazy);
		expect(prep.stats().started).toBe(1);
	});
});

describe('E1 scheduler upgrade from preview to directional', () => {
	const sky = geographicSkyFrom({
		site: { latitude: 43.65, longitude: -79.38, elevation: 76, northBearing: 0 },
		instant: { utcSeconds: Math.floor(Date.UTC(2025, 5, 21, 1, 30) / 1000), offsetMinutes: -240 },
	});

	it('delivers the preview at once, prepares in the background, then re-evaluates', async () => {
		const prepared = new Set<string>();
		const evaluations: string[] = [];
		let finish: ((recipe: EarthRecipe, blocks: MsBandSolution[]) => void) | null = null;
		const installs: string[] = [];
		const scheduler = createGeographicSkyScheduler({
			evaluate: async (source, quality) => {
				const transport = prepared.has(recipeKeyOf(earthRecipeOf(source))) ? 'directional' : 'preview';
				evaluations.push(transport);
				return {
					source,
					quality,
					validity: { transport },
					field: { data: new Float32Array(0) },
					aerial: { data: new Float32Array(0) },
				} as unknown as GeographicOpticalProduct;
			},
			directional: {
				preparation: (onReady) => {
					finish = onReady;
					return createDirectionalPreparation({
						poolSize: 1,
						createWorker: () => new FakeWorker(),
						onReady,
					});
				},
				install: async (recipe) => {
					installs.push(recipeKeyOf(recipe));
					prepared.add(recipeKeyOf(recipe));
					return 'installed';
				},
			},
		});
		const delivered: string[] = [];
		scheduler.request(sky, 'full', (p) => delivered.push(p.validity.transport));
		await new Promise((r) => setTimeout(r, 0));
		expect(delivered).toEqual(['preview']);
		expect(scheduler.stats().preparation).toMatchObject({ started: 1, liveWorkers: 1 });

		// The same instant again is served from cache while preparation runs.
		scheduler.request(sky, 'full', (p) => delivered.push(p.validity.transport));
		expect(delivered).toEqual(['preview', 'preview']);
		expect(evaluations).toEqual(['preview']);

		while (busy().length > 0) busy()[0]!.reply();
		await new Promise((r) => setTimeout(r, 0));
		expect(finish).not.toBeNull();
		expect(installs).toEqual([recipeKeyOf(earthRecipeOf(sky))]);
		expect(delivered).toEqual(['preview', 'preview', 'directional']);
		expect(scheduler.stats()).toMatchObject({ upgrades: 1, directionalRecipes: 1 });
		expect(scheduler.stats().preparation).toMatchObject({ completed: 1, liveWorkers: 0 });

		// Once directional exists, the cached preview no longer satisfies a request.
		scheduler.request(sky, 'full', (p) => delivered.push(p.validity.transport));
		expect(delivered.at(-1)).toBe('directional');
		scheduler.dispose();
		expect(FakeWorker.live.size).toBe(0);
	});

	it('mirrors the evaluator realm eviction: an evicted recipe is a preview that prepares again', async () => {
		FakeWorker.live.clear();
		// The realm keeps DIRECTIONAL_CACHE_MAX tables, first in first out (installWorldDirectional).
		const realm: string[] = [];
		const scheduler = createGeographicSkyScheduler({
			evaluate: async (source, quality) =>
				({
					source,
					quality,
					validity: {
						transport: realm.includes(recipeKeyOf(earthRecipeOf(source))) ? 'directional' : 'preview',
					},
					field: { data: new Float32Array(0) },
					aerial: { data: new Float32Array(0) },
				}) as unknown as GeographicOpticalProduct,
			directional: {
				preparation: (onReady) =>
					createDirectionalPreparation({ poolSize: 1, createWorker: () => new FakeWorker(), onReady }),
				install: async (recipe) => {
					const key = recipeKeyOf(recipe);
					if (realm.length >= DIRECTIONAL_CACHE_MAX) realm.shift();
					realm.push(key);
					return 'installed';
				},
			},
		});
		const skyWith = (aod: number, t: number) => ({
			...sky,
			instant: { ...sky.instant, utcSeconds: sky.instant.utcSeconds + t },
			atmosphere: { ...sky.atmosphere, aerosolOpticalDepth: aod },
		});
		const delivered: string[] = [];
		const settle = async (next: typeof sky) => {
			scheduler.request(next, 'full', (p) => delivered.push(p.validity.transport));
			await new Promise((r) => setTimeout(r, 0));
			while (busy().length > 0) busy()[0]!.reply();
			await new Promise((r) => setTimeout(r, 0));
		};
		for (const aod of [0.1, 0.2, 0.3]) await settle(skyWith(aod, 0));
		expect(realm).toHaveLength(DIRECTIONAL_CACHE_MAX);
		expect(scheduler.stats().directionalRecipes).toBe(DIRECTIONAL_CACHE_MAX);
		// The first recipe at a new instant: its table was evicted, so it is
		// delivered as a preview and prepared again, then upgraded.
		delivered.length = 0;
		await settle(skyWith(0.1, 60));
		expect(delivered).toEqual(['preview', 'directional']);
		expect(scheduler.stats().preparation).toMatchObject({ started: 4, completed: 4 });
		scheduler.dispose();
	});

	it('a request for another recipe abandons the running job at once', async () => {
		FakeWorker.live.clear();
		const scheduler = createGeographicSkyScheduler({
			evaluate: async (source, quality) =>
				({
					source,
					quality,
					validity: { transport: 'preview' },
					field: { data: new Float32Array(0) },
					aerial: { data: new Float32Array(0) },
				}) as unknown as GeographicOpticalProduct,
			directional: {
				preparation: (onReady) =>
					createDirectionalPreparation({ poolSize: 1, createWorker: () => new FakeWorker(), onReady }),
				install: async () => 'installed',
			},
		});
		// An instant no other test uses: the realm's product cache is shared.
		const withAod = (aod: number) => ({
			...sky,
			instant: { ...sky.instant, utcSeconds: sky.instant.utcSeconds + 7_777 },
			atmosphere: { ...sky.atmosphere, aerosolOpticalDepth: aod },
		});
		scheduler.request(withAod(0.2), 'full', () => {});
		await new Promise((r) => setTimeout(r, 0));
		await new Promise((r) => setTimeout(r, 0));
		// The first preview was delivered and started preparation; it is still running.
		expect(scheduler.stats().preparation).toMatchObject({ started: 1, liveWorkers: 1 });
		scheduler.request(withAod(0.4), 'full', () => {});
		// Abandoned with the request, before the new preview arrives.
		expect(scheduler.stats().preparation).toMatchObject({ started: 2, abandoned: 1 });
		scheduler.dispose();
	});

	it('prepares a recipe once: neither a refused install nor a stale preview restarts the job', async () => {
		for (const outcome of ['rejected', 'unreachable', 'installed'] as const) {
			FakeWorker.live.clear();
			const scheduler = createGeographicSkyScheduler({
				// The realm never upgrades: every product is a preview (a refused install,
				// or a request posted before the install landed).
				evaluate: async (source, quality) =>
					({
						source,
						quality,
						validity: { transport: 'preview' },
						field: { data: new Float32Array(0) },
						aerial: { data: new Float32Array(0) },
					}) as unknown as GeographicOpticalProduct,
				directional: {
					preparation: (onReady) =>
						createDirectionalPreparation({ poolSize: 1, createWorker: () => new FakeWorker(), onReady }),
					install: async () => outcome,
				},
			});
			for (let t = 0; t < 3; t += 1) {
				scheduler.request(
					{ ...sky, instant: { ...sky.instant, utcSeconds: sky.instant.utcSeconds + t } },
					'full',
					() => {},
				);
				await new Promise((r) => setTimeout(r, 0));
				while (busy().length > 0) busy()[0]!.reply();
				await new Promise((r) => setTimeout(r, 0));
			}
			expect(scheduler.stats().preparation).toMatchObject({ started: 1, completed: 1 });
			scheduler.dispose();
		}
	});

	describe('lifecycle', () => {
		const previewOnly = async (source: typeof sky, quality: 'coarse' | 'full') =>
			({
				source,
				quality,
				validity: { transport: 'preview' },
				field: { data: new Float32Array(0) },
				aerial: { data: new Float32Array(0) },
			}) as unknown as GeographicOpticalProduct;
		/** A scheduler whose realm acknowledges installs only when the test says so. */
		function acknowledgedScheduler() {
			FakeWorker.live.clear();
			const acks: ((outcome: 'installed' | 'rejected' | 'unreachable') => void)[] = [];
			const scheduler = createGeographicSkyScheduler({
				evaluate: previewOnly,
				directional: {
					preparation: (onReady) =>
						createDirectionalPreparation({ poolSize: 1, createWorker: () => new FakeWorker(), onReady }),
					install: () => new Promise((settle) => acks.push(settle)),
				},
			});
			return { scheduler, acks };
		}
		const tick = () => new Promise((r) => setTimeout(r, 0));
		const finishBlocks = async () => {
			while (busy().length > 0) busy()[0]!.reply();
			await tick();
		};
		// Instants no other test uses: the realm's product cache is shared.
		const at = (t: number, aod = 0.1) => ({
			...sky,
			instant: { ...sky.instant, utcSeconds: sky.instant.utcSeconds + 50_000 + t },
			atmosphere: { ...sky.atmosphere, aerosolOpticalDepth: aod },
		});

		it('counts a table only once the realm acknowledges it, and never prepares it twice meanwhile', async () => {
			const { scheduler, acks } = acknowledgedScheduler();
			const delivered: string[] = [];
			scheduler.request(at(0), 'full', (p) => delivered.push(p.validity.transport));
			await tick();
			await finishBlocks();
			expect(acks).toHaveLength(1);
			// Sent, not acknowledged: no upgrade and no residency.
			expect(scheduler.stats()).toMatchObject({ upgrades: 0, directionalRecipes: 0 });
			// A further preview of the same recipe while installing does not prepare again.
			scheduler.request(at(1), 'full', () => {});
			await tick();
			expect(scheduler.stats().preparation).toMatchObject({ started: 1, liveWorkers: 0 });
			acks[0]!('installed');
			await tick();
			expect(scheduler.stats()).toMatchObject({ upgrades: 1, directionalRecipes: 1 });
			scheduler.dispose();
		});

		it('a rejected acknowledgement leaves the recipe a preview and is not retried', async () => {
			const { scheduler, acks } = acknowledgedScheduler();
			scheduler.request(at(10), 'full', () => {});
			await tick();
			await finishBlocks();
			acks[0]!('rejected');
			await tick();
			scheduler.request(at(11), 'full', () => {});
			await tick();
			expect(scheduler.stats()).toMatchObject({ upgrades: 0, directionalRecipes: 0 });
			expect(scheduler.stats().preparation).toMatchObject({ started: 1 });
			// Another recipe still prepares: only that recipe was refused.
			scheduler.request(at(12, 0.3), 'full', () => {});
			await tick();
			expect(scheduler.stats().preparation).toMatchObject({ started: 2 });
			scheduler.dispose();
		});

		it('cancellation abandons the job and a later table never resurrects the request', async () => {
			for (const when of ['preparing', 'installing'] as const) {
				const { scheduler, acks } = acknowledgedScheduler();
				const delivered: string[] = [];
				scheduler.request(at(20), 'full', (p) => delivered.push(p.validity.transport));
				await tick();
				expect(scheduler.stats().preparation).toMatchObject({ started: 1, liveWorkers: 1 });
				if (when === 'installing') await finishBlocks();
				scheduler.cancel();
				if (when === 'preparing') {
					expect(scheduler.stats().preparation).toMatchObject({ abandoned: 1, liveWorkers: 0 });
					expect(FakeWorker.live.size).toBe(0);
				} else {
					acks[0]!('installed');
					await tick();
				}
				expect(delivered).toEqual(['preview']);
				expect(scheduler.stats().upgrades).toBe(0);
				scheduler.dispose();
			}
		});

		it('reports order progress within a block, and progress keeps a long block alive', () => {
			vi.useFakeTimers();
			try {
				FakeWorker.live.clear();
				const preparation = createDirectionalPreparation({
					poolSize: 1,
					blockTimeoutMs: 1000,
					createWorker: () => new FakeWorker(),
					onReady: () => {},
				});
				preparation.prepare(NATURAL_EARTH_RECIPE);
				const worker = busy()[0]!;
				const id = worker.request!.id;
				for (let order = 1; order <= 5; order += 1) {
					vi.advanceTimersByTime(800);
					worker.onmessage?.({ data: { id, progress: order } } as MessageEvent<AtmospherePreparationResponse>);
				}
				// 4 s in all, never 1 s silent: still running, with progress to show.
				expect(preparation.stats()).toMatchObject({ failed: 0, stepsSolved: 5, blocksDone: 0 });
				expect(preparation.stats().blocksTotal).toBeGreaterThan(1);
				vi.advanceTimersByTime(1001);
				expect(preparation.stats()).toMatchObject({ failed: 1, liveWorkers: 0, stepsSolved: 0 });
				preparation.dispose();
			} finally {
				vi.useRealTimers();
			}
		});

		it('switching back to an installed recipe abandons the obsolete job', async () => {
			const { scheduler, acks } = acknowledgedScheduler();
			scheduler.request(at(30, 0.1), 'full', () => {});
			await tick();
			await finishBlocks();
			acks[0]!('installed');
			await tick();
			scheduler.request(at(30, 0.5), 'full', () => {});
			await tick();
			expect(scheduler.stats().preparation).toMatchObject({ started: 2, liveWorkers: 1 });
			expect(scheduler.stats().preparation!.blocksTotal).toBeGreaterThan(0);
			scheduler.request(at(30, 0.1), 'full', () => {});
			expect(scheduler.stats().preparation).toMatchObject({
				started: 2,
				abandoned: 1,
				liveWorkers: 0,
				blocksTotal: 0,
			});
			expect(FakeWorker.live.size).toBe(0);
			scheduler.dispose();
		});
	});
});
