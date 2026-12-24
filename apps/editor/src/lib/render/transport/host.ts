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
import { createBounceFilter, type EyeBounce } from './bounce-filter';
import { createGuideImages } from './guide-images';
import { createBroadGuide, type BroadGuide, type GuideTargets } from './broad-guide';
import { flatSheets } from '../optics/flat-sheet';
import type { OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import type { Epoch, OpticalHit, SurfaceShading } from '../optics/types';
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
import { createPixelSampler } from './pixel-sampler';
import { unevenPixels } from './uneven-pixels';
import { hashKey, sampler } from './random';
import { specularOwned } from './surface';
import { solveCausticSteps, type SolvedCaustic } from '../g4/caustic-closure';
import { bouncedLight, traceEyePathSample } from '../g4/eye-transport';
import { uReceiverEntryForLeaf } from '../g4/u-receiver';
import { findUReceiverTableLeaf } from '../g4/u-receiver-table';
import {
	ADDITIVE_TOLERANCE,
	OWNERSHIP_PROBES,
	composeCausticSample,
	filterFractionalComposition,
	resolvePixelOwnership,
	tileReplacesRasterSuffix,
	type CompositionFilterSample,
	type OwnershipProbeResult,
} from '../g4/composition-policy';
import {
	CAUSTIC_TRACE_CONTRACT,
	CAUSTIC_TRACE_REFERENCE_CONTRACT,
	buildCausticTraceRuntime,
	type CausticTraceInput,
	type CausticTraceReferenceResolver,
	type CausticTraceServerInput,
} from '../g4/publication';

/** The longest tile edge G3 traces; larger views are upsampled (labelled). */
export const TILE_MAX_EDGE = 480;
export const DEFAULT_PASSES = [1, 4, 16, 64] as const;
/**
 * Beyond `whole` samples a pixel, only this share of the pixels gets more. In the gallery that
 * leaves 0.054 of relative error where 64 samples everywhere leave 0.050, for 26 a pixel.
 */
export const DEFAULT_REFINEMENT = { whole: 16, share: 0.2 } as const;
/** Paths between cancellation checks; the first ones in a room also work out where to aim. */
const MIN_CHUNK_PATHS = 4;
const MAX_CHUNK_PATHS = 256;
const CHUNK_BUDGET_MS = 4;
/** Pixels whose ownership is settled between two looks at the clock. */
const OWNERSHIP_SLICE_PIXELS = 8;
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
	/** Passes beyond `whole` go to this share of the pixels. By default only without `passes`. */
	refinement?: { readonly whole: number; readonly share: number };
	/** Close diffuse continuations on D1's retained solve when it matches. */
	closure?: boolean;
	/** Opt-in Stage 3c/6b caustic publication: inline payload or resident generation reference. */
	caustic?: CausticTraceServerInput;
};

export type TraceStatsOut = Omit<TraceStats, 'labels'> & { labels: string[] };

export type TracePassG4 = {
	readonly publicationVersion: string;
	readonly qualified: boolean;
	readonly diagnostic: boolean;
	readonly labels: string[];
	readonly additiveTolerance: number;
	readonly maxAdditiveError: number;
	readonly additiveOk: boolean;
	readonly ownedPixels: number;
	readonly qualifiedPixels: number;
	readonly provisionalPixels: number;
	readonly refusedPixels: number;
	readonly dispersivePixels: number;
	readonly coverage: {
		readonly noD1: boolean;
		readonly closureMiss: boolean;
		readonly g3OnlyFallback: boolean;
		readonly noG4: boolean;
		readonly refusedPath: boolean;
		readonly provisionalQDiagnostic: boolean;
		readonly dispersiveRgbBoundary: boolean;
		readonly qualified: boolean;
	};
	readonly channels: {
		readonly ordinary: Float64Array;
		readonly retainedQ: Float64Array;
		readonly explicitU: Float64Array;
		readonly combined: Float64Array;
	};
	/** Boundary-aware fractional composition and suffix replacement telemetry. */
	readonly fractional?: {
		readonly boundaryPixels: number;
		readonly fractionalOwnedPixels: number;
		readonly rasterRetainedPixels: number;
		readonly replacedSuffixPixels: number;
		readonly retainedSuffixPixels: number;
		readonly foregroundExcluded: number;
		readonly surfaceBoundaryExcluded: number;
		readonly zeroCoverageExcluded: number;
		readonly labels: string[];
	};
};

export type TracePass = {
	view: string;
	width: number;
	height: number;
	/** Samples of the pixels with the most. */
	spp: number;
	/** Samples taken so far, over all pixels. */
	samples: number;
	/** Linear RGB radiance and ownership (alpha 1 owned, 0 raster) per pixel. */
	radiance: Float32Array;
	/** Colour and normal of what each pixel sees (`guide-images.ts`), for display only. */
	guides: Float32Array;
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
	/** Present only when the job carried an opt-in G4 caustic publication. */
	g4?: TracePassG4;
};

export type TraceOutcome =
	| { status: 'pass'; epoch: Epoch; pass: TracePass }
	| { status: 'cancelled' | 'superseded' | 'refused'; epoch: Epoch; reason: string };

import { yieldCooperative } from '../optics/yield';

const yieldTask = yieldCooperative;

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

type PixelProbeHit = {
	readonly result: OwnershipProbeResult;
	readonly surfaceId: string | null;
	readonly distance: number;
	readonly opaqueNonG4: boolean;
};

type BoundaryPixelMeta = {
	readonly centerSurfaceId: string | undefined;
	readonly probes: readonly PixelProbeHit[];
	readonly minOwnedDistance: number;
};

function uReceiverTransportAvailable(
	runtime: ReturnType<typeof buildCausticTraceRuntime>,
	hit: OpticalHit,
): boolean {
	const store = runtime.uStore;
	const resolver = runtime.uPointResolver;
	if (!store || !resolver) return false;
	const point = resolver.resolve(hit);
	if (!point || point.side !== hit.side) return false;
	const entry = uReceiverEntryForLeaf(store, point.leafId);
	if (!entry) {
		const leaf = store.table ? findUReceiverTableLeaf(store.table, point.leafId) : null;
		return leaf !== null && leaf.side === point.side;
	}
	if (entry.side !== point.side || entry.coverage === 'unavailable') return false;
	if (!entry.response.incidentEligible || entry.response.class !== 'U') return false;
	// Empty source evidence (for example an unsampled producer leaf) cannot
	// answer an exact U query. Keep it with the raster path instead of letting
	// G4 own and refuse the pixel.
	return entry.events.some(
		(event) => event.family === entry.response.family && event.side === point.side,
	);
}

async function findOwnedPixels(
	scene: OpticalScene,
	view: TraceView,
	width: number,
	height: number,
	capped: boolean,
	shading: ReadonlyMap<string, SurfaceShading>,
	g4Runtime: ReturnType<typeof buildCausticTraceRuntime> | null,
	labels: Set<string>,
	stopped: () => boolean,
): Promise<{
	owned: number[];
	unresolved: number;
	boundaries: Map<number, BoundaryPixelMeta>;
	/** Owned pixels that only the caustic light brings in. */
	g4Only: Set<number>;
} | null> {
	const owned: number[] = [];
	const g4Only = new Set<number>();
	const boundaries = new Map<number, BoundaryPixelMeta>();
	let unresolved = 0;
	let deferredPartial = 0;
	let sliceStarted = performance.now();
	const mode = capped ? ('capped-5x5' as const) : ('native-2x2' as const);
	const probes = OWNERSHIP_PROBES[mode];
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			// One row of a scene with caustic light can cost several slices.
			if (x % OWNERSHIP_SLICE_PIXELS === 0 && performance.now() - sliceStarted >= 4) {
				await yieldTask();
				if (stopped()) return null;
				sliceStarted = performance.now();
			}
			const results: OwnershipProbeResult[] = [];
			const ordinaryResults: OwnershipProbeResult[] = [];
			const hits: PixelProbeHit[] = [];
			let ownedHits = 0;
			let minOwnedDistance = Number.POSITIVE_INFINITY;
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
					if (r.reason.startsWith('solid-')) labels.add(r.reason);
					results.push('unresolved');
					ordinaryResults.push('unresolved');
					hits.push({
						result: 'unresolved',
						surfaceId: null,
						distance: Number.POSITIVE_INFINITY,
						opaqueNonG4: false,
					});
					break;
				}
				if (r.status !== 'hit') {
					results.push('raster');
					ordinaryResults.push('raster');
					hits.push({
						result: 'raster',
						surfaceId: null,
						distance: Number.POSITIVE_INFINITY,
						opaqueNonG4: false,
					});
					continue;
				}
				const face = r.hit.mediumInterface;
				const sh = shading.get(r.hit.materialId);
				const g4Receiver =
					g4Runtime !== null &&
					(g4Runtime.provider.query(r.hit).ok || uReceiverTransportAvailable(g4Runtime, r.hit));
				const ordinaryOwned = face.kind !== 'opaque' || (sh && specularOwned(sh));
				const isOwned = ordinaryOwned || g4Receiver;
				const surfaceId = `${r.hit.instancePath}|${r.hit.materialId}`;
				results.push(isOwned ? 'owned' : 'raster');
				ordinaryResults.push(ordinaryOwned ? 'owned' : 'raster');
				if (isOwned) {
					ownedHits++;
					minOwnedDistance = Math.min(minOwnedDistance, r.hit.distance);
				}
				hits.push({
					result: isOwned ? 'owned' : 'raster',
					surfaceId,
					distance: r.hit.distance,
					opaqueNonG4: !isOwned && face.kind === 'opaque',
				});
			}
			const decision = resolvePixelOwnership(mode, results);
			for (const label of decision.labels) labels.add(label);
			if (decision.unresolved) unresolved++;
			else if (decision.owned) {
				const pixel = y * width + x;
				owned.push(pixel);
				if (!resolvePixelOwnership(mode, ordinaryResults).owned) g4Only.add(pixel);
				if (g4Runtime !== null && ownedHits > 0 && ownedHits < hits.length) {
					let centerSurfaceId: string | undefined;
					if (capped) {
						centerSurfaceId = hits[0]?.surfaceId ?? undefined;
					} else {
						const centerRay = primaryRay(
							view,
							((x + 0.5) / width) * 2 - 1,
							1 - ((y + 0.5) / height) * 2,
						);
						const centerHit = queryOpticalScene(scene, {
							kind: 'nearest',
							ray: { origin: centerRay.origin, direction: centerRay.direction, mip: 0 },
						});
						if (centerHit.status === 'hit') {
							centerSurfaceId = `${centerHit.hit.instancePath}|${centerHit.hit.materialId}`;
						}
					}
					boundaries.set(pixel, { centerSurfaceId, probes: hits, minOwnedDistance });
				}
			} else if (decision.deferredPartial) deferredPartial++;
		}
	}
	if (deferredPartial > 0) labels.add('mixed-resolution-conservative-ownership');
	return { owned, unresolved, boundaries, g4Only };
}

export function createTraceHost(
	scene: OpticalScene,
	closureSource: TraceClosureSource,
	options: { readonly resolveCausticReference?: CausticTraceReferenceResolver } = {},
) {
	let running: { id: number; stopped: boolean } | null = null;
	/** Where bounces aim, kept for as long as D1 holds the solution it was made from. */
	let aims: {
		readonly solution: object;
		readonly key: string;
		readonly targets: GuideTargets;
		readonly ordinary: BroadGuide;
		caustic: { readonly of: object; readonly solved: SolvedCaustic } | null;
	} | null = null;
	const aimsFor = (closure: DiffuseClosure | null, epoch: Epoch, sources: string) => {
		const { solution, targets } = closure ?? {};
		const key = JSON.stringify([epoch, sources]);
		if (!solution || !targets) aims = null;
		else if (aims?.solution !== solution || aims.key !== key) {
			const places = targets();
			aims = {
				solution,
				key,
				targets: places,
				ordinary: createBroadGuide(places, scene, [...flatSheets(scene)]),
				caustic: null,
			};
		}
		return aims;
	};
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
			// A resolved resident generation that becomes non-live mid-trace must
			// never mix earlier samples with post-release fallback samples.
			let g4ReferenceLive: (() => boolean) | null = null;
			const g4ReferenceReleased = () => g4ReferenceLive !== null && !g4ReferenceLive();
			const stopped = () =>
				token.stopped ||
				!scene.current(epoch) ||
				g4ReferenceReleased() ||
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
				const aim = aimsFor(closure, epoch, job.sources.key);
				if (!closure) labels.add('traced-indirect');
				else labels.add('closure-diffuse-only');

				const stats = newStats();
				const lights = createLightSet(job.sources);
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
					guide: aim?.ordinary ?? null,
				};
				if (ctx.medium) labels.add('fog-isotropic-sky-inscatter');
				const stack = mediumStackAt(ctx, primaryRay(view, 0, 0).origin);
				if (stack === 'uncertain')
					return { status: 'refused', epoch, reason: 'camera-medium-uncertain' };
				if (stack.length) labels.add('camera-in-solid');

				const g4Enabled = job.caustic !== undefined;
				let g4Runtime: ReturnType<typeof buildCausticTraceRuntime> | null = null;
				let g4Refused = false;
				if (job.caustic) {
					try {
						if (job.caustic.contract === CAUSTIC_TRACE_CONTRACT) {
							const runtime = buildCausticTraceRuntime(job.caustic as CausticTraceInput);
							if (runtime.provider.isAvailable()) g4Runtime = runtime;
							else {
								g4Refused = true;
								labels.add('g4-provider-unavailable');
							}
						} else if (job.caustic.contract === CAUSTIC_TRACE_REFERENCE_CONTRACT) {
							const resolved = options.resolveCausticReference?.(job.caustic, epoch);
							if (resolved?.ok && resolved.runtime.provider.isAvailable()) {
								g4Runtime = resolved.runtime;
								g4ReferenceLive =
									resolved.isLive ?? (() => resolved.runtime.provider.isAvailable());
							} else {
								g4Refused = true;
								labels.add('g4-generation-unavailable');
								if (resolved && !resolved.ok) labels.add(`g4:${resolved.reason}`);
							}
						} else {
							g4Refused = true;
							labels.add('g4-provider-unavailable');
						}
					} catch {
						g4Refused = true;
						labels.add('g4-provider-unavailable');
					}
				}
				const eyeSeed = g4Enabled ? hashKey(`${view.key}#g4-eye`) : 0;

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
					g4Runtime,
					labels,
					stopped,
				);
				if (!probe) return stop(epoch, scene);
				const { owned, unresolved, boundaries, g4Only } = probe;

				const eyeSource = g4Runtime && {
					qProvider: g4Runtime.provider,
					...(g4Runtime.uStore ? { uStore: g4Runtime.uStore } : {}),
					...(g4Runtime.uPointResolver ? { uPointResolver: g4Runtime.uPointResolver.resolve } : {}),
					...(job.caustic?.uExpectedIdentity
						? { uExpectedIdentity: job.caustic.uExpectedIdentity }
						: {}),
					...(g4Runtime.daylight ? { daylight: g4Runtime.daylight.sampler(scene) } : {}),
					...(g4Runtime.dispersiveReplay ? { dispersiveReplay: g4Runtime.dispersiveReplay } : {}),
				};
				if (aim && g4Runtime && eyeSource && aim.caustic?.of !== g4Runtime.provider) {
					const steps = solveCausticSteps(ctx, eyeSource, aim.targets, g4Runtime.daylight?.means);
					let sliceStarted = performance.now();
					let step = steps.next();
					for (; !step.done; step = steps.next()) {
						if (performance.now() - sliceStarted < CHUNK_BUDGET_MS) continue;
						await yieldTask();
						if (stopped()) return stop(epoch, scene);
						sliceStarted = performance.now();
					}
					aim.caustic = { of: g4Runtime.provider, solved: step.value };
				}
				const solvedCaustic = g4Runtime ? (aim?.caustic?.solved ?? null) : null;

				const passes = (job.passes ?? DEFAULT_PASSES).filter((n) => n > 0);
				const final = passes[passes.length - 1] ?? 0;
				const refinement = job.refinement ?? (job.passes ? null : DEFAULT_REFINEMENT);
				let sampled = owned;
				let samples = 0;
				const sum = new Float64Array(width * height * 3);
				const validCount = new Uint32Array(width * height);
				const invalidCount = new Uint32Array(width * height);
				const g4Sum = g4Enabled ? new Float64Array(width * height * 9) : null;
				const g4Flags = g4Enabled ? new Uint8Array(width * height) : null;
				const g4Unqualified = g4Enabled ? new Uint8Array(width * height) : null;
				const g4Bounce = g4Enabled ? createBounceFilter(width, height, 2) : null;
				const bounce = createBounceFilter(width, height, 1);
				const guides = createGuideImages(width, height, shading);
				const g4Labels = new Set<string>();
				let g4MaxSampleAdditiveError = 0;
				const G4_PROVISIONAL = 1;
				const G4_REFUSED = 2;
				const G4_DISPERSIVE = 4;
				const G4_G3_ONLY = 8;
				const G4_NO_G4 = 16;
				const G4_NO_D1 = 32;
				const G4_CLOSURE_MISS = 64;
				const seed = hashKey(view.key);
				const samplerOf = createPixelSampler(seed, width, final);
				const eyeSamplerOf = createPixelSampler(eyeSeed, width, final);
				let done = 0;
				let chunkPaths = 0;
				let chunkStarted = performance.now();
				let last: Extract<TraceOutcome, { status: 'pass' }> | null = null;
				for (const target of passes) {
					if (g4ReferenceReleased()) return stop(epoch, scene);
					if (refinement && last && done >= refinement.whole && sampled === owned)
						sampled = unevenPixels(last.pass.radiance, width, height, owned, refinement.share);
					samples += sampled.length * (target - done);
					for (let s = done; s < target; s++)
						for (const pixel of sampled) {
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
							const rng = samplerOf(pixel, s);
							const px = pixel % width;
							const py = Math.floor(pixel / width);
							const { origin, direction } = primaryRay(
								view,
								((px + rng.next()) / width) * 2 - 1,
								1 - ((py + rng.next()) / height) * 2,
							);
							// The pixel's own rotation of its wavelength sequence.
							const rotation = sampler(seed, pixel, WAVELENGTH_STREAM).next();
							let eyeBounce: EyeBounce | null = null;
							const sample = tracePathSample(
								ctx,
								{ origin, direction, stack, stratum: s, rotation },
								rng,
							);
							if (!sample.qualified) {
								invalidCount[pixel]! += 1;
								continue;
							}
							if (g4Enabled && g4Sum && g4Flags && g4Unqualified && job.caustic) {
								let eyeSample = null;
								if (eyeSource) {
									const eyeRng = eyeSamplerOf(pixel, s);
									const eyeRotation = sampler(eyeSeed, pixel, WAVELENGTH_STREAM).next();
									eyeSample = traceEyePathSample({
										ctx,
										origin,
										direction,
										sampler: eyeRng,
										pixelOwner: `${view.key}:${pixel}`,
										pathTag: `g4:${pixel}`,
										stratum: s,
										rotation: eyeRotation,
										stack,
										transient: true,
										...(sample.first ? { first: sample.first } : {}),
										...eyeSource,
										guide: solvedCaustic?.guide ?? null,
										closure: solvedCaustic?.closure ?? null,
									});
								}
								const composed = composeCausticSample({
									ordinary: sample.radiance,
									ordinaryQualified: sample.qualified,
									eye: eyeSample,
									d1: closure ? 'available' : 'missing',
									closureMiss: closure === null,
									refusedPath: g4Refused,
									diagnosticOptIn: job.caustic.allowProvisional === true,
									spectralFirst: job.caustic.spectralFirst === true,
								});
								eyeBounce = eyeSample?.bounce ?? null;
								// A refused eye path adds no light, so it has none to share.
								if (g4Bounce && eyeSample?.bounce && composed.fallback === 'none')
									g4Bounce.add(pixel, eyeSample.bounce, bouncedLight(eyeSample));
								g4MaxSampleAdditiveError = Math.max(
									g4MaxSampleAdditiveError,
									composed.additive.maxError,
								);
								const base = pixel * 9;
								const o = composed.channels.ordinary;
								const rq = composed.channels.retainedQ;
								const eu = composed.channels.explicitU;
								g4Sum[base] += o[0];
								g4Sum[base + 1] += o[1];
								g4Sum[base + 2] += o[2];
								g4Sum[base + 3] += rq[0];
								g4Sum[base + 4] += rq[1];
								g4Sum[base + 5] += rq[2];
								g4Sum[base + 6] += eu[0];
								g4Sum[base + 7] += eu[1];
								g4Sum[base + 8] += eu[2];
								let flags = 0;
								if (composed.coverage.provisionalQDiagnostic) flags |= G4_PROVISIONAL;
								if (composed.coverage.refusedPath) flags |= G4_REFUSED;
								if (composed.coverage.dispersiveRgbBoundary) flags |= G4_DISPERSIVE;
								if (composed.coverage.g3OnlyFallback) flags |= G4_G3_ONLY;
								if (composed.coverage.noG4) flags |= G4_NO_G4;
								if (composed.coverage.noD1) flags |= G4_NO_D1;
								if (composed.coverage.closureMiss) flags |= G4_CLOSURE_MISS;
								g4Flags[pixel] |= flags;
								if (!composed.qualified) g4Unqualified[pixel] = 1;
								for (const label of composed.coverage.labels) g4Labels.add(label);
							}
							// Pixels owned only for caustic light share among themselves, so that turning it
							// on leaves the ordinary light of all others as it was.
							if (sample.bounce)
								bounce.add(pixel, sample.bounce, sample.bouncedLight, g4Only.has(pixel) ? 1 : 0);
							guides.add(pixel, sample.bounce ?? eyeBounce);
							const v = sample.radiance;
							sum[pixel * 3] += v[0];
							sum[pixel * 3 + 1] += v[1];
							sum[pixel * 3 + 2] += v[2];
							validCount[pixel]! += 1;
						}
					done = target;
					const corrections: Float64Array[] = [];
					for (const filter of g4Bounce ? [bounce, g4Bounce] : [bounce]) {
						const steps = filter.correctionSteps();
						for (let step = steps.next(); ; step = steps.next()) {
							if (step.done) {
								corrections.push(step.value);
								break;
							}
							if (performance.now() - chunkStarted < CHUNK_BUDGET_MS) continue;
							await yieldTask();
							if (stopped()) return stop(epoch, scene);
							chunkStarted = performance.now();
						}
					}
					const [ordinaryCorrection, bounceCorrection] = corrections;
					const radiance = new Float32Array(width * height * 4);
					let validOwned = 0;
					let withheldPixels = 0;
					let g4Pass: TracePassG4 | undefined;
					let g4Channels: TracePassG4['channels'] | null = null;
					if (g4Enabled && g4Sum && g4Flags && g4Unqualified && job.caustic) {
						g4Channels = {
							ordinary: new Float64Array(width * height * 3),
							retainedQ: new Float64Array(width * height * 3),
							explicitU: new Float64Array(width * height * 3),
							combined: new Float64Array(width * height * 3),
						};
					}
					let maxAdditiveError = g4MaxSampleAdditiveError;
					let additiveOk = g4MaxSampleAdditiveError <= ADDITIVE_TOLERANCE;
					let g4Owned = 0;
					let g4QualifiedPixels = 0;
					let g4ProvisionalPixels = 0;
					let g4RefusedPixels = 0;
					let g4DispersivePixels = 0;
					let g4BoundaryPixels = 0;
					let g4FractionalOwned = 0;
					let g4RasterRetained = 0;
					let g4ReplacedSuffix = 0;
					let g4RetainedSuffix = 0;
					let g4ForegroundExcluded = 0;
					let g4SurfaceBoundaryExcluded = 0;
					let g4ZeroCoverageExcluded = 0;
					const g4FractionalLabels = new Set<string>();
					const zeroChannels = {
						ordinary: [0, 0, 0] as Rgb,
						retainedQ: [0, 0, 0] as Rgb,
						explicitU: [0, 0, 0] as Rgb,
						combined: [0, 0, 0] as Rgb,
					};
					const coverage = {
						noD1: false,
						closureMiss: false,
						g3OnlyFallback: false,
						noG4: false,
						refusedPath: false,
						provisionalQDiagnostic: false,
						dispersiveRgbBoundary: false,
						qualified: false,
					};
					for (const pixel of owned) {
						const count = validCount[pixel]!;
						if (count === 0 || invalidCount[pixel]! > 0) {
							withheldPixels++;
							continue;
						}
						const ordinaryAvg = [
							(sum[pixel * 3]! + ordinaryCorrection![pixel * 3]!) / count,
							(sum[pixel * 3 + 1]! + ordinaryCorrection![pixel * 3 + 1]!) / count,
							(sum[pixel * 3 + 2]! + ordinaryCorrection![pixel * 3 + 2]!) / count,
						] as const;
						let combinedAvg: readonly [number, number, number] = ordinaryAvg;
						let pixelAlpha = 1;
						if (g4Channels && g4Sum && g4Flags && g4Unqualified && job.caustic) {
							const base = pixel * 9;
							let o: Rgb = [ordinaryAvg[0], ordinaryAvg[1], ordinaryAvg[2]];
							const averaged = (c: number) =>
								(g4Sum[base + 3 + c]! + (bounceCorrection?.[pixel * 6 + c] ?? 0)) / count;
							let rq: Rgb = [averaged(0), averaged(1), averaged(2)];
							let eu: Rgb = [averaged(3), averaged(4), averaged(5)];
							// Each sample proved its own sum; averaging the total separately would only
							// add rounding, which a mirrored sun lifts above the additive tolerance.
							let cb: Rgb = [o[0] + rq[0] + eu[0], o[1] + rq[1] + eu[1], o[2] + rq[2] + eu[2]];
							const boundary = boundaries.get(pixel);
							if (boundary) {
								g4BoundaryPixels++;
								const weight = 1 / boundary.probes.length;
								const samples: CompositionFilterSample[] = boundary.probes.map((hit) => {
									const isFg =
										hit.opaqueNonG4 &&
										hit.result === 'raster' &&
										hit.distance < boundary.minOwnedDistance - 1e-4;
									if (hit.result === 'owned') {
										return {
											weight,
											alpha: 1,
											...(hit.surfaceId !== null ? { surfaceId: hit.surfaceId } : {}),
											foregroundOccluder: false,
											channels: { ordinary: o, retainedQ: rq, explicitU: eu, combined: cb },
										};
									}
									if (isFg && hit.surfaceId !== boundary.centerSurfaceId) {
										return {
											weight,
											alpha: 1,
											...(hit.surfaceId !== null ? { surfaceId: hit.surfaceId } : {}),
											foregroundOccluder: true,
											channels: zeroChannels,
										};
									}
									if (
										hit.surfaceId !== null &&
										boundary.centerSurfaceId !== undefined &&
										hit.surfaceId !== boundary.centerSurfaceId
									) {
										return {
											weight,
											alpha: 1,
											surfaceId: hit.surfaceId,
											foregroundOccluder: false,
											channels: zeroChannels,
										};
									}
									return {
										weight,
										alpha: 0,
										...(hit.surfaceId !== null ? { surfaceId: hit.surfaceId } : {}),
										foregroundOccluder: isFg,
										channels: zeroChannels,
									};
								});
								const filtered = filterFractionalComposition(samples, {
									...(boundary.centerSurfaceId !== undefined
										? { centerSurfaceId: boundary.centerSurfaceId }
										: {}),
									excludeForegroundOccluders: true,
								});
								pixelAlpha = filtered.alpha;
								g4ForegroundExcluded += filtered.excluded.foregroundOccluder;
								g4SurfaceBoundaryExcluded += filtered.excluded.surfaceBoundary;
								g4ZeroCoverageExcluded += filtered.excluded.zeroCoverage;
								for (const label of filtered.labels) {
									g4FractionalLabels.add(label);
									g4Labels.add(label);
								}
								o = filtered.channels.ordinary;
								rq = filtered.channels.retainedQ;
								eu = filtered.channels.explicitU;
								cb = filtered.channels.combined;
								maxAdditiveError = Math.max(maxAdditiveError, filtered.additive.maxError);
								if (!filtered.additive.ok) additiveOk = false;
								if (tileReplacesRasterSuffix(pixelAlpha)) g4ReplacedSuffix++;
								else g4RetainedSuffix++;
								if (pixelAlpha === 0) {
									g4RasterRetained++;
									radiance[pixel * 4] = 0;
									radiance[pixel * 4 + 1] = 0;
									radiance[pixel * 4 + 2] = 0;
									radiance[pixel * 4 + 3] = 0;
									continue;
								}
								g4FractionalOwned++;
								combinedAvg = [cb[0] / pixelAlpha, cb[1] / pixelAlpha, cb[2] / pixelAlpha];
							} else {
								if (tileReplacesRasterSuffix(1)) g4ReplacedSuffix++;
								combinedAvg = cb;
							}
							const index = pixel * 3;
							for (let c = 0; c < 3; c++) {
								g4Channels.ordinary[index + c] = o[c]!;
								g4Channels.retainedQ[index + c] = rq[c]!;
								g4Channels.explicitU[index + c] = eu[c]!;
								g4Channels.combined[index + c] = cb[c]!;
								const error = Math.abs(o[c]! + rq[c]! + eu[c]! - cb[c]!);
								maxAdditiveError = Math.max(maxAdditiveError, error);
								if (error > ADDITIVE_TOLERANCE) additiveOk = false;
							}
							g4Owned++;
							const flags = g4Flags[pixel]!;
							if (flags & G4_PROVISIONAL) {
								coverage.provisionalQDiagnostic = true;
								g4ProvisionalPixels++;
							}
							if (flags & G4_REFUSED) {
								coverage.refusedPath = true;
								g4RefusedPixels++;
							}
							if (flags & G4_DISPERSIVE) {
								coverage.dispersiveRgbBoundary = true;
								g4DispersivePixels++;
							}
							if (flags & G4_G3_ONLY) coverage.g3OnlyFallback = true;
							if (flags & G4_NO_G4) coverage.noG4 = true;
							if (flags & G4_NO_D1) coverage.noD1 = true;
							if (flags & G4_CLOSURE_MISS) coverage.closureMiss = true;
							if (g4Unqualified[pixel] === 0) g4QualifiedPixels++;
						}
						radiance[pixel * 4] = combinedAvg[0];
						radiance[pixel * 4 + 1] = combinedAvg[1];
						radiance[pixel * 4 + 2] = combinedAvg[2];
						radiance[pixel * 4 + 3] = pixelAlpha;
						validOwned++;
					}
					if (g4Enabled && g4Channels && g4Sum && g4Flags && g4Unqualified && job.caustic) {
						const qualified =
							g4Owned > 0 &&
							g4QualifiedPixels === g4Owned &&
							additiveOk &&
							job.caustic.qualified &&
							!coverage.refusedPath &&
							!coverage.provisionalQDiagnostic &&
							!coverage.dispersiveRgbBoundary;
						coverage.qualified = qualified;
						g4Pass = {
							publicationVersion: job.caustic.publicationVersion,
							qualified,
							diagnostic: job.caustic.diagnostic,
							labels: [...g4Labels].sort(),
							additiveTolerance: ADDITIVE_TOLERANCE,
							maxAdditiveError,
							additiveOk,
							ownedPixels: g4Owned,
							qualifiedPixels: g4QualifiedPixels,
							provisionalPixels: g4ProvisionalPixels,
							refusedPixels: g4RefusedPixels,
							dispersivePixels: g4DispersivePixels,
							coverage,
							channels: g4Channels,
							fractional: {
								boundaryPixels: g4BoundaryPixels,
								fractionalOwnedPixels: g4FractionalOwned,
								rasterRetainedPixels: g4RasterRetained,
								replacedSuffixPixels: g4ReplacedSuffix,
								retainedSuffixPixels: g4RetainedSuffix,
								foregroundExcluded: g4ForegroundExcluded,
								surfaceBoundaryExcluded: g4SurfaceBoundaryExcluded,
								zeroCoverageExcluded: g4ZeroCoverageExcluded,
								labels: [...g4FractionalLabels].sort(),
							},
						};
						for (const label of g4Pass.labels) labels.add(label);
						if (!qualified) labels.add('qualified-false');
						if (g4Owned > 0) labels.add('g4-caustic-composed');
					}
					for (const label of stats.labels) labels.add(label);
					if (stats.causticOmitted) labels.add('caustic-omitted');
					if (stats.truncatedDepth || stats.truncatedWork) labels.add('path-truncated');
					if (Object.keys(stats.uncertain).length) labels.add('uncertain-paths');
					if (stats.stackMismatch || stats.stackOverflow) labels.add('solid-stack-mismatch');
					if (stats.shadingLeak) labels.add('shading-normal-leak');
					const g4Bytes = g4Channels
						? g4Channels.ordinary.byteLength +
							g4Channels.retainedQ.byteLength +
							g4Channels.explicitU.byteLength +
							g4Channels.combined.byteLength +
							(g4Sum?.byteLength ?? 0) +
							(g4Flags?.byteLength ?? 0) +
							(g4Unqualified?.byteLength ?? 0) +
							(g4Bounce?.bytes ?? 0)
						: 0;
					last = {
						status: 'pass',
						epoch,
						pass: {
							view: view.key,
							width,
							height,
							spp: done,
							samples,
							radiance,
							guides: guides.read(validCount),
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
								lights.bytes +
								bounce.bytes +
								guides.bytes +
								(aim?.ordinary.bytes ?? 0) +
								(solvedCaustic?.bytes ?? 0) +
								g4Bytes,
							...(g4Pass ? { g4: g4Pass } : {}),
						},
					};
					// Re-check at every pass boundary and immediately before publish:
					// a released generation aborts instead of mixing fallback samples in.
					if (g4ReferenceReleased()) return stop(epoch, scene);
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
		if (!entry) {
			// Fail closed: any active diffuse shading entry absent from D1's table
			// must not silently accept a zero-exitance closure.
			if (s.rho.some((v) => v !== 0)) return false;
			continue;
		}
		if (entry.rho.some((v, c) => Math.abs(v - s.rho[c]!) > 1e-6)) return false;
	}
	return true;
}
