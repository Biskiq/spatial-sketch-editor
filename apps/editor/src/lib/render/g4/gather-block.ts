/**
 * G4 Stage 6b WS8 · one block of gathered light: some cells, one source, a fixed set of samples.
 *
 * A block depends on nothing but the scene and its request: every cell and batch has a random
 * stream of its own. Whoever computes it, and whenever, gets the same numbers.
 */
import type { Vec3 } from '../atmosphere/types';
import { tangentFrame } from '../emitters/sampling';
import type { OpticalScene } from '../optics/scene';
import type { SurfaceShading } from '../optics/types';
import { toLocal } from '../transport/context';
import { matteRadiance, matteResponseOf } from './matte-response';
import { leafPatchKeyOf, type ReceiverMesh } from './receiver-coverage';
import {
	gatherCell,
	gatherStream,
	newGatherWork,
	pointOn,
	prepareGatherCell,
	type DistantSource,
	type GatherCell,
	type GatherDeposit,
	type GatheredSource,
	type GatherSheets,
	type GatherWork,
	type ReceiverGatherContext,
} from './receiver-gather';
import { hashString128 } from './measure-stage';
import type { KeptLitWorld, LitLoan } from './kept-lit';
import { gatherReflected, litPointsSteps, type LitPoints } from './reflected-gather';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import {
	certifyReversePlanarGather,
	integrateReversePlanarGather,
	type ReverseGatherReceiver,
} from './reverse-planar-gather';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from './spectral-contract';
import {
	projectSpectralBundle,
	SPECTRAL_BUNDLE_LANES,
	type SpectralBundlePayload,
	type SpectralLanes,
} from './wavelength-lanes';

/** Independent batches a variance can be measured from. */
export const GATHER_BATCHES = 8;
/** Samples between two pauses, about 3 ms. */
const SAMPLE_STEP = 32;
/** Photons traced to lit surfaces for each batch, and the most bytes one takes. */
export const LIT_PHOTONS = 4096;

/** The cells that gather, as flat arrays: they are sent to other workers. */
export type GatherCells = {
	readonly count: number;
	/** A number of each cell that it keeps whatever else changes; its random numbers follow from it. */
	readonly names: Uint32Array;
	/** First triangle of each cell, and one more entry for the end. */
	readonly starts: Uint32Array;
	/** World-space corners of the triangles, and the area of the cell up to and with each. */
	readonly corners: Float64Array;
	readonly areas: Float64Array;
	/** Normal, covered area. */
	readonly frames: Float64Array;
	/** Index into `materials`, or −1. */
	readonly material: Int32Array;
	readonly materials: readonly string[];
	/** Stable cell identity and receiver occurrence, when packed by production. */
	readonly cellIds?: readonly string[];
	readonly occurrencePaths?: readonly (string | null)[];
};
const FRAME = 4;

export function* packGatherCellsSteps(
	mesh: ReceiverMesh,
	leaves: ReceiverMesh['cells'],
	bindings: readonly V1PatchChartBinding[],
	leafPatchKeys: Readonly<Record<string, string>>,
): Generator<void, GatherCells, void> {
	const bindingByPatch = new Map(bindings.map((binding) => [binding.patchKey, binding]));
	const materials = [...new Set(bindings.map((binding) => binding.material))];
	const indexOf = new Map(materials.map((id, index) => [id, index]));
	const names = new Uint32Array(leaves.length);
	const starts = new Uint32Array(leaves.length + 1);
	const corners = createFloats();
	const areas = createFloats();
	const frames = new Float64Array(leaves.length * FRAME);
	const material = new Int32Array(leaves.length).fill(-1);
	for (const [i, leaf] of leaves.entries()) {
		if (i % 2048 === 2047) yield;
		starts[i + 1] = starts[i]!;
		const binding = bindingByPatch.get(leafPatchKeyOf(leafPatchKeys, leaf) ?? '');
		if (!binding) continue;
		names[i] = Number.parseInt(hashString128(leaf.cellId).slice(-8), 16);
		const cell = prepareGatherCell(mesh, leaf, binding);
		for (const corner of cell.corners) corners.add(corner);
		areas.add(cell.cumulativeArea);
		starts[i + 1]! += cell.cumulativeArea.length;
		frames.set([...cell.normal, leaf.coveredAreaM2], i * FRAME);
		material[i] = indexOf.get(binding.material)!;
	}
	return {
		count: leaves.length,
		names,
		starts,
		corners: corners.all(),
		areas: areas.all(),
		frames,
		material,
		materials,
		cellIds: leaves.map((leaf) => leaf.cellId),
		occurrencePaths: leaves.map((leaf) => leaf.occurrencePath),
	};
}

/** Numbers of which there is no telling how many come. */
function createFloats() {
	let held = new Float64Array(1024);
	let count = 0;
	return {
		add(values: ArrayLike<number>) {
			if (count + values.length > held.length) {
				const more = new Float64Array(2 * held.length + values.length);
				more.set(held);
				held = more;
			}
			held.set(values, count);
			count += values.length;
		},
		all: () => held.slice(0, count),
	};
}

/** The normal of cell `i`. */
export function gatherCellNormal({ frames }: GatherCells, i: number): Vec3 {
	const at = i * FRAME;
	return [frames[at]!, frames[at + 1]!, frames[at + 2]!];
}

function cellAt(cells: GatherCells, i: number): GatherCell {
	const { starts, corners, areas } = cells;
	const [from, to] = [starts[i]!, starts[i + 1]!];
	const points: Vec3[] = [];
	for (let k = 3 * from; k < 3 * to; k++)
		points.push([corners[k * 3]!, corners[k * 3 + 1]!, corners[k * 3 + 2]!]);
	return {
		normal: gatherCellNormal(cells, i),
		corners: points,
		cumulativeArea: areas.subarray(from, to),
	};
}

/** Production receiver view of one packed cell for the reverse integral. */
function reverseReceiverOf(cells: GatherCells, i: number): ReverseGatherReceiver | null {
	const cellId = cells.cellIds?.[i];
	const occurrencePath = cells.occurrencePaths?.[i] ?? null;
	if (!cellId || occurrencePath === null) return null;
	const [from, to] = [cells.starts[i]!, cells.starts[i + 1]!];
	if (!(to > from)) return null;
	const { corners } = cells;
	const triangles: [Vec3, Vec3, Vec3][] = [];
	for (let k = 9 * from; k + 8 < 9 * to; k += 9)
		triangles.push([
			[corners[k]!, corners[k + 1]!, corners[k + 2]!],
			[corners[k + 3]!, corners[k + 4]!, corners[k + 5]!],
			[corners[k + 6]!, corners[k + 7]!, corners[k + 8]!],
		]);
	if (triangles.length === 0) return null;
	return {
		cellId,
		occurrencePath,
		normal: gatherCellNormal(cells, i),
		triangles,
		coveredAreaM2: cells.frames[i * FRAME + 3]!,
	};
}

/** Lat-long upper sky over zero ground, with even rows so every draw stays above the horizon. */
function upperSkyOnly(source: Extract<GatheredSource, { readonly kind: 'sky' }>): boolean {
	const field = source.field;
	if (!field || field.kind !== 'lat-long-grid' || field.rows % 2 !== 0) return false;
	const horizon = (field.rows / 2) * field.columns;
	let upper = false;
	for (let i = 0; i < horizon; i++)
		if (field.rgb[3 * i]! + field.rgb[3 * i + 1]! + field.rgb[3 * i + 2]! > 0) upper = true;
	for (let i = horizon; i < field.rows * field.columns; i++)
		if (field.rgb[3 * i]! !== 0 || field.rgb[3 * i + 1]! !== 0 || field.rgb[3 * i + 2]! !== 0)
			return false;
	return upper;
}

/** Everything blocks read besides the scene; plain data. */
export type GatherSetup = {
	readonly cells: GatherCells;
	readonly sources: readonly GatheredSource[];
	/** Sheets of the scene, each of which is judged by light of its own. */
	readonly sheetCount: number;
	readonly air: Pick<ReceiverGatherContext, 'fog' | 'weather' | 'rectEmitters'>;
	/** Names the random streams of this run; runs with different seeds are independent. */
	readonly seed: number;
	/** What the cells are made of, by the materials of `cells`. */
	readonly receivers: ReadonlyMap<string, SurfaceShading>;
	/** What surfaces are made of, by the material id of a hit. */
	readonly surfaces: ReadonlyMap<string, SurfaceShading>;
};

export type GatherRequest = {
	readonly source: number;
	readonly from: number;
	readonly to: number;
	/** Samples of each cell in each batch. */
	readonly samples: number;
	/** Batches `0 … batches`, or for light that reflected once the one batch `batch`. */
	readonly batches: number;
	readonly batch: number | null;
	/** How many times this source was asked for before. */
	readonly visit: number;
};

export type GatherBlockMoments = {
	/** Cell index for each lit separable cell in this block. */
	readonly cells: Uint32Array;
	/** 4 floats per lit cell: `[momR, momG, momB, power]`. */
	readonly moments: Float64Array;
	/** Optional 36 floats per lit cell (`U_BAND_STRIDE`): 12 wavelength bands × 3 channels. */
	readonly bands: Float32Array | null;
};

export type GatherBlock = {
	/** Basis irradiance summed over the samples: of each batch, each cell, three values. */
	readonly sums: Float64Array;
	/** Radiance shown along the normal. Only for a source that eye paths sample themselves. */
	readonly shown: Float64Array | null;
	/** Light on all cells of the block, three values for each batch it took. */
	readonly flux: Float64Array;
	/** Of each batch, its samples with light and the most that one of them brought. */
	readonly lit: Float64Array;
	/**
	 * Evidence by sheet, `[batch * sheetPaths.length + sheet][posRoots, absTotal, maxAbs]`.
	 * `sheetPaths` names every sheet that was watched: light of any other is not told apart.
	 */
	readonly sheetPaths?: readonly string[];
	readonly sheetLit?: Float64Array;
	/** Every sample of light that stays with the cells: `cells` names them, `light` holds them. */
	readonly cells: Uint32Array;
	readonly light: Float64Array;
	/** Its light stayed where it was made: every value here is zero. */
	readonly kept?: true;
	/** Optional pre-reduced separable U-moments + bands (single-writer GPU direct gather). */
	readonly moments?: GatherBlockMoments;
	readonly work: GatherWork;
};

const payloadOf = (light: SpectralLanes) =>
	light.payload(DEFAULT_SPECTRAL_BASIS.basisId, SPECTRAL_MEASURE_TAG);

/** Direction, first node, lanes, weights in use, weights. */
const LIGHT = 6 + SPECTRAL_BUNDLE_LANES;

/** Walk the samples of a block in the order they were taken. */
export function eachGathered(
	block: GatherBlock,
	visit: (cell: number, payload: SpectralBundlePayload, incomingDirection: Vec3) => void,
): void {
	const { cells, light } = block;
	for (let k = 0, at = 0; k < cells.length; k++, at += LIGHT)
		visit(
			cells[k]!,
			{
				kind: 'spectral-bundle',
				spectralBasisId: DEFAULT_SPECTRAL_BASIS.basisId,
				measureTag: SPECTRAL_MEASURE_TAG,
				firstNode: light[at + 3]!,
				laneCount: light[at + 4]!,
				weights: Array.from(light.subarray(at + 6, at + 6 + light[at + 5]!)),
			},
			[light[at]!, light[at + 1]!, light[at + 2]!],
		);
}

/**
 * Whether eye paths sample this source at the points they see. A sun patch has an edge much
 * sharper than a cell, and one sample of the sun is cheap and steady. The sky has neither: its
 * light changes slowly, and one direction says little about it.
 */
export const isSampledWhereSeen = (source: GatheredSource): source is DistantSource =>
	source.kind === 'distant';

/** Samples that someone else took: what one item, a cell in one batch, was given. */
export type GatherSamples = {
	readonly work: GatherWork;
	/** First sample of each item, cells first and then their batches, and one more for the end. */
	readonly starts: Uint32Array;
	readonly payload: (sample: number) => SpectralBundlePayload;
	readonly direction: (sample: number) => Vec3;
	/** Optional originating sheet path for per-sheet physical evidence attribution. */
	readonly sheetPath?: (sample: number) => string | undefined;
	/** Optional draw index within the (cell, batch) item for per-draw root aggregation. */
	readonly draw?: (sample: number) => number;
};

export type GatherBlocks = {
	steps(request: GatherRequest): Generator<void, GatherBlock, void>;
	/** The block of samples that were taken elsewhere with the draws of `steps`. */
	fromSamples(request: GatherRequest, samples: GatherSamples): Generator<void, GatherBlock, void>;
	/** The photons that light a block of light that reflected once, the same for the whole batch. */
	litSteps(request: GatherRequest, work: GatherWork): Generator<void, LitPoints, void>;
	/** Lets go of the photons, for whoever opened this with room to keep them. */
	close(): void;
};

export function openGatherBlocks(
	scene: OpticalScene,
	sheets: GatherSheets,
	setup: GatherSetup,
	/** Photons that an earlier World traced, and room for those of this one. */
	kept: KeptLitWorld | null = null,
): GatherBlocks {
	const { cells, sources, seed } = setup;
	const ctx = { scene, ...setup.air, shading: setup.surfaces };
	const responses = cells.materials.map((id) => {
		const shading = setup.receivers.get(id);
		return shading ? matteResponseOf(shading) : null;
	});
	/** Photons of the last few batches asked for: every block of a batch reads the same ones. */
	const lit = new Map<string, { readonly points: LitPoints; readonly loan: LitLoan | null }>();
	let closed = false;
	const sheetPaths = [...sheets.byPath.keys()].sort();
	const sheetIndexByPath = new Map(sheetPaths.map((path, index) => [path, index]));

	function* litSteps(
		{ source: index, batch, visit }: GatherRequest,
		work: GatherWork,
	): Generator<void, LitPoints, void> {
		const source = sources[index]!;
		if (batch === null || !isSampledWhereSeen(source)) throw new Error('gather-block-source');
		const stream = index * GATHER_BATCHES + batch;
		const key = `${stream}|${visit}`;
		const known = lit.get(key);
		if (known) return known.points;
		const random = gatherStream(seed, -1, stream, visit);
		const loan = kept?.loan(index, batch, visit, LIT_PHOTONS) ?? null;
		let held = false;
		try {
			const points = yield* litPointsSteps(
				ctx,
				sheets,
				source,
				LIT_PHOTONS,
				random,
				work,
				loan?.before,
				loan?.trail ?? false,
			);
			// Two may trace a batch at once, and either would do.
			const other = lit.get(key);
			if (other) return other.points;
			loan?.keep(points);
			if (closed) return points;
			if (lit.size >= 2) forget(lit.keys().next().value!);
			lit.set(key, { points, loan });
			held = true;
			return points;
		} finally {
			if (!held) loan?.close();
		}
	}
	function forget(key: string): void {
		lit.get(key)?.loan?.close();
		lit.delete(key);
	}

	/** Adds samples to a block, and what they show where eye paths see that for themselves. */
	function depositor(request: GatherRequest) {
		const { from, to, batch } = request;
		const batches = batch === null ? request.batches : 1;
		const out = collectBlock(
			to - from,
			batches,
			batch === null && isSampledWhereSeen(sources[request.source]!),
			sheetPaths,
			sheetIndexByPath,
		);
		const { shown } = out;
		return {
			out,
			/** For the samples of cell `i`. */
			of(i: number) {
				const area = cells.frames[i * FRAME + 3]!;
				const response = shown ? responses[cells.material[i]!]! : null;
				const normal = gatherCellNormal(cells, i);
				const [t, u] = tangentFrame(normal);
				return (
					b: number,
					payload: SpectralBundlePayload,
					incomingDirection: Vec3,
					sheetPath?: string,
				) => {
					out.add(i - from, b, area, payload, sheetPath);
					if (!shown) out.keep(i, payload, incomingDirection);
					if (!shown || !response) return;
					const wi = toLocal(incomingDirection, t, u, normal);
					const radiance = matteRadiance(response, payload, wi, [0, 0, 1]);
					for (let c = 0; c < 3; c++) shown[(i - from) * 3 + c]! += radiance[c]!;
				};
			},
		};
	}

	function* fromSamples(
		request: GatherRequest,
		{ work, starts, payload, direction, sheetPath, draw }: GatherSamples,
	): Generator<void, GatherBlock, void> {
		const { from, to, batch } = request;
		const { out, of } = depositor(request);
		const batches = batch === null ? request.batches : 1;
		for (let i = from, item = 0; i < to; i++, item += batches) {
			if (starts[item] === starts[item + batches]) continue;
			if (item % 64 === 0) yield;
			const deposit = of(i);
			for (let b = 0; b < batches; b++) {
				let prevDraw = -1;
				for (let k = starts[item + b]!; k < starts[item + b + 1]!; k++) {
					if (draw) {
						const d = draw(k);
						if (prevDraw >= 0 && d !== prevDraw) out.endDraw(b);
						prevDraw = d;
					}
					deposit(b, payload(k), direction(k), sheetPath?.(k));
					if (!draw) out.endDraw(b);
				}
				if (draw && prevDraw >= 0) out.endDraw(b);
			}
		}
		const { sums, shown, flux, lit, sheetLit } = out;
		return {
			sums,
			shown,
			flux,
			lit,
			...(sheetPath && sheetPaths.length > 0 ? { sheetPaths, sheetLit } : {}),
			work,
			...out.kept(),
		};
	}

	function* direct(request: GatherRequest): Generator<void, GatherBlock, void> {
		const { from, to, samples, batches, visit } = request;
		const source = sources[request.source]!;
		const { out, of } = depositor(request);
		const { work, sums, shown, flux, lit, sheetLit } = out;
		let sinceYield = SAMPLE_STEP;
		const reverseSheetPath =
			sheets.byPath.size === 1 ? ([...sheets.byPath.keys()][0] ?? null) : null;
		const reverseSky =
			reverseSheetPath !== null &&
			source.kind === 'sky' &&
			upperSkyOnly(source) &&
			cells.cellIds !== undefined &&
			cells.occurrencePaths !== undefined;
		for (let i = from; i < to; i++) {
			if (cells.material[i]! < 0) continue;
			const cell = cellAt(cells, i);
			const add = of(i);
			let receiver: ReverseGatherReceiver | null = null;
			if (reverseSky && Math.abs(gatherCellNormal(cells, i)[1]) >= 1 - 1e-9) {
				const candidate = reverseReceiverOf(cells, i);
				if (candidate) {
					const certified = certifyReversePlanarGather({
						scene,
						receiver: candidate,
						sheets,
						sheetPath: reverseSheetPath,
						source,
						replicates: 1,
						samplesPerReplicate: samples,
						seed: 0,
						fog: ctx.fog,
						weather: ctx.weather,
						rectEmitters: ctx.rectEmitters,
					});
					if (certified.certified) receiver = candidate;
				}
			}
			for (let b = 0; b < batches; b++) {
				if (sinceYield >= SAMPLE_STEP) {
					sinceYield = 0;
					yield;
				}
				if (receiver && reverseSheetPath) {
					const stream = gatherStream(
						seed,
						cells.names[i]!,
						request.source * GATHER_BATCHES + b,
						visit,
					);
					const reverseSeed = Math.floor(stream() * 0x100000000) >>> 0;
					let lastSample: number | null = null;
					let deposited = 0;
					const result = integrateReversePlanarGather({
						scene,
						receiver,
						sheets,
						sheetPath: reverseSheetPath,
						source,
						replicates: 1,
						samplesPerReplicate: samples,
						seed: reverseSeed,
						fog: ctx.fog,
						weather: ctx.weather,
						rectEmitters: ctx.rectEmitters,
						onDeposit: (entry) => {
							if (lastSample !== null && entry.sample !== lastSample) out.endDraw(b);
							lastSample = entry.sample;
							deposited++;
							add(b, entry.payload, entry.direction, entry.sheetPath);
						},
					});
					if (lastSample !== null) out.endDraw(b);
					if (result.certified && result.fallbackDraws === 0) {
						sinceYield += samples;
						continue;
					}
					if (deposited > 0) throw new Error('reverse-gather-partial');
				}
				const queries = work.queries;
				const deposit: GatherDeposit = (light, incomingDirection, sheetPath) =>
					add(b, payloadOf(light), incomingDirection, sheetPath);
				const random = gatherStream(
					seed,
					cells.names[i]!,
					request.source * GATHER_BATCHES + b,
					visit,
				);
				gatherCell(ctx, sheets, source, cell, samples, random, work, deposit, () => out.endDraw(b));
				// A sample takes two ray queries at most, but a point behind a sheet draws the sun many times.
				sinceYield += Math.max(samples, (work.queries - queries) / 2);
			}
		}
		return {
			sums,
			shown,
			flux,
			lit,
			...(sheetLit ? { sheetPaths, sheetLit } : {}),
			work,
			...out.kept(),
		};
	}

	function* reflected(
		request: GatherRequest & { readonly batch: number },
		source: DistantSource,
	): Generator<void, GatherBlock, void> {
		const { from, to, samples, batch, visit } = request;
		const stream = request.source * GATHER_BATCHES + batch;
		const { out, of } = depositor(request);
		const { work, sums, flux, sheetLit } = out;
		const points = yield* litSteps(request, work);
		let since = work.queries;
		for (let i = from; i < to; i++) {
			// A cell takes four ray queries, or a few dozen when it looks into the sun patch.
			if (work.queries - since >= 2 * SAMPLE_STEP || (i - from) % 64 === 0) {
				since = work.queries;
				yield;
			}
			if (cells.material[i]! < 0) continue;
			const cell = cellAt(cells, i);
			if (cell.cumulativeArea.length === 0) continue;
			const random = gatherStream(seed, cells.names[i]!, stream, -1 - visit);
			const add = of(i);
			const deposit: GatherDeposit = (light, incomingDirection, sheetPath) =>
				add(0, payloadOf(light), incomingDirection, sheetPath);
			for (let k = 0; k < samples; k++) {
				const point = pointOn(cell, random(), random(), random());
				gatherReflected(ctx, sheets, source, points, point, random, work, deposit);
				out.endDraw(0);
			}
		}
		return {
			sums,
			shown: null,
			flux,
			lit: out.lit,
			...(sheetLit ? { sheetPaths, sheetLit } : {}),
			work,
			...out.kept(),
		};
	}

	return {
		fromSamples,
		litSteps,
		close() {
			closed = true;
			for (const key of [...lit.keys()]) forget(key);
			kept?.close();
		},
		steps(request) {
			if (request.batch === null) return direct(request);
			const source = sources[request.source]!;
			if (!isSampledWhereSeen(source)) throw new Error('gather-block-source');
			return reflected({ ...request, batch: request.batch }, source);
		},
	};
}

function collectBlock(
	count: number,
	batches: number,
	shown: boolean,
	sheetPaths: readonly string[] = [],
	sheetIndexByPath?: ReadonlyMap<string, number>,
) {
	const sums = new Float64Array(batches * count * 3);
	const flux = new Float64Array(batches * 3);
	const lit = new Float64Array(batches * 2);
	const sheetCount = sheetPaths.length;
	const sheetLit = sheetCount > 0 ? new Float64Array(batches * sheetCount * 3) : undefined;
	let drawTotalSize = 0;
	const drawSheetSizes = sheetCount > 0 ? new Float64Array(sheetCount) : null;
	const cells: number[] = [];
	let light = new Float64Array(LIGHT * 256);
	return {
		sums,
		flux,
		lit,
		sheetLit,
		shown: shown ? new Float64Array(count * 3) : null,
		work: newGatherWork(),
		add(
			cell: number,
			batch: number,
			area: number,
			payload: SpectralBundlePayload,
			sheetPath?: string,
		) {
			const basis = projectSpectralBundle(payload);
			let size = 0;
			for (let c = 0; c < 3; c++) {
				sums[(batch * count + cell) * 3 + c]! += basis[c]!;
				flux[batch * 3 + c]! += basis[c]! * area;
				size += Math.abs(basis[c]!) * area;
			}
			if (!(size > 0)) return;
			drawTotalSize += size;
			if (drawSheetSizes && sheetPath !== undefined) {
				const si = sheetIndexByPath?.get(sheetPath);
				if (si !== undefined) drawSheetSizes[si]! += size;
			}
		},
		/** Aggregate all deposits from the same draw into one root contribution per sheet and source. */
		endDraw(batch: number) {
			if (drawTotalSize > 0) {
				lit[batch * 2]! += 1;
				lit[batch * 2 + 1] = Math.max(lit[batch * 2 + 1]!, drawTotalSize);
				drawTotalSize = 0;
			}
			if (sheetLit && drawSheetSizes) {
				const base = batch * sheetCount * 3;
				for (let s = 0; s < sheetCount; s++) {
					const val = drawSheetSizes[s]!;
					if (val > 0) {
						const off = base + s * 3;
						sheetLit[off]! += 1;
						sheetLit[off + 1]! += val;
						sheetLit[off + 2] = Math.max(sheetLit[off + 2]!, val);
						drawSheetSizes[s] = 0;
					}
				}
			}
		},
		keep(cell: number, payload: SpectralBundlePayload, direction: Vec3) {
			const at = cells.length * LIGHT;
			cells.push(cell);
			if (at === light.length) {
				const more = new Float64Array(light.length * 2);
				more.set(light);
				light = more;
			}
			light.set(direction, at);
			light[at + 3] = payload.firstNode;
			light[at + 4] = payload.laneCount;
			light[at + 5] = payload.weights.length;
			light.set(payload.weights, at + 6);
		},
		kept: () => ({ cells: Uint32Array.from(cells), light: light.slice(0, cells.length * LIGHT) }),
	};
}
