/**
 * G4 Stage 6b WS8 · the blocks of one pass of a tile, shared with whoever helps.
 */
import { shareBlocks } from '../optics/shared-blocks';
import { yieldCooperative } from '../optics/yield';
import type { TileBlock, TileTracer } from './tile-block';

/** Paths of a block: about 50 ms of work. */
const BLOCK_PATHS = 512;
/** Paths between cancellation checks; the first ones in a room also work out where to aim. */
const MIN_CHUNK_PATHS = 4;
const MAX_CHUNK_PATHS = 256;
export const CHUNK_BUDGET_MS = 4;

export type TileHelper = {
	/** How many more blocks it can take now. */
	readonly room: number;
	/** `null` when it cannot do it after all. */
	trace(pixels: Int32Array, from: number, to: number): Promise<TileBlock | null>;
};

export function tileBlocks(pixels: readonly number[], samples: number): Int32Array[] {
	const size = Math.max(1, Math.round(BLOCK_PATHS / samples));
	const blocks: Int32Array[] = [];
	for (let at = 0; at < pixels.length; at += size)
		blocks.push(Int32Array.from(pixels.slice(at, at + size)));
	return blocks;
}

/** Adds samples `from … to` of all `pixels`; false when stopped, with the sums unfinished. */
export async function tracePass(input: {
	readonly pixels: readonly number[];
	readonly from: number;
	readonly to: number;
	readonly tracer: TileTracer;
	readonly helpers: () => readonly TileHelper[];
	readonly stopped: () => boolean;
	readonly add: (block: TileBlock) => void;
}): Promise<boolean> {
	const { from, to, tracer, helpers, stopped, add } = input;
	const blocks = tileBlocks(input.pixels, to - from);
	let chunkPaths = 0;
	let chunkStarted = performance.now();
	return shareBlocks<TileBlock>({
		count: blocks.length,
		steps: (k) => tracer.trace(blocks[k]!, from, to),
		helpers: () =>
			helpers().map((helper) => ({
				get room() {
					return helper.room;
				},
				ask: (k) => helper.trace(blocks[k]!, from, to),
			})),
		due: () =>
			++chunkPaths > MIN_CHUNK_PATHS &&
			(chunkPaths > MAX_CHUNK_PATHS || performance.now() - chunkStarted >= CHUNK_BUDGET_MS),
		async pause() {
			await yieldCooperative();
			chunkPaths = 0;
			chunkStarted = performance.now();
			return !stopped();
		},
		finish: (_, block) => add(block),
	});
}
