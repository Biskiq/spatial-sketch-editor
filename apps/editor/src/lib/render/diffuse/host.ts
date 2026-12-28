/**
 * The retained diffuse solve hosted beside the optical scene in its worker. It owns
 * the engine, accumulates the bounds of every installed delta until a solve commits
 * them, and stops a running solve before any install mutates the scene it reads.
 */
import { bakeWeather } from '../weather/bake';
import type { OpticalScene } from '../optics/scene';
import type { Epoch, OccurrenceBoundsChange } from '../optics/types';
import {
	DiffuseEngine,
	type DiffuseCausticRequest,
	type DiffuseClosure,
	type DiffuseResult,
} from './engine';
import { sameEpoch } from '../optics/types';
import {
	evaluateCausticNavigation,
	type CausticNavigationOutcome,
	type CausticNavigationRequest,
} from '../g4/navigation-display';
import type { CausticOutcome } from '../g4/caustic-producer';
import type { DisplayLevel, DisplayRequest } from './display';
import type { Vec3 } from '../atmosphere/types';
import type { SurfaceLayout } from '../skylight/surface-layout';
import { type LiveKit, liveKitSteps, livePoints } from '../live-light/kit';
import type { PointHelp } from './point-blocks';
import type { ReadRays } from './resident-rays';
import { operatorRows } from './operator';
import { residentRows } from './resident-exchange';

/** A resolved resident caustic generation for the WS2 navigation term. */
export type CausticNavigationGeneration = {
	readonly payload: Extract<CausticOutcome, { status: 'published' }>['candidate'];
	readonly isLive: () => boolean;
};
import type { DiffuseOptions, DiffuseSources, Receiver, ReflectanceTable } from './types';
import type { OpticalCapacity } from '../optics/capacity';
import { dielectricSceneSignature } from '../optics/query';
import { worldKeyOf } from '../g4/world-objects';
import { createKeptSolves } from './kept-solves';

/** The display on screen, for which a page wants the solve itself. */
export type LiveKitRequest = {
	readonly sources: string;
	readonly level: DisplayLevel;
	readonly sites: readonly (Vec3 | null)[];
	readonly charts: SurfaceLayout | null;
	/** Of each mesh that charts are laid out for: its occurrence, or `null` for one that repeats. */
	readonly chartOwners: readonly (string | null)[];
	/** Whether the air between surfaces takes light away. */
	readonly fog: boolean;
};
export type LiveKitOutcome =
	| {
			readonly status: 'published';
			readonly epoch: Epoch;
			readonly kit: LiveKit;
	  }
	| {
			readonly status: 'refused' | 'cancelled' | 'superseded';
			readonly epoch: Epoch;
			readonly reason: string;
	  };

export type DiffuseJob = {
	options: Partial<DiffuseOptions>;
	/** Effective diffuse reflectance by drawable (Three material uuid, V1 `drawableId`). */
	reflectance: [
		string,
		{
			rho: [number, number, number];
			gloss?: [number, number, number];
			labels?: string[];
			wet?: import('@portfolio/project-model/materials').Wettable;
		},
	][];
	sources: DiffuseSources;
	receivers: Receiver[];
	gatherRays: number;
	/** Also publish per-patch arrays (Laboratory readings); a renderer needs receivers only. */
	patches?: boolean;
	/** LF display receivers to fill (Stage/Preview World illumination). */
	display?: DisplayRequest;
	/** Stage 3a opt-in Q-only caustic RHS; absent keeps ordinary D1 untouched. */
	caustic?: DiffuseCausticRequest;
};

/** What crosses the thread boundary: fresh arrays only, never the engine's retained state. */
export type DiffusePublication = Omit<DiffuseResult, 'patches'> & {
	patches: DiffuseResult['patches'] | null;
};

export type DiffuseOutcome =
	| { status: 'published'; epoch: Epoch; result: DiffusePublication }
	| { status: 'cancelled' | 'superseded'; epoch: Epoch; reason: string };

import { hurry, URGENCY, yieldBehind, yieldCooperative } from '../optics/yield';

const yieldTask = yieldCooperative;

/**
 * Buffers of a publication, for zero-copy posting. The engine returns fresh arrays
 * (it keeps its own copies of B and covered area), so transferring them never
 * detaches retained state; `retained` is checked anyway and anything shared is copied.
 */
export function resultTransfers(
	outcome: DiffuseOutcome,
	retained: ReadonlySet<ArrayBufferLike> = new Set(),
): ArrayBuffer[] {
	if (outcome.status !== 'published') return [];
	const { patches, receivers } = outcome.result;
	const arrays: ArrayBufferView[] = [
		receivers.direct,
		receivers.sky,
		receivers.bounceOne,
		receivers.remaining,
		receivers.uncertain,
	];
	if (patches) arrays.push(patches.area, patches.rho, patches.h0, patches.b, patches.withheld);
	if (patches?.send) arrays.push(patches.send);
	const caustic = outcome.result.caustic;
	if (caustic) {
		if (caustic.incident) arrays.push(caustic.incident);
		if (caustic.firstResponse) arrays.push(caustic.firstResponse);
		if (caustic.receiverFirstResponse) arrays.push(caustic.receiverFirstResponse);
	}
	const ordinary = outcome.result.ordinary;
	if (ordinary) {
		arrays.push(ordinary.b, ordinary.withheld);
		if (ordinary.receivers)
			arrays.push(
				ordinary.receivers.direct,
				ordinary.receivers.sky,
				ordinary.receivers.bounceOne,
				ordinary.receivers.remaining,
				ordinary.receivers.uncertain,
			);
	}
	const display = outcome.result.display;
	if (display) {
		arrays.push(display.irradiance);
		if (display.weather?.fog) arrays.push(display.weather.fog.data);
		if (display.weather?.rain) arrays.push(display.weather.rain.data);
		if (display.surface) arrays.push(display.surface.values);
		if (display.direct) {
			arrays.push(display.direct.irradiance);
			if (display.direct.surface) arrays.push(display.direct.surface.values);
		}
		if (display.components)
			arrays.push(
				display.components.sky,
				display.components.bounceOne,
				display.components.remaining,
				display.components.direct,
			);
		if (display.components?.directTotal) arrays.push(display.components.directTotal);
	}
	const out = new Set<ArrayBuffer>();
	for (const array of arrays) if (!retained.has(array.buffer)) out.add(array.buffer as ArrayBuffer);
	return [...out];
}

/**
 * Materialize the matched ordinary `DiffuseResult` from a caustic-injected
 * `DiffusePublication` that retained its ordinary baseline, avoiding a second
 * D1 update when constructing `buildCausticWorldReadback`/`buildCausticLabReadback`.
 */
export function ordinaryBaselineResult(result: DiffusePublication): DiffuseResult | null {
	if (!result.patches || !result.ordinary) return null;
	const { ordinary, patches } = result;
	return {
		...result,
		status: ordinary.status,
		quality: ordinary.quality,
		solve: {
			...result.solve,
			status: ordinary.status,
			residual: ordinary.residual,
			bound: ordinary.bound,
			q: ordinary.q,
			sweeps: ordinary.sweeps,
		},
		patches: {
			keys: [...patches.keys],
			area: Float64Array.from(patches.area),
			rho: Float64Array.from(patches.rho),
			...(patches.send ? { send: Float64Array.from(patches.send) } : {}),
			h0: Float64Array.from(patches.h0),
			b: Float64Array.from(ordinary.b),
			withheld: Uint8Array.from(ordinary.withheld),
		},
		receivers: ordinary.receivers ?? result.receivers,
		labels: result.labels.filter((label) => label !== 'caustic-provisional-diagnostic'),
		caustic: undefined,
		ordinary: undefined,
	};
}

export function createDiffuseHost(
	scene: OpticalScene,
	/** Get helpers ready for the rays of an update. */
	help?: () => PointHelp,
	/** Pays for solves that are kept for a World that comes back. */
	capacity?: OpticalCapacity,
	/** Optional GPU-resident coupled D1 solver with global weighted residual certification. */
	gpuCoupledSolve?: import('./engine-types').DiffuseRequest['gpuCoupledSolve'],
) {
	let engine: DiffuseEngine | null = null;
	let optionsKey = '';
	let pending: OccurrenceBoundsChange[] = [];
	type Run = {
		id: number;
		stopped: boolean;
		restorable: boolean;
		/** The accepted world and its lights. */
		of: { readonly epoch: Epoch; readonly sources: string };
		/** Whether it adds caustic light, or only shows the light there is. */
		kind: 'coupled' | 'display' | 'other';
		/** A caustic solve of the same light went ahead of this display, which starts again after it. */
		aside: boolean;
		settled: Promise<void>;
	};
	let running: Run | null = null;
	/** Whoever is not wanted any more, also while it makes way for another. */
	const cancelled = new Set<number>();
	const open = new Set<number>();
	type Solved = {
		epoch: Epoch;
		sources: string;
		/** As the caller gave it; `surfaces` is the part that the scene reads. */
		reflectance: string;
		surfaces: string;
		quality: DiffuseResult['quality'];
		labels: readonly string[];
	};
	/** What the engine's retained solution was published for. */
	let solved: Solved | null = null;
	const kept = createKeptSolves<Solved>(capacity);

	/** What the present solve took, which is what it costs to forget it. */
	let costMs = 0;

	const yieldDisplay = () => yieldBehind(URGENCY.display);

	/** One try at a job, and whether it only made way. */
	async function attempt(
		id: number,
		epoch: Epoch,
		job: DiffuseJob,
	): Promise<{ outcome: DiffuseOutcome; aside: boolean }> {
		if (!scene.current(epoch))
			return {
				outcome: { status: 'superseded', epoch, reason: 'obsolete-acceptance' },
				aside: false,
			};
		const previousRun = running;
		// A display can wait for the end of a caustic solve, which would be lost if it were stopped.
		const kind = job.caustic ? 'coupled' : job.display ? 'display' : 'other';
		const sameLight =
			previousRun !== null &&
			sameEpoch(previousRun.of.epoch, epoch) &&
			previousRun.of.sources === job.sources.key;
		const waits = sameLight && kind !== 'coupled' && previousRun.kind === 'coupled';
		if (previousRun && !waits) {
			previousRun.stopped = true;
			previousRun.aside = sameLight && kind === 'coupled' && previousRun.kind === 'display';
		}
		let settle!: () => void;
		const token: Run = {
			id,
			stopped: false,
			restorable: false,
			of: { epoch, sources: job.sources.key },
			kind,
			aside: false,
			settled: new Promise<void>((resolve) => (settle = resolve)),
		};
		running = token;
		const outcome = await solve(token, previousRun, epoch, job).finally(() => {
			if (running === token) running = null;
			settle();
		});
		return { outcome, aside: token.aside };
	}

	async function solve(
		token: Run,
		previousRun: Run | null,
		epoch: Epoch,
		job: DiffuseJob,
	): Promise<DiffuseOutcome> {
		let helping: PointHelp | null = null;
		let unhurry: (() => void) | null = null;
		try {
			if (previousRun) await previousRun.settled;
			if (token.stopped || !scene.current(epoch))
				return {
					status: scene.current(epoch) ? 'cancelled' : 'superseded',
					epoch,
					reason: scene.current(epoch) ? 'cancelled' : 'obsolete-acceptance',
				};
			// Stage 6a · a coupled caustic solve on the very retained solve it reads
			// leaves the engine's `#state` and `#ordinary` untouched until commit;
			// keep `solved` intact so `closure()` continues returning `B_ordinary / π`
			// without aborting in-flight G3 tiles. The same holds for one more display of it.
			let previous = solved;
			// A view may list materials that no surface of the accepted scene shows.
			const shown = new Set<string | undefined>();
			for (const occurrence of scene.occurrences.values())
				for (const material of occurrence.materials) shown.add(material?.drawableId);
			const surfaces = JSON.stringify(job.reflectance.filter(([drawable]) => shown.has(drawable)));
			const key = JSON.stringify(job.options);
			let same =
				previous !== null &&
				pending.length === 0 &&
				sameEpoch(previous.epoch, epoch) &&
				previous.sources === job.sources.key &&
				previous.surfaces === surfaces &&
				key === optionsKey;
			const content = JSON.stringify([
				worldKeyOf(scene),
				dielectricSceneSignature(scene),
				job.sources.key,
				surfaces,
				key,
			]);
			// An undo brings back a World that was solved: its light stands as it was, for this epoch.
			const found = same ? null : kept.take(content);
			if (found) {
				if (!engine || key !== optionsKey) engine = new DiffuseEngine(job.options);
				optionsKey = key;
				engine.resume(found.solve);
				pending = [];
				costMs = found.costMs;
				previous = solved = {
					...found.told,
					epoch,
					reflectance: JSON.stringify(job.reflectance),
				};
				same = true;
			}
			token.restorable = same;
			if (!same) solved = null;
			if (!engine || key !== optionsKey) {
				engine = new DiffuseEngine(job.options);
				optionsKey = key;
			}
			const activeEngine = engine;
			const started = performance.now();
			const consumed = pending.length;
			const byDrawable = new Map(job.reflectance);
			const reflectance = new Map<
				string,
				ReflectanceTable extends ReadonlyMap<string, infer E> ? E : never
			>();
			for (const occurrence of scene.occurrences.values())
				for (const material of occurrence.materials) {
					const entry = material?.drawableId ? byDrawable.get(material.drawableId) : undefined;
					if (material && entry) reflectance.set(material.id, entry);
				}
			// A solve with caustic light has its helpers already.
			helping = help?.() ?? null;
			const helped = job.display || !(same || job.caustic);
			if (job.display) unhurry = hurry(URGENCY.display);
			const result = await activeEngine.update(scene, {
				...(helping && helped ? { help: helping } : {}),
				// What it goes on from is on the device, whoever asks.
				resident: helping?.display ?? null,
				// Patch arrays are only at hand in a solve.
				...(same && (job.caustic || !job.patches) ? { same } : {}),
				reflectance,
				sources: job.sources,
				receivers: job.receivers,
				changes: pending.slice(0, consumed),
				gatherRays: job.gatherRays,
				display: job.display,
				...(job.caustic
					? {
							caustic: job.caustic,
							retainOrdinaryClosure: true,
							...(gpuCoupledSolve ? { gpuCoupledSolve } : {}),
						}
					: {}),
				shouldStop: () => token.stopped || !scene.current(epoch),
				pause: job.display ? yieldDisplay : yieldTask,
			});
			if (result === 'cancelled') {
				if (
					running === token &&
					same &&
					scene.current(epoch) &&
					engine === activeEngine &&
					activeEngine.closure()
				)
					solved = previous;
				return {
					status: scene.current(epoch) ? 'cancelled' : 'superseded',
					epoch,
					reason: 'cancelled',
				};
			}
			if (result.display) {
				const wet = new Set([...reflectance].filter(([, entry]) => entry.wet).map(([id]) => id));
				if (wet.size || job.sources.fog?.length) {
					const bank = await bakeWeather(
						scene,
						job.sources,
						wet,
						job.display?.level === 'fine',
						async () => {
							await yieldTask();
							return token.stopped || !scene.current(epoch);
						},
					);
					if (!bank) return { status: 'superseded', epoch, reason: 'obsolete-weather' };
					result.display.weather = bank;
					// As the engine's own uncertain rays: counted as occluded, never qualified.
					if (bank.uncertain) {
						result.labels = [...new Set([...result.labels, 'uncertain-rays'])].sort();
						if (result.quality === 'qualified') result.quality = 'provisional';
					}
				}
			}
			pending = pending.slice(consumed);
			const milliseconds = performance.now() - started;
			solved = {
				epoch,
				sources: job.sources.key,
				reflectance: JSON.stringify(job.reflectance),
				surfaces,
				quality: result.quality,
				labels: result.labels,
			};
			const solve = activeEngine.solve();
			if (solve) {
				costMs = same ? costMs : milliseconds;
				kept.published({ key: content, solve, told: solved, costMs });
			}
			return {
				status: 'published',
				epoch,
				result: { ...result, patches: job.patches ? result.patches : null },
			};
		} finally {
			unhurry?.();
			helping?.end();
		}
	}

	return {
		/**
		 * G3's closure: the retained solve, only when it was published for this
		 * exact accepted epoch and source key and is bounded. Anything else is
		 * null, and G3 traces its diffuse continuation instead.
		 */
		closure(
			epoch: Epoch,
			sources: string,
		): {
			closure: DiffuseClosure;
			quality: string;
			labels: readonly string[];
			reflectance: string;
		} | null {
			if (!engine || !solved || (running && !running.restorable) || !scene.current(epoch))
				return null;
			if (!sameEpoch(solved.epoch, epoch) || solved.sources !== sources) return null;
			if (solved.quality === 'invalid' || solved.quality === 'unsupported') return null;
			const closure = engine.closure();
			return closure
				? {
						closure,
						quality: solved.quality,
						labels: solved.labels,
						reflectance: solved.reflectance,
					}
				: null;
		},
		/**
		 * Stage 6a · the retained solve's patch layout for the worker caustic
		 * producer, under exactly the matching rules of `closure()`.
		 */
		patches(epoch: Epoch, sources: string) {
			if (!engine || !solved || (running && !running.restorable) || !scene.current(epoch))
				return null;
			if (!sameEpoch(solved.epoch, epoch) || solved.sources !== sources) return null;
			return engine.patchSet();
		},
		/**
		 * WS2 · evaluate the raster navigation term for one installed display
		 * layout from the retained display state and one resident generation. It
		 * never traces or solves; a released generation fails closed.
		 */
		async causticNavigation(
			epoch: Epoch,
			request: CausticNavigationRequest,
			generation: CausticNavigationGeneration,
			shouldStop: () => boolean,
		): Promise<CausticNavigationOutcome> {
			if (!scene.current(epoch))
				return { status: 'superseded', epoch, reason: 'obsolete-acceptance' };
			if (!engine || !solved || !sameEpoch(solved.epoch, epoch) || (running && !running.restorable))
				return {
					status: 'superseded',
					epoch,
					reason: 'caustic-navigation-display-pending',
				};
			const kept = engine.displayRetained(request.level);
			return evaluateCausticNavigation({
				request,
				payload: generation.payload,
				display: kept ? { state: kept.state, set: kept.set } : null,
				epoch,
				isLive: () =>
					generation.isLive() ? { live: true } : { live: false, reason: 'generation-released' },
				shouldStop,
				pause: yieldTask,
			});
		},
		/** The solve and display on screen, packed for the page. It neither traces nor solves. */
		async live(
			epoch: Epoch,
			{ sources, fog, ...shown }: LiveKitRequest,
			shouldStop: () => boolean,
		): Promise<LiveKitOutcome> {
			const refused = (reason: string) => ({
				status: 'refused' as const,
				epoch,
				reason,
			});
			const fit = () =>
				engine !== null &&
				solved !== null &&
				!(running && !running.restorable) &&
				scene.current(epoch) &&
				sameEpoch(solved.epoch, epoch) &&
				solved.sources === sources;
			if (!fit()) return refused('obsolete-acceptance');
			if (fog) return refused('weather');
			const solve = engine!.live(shown.level);
			if (!solve) return refused('no-display');
			const { resident } = solve.display;
			const points: ReadonlyMap<string, ReadRays> | null = resident
				? await resident.rays.read([...new Set(livePoints(shown))])
				: solve.display.points;
			if (shouldStop() || !fit()) return refused('superseded');
			if (!points) return refused('display-rays');
			const { exchange } = solve;
			const rows = exchange
				? await residentRows(exchange, scene, solve.set, solve.options, yieldDisplay).catch(
						() => null,
					)
				: solve.rows;
			if (shouldStop() || !fit()) return refused('superseded');
			if (!rows) return refused('exchange-rays');
			const operator = await operatorRows(solve.operator);
			if (shouldStop() || !fit()) return refused('superseded');
			if (!operator) return refused('exchange-links');
			const steps = liveKitSteps({
				scene,
				...solve,
				...shown,
				operator,
				rows,
				display: { points },
			});
			let step = steps.next();
			for (let since = performance.now(); !step.done; step = steps.next()) {
				if (performance.now() - since < 4) continue;
				await yieldDisplay();
				if (shouldStop() || !fit()) return refused('superseded');
				since = performance.now();
			}
			return typeof step.value === 'string'
				? refused(step.value)
				: { status: 'published', epoch, kit: step.value };
		},
		/** Whether a D1 job is running (the caustic producer awaits `waitUntilIdle`). */
		busy: () => running !== null,
		/**
		 * Await completion of the currently running D1 job without polling (WS5/C4).
		 * Resolves early as `false` if `shouldStop()` becomes true before settle.
		 */
		async waitUntilIdle(shouldStop?: () => boolean): Promise<boolean> {
			while (running !== null) {
				if (shouldStop?.()) return false;
				const current = running;
				if (!current) break;
				await current.settled;
				if (shouldStop?.()) return false;
			}
			return true;
		},
		/** Called before an install touches the scene. */
		interrupt() {
			if (running) running.stopped = true;
		},
		installed(bounds: readonly OccurrenceBoundsChange[]) {
			pending.push(...bounds);
		},
		/** A failed install leaves no trustworthy retained dependency. */
		reset() {
			if (running) running.stopped = true;
			engine = null;
			solved = null;
			pending = [];
			kept.release();
		},
		/** Solves kept for Worlds that may come back, and how often one did. */
		kept: () => kept.stats(),
		/** Forget them all: the next World is solved anew. */
		release: () => kept.release(),
		/** Buffers the engine keeps for the next warm update (never transferred). */
		retained: (): ReadonlySet<ArrayBufferLike> => engine?.retainedBuffers() ?? new Set(),
		cancel(id: number) {
			if (open.has(id)) cancelled.add(id);
			if (running?.id === id) running.stopped = true;
		},
		async run(id: number, epoch: Epoch, job: DiffuseJob): Promise<DiffuseOutcome> {
			// A newer display is wanted instead of one that has made way.
			if (!job.caustic) for (const older of open) cancelled.add(older);
			open.add(id);
			try {
				for (;;) {
					const { outcome, aside } = await attempt(id, epoch, job);
					if (outcome.status !== 'cancelled' || !aside || cancelled.has(id)) return outcome;
				}
			} finally {
				open.delete(id);
				cancelled.delete(id);
			}
		},
	};
}
