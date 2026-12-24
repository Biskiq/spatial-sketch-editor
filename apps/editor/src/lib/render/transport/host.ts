import { yieldCooperative } from '../optics/yield';
import { createBroadGuide, type BroadGuide, type GuideTargets } from './broad-guide';
import { flatSheets } from '../optics/flat-sheet';
import type { OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import type { Epoch, OpticalHit, SurfaceShading } from '../optics/types';
import type { DiffuseSources, Rgb } from '../diffuse/types';
import type { DiffuseClosure } from '../diffuse/engine';
import { mediumStackAt, type TraceStats } from './path';
import { createTileSums, createTileTracer, G4_FLAG } from './tile-block';
import type { TileHelpers } from './tile-helpers';
import { CHUNK_BUDGET_MS, tracePass } from './tile-schedule';
import { traceContextOf } from './tile-context';
import { unevenPixels } from './uneven-pixels';
import { primaryRay, type TraceView } from './view-rays';
import { hashKey } from './random';
import { specularOwned } from './surface';
import { solveCausticSteps, type SolvedCaustic } from '../g4/caustic-closure';
import { uReceiverEntryForLeaf } from '../g4/u-receiver';
import { findUReceiverTableLeaf } from '../g4/u-receiver-table';
import {
	ADDITIVE_TOLERANCE,
	OWNERSHIP_PROBES,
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
	eyeSourceOf,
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
/** A tile with fewer paths is done before a helper would be ready. */
const HELPED_PATHS = 2 ** 16;
/** Pixels whose ownership is settled between two looks at the clock. */
const OWNERSHIP_SLICE_PIXELS = 8;
export type TraceJob = {
	view: TraceView;
	sources: DiffuseSources;
	/** Surface response by drawable (Three material uuid, V1 `drawableId`). */
	shading: [string, SurfaceShading][];
	/** Cumulative samples per pixel after each published pass. */
	passes?: readonly number[];
	/** Passes beyond `whole` go to this share of the pixels. By default only without `passes`. */
	refinement?: { readonly whole: number; readonly share: number };
	/** Another job for this view follows, so no pass of this one is the final picture. */
	interim?: boolean;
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

const yieldTask = yieldCooperative;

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
	options: {
		readonly resolveCausticReference?: CausticTraceReferenceResolver;
		/** Workers that share the tracing. */
		readonly helpers?: TileHelpers;
	} = {},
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
			let helping: ReturnType<TileHelpers['begin']> | null = null;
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

				const ctx = traceContextOf(scene, job.sources, shading, closure, aim?.ordinary ?? null);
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

				const eyeSource =
					g4Runtime && eyeSourceOf(g4Runtime, scene, job.caustic?.uExpectedIdentity ?? null);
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
				const sums = createTileSums(width, height, g4Enabled, shading);
				const {
					sum,
					valid: validCount,
					invalid: invalidCount,
					stats,
					bounce,
					guides,
					caustic: g4,
				} = sums;
				const tile = { view, width, height, samples: final, seed: hashKey(view.key) };
				const g4Tile = job.caustic && {
					seed: hashKey(`${view.key}#g4-eye`),
					refused: g4Refused,
					allowProvisional: job.caustic.allowProvisional === true,
					spectralFirst: job.caustic.spectralFirst === true,
					only: g4Only,
				};
				const tracer = createTileTracer({
					ctx,
					...tile,
					stack,
					caustic: g4Tile ? { ...g4Tile, source: eyeSource, solved: solvedCaustic } : null,
				});
				if (options.helpers && owned.length * final >= HELPED_PATHS)
					helping = options.helpers.begin(
						{ scene, closure, caustic: g4Runtime, solved: solvedCaustic },
						{
							...tile,
							sources: job.sources,
							shading: job.shading,
							closed: closure !== null,
							caustic: g4Tile
								? {
										...g4Tile,
										read: eyeSource !== null,
										solved: solvedCaustic !== null,
										uExpectedIdentity: job.caustic?.uExpectedIdentity ?? null,
									}
								: null,
						},
					);
				let done = 0;
				let last: Extract<TraceOutcome, { status: 'pass' }> | null = null;
				for (const target of passes) {
					if (g4ReferenceReleased()) return stop(epoch, scene);
					if (refinement && last && done >= refinement.whole && sampled === owned)
						sampled = unevenPixels(last.pass.radiance, width, height, owned, refinement.share);
					samples += sampled.length * (target - done);
					if (
						sampled.length &&
						!(await tracePass({
							pixels: sampled,
							from: done,
							to: target,
							tracer,
							helpers: () => helping?.ready() ?? [],
							stopped,
							add: sums.add,
						}))
					)
						return stop(epoch, scene);
					let chunkStarted = performance.now();
					done = target;
					const corrections: Float64Array[] = [];
					for (const filter of g4 ? [bounce, g4.bounce] : [bounce]) {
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
					if (g4) {
						g4Channels = {
							ordinary: new Float64Array(width * height * 3),
							retainedQ: new Float64Array(width * height * 3),
							explicitU: new Float64Array(width * height * 3),
							combined: new Float64Array(width * height * 3),
						};
					}
					let maxAdditiveError = g4?.maxAdditiveError ?? 0;
					let additiveOk = maxAdditiveError <= ADDITIVE_TOLERANCE;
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
						if (g4Channels && g4) {
							const base = pixel * 9;
							let o: Rgb = [ordinaryAvg[0], ordinaryAvg[1], ordinaryAvg[2]];
							const averaged = (c: number) =>
								(g4.sum[base + 3 + c]! + (bounceCorrection?.[pixel * 6 + c] ?? 0)) / count;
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
									g4.labels.add(label);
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
							const flags = g4.flags[pixel]!;
							if (flags & G4_FLAG.provisional) {
								coverage.provisionalQDiagnostic = true;
								g4ProvisionalPixels++;
							}
							if (flags & G4_FLAG.refused) {
								coverage.refusedPath = true;
								g4RefusedPixels++;
							}
							if (flags & G4_FLAG.dispersive) {
								coverage.dispersiveRgbBoundary = true;
								g4DispersivePixels++;
							}
							if (flags & G4_FLAG.g3Only) coverage.g3OnlyFallback = true;
							if (flags & G4_FLAG.noG4) coverage.noG4 = true;
							if (flags & G4_FLAG.noD1) coverage.noD1 = true;
							if (flags & G4_FLAG.closureMiss) coverage.closureMiss = true;
							if (g4.unqualified[pixel] === 0) g4QualifiedPixels++;
						}
						radiance[pixel * 4] = combinedAvg[0];
						radiance[pixel * 4 + 1] = combinedAvg[1];
						radiance[pixel * 4 + 2] = combinedAvg[2];
						radiance[pixel * 4 + 3] = pixelAlpha;
						validOwned++;
					}
					if (g4Channels && g4 && job.caustic) {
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
							labels: [...g4.labels].sort(),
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
							g4!.sum.byteLength +
							g4!.flags.byteLength +
							g4!.unqualified.byteLength +
							g4!.bounce.bytes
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
							final: target === final && !job.interim,
							labels: [...labels].sort(),
							closure: closure ? 'd1' : 'traced',
							stats: { ...stats, uncertain: { ...stats.uncertain }, labels: [...stats.labels] },
							milliseconds: performance.now() - started,
							bytes:
								sum.byteLength +
								validCount.byteLength +
								invalidCount.byteLength +
								radiance.byteLength +
								ctx.lights.bytes +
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
				helping?.end();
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
