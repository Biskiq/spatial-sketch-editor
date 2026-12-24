/**
 * G4 Stage 6b WS8 · samples of a few pixels of a view tile, and the sums they go into.
 *
 * A tile is traced in blocks: some pixels, and a run of their samples. A block starts from zero and
 * is added to the tile when it is done, and a pixel is in one block of a pass, so the sums come out
 * the same to the last bit whoever traced which block, and in whatever order they finished.
 */
import type { SolvedCaustic } from '../g4/caustic-closure';
import { composeCausticSample } from '../g4/composition-policy';
import {
	BOUNCE_LEFT,
	bouncedLight,
	traceEyePathSample,
	type EyePathSample,
	type EyeTransportInput,
} from '../g4/eye-transport';
import type { Rgb } from '../diffuse/types';
import type { SurfaceShading } from '../optics/types';
import {
	createBounceFilter,
	createBounceSums,
	type BounceLayers,
	type EyeBounce,
} from './bounce-filter';
import { bounceOf, gatherBounce, joinGathered, LOBES, type GatherRays } from './bounce-gather';
import { newStats, type StackEntry, type TraceContext, type TraceStats } from './context';
import { createGuideImages } from './guide-images';
import { tracePathSample } from './path';
import { createPixelSampler } from './pixel-sampler';
import { sampler } from './random';
import { primaryRay, type TraceView } from './view-rays';

/** The sampler stream of a pixel's wavelength rotation (no sample index reaches it). */
const WAVELENGTH_STREAM = 0x7fffffff;

/** Rays that look for the light of a matte or dull surface, for each sample. */
const GATHER_RAYS: GatherRays = { shared: 2, caustic: 2 };
const GATHERED = GATHER_RAYS.shared + GATHER_RAYS.caustic;
const GATHER_SEED = 0x67617468;

/** What the caustic samples of a pixel met, as bits. */
export const G4_FLAG = {
	provisional: 1,
	refused: 2,
	dispersive: 4,
	g3Only: 8,
	noG4: 16,
	noD1: 32,
	closureMiss: 64,
} as const;

/** Whether a caustic path left its bounce to the gathered rays. */
const endsAt = (path: EyePathSample) => path.termination.reason === BOUNCE_LEFT;

export type TileBlock = {
	readonly pixels: Int32Array;
	/** Three per pixel: the ordinary light. */
	readonly sum: Float64Array;
	readonly valid: Uint32Array;
	readonly invalid: Uint32Array;
	readonly guides: Float32Array;
	readonly bounce: BounceLayers;
	readonly stats: TraceStats;
	readonly caustic: {
		/** Nine per pixel: ordinary, stored and reflected light. */
		readonly sum: Float64Array;
		readonly flags: Uint8Array;
		readonly unqualified: Uint8Array;
		readonly bounce: BounceLayers;
		readonly labels: readonly string[];
		readonly maxAdditiveError: number;
	} | null;
};

/** Everything the samples of one tile share. */
export type TileSetup = {
	readonly ctx: TraceContext;
	readonly view: TraceView;
	readonly width: number;
	readonly height: number;
	/** Most samples any pixel gets. */
	readonly samples: number;
	readonly seed: number;
	readonly stack: readonly StackEntry[];
	readonly caustic: {
		readonly seed: number;
		/** `null` when the job names caustic light that is not there. */
		readonly source: Pick<
			EyeTransportInput,
			| 'qProvider'
			| 'uStore'
			| 'uPointResolver'
			| 'uExpectedIdentity'
			| 'daylight'
			| 'dispersiveReplay'
		> | null;
		readonly solved: Pick<SolvedCaustic, 'guide' | 'closure'> | null;
		readonly refused: boolean;
		readonly allowProvisional: boolean;
		readonly spectralFirst: boolean;
		/** Pixels that only the caustic light brings in. */
		readonly only: ReadonlySet<number>;
	} | null;
};

export type TileTracer = {
	/** Samples `from … to` of each pixel, one path a step. */
	trace(pixels: Int32Array, from: number, to: number): Generator<void, TileBlock, void>;
};

export function createTileTracer(setup: TileSetup): TileTracer {
	const { view, width, height, seed, caustic } = setup;
	const ctx: TraceContext = { ...setup.ctx };
	const stack = [...setup.stack];
	const samplerOf = createPixelSampler(seed, width, setup.samples);
	const eyeSamplerOf = caustic && createPixelSampler(caustic.seed, width, setup.samples);
	// Stored light answers for most rays, so without it full paths do as well. Fog lights every ray.
	const source = caustic?.source ?? null;
	const solved = caustic?.solved ?? null;
	const gathers = Boolean(ctx.closure && ctx.guide) && !ctx.fog.length;
	const gatherSamplers = {
		shared: createPixelSampler(seed ^ GATHER_SEED, width, setup.samples * GATHERED),
		caustic: createPixelSampler(~seed ^ GATHER_SEED, width, setup.samples * GATHERED),
	};
	return {
		*trace(pixels, from, to) {
			const n = pixels.length;
			const stats = newStats();
			const sum = new Float64Array(n * 3);
			const valid = new Uint32Array(n);
			const invalid = new Uint32Array(n);
			const guides = createGuideImages(n, 1, ctx.shading);
			const bounce = createBounceSums(n, 1);
			const causticSum = new Float64Array(caustic ? n * 9 : 0);
			const flags = new Uint8Array(caustic ? n : 0);
			const unqualified = new Uint8Array(caustic ? n : 0);
			const causticBounce = createBounceSums(caustic ? n : 0, 2);
			const labels = new Set<string>();
			let maxAdditiveError = 0;
			for (let at = 0; at < n; at++) {
				const pixel = pixels[at]!;
				const px = pixel % width;
				const py = Math.floor(pixel / width);
				// The pixel's own rotation of its wavelength sequence.
				const rotation = sampler(seed, pixel, WAVELENGTH_STREAM).next();
				const eyeRotation = caustic ? sampler(caustic.seed, pixel, WAVELENGTH_STREAM).next() : 0;
				for (let s = from; s < to; s++) {
					yield;
					ctx.stats = stats;
					const rng = samplerOf(pixel, s);
					const { origin, direction } = primaryRay(
						view,
						((px + rng.next()) / width) * 2 - 1,
						1 - ((py + rng.next()) / height) * 2,
					);
					let eyeBounce: EyeBounce | null = null;
					const sample = tracePathSample(
						ctx,
						{ origin, direction, stack, stratum: s, rotation, leaveBroad: gathers },
						rng,
					);
					if (!sample.qualified) {
						invalid[at]! += 1;
						continue;
					}
					const eyePath = {
						ctx,
						pixelOwner: `${view.key}:${pixel}`,
						pathTag: `g4:${pixel}`,
						rotation: eyeRotation,
						transient: true,
						...source,
						guide: solved?.guide ?? null,
						closure: solved?.closure ?? null,
					};
					const { left } = sample;
					const gathered =
						left &&
						gatherBounce(
							{
								ctx,
								caustic: source &&
									solved && {
										guide: solved.guide,
										closure: solved.closure,
										resume: (origin, direction, first, resumed, stratum, sampler) =>
											traceEyePathSample({
												...eyePath,
												origin,
												direction,
												first,
												resumed,
												stratum,
												sampler,
												stack,
											}),
									},
							},
							left,
							GATHER_RAYS,
							(ray, kind) => gatherSamplers[kind](pixel, s * GATHERED + ray),
							s,
							rotation,
						);
					if (gathered && !gathered.ordinaryQualified) {
						invalid[at]! += 1;
						continue;
					}
					const ordinary = [...sample.radiance] as Rgb;
					if (gathered)
						for (const lobe of LOBES)
							for (let c = 0; c < 3; c++) ordinary[c]! += gathered.ordinary[lobe].light[c]!;
					if (caustic) {
						const ownSample = source
							? traceEyePathSample({
									...eyePath,
									origin,
									direction,
									sampler: eyeSamplerOf!(pixel, s),
									stratum: s,
									stack,
									leaveBroad: left !== null,
									...(sample.first ? { first: sample.first } : {}),
								})
							: null;
						const eyeSample = ownSample && gathered ? joinGathered(ownSample, gathered) : ownSample;
						const composed = composeCausticSample({
							ordinary,
							ordinaryQualified: sample.qualified,
							eye: eyeSample,
							d1: ctx.closure ? 'available' : 'missing',
							closureMiss: ctx.closure === null,
							refusedPath: caustic.refused,
							diagnosticOptIn: caustic.allowProvisional,
							spectralFirst: caustic.spectralFirst,
						});
						eyeBounce = eyeSample?.bounce ?? null;
						// A refused eye path adds no light, so it has none to share.
						if (composed.fallback === 'none') {
							if (ownSample?.bounce && !(gathered && endsAt(ownSample)))
								causticBounce.add(at, ownSample.bounce, bouncedLight(ownSample));
							if (left && gathered)
								for (const lobe of LOBES) {
									const layer = gathered.caustic[lobe];
									const shared = bounceOf(left, lobe, layer);
									if (shared) causticBounce.add(at, shared, layer.light);
								}
						}
						maxAdditiveError = Math.max(maxAdditiveError, composed.additive.maxError);
						const { retainedQ, explicitU } = composed.channels;
						for (let c = 0; c < 3; c++) {
							causticSum[at * 9 + c]! += composed.channels.ordinary[c]!;
							causticSum[at * 9 + 3 + c]! += retainedQ[c]!;
							causticSum[at * 9 + 6 + c]! += explicitU[c]!;
						}
						const { coverage } = composed;
						if (coverage.provisionalQDiagnostic) flags[at]! |= G4_FLAG.provisional;
						if (coverage.refusedPath) flags[at]! |= G4_FLAG.refused;
						if (coverage.dispersiveRgbBoundary) flags[at]! |= G4_FLAG.dispersive;
						if (coverage.g3OnlyFallback) flags[at]! |= G4_FLAG.g3Only;
						if (coverage.noG4) flags[at]! |= G4_FLAG.noG4;
						if (coverage.noD1) flags[at]! |= G4_FLAG.noD1;
						if (coverage.closureMiss) flags[at]! |= G4_FLAG.closureMiss;
						if (!composed.qualified) unqualified[at] = 1;
						for (const label of coverage.labels) labels.add(label);
					}
					// Pixels owned only for caustic light share among themselves, so that turning it
					// on leaves the ordinary light of all others as it was.
					const group = caustic?.only.has(pixel) ? 1 : 0;
					const own = sample.bounce;
					const here = left !== null && own?.position === left.hit.position;
					if (own && !here) bounce.add(at, own, sample.bouncedLight, group);
					if (left && gathered)
						for (const lobe of LOBES) {
							const layer = gathered.ordinary[lobe];
							const shared = bounceOf(left, lobe, layer);
							// The sky this surface sees is as broad as its bounce and goes with it.
							const sky = here && own!.surface.endsWith(`|${lobe}`) ? sample.bouncedLight : null;
							const light = layer.light.map((v, c) => v + (sky?.[c] ?? 0));
							if (shared) bounce.add(at, shared, light, group);
						}
					guides.add(at, sample.bounce ?? eyeBounce);
					for (let c = 0; c < 3; c++) sum[at * 3 + c]! += ordinary[c]!;
					valid[at]! += 1;
				}
			}
			return {
				pixels,
				sum,
				valid,
				invalid,
				guides: guides.sums,
				bounce: bounce.layers(),
				stats,
				caustic: caustic && {
					sum: causticSum,
					flags,
					unqualified,
					bounce: causticBounce.layers(),
					labels: [...labels],
					maxAdditiveError,
				},
			};
		},
	};
}

export type TileSums = ReturnType<typeof createTileSums>;

/** The sums of a whole tile. */
export function createTileSums(
	width: number,
	height: number,
	caustic: boolean,
	shading: ReadonlyMap<string, SurfaceShading>,
) {
	const pixels = width * height;
	const sum = new Float64Array(pixels * 3);
	const valid = new Uint32Array(pixels);
	const invalid = new Uint32Array(pixels);
	const stats = newStats();
	const bounce = createBounceFilter(width, height, 1);
	const guides = createGuideImages(width, height, shading);
	const g4 = caustic
		? {
				sum: new Float64Array(pixels * 9),
				flags: new Uint8Array(pixels),
				unqualified: new Uint8Array(pixels),
				bounce: createBounceFilter(width, height, 2),
				labels: new Set<string>(),
				maxAdditiveError: 0,
			}
		: null;
	return {
		sum,
		valid,
		invalid,
		stats,
		bounce,
		guides,
		caustic: g4,
		add(block: TileBlock) {
			const { pixels: list } = block;
			for (let i = 0; i < list.length; i++) {
				const pixel = list[i]!;
				for (let c = 0; c < 3; c++) sum[pixel * 3 + c]! += block.sum[i * 3 + c]!;
				valid[pixel]! += block.valid[i]!;
				invalid[pixel]! += block.invalid[i]!;
				if (!g4 || !block.caustic) continue;
				for (let c = 0; c < 9; c++) g4.sum[pixel * 9 + c]! += block.caustic.sum[i * 9 + c]!;
				g4.flags[pixel]! |= block.caustic.flags[i]!;
				g4.unqualified[pixel]! |= block.caustic.unqualified[i]!;
			}
			bounce.merge(block.bounce, list);
			guides.merge(block.guides, list);
			addStats(stats, block.stats);
			if (!g4 || !block.caustic) return;
			g4.bounce.merge(block.caustic.bounce, list);
			for (const label of block.caustic.labels) g4.labels.add(label);
			g4.maxAdditiveError = Math.max(g4.maxAdditiveError, block.caustic.maxAdditiveError);
		},
	};
}

function addStats(total: TraceStats, part: TraceStats): void {
	const { uncertain, labels, ...counts } = part;
	for (const key of Object.keys(counts) as (keyof typeof counts)[]) total[key] += counts[key];
	for (const [reason, count] of Object.entries(uncertain))
		total.uncertain[reason] = (total.uncertain[reason] ?? 0) + count;
	for (const label of labels) total.labels.add(label);
}
