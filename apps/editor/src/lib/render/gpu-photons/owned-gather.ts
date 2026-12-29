/**
 * G4 · CP3C.2 the cells whose direct light the reverse integral owns, beside a gather on the GPU.
 *
 * The kernels draw points and have no program for the integral. The cells that a table gives to the
 * integral are few, so this thread computes them with the draws that a worker would use, and the
 * kernels leave them out. Each such cell is computed once, by one route, wherever its light ends up:
 * in the planes that stay on the GPU, or in the block that comes back.
 */
import {
	GATHER_BATCHES,
	type GatherBlock,
	type GatherBlocks,
	type GatherRequest,
	type GatherSetup,
} from '../g4/gather-block';
import { GATHERED_PLANE } from '../g4/solve-help';
import type { GpuBuffer, GpuDevice } from '../gpu-view/device';

export type OwnedCells = {
	/** Whether the integral has the direct light of `source` on `cell`. */
	has(source: number, cell: number): boolean;
	/** Cells that it owns of any source, ascending. */
	readonly cells: readonly number[];
	readonly count: number;
};

export function ownedCellsOf(setup: Pick<GatherSetup, 'reverse'>): OwnedCells {
	const rows = new Map(
		(setup.reverse?.rows ?? []).map(({ source, cells }) => [source, new Set(cells)] as const),
	);
	const all = [...rows.values()];
	return {
		has: (source, cell) => rows.get(source)?.has(cell) === true,
		cells: [...new Set(all.flatMap((cells) => [...cells]))].sort((a, b) => a - b),
		count: all.reduce((sum, { size }) => sum + size, 0),
	};
}

/** Adds what `own`, a block of one cell of `request`, found to the block that left the cell out. */
function addCell(into: GatherBlock, own: GatherBlock, request: GatherRequest, cell: number): void {
	const count = request.to - request.from;
	const at = cell - request.from;
	const batches = own.lit.length / 2;
	if (own.cells.length > 0 || (own.shown === null) !== (into.shown === null))
		throw new Error('owned-gather-block');
	for (let b = 0; b < batches; b++) {
		for (let c = 0; c < 3; c++) {
			into.sums[(b * count + at) * 3 + c]! += own.sums[3 * b + c]!;
			into.flux[3 * b + c]! += own.flux[3 * b + c]!;
		}
		into.lit[2 * b]! += own.lit[2 * b]!;
		into.lit[2 * b + 1] = Math.max(into.lit[2 * b + 1]!, own.lit[2 * b + 1]!);
	}
	for (let c = 0; c < 3; c++) if (into.shown) into.shown[3 * at + c]! += own.shown![c]!;
	const paths = into.sheetPaths ?? [];
	for (const [s, path] of paths.entries()) {
		const from = own.sheetPaths?.indexOf(path) ?? -1;
		if (from < 0 || !into.sheetLit || !own.sheetLit) continue;
		for (let b = 0; b < batches; b++) {
			const to = 3 * (b * paths.length + s);
			const of = 3 * (b * own.sheetPaths!.length + from);
			into.sheetLit[to]! += own.sheetLit[of]!;
			into.sheetLit[to + 1]! += own.sheetLit[of + 1]!;
			into.sheetLit[to + 2] = Math.max(into.sheetLit[to + 2]!, own.sheetLit[of + 2]!);
		}
	}
	into.work.queries += own.work.queries;
	into.work.triangles += own.work.triangles;
	into.work.unresolved += own.work.unresolved;
}

/** Puts the owned cells of a direct request into the block that the GPU made of the others. */
export function* addOwnedSteps(
	blocks: GatherBlocks,
	owned: OwnedCells,
	request: GatherRequest,
	block: GatherBlock,
): Generator<void, GatherBlock, undefined> {
	if (request.batch !== null) return block;
	for (let cell = request.from; cell < request.to; cell++)
		if (owned.has(request.source, cell))
			addCell(block, yield* blocks.steps({ ...request, from: cell, to: cell + 1 }), request, cell);
	return block;
}

/** Values of the planes and notes of a source, as they stand before the GPU adds the rest. */
export type OwnedSeed = {
	readonly source: number;
	/** `[cell * GATHERED direct values]`, by batch and channel as the planes have them. */
	readonly blocks: ReadonlyMap<number, GatherBlock>;
};

/** The first and only visit of every owned cell, `samples` draws of each source in each batch. */
export function* ownedSeedSteps(
	blocks: GatherBlocks,
	setup: GatherSetup,
	samples: readonly number[],
): Generator<void, OwnedSeed[], undefined> {
	const out: OwnedSeed[] = [];
	for (const { source, cells } of setup.reverse?.rows ?? []) {
		const own = new Map<number, GatherBlock>();
		for (const cell of cells)
			own.set(
				cell,
				yield* blocks.steps({
					source,
					from: cell,
					to: cell + 1,
					samples: samples[source]!,
					batches: GATHER_BATCHES,
					batch: null,
					visit: 0,
				}),
			);
		out.push({ source, blocks: own });
	}
	return out;
}

/** A sum in steps of its source, as the two words that the kernels add to. */
function put(words: BigInt64Array, at: number, value: number, quantum: number): void {
	words[at] = BigInt(Math.round(value * quantum));
}

/**
 * Writes the owned cells into empty planes and notes, before anything else does. Neither the kernels
 * nor the cells taken over from an earlier World touch these places.
 */
export function writeOwnedSeeds(
	device: GpuDevice,
	into: { readonly planes: GpuBuffer; readonly notes: GpuBuffer },
	seeds: readonly OwnedSeed[],
	layout: {
		readonly cells: number;
		readonly planesFrom: readonly number[];
		readonly quanta: readonly number[];
		readonly noteWords: number;
		readonly sheetPaths: readonly string[];
	},
): void {
	const { cells, planesFrom, quanta, noteWords, sheetPaths } = layout;
	for (const { source, blocks } of seeds) {
		// A source without light has no planes.
		if (blocks.size === 0 || planesFrom[source + 1] === planesFrom[source]) continue;
		const quantum = quanta[source]!;
		const plane = new BigInt64Array(3 * cells);
		const write = (from: number, value: (block: GatherBlock, channel: number) => number) => {
			for (const [cell, block] of blocks)
				for (let c = 0; c < 3; c++) put(plane, 3 * cell + c, value(block, c), quantum);
			device.queue.writeBuffer(into.planes, 8 * (planesFrom[source]! + from), plane);
		};
		for (let b = 0; b < GATHER_BATCHES; b++)
			write(GATHERED_PLANE.direct * cells + 3 * cells * b, ({ sums }, c) => sums[3 * b + c]!);
		write(GATHERED_PLANE.shown * cells, ({ shown }, c) => shown?.[c] ?? 0);
		const notes = new Uint32Array(GATHER_BATCHES * noteWords);
		const floats = new Float32Array(notes.buffer);
		for (let b = 0; b < GATHER_BATCHES; b++) {
			const note = b * noteWords;
			const totals = sheetPaths.map(() => 0);
			for (const { lit, sheetLit, sheetPaths: own } of blocks.values()) {
				notes[note + 2]! += lit[2 * b]!;
				floats[note + 3] = Math.max(floats[note + 3]!, lit[2 * b + 1]!);
				for (const [s, path] of sheetPaths.entries()) {
					const from = own?.indexOf(path) ?? -1;
					if (from < 0 || !sheetLit) continue;
					const at = 3 * (b * own!.length + from);
					notes[note + 4 + 4 * s]! += sheetLit[at]!;
					totals[s]! += sheetLit[at + 1]!;
					floats[note + 5 + 4 * s] = Math.max(floats[note + 5 + 4 * s]!, sheetLit[at + 2]!);
				}
			}
			for (const [s, total] of totals.entries()) {
				const steps = BigInt.asUintN(64, BigInt(Math.round(total * quantum)));
				notes[note + 6 + 4 * s] = Number(steps & 0xffffffffn);
				notes[note + 7 + 4 * s] = Number(steps >> 32n);
			}
		}
		device.queue.writeBuffer(into.notes, 4 * 16 * source * noteWords, notes);
	}
}
