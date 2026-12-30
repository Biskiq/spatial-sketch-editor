/**
 * G3 · the per-Canvas view-tile stage: one coordinator and one overlay.
 *
 * ## Producers
 *
 * A pixel the tile owns (`host.ts`) is G3's complete radiance and replaces
 * the World raster's value for that view; every other pixel stays with the
 * raster and D1's settled display. The overlay is drawn last in the World
 * pass, before grading, with premultiplied alpha and the renderer's own
 * exposure and shoulder, so both producers are graded once and identically.
 *
 * ## Lifetime
 *
 * - Under a geographic sky, a tile is requested once D1's fine level is on
 *   screen (`D1Settled`) and closes diffuse continuations on that solve.
 * - Under a non-geographic World whose lighting fits the existing punctual
 *   source contract (`closure: false`), G3 traces directly with those sources;
 *   unsupported stylized skies are explicitly withheld and reported.
 * - The tile shows only while its optical epoch, source serial, shading key,
 *   renderer generation and view are all current; any change or pause hides it
 *   on the next frame and aborts the running job.
 * - Refused solid occurrences (`solid-open`, `solid-overlapping-media`, …) are
 *   downgraded to an explicit safe opaque fallback rather than drawn as fake
 *   refractive transmission.
 * - `dispose` aborts the job, restores any refused-solid fallbacks and
 *   releases the texture, material and geometry once with the renderer.
 */
import type { Camera, Material, Mesh, Object3D, Scene } from 'three';
import type { DiffuseSources } from '../diffuse/types';
import { occurrencePath } from '../optics/capture';
import { epochKey, sameEpoch, type Epoch, type Install, type SolidMedium } from '../optics/types';
import {
	createPresentationEpochProbe,
	type PresentationEpochWrongRecord,
} from '../qualification/presentation-epoch';
import { exactSurfaceOf } from '../resources/exact-surface-material';
import { createRefusedSolidFallback } from '../resources/optical-solid-material';
import type { D1Settled } from '../skylight/bounce-d1';
import { participants } from '../skylight/participants';
import type { OpticalCapacity } from '../optics/capacity';
import type { SlotRun } from '../optics/gpu-slot';
import type { ResidentPassLoan, ResidentPassTextures } from '../gpu-view/device';
import {
	createCausticPublicationBinding,
	type CausticBindingStatus,
	type CausticPresentationConsumer,
	type CausticStageRequest,
	type CausticConsumerOutcome,
	type CausticStageSource,
} from '../g4/publication-binding';
import type { CausticAnyPublication, CausticSurface } from '../g4/publication';
import type { TraceJob, TraceOutcome, TracePass } from './host';
import type { DisplayDenoiser, DisplayDenoiserStatus } from './display-denoiser';
import { createTileOverlay, overlayBytes, type TileOverlayDraw } from './overlay';
import {
	createTransportShadingMemo,
	type TransportShading,
	type TransportShadingMemo,
	type TransportShadingMemoStats,
} from './shading';

export { G3_RENDER_ORDER } from './overlay';

export const REST_MS = 250;

export type G3LightInputs = Omit<D1Settled, 'sources'> & {
	readonly sources: DiffuseSources;
	/** False for non-geographic punctual worlds with no D1 solve to close on. */
	readonly closure?: boolean;
};

export type TraceClient = {
	trace(
		job: TraceJob,
		onPass: (outcome: TraceOutcome) => void,
		signal?: AbortSignal,
	): Promise<TraceOutcome>;
	epoch(): Epoch;
	stats?: () => { install: Install | null };
	/** The GPU slot of this Canvas, for work that shows the light. */
	gpuGroup?(work: () => Promise<void>): Promise<SlotRun | null>;
	/** Lends textures of a view-tile pass that stayed on this device; all of them unless named. */
	residentPass?(
		key: string,
		names?: readonly (keyof ResidentPassTextures)[],
	): ResidentPassLoan | null;
};

export type G3StageOptions = {
	readonly client: TraceClient;
	readonly scene: () => Scene | null;
	/** Something is drawn that the traced picture would cover: the drawn view stays, with its light. */
	readonly drawnOnly?: () => boolean;
	readonly camera: () => Camera | null;
	readonly roots: () => readonly Object3D[];
	readonly settled: () => G3LightInputs | null;
	/** Optional reason G3 is explicitly withheld (e.g. `unsupported-non-geographic-sky`). */
	readonly withheld?: () => string | null;
	readonly size: () => readonly [number, number] | null;
	/** Optional renderer instance identity; a change resets GPU tile resources. */
	readonly renderer?: () => unknown;
	readonly invalidate: () => void;
	/** Optional per-pass observer (witness evidence; no production effect). */
	readonly onPass?: (pass: TracePass, epoch: Epoch) => void;
	/** Optional observation when the overlay's presented epoch/state changes or a stale epoch is caught. */
	readonly onPresentation?: (info: {
		readonly at: number;
		readonly presented: boolean;
		readonly shownEpoch: string | null;
		readonly currentEpoch: string;
		readonly wrongEpoch: boolean;
	}) => void;
	/** Opt-in Stage 3c physical caustic publication binding for this canvas surface. */
	readonly caustic?: {
		readonly surface?: CausticSurface;
		readonly capacity?: OpticalCapacity;
		readonly owner?: string;
		readonly read: () => CausticStageRequest | null;
		readonly updating?: () => boolean;
		readonly onOutcome?: CausticStageSource['onOutcome'];
	};
	/** Shared with the caustic controller so one shading table serves both. */
	readonly shadingMemo?: TransportShadingMemo;
	/** Cleans each pass for the screen; the stage owns it from here on. */
	readonly denoiser?: DisplayDenoiser;
	/** WS2 · caustic request observed for this frame (once per frame, before draw). */
	readonly onCaustic?: (request: CausticStageRequest | null) => void;
	/** True when an observer (e.g. DEV qualification pass capture) needs full CPU radiance/channel arrays. */
	readonly wantsReadback?: () => boolean;
};

export type G3StageStats = {
	requested: number;
	published: number;
	finals: number;
	cancelled: number;
	superseded: number;
	refused: number;
	shown: boolean;
	lastReason: string | null;
	withheldReason: string | null;
	refusedSolids: readonly string[];
	last: Omit<TracePass, 'radiance' | 'guides'> | null;
	textureBytes: number;
	/** Epoch of the overlay currently shown, or null. */
	shownEpoch: string | null;
	/** DEV: caustic publication of the overlay that was drawn last, '' for ordinary light only. */
	drawnCaustic: string | null;
	/** Frames on which a valid overlay was presented. */
	presentationFrames: number;
	/** Draws where a stale overlay reached presentation before the fail-closed hide. */
	wrongEpochPresentations: number;
	lastPresentedAt: number | null;
	lastWrongShownEpoch: string | null;
	lastWrongCurrentEpoch: string | null;
	/** Present only when the stage was created with an opt-in caustic binding. */
	caustic?: CausticBindingStatus;
	/** Present only when the stage was given a display denoiser. */
	denoiser?: DisplayDenoiserStatus;
	/** Shared transport shading memo accounting (WS3 evidence). */
	shadingMemo?: TransportShadingMemoStats;
};

function viewKey(camera: Camera, size: readonly [number, number]): string {
	const r = (v: number) => v.toPrecision(7);
	return [
		size.join('x'),
		camera.matrixWorld.elements.map(r).join(','),
		camera.projectionMatrix.elements.map(r).join(','),
	].join('|');
}

function solidMediumOf(material: Material | Material[]): SolidMedium | null {
	if (Array.isArray(material)) return null;
	const tag = (material.userData as { biskiqOpticalSolid?: SolidMedium } | undefined)
		?.biskiqOpticalSolid;
	return tag && typeof tag.key === 'string' ? tag : null;
}

function createRefusedSolidTracker() {
	const bindings = new Map<Mesh, { original: Material; fallback: Material }>();
	const restore = (mesh: Mesh) => {
		const binding = bindings.get(mesh);
		if (!binding) return;
		if (mesh.material === binding.fallback) mesh.material = binding.original;
		binding.fallback.dispose();
		bindings.delete(mesh);
	};
	return {
		sync(install: Install | null | undefined, entries: ReturnType<typeof participants>): string[] {
			const refusedByPath = new Map<string, string>();
			if (install?.status === 'installed') {
				for (const [path, admission] of install.solids)
					if (admission.status === 'refused') refusedByPath.set(path, admission.reason);
			}
			const activeRefused = new Set<Mesh>();
			if (refusedByPath.size > 0) {
				for (const { mesh } of entries) {
					const m = mesh as Mesh;
					const { path } = occurrencePath(m);
					if (!refusedByPath.has(path)) continue;
					const medium = solidMediumOf(m.material);
					if (!medium) continue;
					activeRefused.add(m);
					const existing = bindings.get(m);
					if (existing) {
						if (m.material === existing.fallback) continue;
						existing.original = m.material as Material;
						if (exactSurfaceOf(existing.original) === exactSurfaceOf(existing.fallback)) {
							m.material = existing.fallback;
							continue;
						}
						// The surface itself changed form; its fallback must draw the same one.
						existing.fallback.dispose();
						bindings.delete(m);
					}
					const original = m.material as Material;
					const fallback = createRefusedSolidFallback(medium, exactSurfaceOf(original));
					m.material = fallback;
					bindings.set(m, { original, fallback });
				}
			}
			for (const mesh of [...bindings.keys()]) if (!activeRefused.has(mesh)) restore(mesh);
			return [...refusedByPath.values()].sort();
		},
		dispose() {
			for (const mesh of [...bindings.keys()]) restore(mesh);
		},
	};
}

function initialStageStats(): G3StageStats {
	return {
		requested: 0,
		published: 0,
		finals: 0,
		cancelled: 0,
		superseded: 0,
		refused: 0,
		shown: false,
		lastReason: null,
		withheldReason: null,
		refusedSolids: [],
		last: null,
		textureBytes: 0,
		shownEpoch: null,
		drawnCaustic: null,
		presentationFrames: 0,
		wrongEpochPresentations: 0,
		lastPresentedAt: null,
		lastWrongShownEpoch: null,
		lastWrongCurrentEpoch: null,
	};
}

function buildTraceJob(
	key: string,
	settled: G3LightInputs,
	camera: Camera,
	size: readonly [number, number],
	shading: TransportShading,
	interim: boolean,
	caustic?: CausticAnyPublication['trace'],
	readback?: boolean,
): TraceJob {
	// DEV-only mounted qualification override: tests may cap the cumulative G3
	// pass schedule (for a bounded browser Class P run) without changing
	// production defaults or the ownership/composition path.
	const qualificationPasses = import.meta.env.DEV
		? (globalThis as { __biskiqG3Passes?: unknown }).__biskiqG3Passes
		: undefined;
	const passes =
		Array.isArray(qualificationPasses) &&
		qualificationPasses.length > 0 &&
		qualificationPasses.every((value) => Number.isInteger(value) && Number(value) > 0)
			? (qualificationPasses as number[])
			: null;
	// The same for the tracer: the CPU's picture of a world that the GPU has shown.
	const byCpu =
		import.meta.env.DEV &&
		(globalThis as { __biskiqG3Tracer?: unknown }).__biskiqG3Tracer === 'cpu';
	return {
		view: {
			key,
			width: size[0],
			height: size[1],
			inverseProjection: camera.projectionMatrixInverse.elements.slice(),
			world: camera.matrixWorld.elements.slice(),
		},
		sources: settled.sources,
		shading: shading.table,
		closure: settled.closure !== false,
		...(interim ? { passes: [1], interim } : passes ? { passes } : {}),
		...(caustic ? { caustic } : {}),
		...(byCpu ? { tracer: 'cpu' as const } : {}),
		...(readback ? { readback: true } : {}),
	};
}

export function createG3Stage(options: G3StageOptions) {
	const shadingMemo = options.shadingMemo ?? createTransportShadingMemo();
	let shown: {
		key: string;
		epoch: Epoch;
		serial: number;
		shading: string;
		sourcesKey: string;
		caustic: string;
		causticScene: string;
		interim: boolean;
		publication: CausticAnyPublication | null;
	} | null = null;
	const tile = createTileOverlay(
		(camera) => shown !== null && camera === options.camera(),
		(draw) => observeDraw(draw),
	);
	const overlay = tile.mesh;

	let attachedTo: Scene | null = null;
	let lastRenderer: unknown = options.renderer?.();
	let job: {
		key: string;
		serial: number;
		shading: string;
		sourcesKey: string;
		caustic: string;
		causticScene: string;
		controller: AbortController;
		/** One quick pass with light that an update is about to refine. */
		interim: boolean;
		/** False once aborted or superseded: nothing it delivers is shown. */
		live: boolean;
	} | null = null;
	let activeCaustic: CausticAnyPublication | null = null;
	/** What each publication was made of. */
	const candidates = new WeakMap<CausticAnyPublication, CausticStageRequest['candidate']>();
	/** The last outcome told, so that a view at rest tells it once. */
	let told: { readonly candidate: object; readonly as: string } | null = null;
	function tell(outcome: CausticConsumerOutcome) {
		const as = outcome.status === 'drawn' ? `drawn:${outcome.version}` : outcome.reason;
		if (told?.candidate === outcome.candidate && told.as === as) return;
		told = { candidate: outcome.candidate, as };
		options.caustic?.onOutcome?.(outcome);
	}
	/** The renderer is about to draw the tile that `shown` tells of. */
	function drew(): true {
		const publication = shown?.publication;
		const candidate = publication && candidates.get(publication);
		if (candidate)
			tell({
				status: 'drawn',
				candidate,
				version: publication.version,
				labels: publication.labels ?? [],
			});
		return true;
	}
	/** Whether the view is to get a quick picture as soon as it has come to rest. */
	let awaitsPicture = false;
	/** The scene that the caustic light was solved for. */
	let causticScene = '';
	let lastKey = '';
	/** A job that ended with a final pass or refusal is not retried for the same inputs. */
	let endedFor = '';
	let lastChange = 0;
	let restTimer: ReturnType<typeof setTimeout> | null = null;
	let disposed = false;
	const refusedSolids = createRefusedSolidTracker();
	const stats = initialStageStats();
	// Draw-time qualification probe is DEV-only; production keeps the fail-closed
	// frame check, the tile gate and the epoch comparison without allocating it.
	const epochProbe = import.meta.env.DEV ? createPresentationEpochProbe('g3') : null;
	let lastPresentationSignature = '';
	let injectedStaleEpoch: string | null = null;
	let injectedWrongBaseline: PresentationEpochWrongRecord | null = null;

	function hide() {
		if (shown === null && !overlay.visible) return;
		shown = null;
		overlay.visible = false;
		stats.shown = false;
		stats.shownEpoch = null;
		stats.drawnCaustic = null;
		options.invalidate();
	}

	/**
	 * Draw-path guard: runs from the overlay mesh's real onBeforeRender, with the
	 * mesh's actual visibility and the epoch of the tile texture bound to the
	 * material. A stale binding is suppressed on the first affected draw, hidden
	 * fail-closed and recorded. Never ANDs visibility with `shown !== null`.
	 */
	function observeDraw(draw: TileOverlayDraw): boolean {
		if (disposed || draw.camera !== options.camera()) return false;
		if (epochProbe === null) {
			return (
				draw.visible && shown !== null && sameEpoch(shown.epoch, options.client.epoch()) && drew()
			);
		}
		const current = epochKey(options.client.epoch());
		const boundEpoch = injectedStaleEpoch ?? draw.boundEpoch;
		injectedStaleEpoch = null;
		const at = performance.now();
		const wrong = epochProbe.observe({
			surface: 'g3',
			presented: draw.visible,
			shownEpoch: boundEpoch,
			currentEpoch: current,
			at,
		});
		if (wrong) hide();
		const probe = epochProbe.stats();
		stats.presentationFrames = probe.presentedFrames;
		stats.wrongEpochPresentations = probe.wrongEpochFrames;
		stats.shownEpoch = overlay.visible && shown !== null ? epochKey(shown.epoch) : null;
		stats.drawnCaustic = overlay.visible && shown !== null ? shown.caustic : null;
		stats.lastPresentedAt = probe.lastPresentedAt;
		stats.lastWrongShownEpoch = probe.lastWrongShownEpoch;
		stats.lastWrongCurrentEpoch = probe.lastWrongCurrentEpoch;
		const signature = `${draw.visible}|${boundEpoch}|${wrong}`;
		if (signature !== lastPresentationSignature || wrong) {
			lastPresentationSignature = signature;
			options.onPresentation?.({
				at,
				presented: draw.visible,
				shownEpoch: boundEpoch,
				currentEpoch: current,
				wrongEpoch: wrong,
			});
		}
		if (wrong) return false;
		return (
			draw.visible &&
			shown !== null &&
			sameEpoch(shown.epoch, options.client.epoch()) &&
			boundEpoch === epochKey(shown.epoch) &&
			drew()
		);
	}

	/**
	 * DEV-only mounted fault injection: the next real main-view overlay draw
	 * carries a stale bound-epoch marker so the draw-path probe must catch it on
	 * that first affected draw, suppress the tile and hide the overlay.
	 */
	function faultInjectStaleDraw(): Record<string, unknown> {
		if (!import.meta.env.DEV || epochProbe === null)
			return { armed: false, reason: 'dev-epoch-probe-unavailable' };
		if (disposed) return { armed: false, reason: 'disposed' };
		if (!overlay.visible || shown === null) return { armed: false, reason: 'overlay-not-shown' };
		const current = epochKey(options.client.epoch());
		const stale = `${current}#injected-stale-${Date.now()}`;
		const before = epochProbe.stats();
		injectedWrongBaseline = epochProbe.wrongRecord();
		injectedStaleEpoch = stale;
		options.invalidate();
		return { armed: true, staleEpoch: stale, currentEpoch: current, before };
	}

	/**
	 * DEV-only cleanup after the caller has recorded the mounted fault result.
	 * Restores the wrong-epoch record to its pre-injection value so the injected
	 * draw does not contaminate later production-path qualification counters.
	 */
	function clearInjectedStaleDrawRecord(): Record<string, unknown> {
		if (!import.meta.env.DEV || epochProbe === null)
			return { cleared: false, reason: 'dev-epoch-probe-unavailable' };
		if (injectedWrongBaseline === null) return { cleared: false, reason: 'fault-not-armed' };
		const beforeClear = epochProbe.stats();
		epochProbe.restoreWrongRecord(injectedWrongBaseline);
		injectedWrongBaseline = null;
		const afterClear = epochProbe.stats();
		stats.wrongEpochPresentations = afterClear.wrongEpochFrames;
		stats.lastWrongShownEpoch = afterClear.lastWrongShownEpoch;
		stats.lastWrongCurrentEpoch = afterClear.lastWrongCurrentEpoch;
		return { cleared: true, beforeClear, afterClear };
	}

	const causticConsumer: CausticPresentationConsumer = {
		install(publication) {
			// Finer light for the same scene: the picture of the light before it stays until the next
			// one. Any change of view, scene or light still hides it before the draw.
			const refines = activeCaustic !== null && shown !== null;
			activeCaustic = publication;
			abort();
			if (!refines) {
				hide();
				tile.clear();
				stats.textureBytes = 0;
			}
			endedFor = '';
			options.invalidate();
		},
		clear() {
			activeCaustic = null;
			hide();
			abort();
			tile.clear();
			stats.textureBytes = 0;
			endedFor = '';
			if (!disposed) options.invalidate();
		},
		overlayBytes: () => tile.bytes(),
	};
	const caustic = options.caustic
		? createCausticPublicationBinding({
				surface: options.caustic.surface ?? 'stage',
				...(options.caustic.capacity ? { capacity: options.caustic.capacity } : {}),
				...(options.caustic.owner ? { owner: options.caustic.owner } : {}),
				consumer: causticConsumer,
			})
		: null;

	function abort() {
		if (restTimer !== null) clearTimeout(restTimer);
		restTimer = null;
		if (!job) return;
		job.live = false;
		job.controller.abort('superseded');
		job = null;
		options.denoiser?.rest();
	}

	function attach(scene: Scene) {
		if (attachedTo === scene) return;
		attachedTo?.remove(overlay);
		scene.add(overlay);
		attachedTo = scene;
	}

	function start(
		key: string,
		settled: G3LightInputs,
		camera: Camera,
		size: readonly [number, number],
		inputs: string,
		shading: TransportShading,
		interim: boolean,
		causticTrace?: CausticAnyPublication['trace'],
	) {
		const controller = new AbortController();
		job = {
			key,
			serial: settled.serial,
			shading: shading.key,
			sourcesKey: settled.sources.key,
			caustic: activeCaustic?.version ?? '',
			causticScene,
			controller,
			interim,
			live: true,
		};
		const current = job;
		stats.requested++;
		const traceJob = buildTraceJob(
			key,
			settled,
			camera,
			size,
			shading,
			interim,
			causticTrace,
			options.wantsReadback?.() === true,
		);
		const accept = (outcome: TraceOutcome, clean: object | null) => {
			if (disposed || !current.live || !options.scene() || outcome.status !== 'pass') return;
			if (!sameEpoch(outcome.epoch, options.client.epoch())) return;
			const expectedCaustic = activeCaustic?.version ?? '';
			if (current.caustic !== expectedCaustic) return;
			// Only a pass bound to an active caustic publication reserves caustic
			// overlay bytes; an ordinary fallback tile after invalid/withheld publishes
			// without a caustic lease.
			const lent =
				!clean && outcome.pass.residentKey
					? (options.client.residentPass?.(outcome.pass.residentKey, ['display']) ?? null)
					: null;
			const boundTexture = clean ?? lent?.display ?? null;
			if (
				!boundTexture &&
				outcome.pass.radiance.length < outcome.pass.width * outcome.pass.height * 4
			)
				return;
			if (caustic && activeCaustic) {
				const expectedGpuBytes = overlayBytes(outcome.pass, boundTexture !== null);
				if (!caustic.admitOverlayBytes(expectedGpuBytes)) {
					lent?.release();
					tile.clear();
					overlay.visible = false;
					shown = null;
					stats.shown = false;
					stats.textureBytes = 0;
					return;
				}
			}
			tile.install(outcome.pass, epochKey(outcome.epoch), boundTexture, lent?.release ?? null);
			options.denoiser?.shown(boundTexture);
			stats.textureBytes = tile.bytes();
			if (caustic && activeCaustic && !caustic.reportOverlayBytes(tile.bytes())) {
				tile.clear();
				overlay.visible = false;
				shown = null;
				stats.shown = false;
				stats.textureBytes = 0;
				return;
			}
			shown = {
				key,
				epoch: outcome.epoch,
				serial: current.serial,
				shading: current.shading,
				sourcesKey: current.sourcesKey,
				caustic: current.caustic,
				causticScene: current.causticScene,
				interim: current.interim,
				publication: activeCaustic,
			};
			tile.show(true);
			stats.shown = true;
			stats.shownEpoch = epochKey(outcome.epoch);
			stats.published++;
			const { radiance: _r, guides: _g, ...rest } = outcome.pass;
			stats.last = rest;
			options.onPass?.(outcome.pass, outcome.epoch);
			options.invalidate();
		};
		const { denoiser } = options;
		const onPass = (outcome: TraceOutcome) => {
			if (!denoiser || outcome.status !== 'pass') accept(outcome, null);
			else void denoiser.clean(outcome.pass).then((clean) => accept(outcome, clean));
		};
		void options.client.trace(traceJob, onPass, controller.signal).then(async (outcome) => {
			// The job stays the running one until its last pass is clean: a new view stops both.
			const clean =
				denoiser && current.live && outcome.status === 'pass'
					? await denoiser.clean(outcome.pass)
					: null;
			if (job === current) job = null;
			if (outcome.status === 'pass') {
				if (!current.live) return;
				endedFor = inputs;
				accept(outcome, clean);
				if (stats.last?.final) stats.finals++;
				denoiser?.rest();
				return;
			}
			stats.lastReason = outcome.reason;
			stats[outcome.status]++;
			// Transient supersession leaves inputs open for retry; refusals wait for a change.
			if (!controller.signal.aborted && outcome.status !== 'superseded') endedFor = inputs;
		});
	}

	return {
		overlay,
		/** Whether the view waits for its quick picture during an update, or is getting it. */
		picturing: (): 'waiting' | 'tracing' | null =>
			job?.interim ? 'tracing' : awaitsPicture ? 'waiting' : null,
		/**
		 * Called once per World frame before the draw. Hides a stale tile, aborts
		 * a stale or paused job, enforces refused-solid fallbacks, and schedules a
		 * new job after the view has rested.
		 */
		frame() {
			if (disposed) return;
			this.frameBody();
		},
		frameBody() {
			if (disposed) return;
			let navigation: CausticStageRequest | null = null;
			try {
				if (options.renderer) {
					const currentRenderer = options.renderer();
					if (currentRenderer !== lastRenderer) {
						lastRenderer = currentRenderer;
						hide();
						abort();
						tile.resetTexture();
						stats.textureBytes = 0;
						caustic?.reportOverlayBytes(0);
						endedFor = '';
					}
				}
				const scene = options.scene();
				const camera = options.camera();
				const size = options.size();
				stats.withheldReason = options.withheld?.() ?? null;
				const settled = stats.withheldReason ? null : options.settled();
				if (!scene || !camera || !size) {
					hide();
					abort();
					// Clear `endedFor` so resuming with unchanged inputs recovers the settled tile.
					endedFor = '';
					return;
				}
				attach(scene);
				if (tile.comes()) options.invalidate();
				const entries = participants(options.roots());
				stats.refusedSolids = refusedSolids.sync(options.client.stats?.().install, entries);
				camera.updateMatrixWorld();
				const key = viewKey(camera, size);
				const epoch = options.client.epoch();
				if (key !== lastKey) {
					lastKey = key;
					lastChange = performance.now();
					// A view change invalidates the scheduling record: returning to an earlier
					// view (for example after an interaction burst) must schedule a new pass.
					endedFor = '';
				}
				if (caustic) {
					caustic.setView({ key, width: size[0], height: size[1] });
					// Let the controller observe a D1 transition (it stops obsolete in-flight
					// work and retains a verified product) while presentation fails closed.
					const observed = stats.withheldReason ? null : (options.caustic?.read() ?? null);
					const requested = settled ? observed : null;
					causticScene = requested?.identity.sceneRevision ?? '';
					const published = caustic.publish(requested);
					if (requested && published) {
						if (published.ok) candidates.set(published.publication, requested.candidate);
						else
							tell({
								status: 'refused',
								candidate: requested.candidate,
								reason: published.reason,
								labels: published.labels,
							});
					}
					caustic.observeFrame();
					navigation = settled ? observed : null;
				}
				if (options.drawnOnly?.()) {
					hide();
					abort();
					endedFor = '';
					return;
				}
				const causticVersion = activeCaustic?.version ?? '';
				const shading = settled ? shadingMemo(entries, settled) : null;
				const shadingKey = shading?.key ?? '';
				const sourcesKey = settled?.sources.key ?? '';
				/** The same view of the same scene in the same light, solved more or less finely. */
				const matches = (k: {
					key: string;
					serial: number;
					shading: string;
					sourcesKey: string;
					causticScene: string;
				}) =>
					settled !== null &&
					k.key === key &&
					k.serial === settled.serial &&
					k.shading === shadingKey &&
					k.sourcesKey === sourcesKey &&
					k.causticScene === causticScene;
				const valid = (k: Parameters<typeof matches>[0] & { caustic: string }) =>
					matches(k) && k.caustic === causticVersion;
				if (shown && !(matches(shown) && sameEpoch(shown.epoch, epoch))) {
					hide();
					endedFor = '';
				}
				// Both producers share one worker, and a trace holds it for whole passes. So during a
				// caustic update a view gets one quick picture, which stays until the update ends.
				const updating = options.caustic?.updating?.() ?? false;
				if (job && (job.interim !== updating || !valid(job))) abort();
				awaitsPicture = false;
				if (!settled || !shading || job) return;
				if (updating && (!activeCaustic || shown)) return;
				if (shown && !shown.interim && valid(shown)) return;
				const inputs =
					`${key}#${settled.serial}#${sourcesKey}#${shadingKey}#${JSON.stringify(epoch)}` +
					(causticVersion ? `#caustic=${causticVersion}` : '') +
					(updating ? '#interim' : '');
				if (inputs === endedFor) return;
				const wait = REST_MS - (performance.now() - lastChange);
				awaitsPicture = updating;
				if (wait > 0) {
					if (restTimer === null)
						restTimer = setTimeout(() => {
							restTimer = null;
							options.invalidate();
						}, wait);
					return;
				}
				start(key, settled, camera, size, inputs, shading, updating, activeCaustic?.trace);
			} finally {
				options.onCaustic?.(navigation);
			}
		},
		stats: (): G3StageStats => {
			const base = {
				...stats,
				refusedSolids: [...stats.refusedSolids],
				shadingMemo: shadingMemo.stats(),
				...(options.denoiser ? { denoiser: options.denoiser.status() } : {}),
			};
			return caustic ? { ...base, caustic: caustic.status() } : base;
		},
		...(import.meta.env.DEV
			? {
					qualification: {
						injectStaleDrawFault: faultInjectStaleDraw,
						clearInjectedStaleDrawRecord,
					},
				}
			: {}),
		dispose() {
			if (disposed) return;
			disposed = true;
			abort();
			refusedSolids.dispose();
			attachedTo?.remove(overlay);
			attachedTo = null;
			caustic?.release();
			tile.dispose();
			options.denoiser?.dispose();
			stats.textureBytes = 0;
		},
	};
}
