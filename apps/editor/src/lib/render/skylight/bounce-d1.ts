/**
 * D1 in the LF6 slot: the World's optical worker solves multibounce diffuse
 * transport on V1 and fills LF's display bank (sky plus every diffuse reflection),
 * coarse first, on either backend. It keeps LF6's stage contract (bounce-stage.ts):
 * same keys and producer hooks, LF5 direct sky as the fallback, LF3 waiting on the
 * settled product, and nothing it publishes read back by its own sources.
 */
import { films } from '../resources/craft-surface-tsl';
import { weatherScenes } from '../weather/playback';
import { DataUtils, type Object3D, type Scene } from 'three';
import { perfMarksEnabled, perfResult } from '$lib/platform/perf-marks';
import type { CanvasRendererState } from '../renderer-context';
import { bounceKey } from './bounce-key';
import { participants as readParticipants } from './participants';
import type { createSkylightReceiver } from './receiver';
import { participantReflectance, punctualSources } from '../diffuse/binding';
import type { DisplayLevel, DisplayProduct } from '../diffuse/display';
import { preflightDiffuseEnvelope, type MemoryLedger } from '../diffuse/memory';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { DiffuseJob, DiffuseOutcome, LiveKitOutcome, LiveKitRequest } from '../diffuse/host';
import type { DiffuseOptions } from '../diffuse/types';
import type { GeographicOpticalProduct } from '../geographic-environment';
import type { Site } from './atlas';
import type { SiteGrid } from './sampling';
import type { SkyInput } from './atlas';
import type { SurfaceVisibility } from './surface-field';
import type { SurfaceLayout } from './surface-layout';
import type { Vec3 } from '../atmosphere/types';
import { fieldFromDisplay } from '../illumination/display-field';
import type { IlluminationField } from '../illumination/field';
import type { LiveLight, LiveScene } from '../live-light/stage';
import { surfacesOf } from '../live-light/surfaces';

export type DiffuseClient = {
	diffuse(job: DiffuseJob, signal?: AbortSignal): Promise<DiffuseOutcome>;
	/** The solve on screen, packed so that the page can follow its lamps. */
	liveKit?(job: LiveKitRequest, signal?: AbortSignal): Promise<LiveKitOutcome>;
	/** Accepted World epoch, when the client exposes one; D1 settles bind to it. */
	epoch?(): unknown;
};

/** The display layout currently installed in the D1 raster bank (WS2 navigation key). */
export type D1DisplayLayout = {
	readonly level: DisplayLevel;
	/** Unique per display publication; coarse and fine have different keys. */
	readonly layoutKey: string;
	readonly sites: readonly (Vec3 | null)[];
	readonly charts: SurfaceLayout | null;
};

export type D1Stats = {
	level: DisplayLevel;
	/** Only the display is new: the solution is the one before. */
	reused: boolean;
	/** `qualified` only when converged with no label (diffuse/engine.ts). */
	quality: string;
	status: string;
	labels: string[];
	rays: number;
	recast: number;
	retained: number;
	solveMs: number;
	displayMs: number;
	retainedBytes: number;
	/** Worker byte ledger of this level's update (diffuse/memory.ts). */
	memory: MemoryLedger | null;
	/**
	 * The settled direct install in this level's bank: which raster previews it
	 * replaces, samples retained and recast, and any withheld preview.
	 */
	direct: DisplayProduct['stats']['direct'] | null;
};

export type D1Level =
	| { status: 'refused'; reason: string }
	| { status: 'withheld'; reason: string; stats: D1Stats }
	/** Unbounded or non-finite: never displayed. */
	| { status: 'invalid'; reason: string; stats: D1Stats }
	/** `certified`: the solve converged (labels may still make it provisional). */
	| { status: 'published'; display: DisplayProduct; stats: D1Stats; certified: boolean };

/** The job inputs that stay fixed across one run's levels. */
export function d1InputsFrom(
	world: Scene,
	entries: ReturnType<typeof readParticipants>,
	sites: readonly ({
		readonly origin: import('../atmosphere/types').Vec3;
		readonly active: boolean;
	} | null)[],
	grid: SiteGrid | null,
	surface: SurfaceVisibility | undefined,
	optical: {
		readonly sky: SkyInput | null;
		readonly skyIrradiance?: import('../atmosphere/types').Vec3;
		readonly key: string;
	},
) {
	const punctual = punctualSources(world);
	return {
		grid,
		sky: optical.sky,
		punctual,
		reflectance: participantReflectance(entries).table,
		reflectanceKey: participantReflectance(entries).key,
		sources: {
			sky: optical.sky,
			fog: weatherScenes.get(world)?.volumes,
			skyIrradiance: optical.skyIrradiance ?? [0, 0, 0],
			lights: punctual.lights,
			key: `${optical.key}#${punctual.key}`,
		},
		sites: sites.map((site) => (site && site.active ? site.origin : null)),
		charts: surface
			? {
					charts: surface.charts,
					ranges: surface.ranges,
					samples: surface.samples,
					capacity: surface.capacity,
					omitted: surface.omitted,
					trimmed: surface.trimmed,
					coarseLevel: surface.coarseLevel,
					pages: surface.pages,
				}
			: null,
	};
}

/** Names the places that a display has light for. Another sky often leaves them as they are. */
const layoutKey = ({
	grid,
	sites,
	charts,
}: Pick<ReturnType<typeof d1Inputs>, 'grid' | 'sites' | 'charts'>): string =>
	JSON.stringify([
		grid && [grid.origin, grid.dimensions, grid.spacing],
		sites.map((site) => (site ? 1 : 0)).join(''),
		charts && [
			charts.samples,
			charts.capacity,
			charts.omitted,
			charts.trimmed,
			charts.coarseLevel,
			charts.pages,
			[...charts.ranges],
		],
	]);

export function d1Inputs(
	world: Scene,
	entries: ReturnType<typeof readParticipants>,
	sites: readonly Site[],
	surface: SurfaceVisibility | undefined,
	product: GeographicOpticalProduct,
	direct: string,
	grid: SiteGrid | null = null,
) {
	const { sample: _sample, ...field } = product.field;
	return d1InputsFrom(world, entries, sites, grid, surface, {
		sky: { field },
		skyIrradiance: product.skyIrradiance,
		key: direct,
	});
}

/**
 * Mean decoded value of a display bank's lattice texels: a surface-independent
 * magnitude a detached Preview and the Stage can compare for one World (perf
 * records only).
 */
export function bankMean(display: DisplayProduct): number {
	let sum = 0;
	for (const h of display.irradiance) sum += DataUtils.fromHalfFloat(h);
	return display.irradiance.length ? (sum * 2 ** -display.exponent) / display.irradiance.length : 0;
}

/**
 * D3 production mixture. The Hall exchange-only qualification uses the same
 * shares, so the evidence describes the job production actually runs. Sky is
 * still sampled by the cosine baseline when the sky proposal share is zero.
 */
export const PRODUCTION_DIFFUSE_OPTIONS = {
	portals: 'auto',
	portalShare: 0.5,
	skyShare: 0,
} as const satisfies Partial<DiffuseOptions>;

export async function solveLevel(
	client: DiffuseClient,
	inputs: ReturnType<typeof d1Inputs>,
	level: DisplayLevel,
	signal: AbortSignal,
	meter?: TransportMeter,
): Promise<D1Level> {
	// C10/R9: reserve a preflight envelope before dispatching D1 work.
	const preflight = meter?.reserveBeforeDispatch?.({
		level,
		displayPoints: inputs.sites.filter(Boolean).length + (inputs.grid?.count ?? 0),
	});
	const outcome = await client.diffuse(
		{
			// D3: aperture-guided exchange sampling is the qualified production
			// proposal (`auto` = aperture-shape area; the measured histogram is opt-in). The optical
			// scene supplies the evaluated openings; a scene without openings is
			// exactly the conventional cosine producer.
			options: PRODUCTION_DIFFUSE_OPTIONS,
			reflectance: inputs.reflectance,
			sources: inputs.sources,
			receivers: [],
			gatherRays: 0,
			display: {
				level,
				sites: inputs.sites,
				charts: inputs.charts,
				sky: inputs.sky,
				components: true,
			},
		},
		signal,
	);
	if (outcome.status !== 'published') return { status: 'refused', reason: outcome.reason };
	const { result } = outcome;
	const extraLabels = preflight?.clamped ? ['display-pages-capped'] : [];
	const labels = [...new Set([...result.labels, ...inputs.punctual.labels, ...extraLabels])].sort();
	const stats: D1Stats = {
		level,
		reused: result.reused === true,
		quality:
			inputs.punctual.labels.length && result.quality === 'qualified'
				? 'provisional'
				: result.quality,
		status: result.status,
		labels,
		rays: result.work.exchange.rays + result.work.shadow.rays + (result.display?.stats.rays ?? 0),
		recast: result.display?.stats.recast ?? 0,
		retained: result.display?.stats.retained ?? 0,
		solveMs: result.work.milliseconds.solve,
		displayMs: result.work.milliseconds.display,
		retainedBytes: result.work.retainedBytes,
		memory: result.work.memory,
		direct: result.display?.stats.direct ?? null,
	};
	meter?.record(stats.memory);
	// A lossless component withheld its solution: the stage keeps LF5's direct sky.
	if (result.quality === 'invalid') return { status: 'invalid', reason: result.status, stats };
	if (result.quality === 'unsupported' || !result.display)
		return { status: 'withheld', reason: result.status, stats };
	return {
		status: 'published',
		display: result.display,
		stats,
		certified: result.status === 'converged',
	};
}

/**
 * What one solved level does to the display bank. A converged level shows. An
 * invalid (unbounded or non-finite) level never shows. A bounded unconverged coarse
 * level shows provisionally while fine runs. An unconverged or invalid fine level
 * never replaces a converged coarse product (`keep-coarse`); with none on screen
 * LF5's direct sky is the fallback.
 */
export function levelDecision(
	level: DisplayLevel,
	solved: Exclude<D1Level, { status: 'refused' }>,
	coarseCertified: boolean,
): 'show' | 'withhold' | 'skip' | 'keep-coarse' | 'fallback' {
	if (solved.status === 'withheld') return 'withhold';
	const usable = solved.status === 'published' && (level === 'coarse' || solved.certified);
	if (usable) return 'show';
	if (level === 'coarse') return 'skip';
	return coarseCertified ? 'keep-coarse' : 'fallback';
}

export type D1StageOptions = {
	readonly owner: CanvasRendererState;
	readonly receiver: ReturnType<typeof createSkylightReceiver>;
	readonly roots: () => readonly Object3D[];
	readonly scene: () => Scene | null;
	readonly surface: () => SurfaceVisibility | undefined;
	readonly current: (direct: string) => boolean;
	readonly acceptedAt: () => number;
	readonly publish: () => void;
	readonly request: () => void;
	readonly optical: DiffuseClient;
	/** Of each mesh that charts are laid out for: its occurrence, or `null` for one that repeats. */
	readonly chartOwners?: () => readonly (string | null)[];
	/** Called right before a new display is shown: surfaces that waited for it are put there now. */
	readonly land?: () => void;
	/** Follows edits from the solve on screen until the next one is there. */
	readonly live?: LiveLight | null;
	/** I2: the owner's meter of the worker's retained transport bytes. */
	readonly meter?: TransportMeter;
};

type Entries = ReturnType<typeof readParticipants>;

/**
 * Solve the light exchange before there is a place to show it, so that its rays are cast. Gives
 * what whoever traces with this light has to know of it, or null when it is not good enough.
 */
export async function solveAhead(
	client: DiffuseClient,
	inputs: ReturnType<typeof d1Inputs>,
	signal: AbortSignal,
	meter?: TransportMeter,
): Promise<Pick<D1Stats, 'labels'> | null> {
	meter?.reserveBeforeDispatch({ level: 'coarse' });
	const outcome = await client.diffuse(
		{
			options: PRODUCTION_DIFFUSE_OPTIONS,
			reflectance: inputs.reflectance,
			sources: inputs.sources,
			receivers: [],
			gatherRays: 0,
		},
		signal,
	);
	if (outcome.status !== 'published' || outcome.result.status !== 'converged') return null;
	const { labels } = outcome.result;
	return { labels: [...new Set([...labels, ...inputs.punctual.labels])].sort() };
}

/**
 * The inputs of the light that is solved, on screen or about to be: G3 traces with exactly these sources
 * and closes diffuse continuations on the solve they produced.
 */
export type D1Settled = {
	readonly serial: number;
	readonly sources: ReturnType<typeof d1Inputs>['sources'];
	readonly reflectance: ReturnType<typeof d1Inputs>['reflectance'];
	readonly labels: readonly string[];
	/** Accepted World epoch this fine level solved under (absent in tests without a client epoch). */
	readonly epochKey?: string | null;
};

let settledSerial = 0;
const settledOf = (
	inputs: ReturnType<typeof d1Inputs>,
	stats: Pick<D1Stats, 'labels'>,
	epochKey?: string | null,
): D1Settled => ({
	serial: ++settledSerial,
	sources: inputs.sources,
	reflectance: inputs.reflectance,
	labels: stats.labels,
	...(epochKey !== undefined ? { epochKey } : {}),
});

/**
 * Worker-retained D1 state in the optical capacity ledger (I2). Physical
 * transport is never refused. A transient peak (old and new state coexisting)
 * is charged and recorded as an overrun; only retained state over the limit
 * asks the owner to shed optional display detail, since shedding cannot undo a
 * peak that has already passed and would only start another rebuild.
 */
export function transportMeter(options: {
	readonly capacity: () => OpticalCapacity;
	/** A measured overrun: the owner sheds optional display detail (true when it did). */
	readonly onPressure?: () => boolean;
	/** Optional preflight amplification multiplier (C10/R9). */
	readonly preflightMultiplier?: number;
}) {
	let lease: CapacityLease | null = null;
	let shed = false;
	let lastRetained = 0;
	let lastPeak = 0;
	return {
		/**
		 * Reserve a preflight envelope before dispatching D1 work (C10/R9).
		 * If the envelope overflows, reports `clamped: true` so the caller can
		 * label the output `display-pages-capped` and apply pressure.
		 */
		reserveBeforeDispatch(input: {
			readonly level?: DisplayLevel;
			readonly displayPoints?: number;
			readonly estimatedPatches?: number;
		}): { readonly reservedBytes: number; readonly clamped: boolean } {
			const envelope = preflightDiffuseEnvelope({
				...(lastPeak > 0
					? { previousPeakBytes: lastPeak, previousRetainedBytes: lastRetained }
					: {}),
				...(input.estimatedPatches !== undefined
					? { estimatedPatches: input.estimatedPatches }
					: {}),
				...(input.displayPoints !== undefined ? { displayPoints: input.displayPoints } : {}),
				...(input.level !== undefined ? { level: input.level } : {}),
				...(options.preflightMultiplier !== undefined
					? { amplification: options.preflightMultiplier }
					: {}),
			});
			const capacity = options.capacity();
			let clamped = false;
			if (!lease || lease.released()) {
				const reserved = capacity.reserve(
					'd1-transport',
					{ gpu: 0, cpu: envelope.peakBytes },
					'pinned-structural',
				);
				if (reserved) {
					lease = reserved;
				} else {
					clamped = true;
					lease = capacity.require(
						'd1-transport',
						{ gpu: 0, cpu: envelope.retainedBytes },
						'pinned-structural',
					);
				}
			} else if (!lease.resize({ gpu: 0, cpu: envelope.peakBytes })) {
				clamped = true;
			}
			return { reservedBytes: lease.bytes().cpu, clamped };
		},
		record(memory: MemoryLedger | null) {
			shed = false;
			if (!memory) return;
			lastRetained = memory.retained;
			lastPeak = memory.peak;
			// Apply the same calibrated multiplier as preflight (when configured) so
			// retained D1 accounting stays consistent with preflight and α calibration.
			const amp = Math.max(1, options.preflightMultiplier ?? 1);
			const peakBytes = Math.round(memory.peak * amp);
			const retainedBytes = Math.round(memory.retained * amp);
			// The physical transport problem is required state, charged even over the limit.
			if (!lease || lease.released()) {
				lease = options.capacity().require('d1-transport', { gpu: 0, cpu: 0 }, 'pinned-structural');
			}
			lease.commit({ gpu: 0, cpu: peakBytes });
			lease.commit({ gpu: 0, cpu: retainedBytes });
			const { used, limits } = options.capacity().stats();
			const overCpu = used.cpu > limits.cpu;
			const overUnified = limits.unified !== undefined && used.gpu + used.cpu > limits.unified;
			shed = (overCpu || overUnified) && options.onPressure?.() === true;
		},
		/** The last solve shed detail: the layout it served is already replaced. */
		shed: () => shed,
		release() {
			lease?.release();
			lease = null;
			lastRetained = 0;
			lastPeak = 0;
		},
	};
}

export type TransportMeter = ReturnType<typeof transportMeter>;

export function createD1Stage(options: D1StageOptions) {
	const { receiver, roots, scene, optical } = options;
	let installed: string | null = null;
	/** A coarse publication is showing while the fine one is computed. */
	let provisional = false;
	let failed: string | null = null;
	let lastRadiance: string | null = null;
	let running = false;
	let aborted = false;
	let settled: D1Settled | null = null;
	/** The light that `settled` belongs to; it outlives the display it was first shown in. */
	let settledLight: string | null = null;
	/** Its part that names sky and lamps. */
	let settledFor: string | null = null;
	/** Rises whenever light that is being solved ahead would come too late. */
	let lightSerial = 0;
	/** The read-only presentation illumination of the display on screen. */
	let activeField: IlluminationField | null = null;
	const stats = {
		transport: 'd1' as const,
		withheld: false,
		faces: 0,
		publications: 0,
		coarse: 0,
		fine: 0,
		superseded: 0,
		/** Levels not displayed: invalid, or an unconverged fine level. */
		rejected: 0,
		cancellations: 0,
		settledMs: 0,
		displayBytes: 0,
		d1: null as D1Stats | null,
		/** The weather product the shown level installed: fog occurrences and rain amount. */
		weather: null as { fog: number; rain: number } | null,
	};

	/** LF6's key plus D1's own reflectance values (roughness, IOR, clearcoat…). */
	function radianceKey(entries: Entries = readParticipants(roots())): string | null {
		const world = scene();
		if (world === null) return null;
		return `${JSON.stringify(weatherScenes.get(world)?.volumes)}#${bounceKey(entries, world, receiver.contentKey)}#${participantReflectance(entries).key}`;
	}

	let paints: { readonly key: string; readonly table: LiveScene['reflectance'] } | null = null;
	/** The World as it is now under a sky, for the light that follows its edits. */
	const liveScene = (
		world: Scene,
		entries: Entries,
		{ field: { sample: _sample, ...field } }: GeographicOpticalProduct,
	): LiveScene => {
		const { key, table } = participantReflectance(entries);
		if (paints?.key !== key) paints = { key, table: new Map(table) };
		return {
			air: JSON.stringify(weatherScenes.get(world)?.volumes ?? null),
			surfaces: surfacesOf(entries),
			lights: punctualSources(world).lights,
			sky: { field },
			reflectance: paints.table,
		};
	};
	/** The sky of the display on screen, also while that follows an edit; null without one. */
	let shownSky: GeographicOpticalProduct | null = null;
	/** The lamps that it was solved for, or follows since. */
	let followedLamps = '';
	/**
	 * Whether the light on screen is right for the World as it stands, so that nothing but the solve
	 * for `direct` takes its place: it follows an edit, or only its places are laid out for another view.
	 */
	const holds = (direct: string): boolean =>
		shownSky !== null && (options.live?.following() === true || settledFor === direct);
	/** Goes on with the display on screen under this sky; else takes it away, or `keep`s it as it is. */
	function follow(
		entries: Entries,
		product: GeographicOpticalProduct | null,
		keep = false,
	): boolean {
		const world = scene();
		const followed =
			world !== null &&
			shownSky !== null &&
			product !== null &&
			options.live?.follow(liveScene(world, entries, product)) === true;
		if (!followed && keep) return false;
		installed = null;
		provisional = false;
		// What is on screen follows, but the light that others were given is that before the edit.
		if (followed) {
			activeField = null;
			shownSky = product;
			followedLamps = punctualSources(world).key;
		} else show(null);
		options.publish();
		return followed;
	}

	/** Publication serial for the read-only illumination field of this stage. */
	let fieldGeneration = 0;
	/** WS2 · layout of the display bank on screen, or null when none is installed. */
	let shownLayout: D1DisplayLayout | null = null;
	let layoutSerial = 0;

	function show(
		display: DisplayProduct | null,
		field: IlluminationField | null = null,
		layout?: {
			readonly level: DisplayLevel;
			readonly sites: readonly (Vec3 | null)[];
			readonly charts: SurfaceLayout | null;
		},
	) {
		if (display === null) {
			settled = null;
			shownLayout = null;
			shownSky = null;
			options.live?.drop();
		} else {
			shownLayout = layout
				? {
						level: layout.level,
						layoutKey: `${layout.level}|${++layoutSerial}`,
						sites: layout.sites,
						charts: layout.charts,
					}
				: null;
		}
		activeField = display === null ? null : field;
		const weather = display?.weather;
		stats.weather = weather
			? { fog: weather.fog?.volumes.length ?? 0, rain: weather.rain?.amount ?? 0 }
			: null;
		const world = scene();
		if (world) {
			weatherScenes.get(world)?.view.set(display?.weather?.fog);
			for (const { source } of readParticipants(roots()))
				for (const material of source) films.get(material)?.set(display?.weather?.rain);
		}
		receiver.installDisplay(
			display && {
				irradiance: display.irradiance,
				exponent: display.exponent,
				surface: display.surface ?? undefined,
				direct: display.direct
					? {
							irradiance: display.direct.irradiance,
							exponent: display.direct.exponent,
							surface: display.direct.surface ?? undefined,
						}
					: undefined,
			},
		);
	}

	async function levels(
		world: Scene,
		direct: string,
		radiance: string,
		key: string,
		entries: Entries,
		sites: readonly Site[],
		grid: SiteGrid | null,
		product: GeographicOpticalProduct,
		signal: AbortSignal,
	) {
		const inputs = d1Inputs(world, entries, sites, options.surface(), product, direct, grid);
		const epochKey = options.optical.epoch ? JSON.stringify(options.optical.epoch()) : null;
		let coarseCertified = false; // The coarse product on screen in this run converged.
		// What is on screen already is closer to the solve than its first draft would be.
		for (const level of holds(direct) ? (['fine'] as const) : (['coarse', 'fine'] as const)) {
			if (level === 'fine' && options.meter?.shed()) return options.publish(); // Layout replaced.
			const solved = await solveLevel(optical, inputs, level, signal, options.meter);
			signal.throwIfAborted();
			if (solved.status === 'refused') {
				// Suspended capture, obsolete acceptance or worker loss: LF5 stays valid, LF3
				// may proceed, and the next accepted change or resumption runs again.
				stats.superseded += 1;
				failed = solved.reason;
				if (!provisional) show(null);
				options.publish();
				// A coordinator cancellation for an accepted epoch change is not a
				// terminal refusal: resolve again against the latest accepted epoch.
				if (
					!signal.aborted &&
					(solved.reason.includes('obsolete') || solved.reason === 'superseded')
				)
					options.request();
				return;
			}
			if (radianceKey() !== radiance || !options.current(direct)) {
				// An edit accepted during the work supersedes it; the next job recomputes.
				stats.superseded += 1;
				return options.request();
			}
			stats.d1 = solved.stats;
			const decision = levelDecision(level, solved, coarseCertified);
			if (decision === 'keep-coarse' || decision === 'fallback') {
				failed = solved.status === 'invalid' ? solved.reason : 'unconverged';
				stats.rejected += 1;
				if (decision === 'fallback') {
					options.land?.();
					show(null);
				}
				provisional = false;
				installed = key;
				return options.publish();
			}
			if (decision === 'skip' || solved.status === 'invalid') {
				stats.rejected += 1;
				continue;
			}
			if (solved.status === 'withheld') {
				failed = solved.reason;
				provisional = false;
				options.land?.();
				show(null);
				return options.publish();
			}
			const gridKey = inputs.grid
				? [
						inputs.grid.count,
						inputs.grid.origin.map((value) => Math.round(value * 1e6) / 1e6).join(','),
						inputs.grid.dimensions.map((value) => Math.round(value * 1e6) / 1e6).join(','),
						Math.round(inputs.grid.spacing * 1e6) / 1e6,
					].join('|')
				: 'no-grid';
			// Whoever traces with these sources goes on when only the display is another.
			if (!settled || !solved.stats.reused || settled.epochKey !== epochKey) {
				settled = level === 'fine' ? settledOf(inputs, solved.stats, epochKey) : null;
				settledLight = `${direct}#${radiance}`;
				settledFor = direct;
			}
			const basis = {
				scene: liveScene(world, entries, product),
				layout: layoutKey(inputs),
				sources: inputs.sources,
				request: {
					level,
					sites: inputs.sites,
					charts: inputs.charts,
					chartOwners: options.chartOwners?.() ?? [],
				},
				display: solved.display,
			};
			if (level === 'fine' && options.live && holds(direct)) {
				// The light on screen stays; what follows this solve is made ready behind it.
				options.publish();
				await options.live.prepare(basis, signal);
				signal.throwIfAborted();
				if (radianceKey() !== radiance || !options.current(direct)) {
					stats.superseded += 1;
					return options.request();
				}
			}
			options.land?.();
			show(
				solved.display,
				fieldFromDisplay({
					product: solved.display,
					grid: inputs.grid,
					sites: inputs.sites,
					charts: inputs.charts,
					// Stable optical input identity; coarse and fine share it.
					key: `lf6-d1|${inputs.sources.key}|${inputs.reflectanceKey}|${gridKey}`,
					// Every publication has its own serial, even with equal inputs.
					generation: ++fieldGeneration,
					qualified:
						level === 'fine' &&
						solved.stats.quality === 'qualified' &&
						solved.stats.labels.length === 0,
					source: 'lf6-d1-display',
				}),
				{ level, sites: inputs.sites, charts: inputs.charts },
			);
			stats[level] += 1;
			provisional = level === 'coarse';
			if (level === 'coarse') {
				coarseCertified = solved.certified;
				shownSky = null;
				options.live?.drop();
			}
			if (level === 'fine') {
				installed = key;
				shownSky = product;
				// Solved under these lamps: until its first picture this light only seems to follow others.
				followedLamps = punctualSources(world).key;
				options.live?.settled(basis);
			}
			Object.assign(stats, {
				settledMs: performance.now() - options.acceptedAt(),
				publications: stats.publications + 1,
				displayBytes: receiver.displayBytes(),
			});
			if (perfMarksEnabled())
				perfResult('skylight:bounce', {
					backend: options.owner.backend,
					level,
					quality: solved.stats.quality,
					irradiance: bankMean(solved.display),
				});
			options.publish();
		}
	}

	/** The solve that runs ahead of the display, until it ends. */
	let ahead: Promise<void> | null = null;
	const ends = new AbortController();

	return {
		/** The sites and charts are still captured: let D1 begin with the exchange. */
		prepare(direct: string, product: GeographicOpticalProduct): void {
			const world = scene();
			if (world === null || ahead) return;
			const entries = readParticipants(roots());
			const inputs = d1Inputs(world, entries, [], undefined, product, direct);
			const radiance = radianceKey(entries);
			const epochOf = () => (optical.epoch ? JSON.stringify(optical.epoch()) : null);
			// Only the place to show it is another.
			const known = settled?.epochKey === epochOf() && settledLight === `${direct}#${radiance}`;
			if (known) return;
			const [serial, epochKey] = [lightSerial, epochOf()];
			ahead = solveAhead(optical, inputs, ends.signal, options.meter)
				.then((solved) => {
					// G3 and G4 need this light and not its display, which takes seconds more.
					if (!solved || serial !== lightSerial || epochKey !== epochOf()) return;
					// After an edit the light from before it is still here, and is no light of this World.
					if (settled?.epochKey === epochKey || radianceKey() !== radiance) return;
					settled = settledOf(inputs, solved, epochKey);
					settledLight = `${direct}#${radiance}`;
					settledFor = direct;
					options.publish();
				})
				.catch(() => {}) // `run` will find out, and say so.
				.finally(() => {
					ahead = null;
				});
		},
		async run(
			direct: string,
			revision: number | string,
			tier: { sites: readonly Site[]; grid?: SiteGrid | null },
			product: GeographicOpticalProduct,
			signal: AbortSignal,
		): Promise<void> {
			const world = scene();
			if (world === null || !options.current(direct)) return;
			const entries = readParticipants(roots());
			const radiance = radianceKey(entries)!;
			const key = `${direct}#${revision}#${radiance}`;
			if (installed === key) return;
			running = true;
			failed = null;
			if (settledLight !== `${direct}#${radiance}`) settled = null;
			lastRadiance = radiance;
			try {
				if (ahead) await ahead;
				signal.throwIfAborted();
				await levels(
					world,
					direct,
					radiance,
					key,
					entries,
					tier.sites,
					tier.grid ?? null,
					product,
					signal,
				);
			} catch (error) {
				if (signal.aborted) {
					stats.cancellations += 1;
					aborted = true;
					throw error;
				}
				failed = error instanceof Error ? error.message : String(error);
				options.publish();
			} finally {
				running = false;
			}
		},
		/** Diffuse response or a punctual source changed; true when it did. */
		radianceChanged(entries: Entries): boolean {
			const radiance = radianceKey(entries);
			if (radiance === null || radiance === lastRadiance) return false;
			lastRadiance = radiance;
			settled = null;
			lightSerial++;
			// A display that follows its lamps is another's by now, and still on screen.
			if (installed !== null || provisional || shownSky !== null) follow(entries, shownSky);
			return true;
		},
		/** Surfaces were moved or made anew; true when the display on screen shows their light. */
		surfacesChanged(entries: Entries): boolean {
			return shownSky !== null && follow(entries, shownSky);
		},
		/**
		 * Another sky; true when the display on screen shows its light already. One that cannot be
		 * followed changes nothing: the World shows the old sky until the new one is solved.
		 */
		sourceChanged(entries: Entries, product: GeographicOpticalProduct): boolean {
			return shownSky !== null && follow(entries, product, true);
		},
		/** The display is gone; the light too, unless it is that of `direct`. */
		forget(direct?: string) {
			installed = null;
			provisional = false;
			if (direct === undefined || settledFor !== direct) settled = null;
			if (direct === undefined) lightSerial++;
			activeField = null;
			shownLayout = null;
			shownSky = null;
			options.live?.drop();
		},
		/**
		 * Before a picture: a World shows the sun of another sky only once that sky is on screen, so
		 * its lamps may be others than when it was followed.
		 */
		refresh(): void {
			const world = scene();
			if (!world || !shownSky || options.live?.following() !== true) return;
			if (punctualSources(world).key !== followedLamps) follow(readParticipants(roots()), shownSky);
		},
		/** Whether an edit is followed while the solve on screen is that before it. */
		following: () => options.live?.following() === true,
		holds,
		/** WS2 · the display layout on screen, or null when no D1 display is installed. */
		displayLayout: () => shownLayout,
		illumination: () => activeField,
		/** The light that is solved for `direct`, or null (G3 then waits). */
		settled: (direct?: string) => (direct === undefined || settledFor === direct ? settled : null),
		running: () => running,
		takeAborted() {
			const value = aborted;
			aborted = false;
			return value;
		},
		pending: () => installed === null && failed === null && scene() !== null,
		stats: () => ({ ...stats, installed: installed !== null, provisional, failed }),
		dispose() {
			ends.abort();
			options.live?.drop();
			options.meter?.release();
		},
	};
}
