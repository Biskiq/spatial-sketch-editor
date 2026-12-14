/**
 * G3 · the per-Canvas view-tile stage: one coordinator and one overlay.
 *
 * ## Producers
 *
 * A pixel the tile owns (`host.ts`) is G3's complete radiance and replaces
 * the World raster's value for that view; every other pixel stays with the
 * raster and D1's settled display. The overlay is drawn last in the World
 * pass, before grading, with the renderer's own exposure and shoulder, so
 * both producers are graded once and identically.
 *
 * ## Lifetime
 *
 * - A tile is requested only once D1's fine level is on screen (`D1Settled`):
 *   G3 traces with exactly those sources and closes on that solve.
 * - The tile shows only while its optical epoch, its D1 serial, its shading key
 *   and its view (pose, projection, drawing-buffer size) are all current; any
 *   change hides it on the next frame and aborts the running job.
 * - A camera in motion requests nothing; a new job starts after the view has
 *   rested for `REST_MS`.
 * - Every other camera (G2's secondary views, LF3 capture, shadows) sees a
 *   transparent overlay: the gate is evaluated per draw against the main view.
 * - `dispose` aborts the job and releases the texture, material and geometry
 *   exactly once with the renderer generation.
 */
import type { Camera, Object3D, Scene } from 'three';
import { sameEpoch, type Epoch } from '../optics/types';
import type { D1Settled } from '../skylight/bounce-d1';
import { participants } from '../skylight/participants';
import type { TraceJob, TraceOutcome, TracePass } from './host';
import { createTileOverlay } from './overlay';
import { transportShading } from './shading';

export { G3_RENDER_ORDER } from './overlay';

export const REST_MS = 250;

export type TraceClient = {
	trace(
		job: TraceJob,
		onPass: (outcome: TraceOutcome) => void,
		signal?: AbortSignal,
	): Promise<TraceOutcome>;
	epoch(): Epoch;
};

export type G3StageOptions = {
	readonly client: TraceClient;
	readonly scene: () => Scene | null;
	readonly camera: () => Camera | null;
	readonly roots: () => readonly Object3D[];
	readonly settled: () => D1Settled | null;
	readonly size: () => readonly [number, number] | null;
	readonly invalidate: () => void;
	/** Optional per-pass observer (witness evidence; no production effect). */
	readonly onPass?: (pass: TracePass, epoch: Epoch) => void;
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
	last: Omit<TracePass, 'radiance'> | null;
	textureBytes: number;
};

function viewKey(camera: Camera, size: readonly [number, number]): string {
	const r = (v: number) => v.toPrecision(7);
	return [
		size.join('x'),
		camera.matrixWorld.elements.map(r).join(','),
		camera.projectionMatrix.elements.map(r).join(','),
	].join('|');
}

export function createG3Stage(options: G3StageOptions) {
	const tile = createTileOverlay((camera) => shown !== null && camera === options.camera());
	const overlay = tile.mesh;

	let attachedTo: Scene | null = null;
	let shown: {
		key: string;
		epoch: Epoch;
		serial: number;
		shading: string;
	} | null = null;
	let job: {
		key: string;
		serial: number;
		shading: string;
		controller: AbortController;
		/** False once aborted or superseded: nothing it delivers is shown. */
		live: boolean;
	} | null = null;
	let lastKey = '';
	/** A job that ended without a tile is not retried for the same inputs. */
	let endedFor = '';
	let shadingCache: { serial: number; at: number; key: string } | null = null;
	const SHADING_REFRESH_MS = 500;
	let lastChange = 0;
	let restTimer: ReturnType<typeof setTimeout> | null = null;
	let disposed = false;
	const stats: G3StageStats = {
		requested: 0,
		published: 0,
		finals: 0,
		cancelled: 0,
		superseded: 0,
		refused: 0,
		shown: false,
		lastReason: null,
		last: null,
		textureBytes: 0,
	};

	function hide() {
		if (shown === null && !overlay.visible) return;
		shown = null;
		overlay.visible = false;
		stats.shown = false;
		options.invalidate();
	}

	function abort() {
		if (restTimer !== null) clearTimeout(restTimer);
		restTimer = null;
		if (!job) return;
		job.live = false;
		job.controller.abort('superseded');
		job = null;
	}

	function attach(scene: Scene) {
		if (attachedTo === scene) return;
		attachedTo?.remove(overlay);
		scene.add(overlay);
		attachedTo = scene;
	}

	function start(
		key: string,
		settled: D1Settled,
		camera: Camera,
		size: readonly [number, number],
		inputs: string,
	) {
		const entries = participants(options.roots());
		const shading = transportShading(entries, settled);
		const controller = new AbortController();
		job = { key, serial: settled.serial, shading: shading.key, controller, live: true };
		const current = job;
		stats.requested++;
		const traceJob: TraceJob = {
			view: {
				key,
				width: size[0],
				height: size[1],
				inverseProjection: camera.projectionMatrixInverse.elements.slice(),
				world: camera.matrixWorld.elements.slice(),
			},
			sources: settled.sources,
			shading: shading.table,
		};
		const accept = (outcome: TraceOutcome) => {
			if (disposed || !current.live || outcome.status !== 'pass') return;
			if (!sameEpoch(outcome.epoch, options.client.epoch())) return;
			tile.install(outcome.pass);
			stats.textureBytes = tile.bytes();
			shown = { key, epoch: outcome.epoch, serial: current.serial, shading: current.shading };
			overlay.visible = true;
			stats.shown = true;
			stats.published++;
			const { radiance: _r, ...rest } = outcome.pass;
			stats.last = rest;
			options.onPass?.(outcome.pass, outcome.epoch);
			options.invalidate();
		};
		void options.client.trace(traceJob, accept, controller.signal).then((outcome) => {
			if (job === current) job = null;
			if (outcome.status === 'pass') {
				// A pass that resolves after its job was aborted settles nothing.
				if (!current.live) return;
				endedFor = inputs;
				accept(outcome);
				if (stats.last?.final) stats.finals++;
				return;
			}
			stats.lastReason = outcome.reason;
			stats[outcome.status]++;
			// Our own abort leaves the inputs open; any other ending waits for a change.
			if (!controller.signal.aborted) endedFor = inputs;
		});
	}

	return {
		overlay,
		/**
		 * Called once per World frame before the draw. Hides a stale tile, aborts
		 * a stale job, and schedules a new one after the view has rested.
		 */
		frame() {
			if (disposed) return;
			const scene = options.scene();
			const camera = options.camera();
			const size = options.size();
			const settled = options.settled();
			if (!scene || !camera || !size) return hide();
			attach(scene);
			camera.updateMatrixWorld();
			const key = viewKey(camera, size);
			const epoch = options.client.epoch();
			if (key !== lastKey) {
				lastKey = key;
				lastChange = performance.now();
			}
			let shadingKey = '';
			if (settled) {
				const now = performance.now();
				if (
					!shadingCache ||
					shadingCache.serial !== settled.serial ||
					now - shadingCache.at > SHADING_REFRESH_MS
				)
					shadingCache = {
						serial: settled.serial,
						at: now,
						key: transportShading(participants(options.roots()), settled).key,
					};
				shadingKey = shadingCache.key;
			}
			const valid = (k: { key: string; serial: number; shading: string }) =>
				settled !== null &&
				k.key === key &&
				k.serial === settled.serial &&
				k.shading === shadingKey;
			if (shown && !(valid(shown) && sameEpoch(shown.epoch, epoch))) hide();
			if (job && !valid(job)) abort();
			if (!settled || job || (shown && valid(shown))) return;
			const inputs = `${key}#${settled.serial}#${shadingKey}#${JSON.stringify(epoch)}`;
			if (inputs === endedFor) return;
			const wait = REST_MS - (performance.now() - lastChange);
			if (wait > 0) {
				if (restTimer === null)
					restTimer = setTimeout(() => {
						restTimer = null;
						options.invalidate();
					}, wait);
				return;
			}
			start(key, settled, camera, size, inputs);
		},
		stats: (): G3StageStats => ({ ...stats }),
		dispose() {
			if (disposed) return;
			disposed = true;
			abort();
			attachedTo?.remove(overlay);
			attachedTo = null;
			tile.dispose();
		},
	};
}
