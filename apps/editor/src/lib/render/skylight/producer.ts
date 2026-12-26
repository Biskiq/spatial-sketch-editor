import { perfMarksEnabled, perfResult } from '$lib/platform/perf-marks';
import type { Object3D, Scene } from 'three';
import type { CanvasRendererState } from '../renderer-context';
import type { GeographicOpticalProduct } from '../geographic-environment';
import { createGpuRetirement } from '../resources/reflection-retirement';
import type { AtlasResult, Site } from './atlas';
import type { OpticalAtlasRequest } from './atlas.worker';
import { runOpticalWorker } from './optical-worker';
import type { SurfaceLight } from './surface-field';
import { createJobQueue } from './job-queue';
import { maxTextureSide } from '../renderer-backend';
import type { WebGPURenderer } from 'three/webgpu';
import { createSurfaceEpoch } from './surface-epoch';
import type { ResidencyView } from './surface-residency';
import {
	COARSE_SITES,
	MAX_SITES,
	DIRECTION_COUNT,
	IRRADIANCE_SIZE,
	MOMENT_SIZE,
	siteGrid,
	type SiteGrid,
} from './sampling';
import { captureSites } from './site-capture';
import {
	createVisibilityCapture,
	SITES_AT_ONCE,
	VISIBILITY_TARGET_BYTES,
} from './visibility-capture';
import { createVisibilityScene } from './visibility-scene';
import { coverageKey, participants } from './participants';
import type { createSkylightReceiver } from './receiver';
import type { LiveView } from '../live-light/caustics';
import { createLiveLight } from '../live-light/stage';
import { createGlassShade } from './glass-shade';
import { createD1Stage, type DiffuseClient, transportMeter } from './bounce-d1';
import { createBounceStage } from './bounce-stage';
import type { OpticalPurpose, OpticalWorkToken } from '../optics/coordinator';

type ProducerUnit = {
	readonly coordinator: NonNullable<CanvasRendererState['opticalCoordinator']>;
	readonly token: OpticalWorkToken;
};

function abortError(): Error {
	const error = new Error('spatial skylight job superseded');
	error.name = 'AbortError';
	return error;
}

type SourceState = {
	readonly active: boolean;
	readonly paused: boolean;
	readonly key: string | undefined;
	/** Its Sky is still being dragged. */
	readonly draft: boolean;
};
/** What another source asks for: a drag that ends on the Sky it showed last still has to be solved. */
export function sourceStep(was: SourceState, next: SourceState): 'none' | 'solve' | 'change' {
	const same = was.active === next.active && was.paused === next.paused && was.key === next.key;
	if (!same) return 'change';
	return was.draft && !next.draft && next.active && !next.paused ? 'solve' : 'none';
}

type Tier = { grid: SiteGrid; sites: Site[] };
type Level = 'coarse' | 'settled';

function illuminationKey(product: GeographicOpticalProduct | null): string | undefined {
	return product === null
		? undefined
		: ['lf5-sparse/v1', product.opticalKey, ...product.groundRadiance].join('|');
}

function pack(
	tier: Tier,
	product: GeographicOpticalProduct,
	surface: OpticalAtlasRequest['surface'],
	signal: AbortSignal,
) {
	const { sample: _sample, ...field } = product.field;
	return runOpticalWorker<OpticalAtlasRequest, AtlasResult & { surface?: SurfaceLight }>(
		new Worker(new URL('./atlas.worker.ts', import.meta.url), {
			type: 'module',
		}),
		{ ...tier, surface, sky: { field } },
		signal,
	);
}

function newStats() {
	return {
		faces: 0,
		faceCpuMs: 0,
		maxFaceCpuMs: 0,
		captureMs: 0,
		integrationMs: 0,
		firstMs: 0,
		settledMs: 0,
		publications: 0,
		cancellations: 0,
		atlasBytes: 0,
		peakAtlasBytes: 0,
		scratchBytes: VISIBILITY_TARGET_BYTES,
		residentAtlasBytes: 0,
	};
}

async function captureTier(
	tier: Tier,
	level: Level,
	capture: ReturnType<typeof createVisibilityCapture>,
	visibility: ReturnType<typeof createVisibilityScene>,
	owner: CanvasRendererState,
	signal: AbortSignal,
	stats: ReturnType<typeof newStats>,
	runUnit: <T>(
		kind: 'gpu' | 'worker',
		run: (combined: AbortSignal) => T | Promise<T>,
	) => Promise<T>,
) {
	while (tier.sites.length < tier.grid.count) {
		const start = performance.now();
		const first = tier.sites.length;
		const count = Math.min(SITES_AT_ONCE, tier.grid.count - first);
		const sites = await captureSites(
			tier.grid,
			Array.from({ length: count }, (_, i) => first + i),
			(origins) =>
				capture.capture(origins, tier.grid.far, {
					owner,
					visibility,
					signal,
					yieldChunk: () => new Promise((resolve) => setTimeout(resolve, 0)),
					schedule: (run) => runUnit('gpu', () => run()),
					onFace(ms) {
						stats.faces += 1;
						stats.faceCpuMs += ms;
						stats.maxFaceCpuMs = Math.max(stats.maxFaceCpuMs, ms);
					},
				}),
			level === 'settled',
		);
		stats.captureMs += performance.now() - start;
		signal.throwIfAborted();
		tier.sites.push(...sites);
	}
}

function tierStats(tiers: Record<Level, Tier> | null) {
	if (tiers === null) return null;
	return Object.fromEntries(
		Object.entries(tiers).map(([key, tier]) => [
			key,
			{
				grid: tier.grid,
				captured: tier.sites.length,
				active: tier.sites.filter((site) => site.active).length,
				bytes: tier.sites.reduce(
					(total, site) => total + site.depth.byteLength + site.hit.byteLength,
					0,
				),
			},
		]),
	);
}

function recordPublication(
	stats: ReturnType<typeof newStats>,
	tier: Tier,
	atlas: AtlasResult,
	timing: {
		level: Level;
		backend: CanvasRendererState['backend'];
		elapsed: number;
		first: boolean;
	},
) {
	const bytes =
		atlas.irradiance.byteLength +
		atlas.moments.byteLength +
		atlas.depth.byteLength +
		atlas.sites.byteLength;
	stats.peakAtlasBytes = Math.max(stats.peakAtlasBytes, stats.atlasBytes + bytes);
	stats.atlasBytes = bytes;
	stats.residentAtlasBytes =
		MAX_SITES *
		(4 * DIRECTION_COUNT + 16 + 8 * (IRRADIANCE_SIZE + 2) ** 2 + 4 * (MOMENT_SIZE + 2) ** 2);
	if (timing.first) stats.firstMs = timing.elapsed;
	if (timing.level === 'settled') stats.settledMs = timing.elapsed;
	stats.publications += 1;
	if (perfMarksEnabled())
		perfResult(`skylight:${timing.level}`, {
			backend: timing.backend,
			sites: tier.sites.length,
			faces: stats.faces,
		});
}

function makeTiers(
	bounds: ReturnType<typeof createVisibilityScene>['occupied'],
): Record<Level, Tier> | null {
	if (bounds === null) return null;
	return {
		coarse: { grid: siteGrid(bounds, COARSE_SITES), sites: [] },
		settled: { grid: siteGrid(bounds, MAX_SITES - COARSE_SITES), sites: [] },
	};
}

type Failure = { readonly message: string; readonly key?: string };
const failure = (error: unknown, key?: string): Failure => ({
	message: error instanceof Error ? error.message : String(error),
	key,
});

function producerStats<Bounce>(
	stats: ReturnType<typeof newStats>,
	state: {
		installed: { level: Level | 'empty'; key: string } | null;
		failed: Failure | null;
		suspended: boolean;
		animating: boolean;
		visibility: ReturnType<typeof createVisibilityScene> | null;
		tiers: Record<Level, Tier> | null;
	},
	parts: {
		surfaces: ReturnType<typeof createSurfaceEpoch>;
		retire: { pending(): number };
		jobs: {
			busy(): boolean;
			stats(): {
				requests: number;
				coalesced: number;
				starts: number;
				aborts: number;
				busy: boolean;
			};
		};
		bounce: { stats(): Bounce };
	},
) {
	const uncertainParticipants = state.visibility?.uncertainParticipants ?? 0;
	return {
		...stats,
		installed: state.installed,
		failed: state.failed?.message ?? null,
		provisional:
			state.suspended ||
			state.animating ||
			uncertainParticipants > 0 ||
			parts.surfaces.isProvisional(),
		uncertainParticipants,
		retiring: parts.retire.pending(),
		work: parts.jobs.busy(),
		jobQueue: parts.jobs.stats(),
		tiers: tierStats(state.tiers),
		surface: parts.surfaces.stats(),
		bounce: parts.bounce.stats(),
	};
}

/** Capture one tier (and, when settled, its surface charts) and pack it. */
async function integrateTier(
	tier: Tier,
	level: Level,
	scene: {
		scratch: ReturnType<typeof createVisibilityCapture>;
		visibility: ReturnType<typeof createVisibilityScene>;
		surfaces: ReturnType<typeof createSurfaceEpoch>;
		roots: readonly Object3D[];
		/** What was laid out ahead of this build is there. */
		laid: Promise<void>;
	},
	owner: CanvasRendererState,
	product: GeographicOpticalProduct,
	signal: AbortSignal,
	stats: ReturnType<typeof newStats>,
	runUnit: <T>(
		kind: 'gpu' | 'worker',
		run: (combined: AbortSignal) => T | Promise<T>,
	) => Promise<T>,
	token: OpticalWorkToken | null,
) {
	const { scratch, visibility, surfaces } = scene;
	const stopped = token ? AbortSignal.any([signal, token.signal]) : signal;
	// Workers that end with their task leave the lane to the scene's own worker.
	const beside = <T>(work: Promise<T>) =>
		work.catch((error) => {
			throw stopped.aborted ? abortError() : error;
		});
	const settled = level === 'settled';
	const replan = settled && surfaces.wantsPlan() && surfaces.visibility() !== undefined;
	const work = await Promise.allSettled([
		captureTier(tier, level, scratch, visibility, owner, signal, stats, runUnit),
		settled ? beside(scene.laid.then(() => surfaces.prepare(scene.roots, stopped))) : undefined,
	]);
	for (const result of work) if (result.status === 'rejected') throw result.reason;
	if (replan && work[1]?.status === 'fulfilled' && work[1].value === false) return null;
	const start = performance.now();
	const atlas = await beside(
		pack(tier, product, settled ? surfaces.visibility() : undefined, stopped),
	);
	stats.integrationMs += performance.now() - start;
	signal.throwIfAborted();
	return atlas;
}

/** A lattice small enough to settle at once skips the coarse tier. */
function tierLevels(tiers: Record<Level, Tier>): readonly Level[] {
	return tiers.settled.grid.count === tiers.settled.sites.length
		? ['settled']
		: ['coarse', 'settled'];
}

/**
 * A tier already on screen for `key` is not built again: the settled field
 * covers the coarse one, and only a view replan rebuilds the settled tier.
 */
export function tierInstalled(
	installed: { level: string; key: string } | null,
	key: string,
	level: Level,
	replan: boolean,
): boolean {
	if (installed?.key !== key) return false;
	if (level === 'coarse') return installed.level === 'coarse' || installed.level === 'settled';
	return installed.level === level && !replan;
}

function openUnit(
	coordinator: CanvasRendererState['opticalCoordinator'],
	dependencySignature: string,
	purpose: OpticalPurpose,
	coverage: string,
	resolution: number,
): ProducerUnit | null {
	if (coordinator === null) return null;
	const accepted = coordinator.acceptedIdentity();
	if (accepted === null) return null;
	return {
		coordinator,
		token: coordinator.open({
			...accepted,
			dependencySignature,
			producer: 'spatial-skylight',
			producerVersion: 'lf5/1',
			coverage,
			resolution,
			purpose,
			deviceGeneration: coordinator.stats().deviceGeneration,
		}),
	};
}

function unitRunner(unit: ProducerUnit | null, baseSignal: AbortSignal) {
	return async <T>(
		kind: 'gpu' | 'worker',
		run: (combined: AbortSignal) => T | Promise<T>,
	): Promise<T> => {
		if (unit === null) return run(baseSignal);
		const outcome = await unit.coordinator.submit(unit.token, {
			kind,
			producer: 'spatial-skylight',
			keepAlive: true,
			current: () => !baseSignal.aborted,
			run: ({ signal: tokenSignal }) => run(AbortSignal.any([baseSignal, tokenSignal])),
		});
		if (outcome.status === 'completed') return outcome.value;
		throw abortError();
	};
}

/** How long an edit that is followed has to rest before its World is solved again. */
const REST_MS = 250;

/** I2's surface field under this Canvas's optical ledger and device texture limit. */
const surfaceEpoch = (owner: CanvasRendererState, renderer: WebGPURenderer, paging: boolean) =>
	createSurfaceEpoch({
		paging,
		capacity: () => owner.opticalCapacity,
		maxTextureSide: () => maxTextureSide(renderer),
	});

export function createSpatialSkylight(
	owner: CanvasRendererState,
	receiver: ReturnType<typeof createSkylightReceiver>,
	roots: () => readonly Object3D[],
	scene: () => Scene | null,
	invalidate: () => void,
	notifyOpticalChange: () => void,
	optical?: DiffuseClient,
) {
	if (owner.renderer === null) return null;
	const renderer = owner.renderer;
	const coordinator = owner.opticalCoordinator;
	const retire = createGpuRetirement(renderer);
	let scratch: ReturnType<typeof createVisibilityCapture> | null = null;
	let visibility: ReturnType<typeof createVisibilityScene> | null = null;
	let tiers: Record<Level, Tier> | null = null;
	const glass = createGlassShade();
	const surfaces = surfaceEpoch(owner, renderer, optical !== undefined);
	let input: GeographicOpticalProduct | null = null;
	let active = false;
	let suspended = false;
	let disposed = false;
	let revision = 0;
	let builtRevision = -1;
	let lastCoverage: string | null = null;
	let pendingGeometryCheck = false;
	let animating = false;
	let installed: { level: Level | 'empty'; key: string } | null = null;
	/** A lattice that is ready and waits for its own bounce while the light on screen stays right. */
	let held: { readonly key: string; put(): void } | null = null;
	/** Whether the last source was a draft, which nobody solves. */
	let dragged = false;
	/** The sky that the display on screen follows ahead of its lattice. */
	let followed: string | undefined;
	let failed: Failure | null = null; // A failed key presents without a lattice.
	let acceptedAt = performance.now();
	const stats = newStats();
	const building = () => !disposed && active && !suspended && !animating;
	const settledFor = (k?: string) => !!k && installed?.key === k && installed.level !== 'coarse';
	/** Bumped per installed surface field, so D1 regathers a new page layout. */
	let surfaceSerial = 0;
	const bounceRevision = () => `${revision}.${surfaceSerial}`;
	function publish(): void {
		notifyOpticalChange();
		invalidate();
	}
	/** Puts the lattice that waited on screen. Its bounce follows at once. */
	function land(): void {
		const waiting = held;
		held = null;
		followed = undefined;
		waiting?.put();
	}
	const following = () => 'following' in bounce && bounce.following();
	/** Whether the light on screen stays until that of this sky is solved. */
	const holds = (key: string) => 'holds' in bounce && bounce.holds(key);
	/** Set while an edit goes on; the solve waits for it to rest. */
	let resting: ReturnType<typeof setTimeout> | null = null;
	/** Solves once what is followed on screen rests, or at once when nothing is. */
	function requestAtRest(): void {
		if (resting !== null) clearTimeout(resting);
		resting = null;
		if (!following()) {
			request();
			return;
		}
		resting = setTimeout(() => {
			resting = null;
			request();
		}, REST_MS);
	}
	function holdRequest(): void {
		if (resting !== null) clearTimeout(resting);
		resting = null;
	}
	const stage = {
		owner,
		renderer,
		receiver,
		roots,
		scene,
		surface: () => surfaces.visibility(),
		primitives: () => surfaces.primitives(),
		current: (k: string) => settledFor(k) || held?.key === k,
		land,
		chartOwners: () => surfaces.owners(),
		acceptedAt: () => acceptedAt,
		publish,
		request: () => request(),
	};
	const live =
		optical?.liveKit && owner.backend === 'webgpu'
			? createLiveLight({
					renderer,
					receiver,
					kit: (request, signal) => optical.liveKit!(request, signal),
					capacity: () => owner.opticalCapacity,
					invalidate,
				})
			: null;
	const bounce = optical
		? createD1Stage({
				...stage,
				optical,
				live,
				meter: transportMeter({
					capacity: () => owner.opticalCapacity,
					// A measured worker overrun halves optional fine pages, never transport.
					onPressure: () => surfaces.pressure() && (request(), true),
				}),
			})
		: createBounceStage(stage);

	function detach(): void {
		held = null;
		followed = undefined;
		bounce.forget();
		if (installed === null) return;
		receiver.detach();
		stats.atlasBytes = 0;
		installed = null;
		publish();
	}

	const jobs = createJobQueue(
		async (signal) => {
			if (building() && input !== null) await build(input, signal);
		},
		(error, aborted) => {
			const stopped = aborted || (error instanceof Error && error.name === 'AbortError');
			// A cancelled or failed build returns its surface reservation and slots.
			surfaces.abandon();
			held = null;
			if (stopped && !bounce.takeAborted()) stats.cancellations += 1;
			if (stopped) {
				// Coordinator cancellation is not an explicit abort: rebuild the
				// current accepted identity rather than staying unset.
				if (!aborted && !disposed && building() && input !== null) request();
				return;
			}
			failed = failure(error, illuminationKey(input));
			if (installed !== null && installed.key !== failed.key) detach();
			notifyOpticalChange();
		},
	);
	const request = (): void => void (disposed || jobs.request());

	/** Charts that are laid out while the first sky is still computed: they need the surfaces only. */
	let laying: {
		readonly revision: number;
		readonly ends: AbortController;
		done: Promise<void>;
	} | null = null;
	function layAhead(): void {
		if (!building() || input !== null || laying?.revision === revision) return;
		// A World that is lit already gives its old lattice back first, which `build` waits for.
		if (visibility !== null && installed !== null) return;
		laying?.ends.abort();
		const before = laying?.done;
		const mine = { revision, ends: new AbortController(), done: Promise.resolve() };
		laying = mine;
		const { signal } = mine.ends;
		mine.done = (async () => {
			await before;
			if (signal.aborted) return;
			await openSurfaces(signal);
			if (tiers) await surfaces.prepare(roots(), signal);
		})().catch(() => {}); // `build` lays them out again, and finds out why.
	}

	/** Waits for the charts that are laid out ahead, or ends that work when it is for other surfaces. */
	async function takeLaid(signal: AbortSignal): Promise<void> {
		const ahead = laying;
		if (!ahead) return;
		const stop = () => ahead.ends.abort();
		if (ahead.revision !== revision || signal.aborted) stop();
		signal.addEventListener('abort', stop);
		await ahead.done;
		signal.removeEventListener('abort', stop);
		if (laying === ahead) laying = null;
	}

	/** Looks at the surfaces anew when they changed since the last time. */
	async function openSurfaces(signal: AbortSignal): Promise<void> {
		if (builtRevision === revision) return;
		const previous = visibility;
		visibility = null;
		if (previous !== null) {
			retire.retire(() => previous.dispose());
			await retire.settled();
			signal.throwIfAborted();
		}
		visibility = createVisibilityScene(roots());
		receiver.setSurfaceCandidates(visibility.surfaceCandidates);
		builtRevision = revision;
		tiers = makeTiers(visibility.occupied);
		surfaces.reset();
	}

	async function build(product: GeographicOpticalProduct, signal: AbortSignal): Promise<void> {
		const key = illuminationKey(product)!;
		signal.throwIfAborted();
		// The surfaces are not looked at twice at the same time.
		if (laying && laying.revision !== revision) await takeLaid(signal);
		signal.throwIfAborted();
		await openSurfaces(signal);
		if (!visibility) return;
		if (!tiers) {
			// No occupied geometry: a valid publication with no lattice and no obsolete extent.
			installed = { level: 'empty', key };
			receiver.forget();
			return publish();
		}
		if (held !== null && !holds(key)) land();
		const laid = takeLaid(signal);
		const replan = surfaces.wantsPlan();
		const ready = () => (held ? { level: 'settled', key: held.key } : installed);
		if (tierInstalled(ready(), key, 'settled', replan))
			return bounce.run(key, bounceRevision(), tiers.settled, product, signal);
		failed = null;
		if ('prepare' in bounce) bounce.prepare(key, product);
		scratch ??= createVisibilityCapture(renderer);
		// A display that is right already is better than a draft, and stays until the solve.
		const levels = holds(key) ? (['settled'] as const) : tierLevels(tiers);
		let replanQueued = false;
		for (const level of levels) {
			const tier = tiers[level];
			if (tierInstalled(ready(), key, level, replan)) continue;
			const scene = { scratch, visibility, surfaces, roots: roots(), laid };
			const unit = openUnit(
				coordinator,
				key,
				level === 'coarse' ? 'coarse' : 'refined',
				`skylight:${level}`,
				tier.grid.count,
			);
			const runUnit = unitRunner(unit, signal);
			let atlas: (AtlasResult & { surface?: SurfaceLight }) | null;
			try {
				atlas = await integrateTier(
					tier,
					level,
					scene,
					owner,
					product,
					signal,
					stats,
					runUnit,
					unit?.token ?? null,
				);
			} finally {
				if (unit !== null) coordinator?.close(unit.token);
			}
			if (atlas === null) continue; // The view changed no resident page.
			const surface = surfaces.publication(atlas.surface);
			const put = () => {
				receiver.install(tier.grid, atlas, surface);
				installed = { level, key };
				recordPublication(stats, tier, atlas, {
					level,
					backend: owner.backend,
					elapsed: performance.now() - acceptedAt,
					first: level === 'coarse' || levels.length === 1,
				});
			};
			if (level === 'settled') {
				replanQueued = surfaces.installed(atlas.surface);
				surfaceSerial += 1;
			}
			if (level === 'settled' && holds(key)) {
				held = { key, put };
				continue;
			}
			put();
			bounce.forget(key);
			publish();
		}
		if (replanQueued) return request(); // D1 solves once, on the re-planned pages.
		await bounce.run(key, bounceRevision(), tiers.settled, product, signal);
	}

	function checkGeometry() {
		if (disposed || pendingGeometryCheck) return;
		pendingGeometryCheck = true;
		queueMicrotask(() => {
			pendingGeometryCheck = false;
			if (disposed || !active || suspended || animating) return;
			const entries = participants(roots());
			const key = coverageKey(entries);
			if (key === lastCoverage) {
				// Diffuse response or a punctual source changed with LF5 coverage intact.
				if (!bounce.radianceChanged(entries)) return;
				acceptedAt = performance.now();
				if (bounce.running()) jobs.abort();
				return requestAtRest();
			}
			lastCoverage = key;
			revision += 1;
			acceptedAt = performance.now();
			if ('surfacesChanged' in bounce && bounce.surfacesChanged(entries)) {
				// The lattice stays on screen under the light that follows, but it is that of the old surfaces.
				followed = illuminationKey(input);
				if (installed) installed = { ...installed, key: '' };
				held = null;
				jobs.abort();
				return requestAtRest();
			}
			detach();
			jobs.abort();
			layAhead();
			request();
		});
	}

	return {
		/** A `draft` is followed on screen and never solved: its Sky is still being dragged. */
		source(
			nextActive: boolean,
			product: GeographicOpticalProduct | null,
			paused: boolean,
			draft = false,
		) {
			const key = illuminationKey(product);
			const was = { active, paused: suspended, key: illuminationKey(input), draft: dragged };
			const sourceChanged = key !== was.key;
			const step = sourceStep(was, { active: nextActive, paused, key, draft });
			dragged = draft;
			if (step === 'none') return;
			if (step === 'solve') return requestAtRest();
			if (nextActive && active && !paused && !suspended && !animating && product) {
				// The new sky lights the surfaces that are on screen before its own lattice is there.
				if ('sourceChanged' in bounce && bounce.sourceChanged(participants(roots()), product)) {
					followed = key;
					input = product;
					acceptedAt = performance.now();
					held = null;
					jobs.abort();
					return draft ? holdRequest() : requestAtRest();
				}
			}
			// Without light that follows, a draft leaves what is on screen as it is.
			if (draft && active) return holdRequest();
			active = nextActive;
			suspended = paused;
			input = product;
			receiver.setGeographic(active);
			if (active && !paused) checkGeometry();
			if (sourceChanged) acceptedAt = performance.now();
			if (!active) detach(); // A new product keeps the lattice until it replaces it.
			jobs.abort();
			request();
		},
		presents: (product: GeographicOpticalProduct) =>
			!building() || [installed?.key, failed?.key, followed].includes(illuminationKey(product)),
		/** Resume after hidden/coordinator suspension without polling. */
		resume() {
			failed = null;
			request(); // A no-op once disposed.
		},
		geometryChanged: checkGeometry,
		/** Before each picture: the light of what was edited since the last solve. */
		frame(view: LiveView | null = null) {
			if ('refresh' in bounce) bounce.refresh();
			live?.frame(view);
			glass.update(scene(), receiver.showsThrown());
		},
		/** The camera settled (I2): replan fine pages, after any build in flight; never changes participation. */
		viewChanged(view: ResidencyView | null) {
			const replan = !disposed && surfaces.setView(view) && building();
			if (replan && (settledFor(illuminationKey(input)) || jobs.busy())) request();
		},
		settledDiffuse: () => {
			// G3's D1 inputs: only the solve for the current source product under the
			// current accepted epoch, shown or not. A stale solve cannot start G3/G4.
			if (!active || animating) return null;
			const key = illuminationKey(input);
			if (key === undefined) return null;
			const settled = bounce.settled(key);
			if (settled === null) return null;
			if (settled.epochKey !== undefined) {
				const current = optical?.epoch ? JSON.stringify(optical.epoch()) : null;
				if (settled.epochKey !== current) return null;
			}
			return settled;
		},
		/** WS2 · the display layout currently in the D1 raster bank, or null. */
		displayLayout: () => ('displayLayout' in bounce ? bounce.displayLayout() : null),
		setAnimating(playing: boolean) {
			if (playing === animating) return;
			animating = playing;
			if (!playing) return checkGeometry();
			lastCoverage = null;
			detach();
			jobs.abort();
		},
		// LF3 waits for the settled diffuse product with its bounce (see bounce-stage).
		blocksReflectionCapture: () =>
			active &&
			!animating &&
			failed === null &&
			(!settledFor(illuminationKey(input)) || bounce.pending()),
		/** Whether the light on screen follows edits from frame to frame, without waiting for a solve. */
		followsEdits: () => active && !animating && live?.stats().ready === true,
		/** The read-only illumination of the display on screen (D1 only). */
		illumination: () => ('illumination' in bounce ? bounce.illumination() : null),
		stats: () => ({
			...producerStats(
				stats,
				{ installed, failed, suspended, animating, visibility, tiers },
				{ surfaces, retire, jobs, bounce: { stats: () => bounce.stats() } },
			),
			live: live?.stats() ?? null,
			/** Names the Sky whose light is on screen or being solved. */
			sky: illuminationKey(input),
		}),
		async dispose() {
			disposed = true;
			if (resting !== null) clearTimeout(resting);
			jobs.abort();
			detach();
			glass.update(scene(), false);
			await jobs.settled();
			laying?.ends.abort();
			await laying?.done;
			retire.retire(() => {
				visibility?.dispose();
				scratch?.dispose();
				bounce.dispose();
			});
			await retire.settled();
			tiers = null;
			surfaces.reset();
		},
	};
}
