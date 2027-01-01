/**
 * G4 Stage 6b WS8 · the light that receivers gather, held for one production session.
 *
 * Every cell takes the same number of samples of each source, in batches that are independent
 * of one another. More batches or longer ones refine the same mean. The sample count is fixed
 * before any light is seen, so nothing here can stop on a lucky value.
 *
 * The work is cut into blocks. Helpers compute them while the session does something else, and
 * whatever is left the session computes itself. Blocks are added up in one fixed order, so the
 * sums do not depend on who computed what.
 *
 * Light that a GPU keeps and light that is here are never added up together. Its planes also hold
 * what no block asked for (cells of the reverse integral, cells taken over from the World before)
 * and what a block that lost its turn wrote late, and its notes are of all cells together. None of
 * that can be taken out again. So the planes are read only when every block stayed with them;
 * otherwise what stayed is gathered again here.
 */
import { chooseHelpers, createWaker } from '../optics/shared-blocks';
import { yieldBehind } from '../optics/yield';
import {
	eachGathered,
	gatherCellNormal,
	GATHER_BATCHES,
	isSampledWhereSeen,
	LIT_PHOTONS,
	openGatherBlocks,
	packGatherCellsSteps,
	reverseReceiverOf,
	type GatherBlock,
	type GatherRequest,
	type GatherSetup,
} from './gather-block';
import { resolveG4ExecutionMode } from './execution-mode';
import { freezeReverseGatherSteps } from './reverse-gather-dispatch';
import { openReverseGather } from './reverse-planar-gather';
import { GATHERED_PLANE, type GatheredNotes, type GatheredPlanes } from './solve-help';
import { gatherPopulationOf, stageGatherPopulation, type GatherSpan } from './gather-populations';
import type { GatheredDeposit, GatheredMomentsDeposit } from './production-u-store';
import { U_BAND_STRIDE } from './u-receiver-table';
import type { SurfaceShading } from '../optics/types';
import type { ReceiverMesh } from './receiver-coverage';
import {
	newGatherWork,
	type GatheredSource,
	type GatherSheets,
	type GatherWork,
	type ReceiverGatherContext,
} from './receiver-gather';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import type { Ws6ReplicateLeafSums, Ws6SparseReplicateSums } from './ws6-terminal-checks';

export { GATHER_BATCHES, isSampledWhereSeen };

/** Cells of one direct block (`256 × 8 = 2048` items; 8 blocks fill one 16,384-item GPU batch). */
const DIRECT_CELLS = 256;
const REFLECTED_CELLS = 1024;
const LIT_PHOTON_BYTES = 640;
/** Bytes of one cell as blocks read it. */
const CELL_BYTES = 200;
/** Longest stretch on the thread while light that stayed is gathered again, in milliseconds. */
const AGAIN_SLICE_MS = 6;

export type GatheredField = {
	readonly source: GatheredSource;
	/** Samples every cell has taken. */
	readonly samplesPerCell: number;
	/** Mean basis irradiance, three values per cell. */
	readonly density: Float64Array;
	/**
	 * The part of `density` that came straight from a sheet, where eye paths sample it for
	 * themselves. Null where the cells keep it all.
	 */
	readonly direct: Float64Array | null;
	/**
	 * Mean radiance that light has cells show along their normal, three values per cell. Only for
	 * a source that eye paths sample themselves.
	 */
	readonly shown: Float64Array | null;
	/** Light on all receivers together, and the covariance of that estimate. */
	readonly flux: readonly [number, number, number];
	readonly covariance: number[][] | null;
	/** Light on every cell in each batch: what the accuracy goals are checked with. */
	readonly batches: Ws6ReplicateLeafSums;
	/** Per batch, how many samples found light and how much the brightest brought. */
	readonly evidence: readonly Ws6SparseReplicateSums[];
	/** Per-sheet physical evidence per batch, of sheets that every block with light watched. */
	readonly sheetEvidence: ReadonlyMap<string, readonly Ws6SparseReplicateSums[]>;
	/** Sheets that some block with light did not watch: what others saw of them is only a part. */
	readonly unwatchedSheets: ReadonlySet<string>;
};

/** Someone else who computes blocks. */
export type GatherHelper = {
	/** How many more blocks it can take now. */
	readonly room: number;
	/** Takes every block while it is here, also when it has no room yet. */
	readonly alone?: boolean;
	/** `null` when it cannot do it after all. */
	gather(request: GatherRequest): Promise<GatherBlock | null>;
};

export type GatheredLight = {
	readonly cellIds: readonly string[];
	readonly sourceIds: readonly string[];
	readonly bytes: number;
	readonly work: GatherWork;
	/** What a helper needs to compute blocks of this light. */
	readonly setup: GatherSetup;
	/** Ask for `samples` more on every cell, in each of the first `batches` batches. */
	ask(
		batches: number,
		samples: number,
		options?: {
			readonly distantSamples?: number;
			readonly reflectedSamples?: number;
		},
	): void;
	/**
	 * Ask for what `ask` left of light that comes in stages, once that is here: the population is then
	 * that of a single ask. False when nothing was left. What was read before does not change.
	 */
	extend(): boolean;
	/** Give blocks to helpers. Call it again when another helper is ready. */
	share(): void;
	/** Finish everything that was asked for. */
	finishSteps(): Generator<void | Promise<unknown>, void, void>;
	/** `null` unless the light is `sound`. */
	read(sourceId: string): GatheredField | null;
	/** Whether all that was asked for is here, and no GPU that it was taken from has failed since. */
	readonly sound: boolean;
	/** Whether all light that was asked for stayed with the GPU that gathered it. */
	readonly kept: boolean;
	/** Whether some of it did, and is missing here until `bringHere`. */
	readonly away: boolean;
	/** Samples that a cell took in each batch. */
	samplesOf(sourceId: string): { readonly direct: number; readonly reflected: number } | null;
	/** Uncertain optical queries met by this source's gather blocks. */
	unresolvedOf(sourceId: string): number;
	/** What `read` says of the samples themselves, of light that stayed: from the notes of the GPU. */
	evidenceOf(
		sourceId: string,
		planes: Pick<GatheredPlanes, 'sheetPaths'>,
		notes: readonly {
			readonly direct: GatheredNotes;
			readonly reflected: GatheredNotes;
		}[],
		/** Light on all cells in each batch, `[batch][channel]`, over the samples of a cell. */
		perBatch: ArrayLike<number>,
	): Pick<GatheredField, 'evidence' | 'sheetEvidence' | 'unwatchedSheets'>;
	/**
	 * Has all light here after all, each part of it once; `false` when it is lost or was stopped.
	 * It comes out of `planes` when nothing was computed here, and is gathered again otherwise. After
	 * `false`, what is here is a part, and trying again brings only what is still missing.
	 */
	bringHere(planes: GatheredPlanes | null, stopped?: () => boolean): Promise<boolean>;
	/** Take nothing more from helpers. */
	release(): void;
};

/**
 * Bytes held for `sources` gathered sources on `cells` cells. Each of the `staged` ones keeps its
 * reflected light apart, until released, and joins it in a copy whenever it is read.
 */
export const gatheredLightBytes = (cells: number, sources: number, staged = 0): number =>
	sources * (cells * 3 * (GATHER_BATCHES + 2) + GATHER_BATCHES * 6) * 8 +
	staged * 2 * (cells * 3 + 5) * GATHER_BATCHES * 8 +
	(sources > 0 ? cells * CELL_BYTES + 2 * LIT_PHOTONS * LIT_PHOTON_BYTES : 0);

/** Light of a source in each batch, before its samples are counted out. */
type LightPart = {
	/** Of each batch, each cell. */
	readonly sums: Float64Array;
	readonly batchFlux: Float64Array;
	readonly batchLit: Float64Array;
	readonly sheetLitByPath: Map<string, Float64Array>;
};
const newPart = (cells: number): LightPart => ({
	sums: new Float64Array(GATHER_BATCHES * cells * 3),
	batchFlux: new Float64Array(GATHER_BATCHES * 3),
	batchLit: new Float64Array(GATHER_BATCHES * 2),
	sheetLitByPath: new Map(),
});

export function* createGatheredLightSteps(input: {
	readonly ctx: ReceiverGatherContext;
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly leafPatchKeys: Readonly<Record<string, string>>;
	readonly sheets: GatherSheets;
	readonly sources: readonly GatheredSource[];
	/** Names the random streams of this run; runs with different seeds are independent. */
	readonly seed: number;
	readonly shadingByMaterialId: ReadonlyMap<string, SurfaceShading>;
	/** Sources whose light is also gathered after one broad reflection, and what reflects it. */
	readonly reflected?: {
		readonly sourceIds: ReadonlySet<string>;
		readonly shading: ReadonlyMap<string, SurfaceShading>;
	};
	/** The GPU gathers: see `device-gather` in `reverse-gather-dispatch.ts`. */
	readonly deviceGather?: boolean;
	/** Reflected light comes in two stages: see `gather-populations.ts` for when that is legal. */
	readonly staged?: boolean;
	/** Kinds of source whose certified cells the reverse integral may own; else what production admits. */
	readonly reverseAdmitted?: ReadonlySet<GatheredSource['kind']>;
	/** Told every sample of light that stays with the cells. */
	readonly onSample?: (deposit: GatheredDeposit) => void;
	/** Told pre-reduced separable U-moments + bands for lit cells (single-writer GPU gather). */
	readonly onMoments?: (deposit: GatheredMomentsDeposit) => void;
	/** Optional telemetry observer fired per completed gather block (evidence only). */
	readonly onBlock?: (event: {
		readonly sourceId: string;
		readonly cells: number;
		readonly samples: number;
		readonly batches: number;
		readonly reflected: boolean;
		readonly viaHelper: boolean;
		/** A helper had gathered it already, and its light could not be used. */
		readonly again: boolean;
		readonly elapsedMs: number;
	}) => void;
	readonly helpers?: () => readonly GatherHelper[];
}): Generator<void, GatheredLight, void> {
	if (input.staged && (input.onSample || input.onMoments))
		throw new Error('gather-collector-scale');
	const { scene, ...air } = input.ctx;
	const leaves = input.mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => (a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : 0));
	const cellIds = Object.freeze(leaves.map((leaf) => leaf.cellId));
	const cells = yield* packGatherCellsSteps(
		input.mesh,
		leaves,
		input.bindings,
		input.leafPatchKeys,
	);
	const reverse = yield* freezeReverseGatherSteps({
		mode: resolveG4ExecutionMode(),
		deviceGather: input.deviceGather === true,
		sources: input.sources,
		count: cells.count,
		receiver: (i) => reverseReceiverOf(cells, i),
		open: () => openReverseGather(input.ctx, input.sheets),
		...(input.reverseAdmitted ? { admitted: input.reverseAdmitted } : {}),
	});
	const setup: GatherSetup = {
		cells,
		reverse,
		sources: input.sources,
		sheetCount: input.sheets.byPath.size,
		air,
		seed: input.seed,
		receivers: input.shadingByMaterialId,
		surfaces: input.reflected?.shading ?? new Map(),
	};
	const blocks = openGatherBlocks(scene, input.sheets, setup);
	const held = new Map(
		input.sources.map((source, index) => [
			source.sourceId,
			{
				source,
				index,
				/** Of each batch, each cell. Light that reflected comes on top. */
				sums: new Float64Array(GATHER_BATCHES * leaves.length * 3),
				shown: isSampledWhereSeen(source) ? new Float64Array(leaves.length * 3) : null,
				/** The part that came straight from a sheet, where eye paths sample it themselves. */
				straight: isSampledWhereSeen(source) ? new Float64Array(leaves.length * 3) : null,
				reflected:
					isSampledWhereSeen(source) && input.reflected?.sourceIds.has(source.sourceId) === true,
				batchLit: new Float64Array(GATHER_BATCHES * 2),
				/** Per-sheet evidence accumulated across blocks: `sheetPath -> Float64Array(GATHER_BATCHES * 3)`. */
				sheetLitByPath: new Map<string, Float64Array>(),
				unwatched: new Set<string>(),
				/** Light on all cells, summed over the samples of each batch. */
				batchFlux: new Float64Array(GATHER_BATCHES * 3),
				batchSamples: new Uint32Array(GATHER_BATCHES),
				/** Direct samples per batch for the latest `ask` (used to scale reflected blocks to match). */
				lastDirectSamples: 0,
				lastReflectedSamples: 0,
				/** Uncertain optical queries met by this source's blocks. */
				unresolved: 0,
				visits: 0,
				/** Reflected light as it was drawn, where it comes in stages; its scale is known when read. */
				apart:
					input.staged &&
					isSampledWhereSeen(source) &&
					input.reflected?.sourceIds.has(source.sourceId)
						? newPart(leaves.length)
						: null,
				/** What is left of it, of each of so many batches. */
				left: null as { readonly span: GatherSpan; readonly batches: number } | null,
			},
		]),
	);
	const entries = [...held.values()];
	const work = newGatherWork();

	let asked: GatherRequest[] = [];
	/** Blocks computed but not yet added, by their place in `asked`. */
	const waiting = new Map<number, GatherBlock>();
	/** Blocks that the helper which is alone gave back: any other may compute them. */
	const handedOn: number[] = [];
	/** Blocks that another helper gave back: they are computed here. */
	const returned: number[] = [];
	let next = 0;
	let added = 0;
	let released = false;
	/** Blocks whose light stayed where they were gathered, and how many have theirs here. */
	const there: GatherRequest[] = [];
	let here = 0;

	function add(request: GatherRequest, block: GatherBlock): void {
		const entry = entries[request.source]!;
		if (block.kept) {
			there.push(request);
			return;
		}
		here++;
		const { source, shown, straight } = entry;
		const apart = request.batch !== null ? entry.apart : null;
		const { sums, batchFlux, batchLit, sheetLitByPath } = apart ?? entry;
		const scale =
			!apart && request.batch !== null && entry.lastDirectSamples > 0 && request.samples > 0
				? entry.lastDirectSamples / request.samples
				: 1;
		const at = request.from * 3;
		const first = request.batch ?? 0;
		const values = (request.to - request.from) * 3;
		for (let from = 0, b = first; from < block.sums.length; from += values, b++)
			for (let i = 0; i < values; i++) {
				const light = block.sums[from + i]! * scale;
				sums[b * leaves.length * 3 + at + i]! += light;
				if (request.batch === null && straight) straight[at + i]! += light;
			}
		for (let b = 0; b < block.lit.length / 2; b++) {
			const into = (first + b) * 2;
			batchLit[into]! += block.lit[b * 2]!;
			batchLit[into + 1] = Math.max(batchLit[into + 1]!, block.lit[b * 2 + 1]! * scale);
		}
		// A block may keep evidence for some sheets only. Where it found light, the others lack a part.
		if (block.lit.some((value) => value > 0)) {
			const watched = new Set(block.sheetLit ? block.sheetPaths : []);
			if (watched.size < input.sheets.byPath.size)
				for (const path of input.sheets.byPath.keys())
					if (!watched.has(path)) entry.unwatched.add(path);
		}
		if (block.sheetLit && block.sheetPaths) {
			const sCount = block.sheetPaths.length;
			const blockBatches = block.lit.length / 2;
			for (let s = 0; s < sCount; s++) {
				const path = block.sheetPaths[s]!;
				let dst = sheetLitByPath.get(path);
				if (!dst) {
					dst = new Float64Array(GATHER_BATCHES * 3);
					sheetLitByPath.set(path, dst);
				}
				for (let b = 0; b < blockBatches; b++) {
					const srcOff = (b * sCount + s) * 3;
					const pos = block.sheetLit[srcOff]!;
					if (!(pos > 0)) continue;
					const dstOff = (first + b) * 3;
					dst[dstOff]! += pos;
					dst[dstOff + 1]! += block.sheetLit[srcOff + 1]! * scale;
					dst[dstOff + 2] = Math.max(dst[dstOff + 2]!, block.sheetLit[srcOff + 2]! * scale);
				}
			}
		}
		if (block.shown)
			for (let i = 0; i < block.shown.length; i++) shown![at + i]! += block.shown[i]!;
		const batch = first * 3;
		for (let i = 0; i < block.flux.length; i++) batchFlux[batch + i]! += block.flux[i]! * scale;
		work.queries += block.work.queries;
		work.triangles += block.work.triangles;
		work.unresolved += block.work.unresolved;
		entry.unresolved += block.work.unresolved;
		if (block.moments && input.onMoments) {
			const { cells: mCells, moments, bands } = block.moments;
			for (let k = 0; k < mCells.length; k++) {
				const mAt = k * 4;
				input.onMoments({
					leafId: cellIds[mCells[k]!]!,
					sourceId: source.sourceId,
					moments: [
						moments[mAt]! * scale,
						moments[mAt + 1]! * scale,
						moments[mAt + 2]! * scale,
						moments[mAt + 3]! * scale,
					],
					...(bands
						? {
								bands: Float64Array.from(
									bands.subarray(k * U_BAND_STRIDE, (k + 1) * U_BAND_STRIDE),
									(band) => band * scale,
								),
							}
						: {}),
				});
			}
		}
		if (!input.onSample) return;
		eachGathered(block, (cell, payload, incomingDirection) =>
			input.onSample!({
				leafId: cellIds[cell]!,
				sourceId: source.sourceId,
				payload:
					scale === 1 ? payload : { ...payload, weights: payload.weights.map((w) => w * scale) },
				incomingDirection,
				shadingNormal: gatherCellNormal(setup.cells, cell),
			}),
		);
	}

	const waker = createWaker();

	const tellBlock = (
		request: GatherRequest,
		viaHelper: boolean,
		elapsedMs: number,
		again = false,
	) =>
		input.onBlock?.({
			sourceId: entries[request.source]!.source.sourceId,
			cells: request.to - request.from,
			samples: request.samples,
			batches: request.batches,
			reflected: request.batch !== null,
			viaHelper,
			again,
			elapsedMs,
		});

	/** Keep block `k` until its turn. */
	function finish(k: number, block: GatherBlock): void {
		waker.wake();
		if (released || k < added || waiting.has(k)) return;
		waiting.set(k, block);
		for (let ready = waiting.get(added); ready; ready = waiting.get(added)) {
			waiting.delete(added);
			add(asked[added]!, ready);
			added++;
		}
	}

	function share(): void {
		if (released) return;
		waker.wake();
		const { first, rest } = chooseHelpers(input.helpers?.() ?? []);
		const round = asked;
		const give = (helper: GatherHelper, k: number) => {
			const req = asked[k]!;
			const t0 = input.onBlock ? performance.now() : 0;
			void helper.gather(req).then((block) => {
				if (asked !== round) return;
				if (block) {
					tellBlock(req, true, performance.now() - t0);
					finish(k, block);
				} else if (k >= added && !waiting.has(k)) (helper.alone ? handedOn : returned).push(k);
				share();
			});
		};
		for (const helper of rest)
			while (helper.room > 0 && handedOn.length > 0) give(helper, handedOn.pop()!);
		for (const helper of first) while (helper.room > 0 && next < asked.length) give(helper, next++);
	}

	/** Sources whose planes were added here already. */
	const fromPlanes = new Set<number>();
	/** The planes that they were taken from. Until all light is here, and after, these answer for it. */
	const takenFrom = new Set<GatheredPlanes>();
	/**
	 * Adding threw half way, or some was added from planes that failed: nobody can tell what is here,
	 * and trying again would count it twice.
	 */
	let torn = false;
	const whole = (change: () => void) => {
		torn = true;
		change();
		torn = false;
	};
	/**
	 * Whether what is here can no longer be trusted. A GPU may report a fault long after its light was
	 * taken, and neither other planes nor a retry make that light good.
	 */
	const spoiled = (): boolean => {
		for (const planes of takenFrom) if (planes.failed()) torn = true;
		return torn;
	};

	const isSound = (): boolean =>
		!released && added === asked.length && there.length === 0 && !spoiled();

	/**
	 * Computes the blocks that stayed, as if nobody had; `false` when stopped. A block is asked for until
	 * its light is here, so whoever tries again goes on where this ended.
	 */
	async function gatherAgain(stopped: () => boolean): Promise<boolean> {
		let since = performance.now();
		while (there.length > 0) {
			const request = there[0]!;
			const steps = blocks.steps(request);
			let from = performance.now();
			let elapsedMs = 0;
			let step = steps.next();
			for (; !step.done; step = steps.next()) {
				const now = performance.now();
				if (now - since < AGAIN_SLICE_MS) continue;
				elapsedMs += now - from;
				await yieldBehind();
				if (released || stopped()) return false;
				from = since = performance.now();
			}
			const block = step.value;
			whole(() => {
				there.shift();
				add(request, block);
			});
			tellBlock(request, false, elapsedMs + performance.now() - from, true);
		}
		return true;
	}

	/**
	 * Adds what the planes hold of every source, each once however often this is tried. Planes that
	 * failed after some of them was added may have been wrong already then, so nothing of that counts.
	 */
	async function takePlanes(
		planes: GatheredPlanes | null,
		stopped: () => boolean,
	): Promise<boolean> {
		const notes = await planes?.notes();
		if (spoiled() || !planes || !notes) return false;
		for (const entry of entries) {
			if (fromPlanes.has(entry.index)) continue;
			const plane = await planes.read(entry.index);
			if (spoiled() || !plane || planes.failed() || released || stopped()) return false;
			takenFrom.add(planes);
			whole(() => {
				addPlane(entry, plane, planes, notes);
				fromPlanes.add(entry.index);
			});
		}
		// The report of a fault may come after the last copy.
		if (spoiled() || planes.failed()) return false;
		here += there.length;
		there.length = 0;
		return true;
	}
	let bringing: Promise<unknown> = Promise.resolve();

	const evidenceOf: GatheredLight['evidenceOf'] = (sourceId, { sheetPaths }, notes, perBatch) => {
		const entry = held.get(sourceId)!;
		const { direct, reflected } = notes[entry.index]!;
		const scale = entry.lastReflectedSamples
			? entry.lastDirectSamples / entry.lastReflectedSamples
			: 0;
		/** `[samples with light, total, most]` of both kinds of light together. */
		const joined = (a: ArrayLike<number>, b: ArrayLike<number>, at: number) => ({
			positiveRoots: a[at]! + b[at]!,
			absoluteTotal: a[at + 1]! + scale * b[at + 1]!,
			maxAbsolute: Math.max(a[at + 2]!, scale * b[at + 2]!),
		});
		const lit = [direct, reflected].some((part) => part.lit.some((value) => value > 0));
		const watched = new Set(sheetPaths);
		const sheetEvidence = new Map<string, Ws6SparseReplicateSums[]>();
		for (const [s, path] of sheetPaths.entries()) {
			const own = Array.from({ length: GATHER_BATCHES }, (_, b) =>
				joined(direct.sheetLit, reflected.sheetLit, 3 * (b * sheetPaths.length + s)),
			);
			if (own.some(({ positiveRoots }) => positiveRoots > 0)) sheetEvidence.set(path, own);
		}
		return {
			evidence: Array.from({ length: GATHER_BATCHES }, (_, b) => ({
				positiveRoots: direct.lit[2 * b]! + reflected.lit[2 * b]!,
				absoluteTotal: [0, 1, 2].reduce(
					(sum, c) => sum + Math.abs(perBatch[3 * b + c]! * entry.lastDirectSamples),
					0,
				),
				maxAbsolute: Math.max(direct.lit[2 * b + 1]!, scale * reflected.lit[2 * b + 1]!),
			})),
			sheetEvidence,
			unwatchedSheets: new Set(
				lit ? [...input.sheets.byPath.keys()].filter((path) => !watched.has(path)) : [],
			),
		};
	};

	function addPlane(
		entry: (typeof entries)[number],
		plane: Float64Array,
		planes: GatheredPlanes,
		notes: NonNullable<Awaited<ReturnType<GatheredPlanes['notes']>>>,
	): void {
		const n = leaves.length;
		const values = 3 * n;
		const { sums, straight, shown, batchFlux, batchLit } = entry;
		const scale = entry.lastReflectedSamples
			? entry.lastDirectSamples / entry.lastReflectedSamples
			: 0;
		const mirrored = GATHERED_PLANE.reflected * n;
		for (let b = 0; b < GATHER_BATCHES; b++)
			for (let i = 0; i < values; i++) {
				const at = b * values + i;
				const light = plane[at]! + scale * plane[mirrored + at]!;
				sums[at]! += light;
				if (straight) straight[i]! += plane[at]!;
				batchFlux[3 * b + (i % 3)]! += light * leaves[Math.floor(i / 3)]!.coveredAreaM2;
			}
		if (shown) for (let i = 0; i < values; i++) shown[i]! += plane[GATHERED_PLANE.shown * n + i]!;
		const found = evidenceOf(
			entry.source.sourceId,
			planes,
			notes,
			new Float64Array(3 * GATHER_BATCHES),
		);
		for (const [b, { positiveRoots, maxAbsolute }] of found.evidence.entries()) {
			batchLit[2 * b]! += positiveRoots;
			batchLit[2 * b + 1] = Math.max(batchLit[2 * b + 1]!, maxAbsolute);
		}
		for (const [path, own] of found.sheetEvidence) {
			const sheetLit = entry.sheetLitByPath.get(path) ?? new Float64Array(GATHER_BATCHES * 3);
			entry.sheetLitByPath.set(path, sheetLit);
			for (const [b, { positiveRoots, absoluteTotal, maxAbsolute }] of own.entries()) {
				sheetLit[3 * b]! += positiveRoots;
				sheetLit[3 * b + 1]! += absoluteTotal;
				sheetLit[3 * b + 2] = Math.max(sheetLit[3 * b + 2]!, maxAbsolute);
			}
		}
		for (const path of found.unwatchedSheets) entry.unwatched.add(path);
		const from = GATHERED_PLANE.moments * n;
		// Only a mirror's light is the cells' own where eye paths sample the rest themselves.
		const own = straight ? scale : 1;
		for (let cell = 0; input.onMoments && cell < n; cell++) {
			const at = from + 40 * cell;
			if (!(plane[at + 3]! > 0)) continue;
			input.onMoments({
				leafId: cellIds[cell]!,
				sourceId: entry.source.sourceId,
				moments: [0, 1, 2, 3].map((k) => plane[at + k]! * own) as [number, number, number, number],
				bands: plane.subarray(at + 4, at + 40).map((band) => band * own),
			});
		}
		work.queries += notes[entry.index]!.direct.queries + notes[entry.index]!.reflected.queries;
	}

	function beginRound(): void {
		if (added !== asked.length) return;
		asked = [];
		next = added = 0;
		returned.length = handedOn.length = 0;
	}
	function cut(size: number, request: Omit<GatherRequest, 'from' | 'to'>): void {
		for (let from = 0; from < leaves.length; from += size)
			asked.push({ ...request, from, to: Math.min(leaves.length, from + size) });
	}

	/** What a source holds, with light that was kept apart at the scale of the samples so far. */
	function joined(entry: (typeof entries)[number]): LightPart {
		const { apart } = entry;
		if (!apart) return entry;
		const scale = entry.lastDirectSamples / entry.lastReflectedSamples;
		const sheetLitByPath = new Map(
			[...entry.sheetLitByPath].map(([path, lit]) => [path, lit.slice()]),
		);
		for (const [path, lit] of apart.sheetLitByPath) {
			const into = sheetLitByPath.get(path) ?? new Float64Array(lit.length);
			sheetLitByPath.set(path, into);
			for (let at = 0; at < lit.length; at += 3) {
				into[at]! += lit[at]!;
				into[at + 1]! += scale * lit[at + 1]!;
				into[at + 2] = Math.max(into[at + 2]!, scale * lit[at + 2]!);
			}
		}
		return {
			sums: entry.sums.map((v, i) => v + scale * apart.sums[i]!),
			batchFlux: entry.batchFlux.map((v, i) => v + scale * apart.batchFlux[i]!),
			batchLit: entry.batchLit.map((v, i) =>
				i % 2 ? Math.max(v, scale * apart.batchLit[i]!) : v + apart.batchLit[i]!,
			),
			sheetLitByPath,
		};
	}

	return {
		cellIds,
		sourceIds: Object.freeze([...held.keys()]),
		bytes: gatheredLightBytes(
			leaves.length,
			held.size,
			entries.filter(({ apart }) => apart).length,
		),
		work,
		setup,
		ask(batches, samples, options) {
			beginRound();
			for (const entry of entries) {
				const population = gatherPopulationOf(entry.source, entry.reflected, {
					samples,
					...options,
				});
				const { direct: directSamples, reflected: reflectedSamples } = population;
				// One ratio scales all reflected light of a source, so a later ask has to keep it.
				if (
					entry.visits > 0 &&
					(entry.apart ||
						directSamples * entry.lastReflectedSamples !==
							entry.lastDirectSamples * reflectedSamples)
				)
					throw new Error('gather-ask-changes-population');
				const stage = entry.apart ? stageGatherPopulation(population).reflected : null;
				entry.lastDirectSamples = directSamples;
				entry.lastReflectedSamples = stage ? stage.base.count : reflectedSamples;
				entry.left = stage?.extension ? { span: stage.extension, batches } : null;
				const visit = entry.visits++;
				cut(DIRECT_CELLS, {
					source: entry.index,
					samples: directSamples,
					batches,
					visit,
					batch: null,
				});
				if (entry.reflected)
					for (let batch = 0; batch < batches; batch++)
						cut(REFLECTED_CELLS, {
							source: entry.index,
							samples: entry.lastReflectedSamples,
							batches,
							visit,
							batch,
							...(stage ? { after: 0 } : {}),
						});
				for (let b = 0; b < batches; b++) entry.batchSamples[b]! += directSamples;
			}
			share();
		},
		extend() {
			if (!isSound()) throw new Error('gather-extended-before-its-base');
			const open = entries.filter(({ left }) => left);
			if (open.length === 0) return false;
			beginRound();
			for (const entry of open) {
				const { span, batches } = entry.left!;
				entry.left = null;
				entry.lastReflectedSamples = span.first + span.count;
				for (let batch = 0; batch < batches; batch++)
					cut(REFLECTED_CELLS, {
						source: entry.index,
						samples: span.count,
						batches,
						// The same draws go on: another visit would be another population.
						visit: entry.visits - 1,
						batch,
						after: span.first,
					});
			}
			share();
			return true;
		},
		share,
		*finishSteps() {
			while (added < asked.length) {
				share();
				const { alone } = chooseHelpers(input.helpers?.() ?? []);
				if (alone && !returned.length && !handedOn.length && (added < next || alone.room === 0)) {
					yield waker.wait();
					continue;
				}
				// When none is left to take, compute one that is still out: whichever copy is first counts.
				let k = returned.pop() ?? handedOn.pop() ?? (next < asked.length ? next++ : added);
				while (waiting.has(k)) k++;
				if (k < added || k >= asked.length) {
					yield;
					continue;
				}
				const req = asked[k]!;
				const t0 = input.onBlock ? performance.now() : 0;
				const steps = blocks.steps(req);
				for (let step = steps.next(); ; step = steps.next()) {
					if (step.done) {
						tellBlock(req, false, performance.now() - t0);
						finish(k, step.value);
						break;
					}
					yield;
					if (k < added || waiting.has(k)) break;
				}
			}
		},
		release() {
			released = true;
			waiting.clear();
		},
		get kept() {
			return added === asked.length && there.length > 0 && here === 0;
		},
		get sound() {
			return isSound();
		},
		get away() {
			return there.length > 0;
		},
		samplesOf(sourceId) {
			const entry = held.get(sourceId);
			return entry
				? {
						direct: entry.lastDirectSamples,
						reflected: entry.lastReflectedSamples,
					}
				: null;
		},
		unresolvedOf(sourceId) {
			return held.get(sourceId)?.unresolved ?? 0;
		},
		evidenceOf,
		async bringHere(planes, stopped = () => false) {
			const before = bringing;
			const own = (async () => {
				await before.catch(() => {});
				if (spoiled() || released) return false;
				if (there.length === 0) return true;
				// Only planes that nothing was computed beside can be taken as they are.
				if (here === 0) return takePlanes(planes, stopped);
				return fromPlanes.size === 0 && gatherAgain(stopped);
			})();
			bringing = own;
			return own;
		},
		read(sourceId) {
			const entry = held.get(sourceId);
			if (!entry || !isSound()) return null;
			const { shown, straight, batchSamples } = entry;
			const { sums, batchFlux, batchLit, sheetLitByPath } = joined(entry);
			const samplesPerCell = batchSamples.reduce((sum, n) => sum + n, 0);
			if (samplesPerCell === 0) return null;
			const batches = batchSamples.filter((n) => n > 0).length;
			const mean = (b: number, c: number) => batchFlux[b * 3 + c]! / batchSamples[b]!;
			const flux: [number, number, number] = [0, 0, 0];
			for (let c = 0; c < 3; c++)
				for (let b = 0; b < batches; b++) flux[c]! += mean(b, c) / batches;
			const covariance =
				batches < 2
					? null
					: [0, 1, 2].map((c) =>
							[0, 1, 2].map((d) => {
								let sum = 0;
								for (let b = 0; b < batches; b++)
									sum += (mean(b, c) - flux[c]!) * (mean(b, d) - flux[d]!);
								return sum / (batches * (batches - 1));
							}),
						);
			const values = leaves.length * 3;
			const density = new Float64Array(values);
			for (let b = 0; b < batches; b++)
				for (let i = 0; i < values; i++) density[i]! += sums[b * values + i]! / samplesPerCell;
			return {
				source: entry.source,
				samplesPerCell,
				density,
				direct: straight?.map((v) => v / samplesPerCell) ?? null,
				batches: {
					roots: Array.from(batchSamples.subarray(0, batches)),
					dimension: 3,
					sums: sums
						.subarray(0, batches * values)
						.map((v, i) => v * leaves[Math.floor((i % values) / 3)]!.coveredAreaM2),
				},
				evidence: Array.from({ length: batches }, (_, b) => ({
					positiveRoots: batchLit[b * 2]!,
					absoluteTotal: [0, 1, 2].reduce((sum, c) => sum + Math.abs(batchFlux[b * 3 + c]!), 0),
					maxAbsolute: batchLit[b * 2 + 1]!,
				})),
				sheetEvidence: new Map(
					[...sheetLitByPath]
						.filter(([path]) => !entry.unwatched.has(path))
						.map(([path, arr]) => [
							path,
							Array.from({ length: batches }, (_, b) => ({
								positiveRoots: arr[b * 3]!,
								absoluteTotal: arr[b * 3 + 1]!,
								maxAbsolute: arr[b * 3 + 2]!,
							})),
						]),
				),
				unwatchedSheets: new Set(entry.unwatched),
				shown: shown?.map((v) => v / samplesPerCell) ?? null,
				flux,
				covariance,
			};
		},
	};
}
