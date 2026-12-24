/**
 * G4 Stage 6b WS8 · the blocks of one pass of a tile, shared with whoever helps.
 *
 * The host traces blocks itself and gives others to its helpers. When none are left it traces the
 * ones still out as well and takes whichever copy is done first, so a helper that is slow, or gone,
 * never holds up the tile.
 */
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
	const done = new Uint8Array(blocks.length);
	/** Blocks that a helper gave back. */
	const returned: number[] = [];
	let next = 0;
	let left = blocks.length;
	let ended = false;
	const finish = (k: number, block: TileBlock) => {
		if (ended || done[k]) return;
		done[k] = 1;
		left--;
		add(block);
	};
	const give = () => {
		if (ended) return;
		for (const helper of helpers())
			while (helper.room > 0 && next < blocks.length) {
				const k = next++;
				void helper.trace(blocks[k]!, from, to).then((block) => {
					if (block) finish(k, block);
					else if (!done[k]) returned.push(k);
					give();
				});
			}
	};
	let chunkPaths = 0;
	let chunkStarted = performance.now();
	try {
		while (left > 0) {
			give();
			const k = returned.pop() ?? (next < blocks.length ? next++ : done.indexOf(0));
			const steps = tracer.trace(blocks[k]!, from, to);
			for (let step = steps.next(); ; step = steps.next()) {
				if (step.done) {
					finish(k, step.value);
					break;
				}
				if (
					chunkPaths >= MIN_CHUNK_PATHS &&
					(chunkPaths >= MAX_CHUNK_PATHS || performance.now() - chunkStarted >= CHUNK_BUDGET_MS)
				) {
					await yieldCooperative();
					if (stopped()) return false;
					if (done[k]) break;
					chunkPaths = 0;
					chunkStarted = performance.now();
				}
				chunkPaths++;
			}
		}
		return true;
	} finally {
		ended = true;
	}
}
