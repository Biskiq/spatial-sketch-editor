/**
 * G3 · the settled view tile, hosted in the World's optical worker beside V1
 * and D1 (one optical world, one install, one epoch).
 *
 * A job names one camera view of the accepted epoch. Each tile pixel's
 * centre primary ray decides **ownership**: G3 owns the pixel when that ray's
 * first V1 surface is an admitted dielectric solid, a thin pane, or an opaque
 * surface of the sharp specular class (`surface.ts`). Every sample of an owned
 * pixel computes the pixel's complete radiance (its edges included); every
 * other pixel stays with the raster plus D1's settled display, so each
 * contribution has exactly one producer. A centre ray V1 cannot resolve is
 * not owned (the raster keeps it) and is counted.
 *
 * Passes publish cumulatively (`passes`, samples per pixel) with fresh
 * buffers. A new install, a cancel, or a superseding job stops the run at the
 * next chunk; nothing published by a stopped run is ever reused.
 */
import type { OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import type { Epoch, SurfaceShading } from '../optics/types';
import type { DiffuseSources, Rgb } from '../diffuse/types';
import type { DiffuseClosure } from '../diffuse/engine';
import type { Vec3 } from '../atmosphere/types';
import { createLightSet } from './lights';
import {
	mediumStackAt,
	newStats,
	tracePathSample,
	type TraceContext,
	type TraceStats,
} from './path';
import { hashKey, sampler } from './random';
import { specularOwned } from './surface';

/** The longest tile edge G3 traces; larger views are upsampled (labelled). */
export const TILE_MAX_EDGE = 480;
export const DEFAULT_PASSES = [1, 4, 16, 64] as const;
/** Paths between cancellation checks. */
const MIN_CHUNK_PATHS = 32;
const MAX_CHUNK_PATHS = 256;
const CHUNK_BUDGET_MS = 4;
/** The sampler stream of a pixel's wavelength rotation (no sample index reaches it). */
const WAVELENGTH_STREAM = 0x7fffffff;

export type TraceView = {
	/** Identity of the camera pose, projection and size this tile is for. */
	key: string;
	width: number;
	height: number;
	/** Column-major `camera.projectionMatrixInverse`. */
	inverseProjection: readonly number[];
	/** Column-major `camera.matrixWorld`. */
	world: readonly number[];
};

export type TraceJob = {
	view: TraceView;
	sources: DiffuseSources;
	/** Surface response by drawable (Three material uuid, V1 `drawableId`). */
	shading: [string, SurfaceShading][];
	/** Cumulative samples per pixel after each published pass. */
	passes?: readonly number[];
	/** Close diffuse continuations on D1's retained solve when it matches. */
	closure?: boolean;
	/** Scene radius for source selection (metres). */
	radius?: number;
};

export type TraceStatsOut = Omit<TraceStats, 'labels'> & { labels: string[] };

export type TracePass = {
	view: string;
	width: number;
	height: number;
	spp: number;
	/** Linear RGB radiance and ownership (alpha 1 owned, 0 raster) per pixel. */
	radiance: Float32Array;
	/** Owned pixel count. */
	owned: number;
	/** Centre rays V1 could not resolve (left to the raster). */
	unresolved: number;
	final: boolean;
	labels: string[];
	closure: 'd1' | 'traced';
	stats: TraceStatsOut;
	milliseconds: number;
	bytes: number;
};

export type TraceOutcome =
	| { status: 'pass'; epoch: Epoch; pass: TracePass }
	| { status: 'cancelled' | 'superseded' | 'refused'; epoch: Epoch; reason: string };

const yieldTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function transformPoint(m: readonly number[], x: number, y: number, z: number): Vec3 {
	const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
	return [
		(m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w,
		(m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w,
		(m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) / w,
	];
}

/** The primary ray through normalized device coordinates (perspective views). */
export function primaryRay(view: TraceView, ndcX: number, ndcY: number) {
	// Two depths inside both [0, 1] and [−1, 1] clip conventions.
	const a = transformPoint(view.world, ...transformPoint(view.inverseProjection, ndcX, ndcY, 0.25));
	const b = transformPoint(view.world, ...transformPoint(view.inverseProjection, ndcX, ndcY, 0.75));
	const origin: Vec3 = [view.world[12]!, view.world[13]!, view.world[14]!];
	const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	const l = Math.hypot(d[0], d[1], d[2]);
	return { origin, direction: [d[0] / l, d[1] / l, d[2] / l] as Vec3 };
}

/** Whether the view is a perspective projection (the only one G3 traces). */
export function perspective(view: TraceView): boolean {
	// three: a perspective inverse projection has a non-zero w row in z.
	return Math.abs(view.inverseProjection[11]!) > 1e-12 || Math.abs(view.inverseProjection[15]!) < 1;
}

export type TraceClosureSource = (
	epoch: Epoch,
	sources: string,
) => { closure: DiffuseClosure; reflectance: string } | null;

const NATIVE_PROBES = [
	[0.25, 0.25],
	[0.75, 0.25],
	[0.25, 0.75],
	[0.75, 0.75],
] as const;

const CAPPED_PROBES = [
	[0.5, 0.5],
	[0.25, 0.25],
	[0.75, 0.25],
	[0.25, 0.75],
	[0.75, 0.75],
] as const;

async function findOwnedPixels(
	scene: OpticalScene,
	view: TraceView,
	width: number,
	height: number,
	capped: boolean,
	shading: ReadonlyMap<string, SurfaceShading>,
	labels: Set<string>,
	stopped: () => boolean,
): Promise<{ owned: number[]; unresolved: number } | null> {
	const owned: number[] = [];
	let unresolved = 0;
	let deferredPartial = 0;
	let rowsSinceYield = 0;
	let sliceStarted = performance.now();
	const probes = capped ? CAPPED_PROBES : NATIVE_PROBES;
	for (let y = 0; y < height; y++) {
		if (rowsSinceYield >= 16 || (rowsSinceYield > 0 && performance.now() - sliceStarted >= 4)) {
			await yieldTask();
			if (stopped()) return null;
			rowsSinceYield = 0;
			sliceStarted = performance.now();
		}
		rowsSinceYield += 1;
		for (let x = 0; x < width; x++) {
			let ownedHits = 0;
			let hasUncertain = false;
			for (const [ox, oy] of probes) {
				const { origin, direction } = primaryRay(
					view,
					((x + ox) / width) * 2 - 1,
					1 - ((y + oy) / height) * 2,
				);
				const r = queryOpticalScene(scene, {
					kind: 'nearest',
					ray: { origin, direction, mip: 0 },
				});
				if (r.status === 'uncertain') {
					hasUncertain = true;
					if (r.reason.startsWith('solid-')) labels.add(r.reason);
					break;
				}
				if (r.status !== 'hit') continue;
				const face = r.hit.mediumInterface;
				const sh = shading.get(r.hit.materialId);
				if (face.kind !== 'opaque' || (sh && specularOwned(sh))) ownedHits++;
			}
			if (hasUncertain) unresolved++;
			else if (capped) {
				// At capped resolution, own only strictly interior texels (5/5 owned) so
				// partial silhouettes and thin foreground occluders keep crisp native raster.
				if (ownedHits === probes.length) owned.push(y * width + x);
				else if (ownedHits > 0) deferredPartial++;
			} else if (ownedHits > 0) owned.push(y * width + x);
		}
	}
	if (deferredPartial > 0) labels.add('mixed-resolution-conservative-ownership');
	return { owned, unresolved };
}

export function createTraceHost(scene: OpticalScene, closureSource: TraceClosureSource) {
	let running: { id: number; stopped: boolean } | null = null;
	return {
		interrupt() {
			if (running) running.stopped = true;
		},
		cancel(id: number) {
			if (running?.id === id) running.stopped = true;
		},
		async run(
			id: number,
			epoch: Epoch,
			job: TraceJob,
			publish: (outcome: TraceOutcome) => void,
		): Promise<TraceOutcome> {
			if (!scene.current(epoch))
				return { status: 'superseded', epoch, reason: 'obsolete-acceptance' };
			if (running) running.stopped = true;
			const token = { id, stopped: false };
			running = token;
			// A closure that D1 re-solves mid-tile would mix two solutions: stop instead.
			let closureHeld = false;
			const stopped = () =>
				token.stopped ||
				!scene.current(epoch) ||
				(closureHeld && closureSource(epoch, job.sources.key) === null);
			const started = performance.now();
			try {
				const { view } = job;
				if (!perspective(view))
					return { status: 'refused', epoch, reason: 'unsupported-projection' };
				if (!(view.width > 0 && view.height > 0))
					return { status: 'refused', epoch, reason: 'empty-view' };
				const labels = new Set<string>();
				const scale = Math.min(1, TILE_MAX_EDGE / Math.max(view.width, view.height));
				if (scale < 1) labels.add('tile-resolution-capped');
				const width = Math.max(1, Math.round(view.width * scale));
				const height = Math.max(1, Math.round(view.height * scale));
				const shading = new Map(job.shading);

				// D1 closes diffuse continuations only for its exact epoch, sources and reflectance.
				let closure: DiffuseClosure | null = null;
				if (job.closure !== false) {
					const held = closureSource(epoch, job.sources.key);
					if (held && reflectanceMatches(held.reflectance, shading)) {
						closure = held.closure;
						closureHeld = true;
					} else labels.add(held ? 'closure-reflectance-mismatch' : 'closure-unavailable');
				}
				if (!closure) labels.add('traced-indirect');
				else labels.add('closure-diffuse-only');

				const stats = newStats();
				const radius = job.radius ?? sceneRadius(scene);
				const lights = createLightSet(job.sources, radius);
				const ctx: TraceContext = {
					scene,
					lights,
					shading,
					closure,
					fog: job.sources.fog ?? [],
					weather: job.sources.sky?.field.weather,
					medium: job.sources.fog?.length
						? {
								scene,
								volumes: job.sources.fog,
								lights: job.sources.lights,
								weather: job.sources.sky?.field.weather,
								diffuse: (job.sources.skyIrradiance ?? [0, 0, 0]).map((e) => e / Math.PI) as Rgb,
								work: { uncertain: 0 },
							}
						: null,
					stats,
				};
				if (ctx.medium) labels.add('fog-isotropic-sky-inscatter');
				const stack = mediumStackAt(ctx, primaryRay(view, 0, 0).origin);
				if (stack === 'uncertain')
					return { status: 'refused', epoch, reason: 'camera-medium-uncertain' };
				if (stack.length) labels.add('camera-in-solid');

				// Ownership: 2×2 at native resolution; conservative 5/5 interior-only
				// when capped below viewport resolution so thin foreground occluders and
				// partial silhouettes stay crisp in the native raster.
				const probe = await findOwnedPixels(
					scene,
					view,
					width,
					height,
					scale < 1,
					shading,
					labels,
					stopped,
				);
				if (!probe) return stop(epoch, scene);
				const { owned, unresolved } = probe;

				const passes = (job.passes ?? DEFAULT_PASSES).filter((n) => n > 0);
				const final = passes[passes.length - 1] ?? 0;
				const sum = new Float64Array(width * height * 3);
				const validCount = new Uint32Array(width * height);
				const invalidCount = new Uint32Array(width * height);
				const seed = hashKey(view.key);
				let done = 0;
				let chunkPaths = 0;
				let chunkStarted = performance.now();
				let last: TraceOutcome | null = null;
				for (const target of passes) {
					for (let s = done; s < target; s++)
						for (const pixel of owned) {
							if (
								chunkPaths >= MIN_CHUNK_PATHS &&
								(chunkPaths >= MAX_CHUNK_PATHS ||
									performance.now() - chunkStarted >= CHUNK_BUDGET_MS)
							) {
								await yieldTask();
								if (stopped()) return stop(epoch, scene);
								chunkPaths = 0;
								chunkStarted = performance.now();
							}
							chunkPaths += 1;
							const rng = sampler(seed, pixel, s);
							const px = pixel % width;
							const py = Math.floor(pixel / width);
							const { origin, direction } = primaryRay(
								view,
								((px + rng.next()) / width) * 2 - 1,
								1 - ((py + rng.next()) / height) * 2,
							);
							// The pixel's own rotation of its wavelength sequence.
							const rotation = sampler(seed, pixel, WAVELENGTH_STREAM).next();
							const sample = tracePathSample(
								ctx,
								{ origin, direction, stack, stratum: s, rotation },
								rng,
							);
							if (!sample.qualified) {
								invalidCount[pixel]! += 1;
								continue;
							}
							const v = sample.radiance;
							sum[pixel * 3] += v[0];
							sum[pixel * 3 + 1] += v[1];
							sum[pixel * 3 + 2] += v[2];
							validCount[pixel]! += 1;
						}
					done = target;
					const radiance = new Float32Array(width * height * 4);
					let validOwned = 0;
					let withheldPixels = 0;
					for (const pixel of owned) {
						const count = validCount[pixel]!;
						if (count === 0 || invalidCount[pixel]! > 0) {
							withheldPixels++;
							continue;
						}
						radiance[pixel * 4] = sum[pixel * 3]! / count;
						radiance[pixel * 4 + 1] = sum[pixel * 3 + 1]! / count;
						radiance[pixel * 4 + 2] = sum[pixel * 3 + 2]! / count;
						radiance[pixel * 4 + 3] = 1;
						validOwned++;
					}
					for (const label of stats.labels) labels.add(label);
					if (stats.causticOmitted) labels.add('caustic-omitted');
					if (stats.truncatedDepth || stats.truncatedWork) labels.add('path-truncated');
					if (Object.keys(stats.uncertain).length) labels.add('uncertain-paths');
					if (stats.stackMismatch || stats.stackOverflow) labels.add('solid-stack-mismatch');
					if (stats.shadingLeak) labels.add('shading-normal-leak');
					last = {
						status: 'pass',
						epoch,
						pass: {
							view: view.key,
							width,
							height,
							spp: done,
							radiance,
							owned: validOwned,
							unresolved: unresolved + withheldPixels,
							final: target === final,
							labels: [...labels].sort(),
							closure: closure ? 'd1' : 'traced',
							stats: { ...stats, uncertain: { ...stats.uncertain }, labels: [...stats.labels] },
							milliseconds: performance.now() - started,
							bytes:
								sum.byteLength +
								validCount.byteLength +
								invalidCount.byteLength +
								radiance.byteLength +
								lights.bytes,
						},
					};
					if (target !== final) publish(last);
				}
				return last ?? { status: 'refused', epoch, reason: 'no-passes' };
			} finally {
				if (running === token) running = null;
			}
		},
	};
}

function stop(epoch: Epoch, scene: OpticalScene): TraceOutcome {
	return scene.current(epoch)
		? { status: 'cancelled', epoch, reason: 'cancelled' }
		: { status: 'superseded', epoch, reason: 'obsolete-acceptance' };
}

function sceneRadius(scene: OpticalScene): number {
	let r = 1;
	for (const o of scene.occurrences.values()) {
		const b = o.bounds;
		if (b.isEmpty()) continue;
		r = Math.max(r, ...b.min.toArray().map(Math.abs), ...b.max.toArray().map(Math.abs));
	}
	return r;
}

/** D1's published reflectance (JSON of its job table) equals G3's Lambert share. */
function reflectanceMatches(json: string, shading: ReadonlyMap<string, SurfaceShading>): boolean {
	let table: [string, { rho: number[] }][];
	try {
		table = JSON.parse(json);
	} catch {
		return false;
	}
	const d1 = new Map(table);
	for (const [id, s] of shading) {
		const entry = d1.get(id);
		if (!entry) continue;
		if (entry.rho.some((v, c) => Math.abs(v - s.rho[c]!) > 1e-6)) return false;
	}
	return true;
}
