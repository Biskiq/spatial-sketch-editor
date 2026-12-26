/**
 * The exchange rays of many patches, cut into blocks. A ray depends on nothing but the scene, the
 * patches, the proposal and the random stream of its own patch, so whoever casts it gets the same.
 */
import { shareBlocks } from '../optics/shared-blocks';
import type { OpticalScene } from '../optics/scene';
import { castInto, emptyRow, grow, type CastWork, type PatchSet, type RayRow } from './exchange';
import type { PatchGeometry } from './patches';
import type { PointHelp } from './point-blocks';
import { newPortalStats, PortalGuide, type PortalStats } from './portal';
import { streamForKey } from './random';

/** Rays of a block, about 20 ms of work, and between two looks at the clock. */
const BLOCK_RAYS = 2048;
const STEP_RAYS = 32;
/** Fewer rays than this are cast before a helper could start. */
const WORTH_SHARING = 100_000;

export type RowRequest = {
	/** Rays `from … to` of each of these patches. */
	readonly rows: readonly {
		readonly patch: PatchGeometry;
		readonly from: number;
		readonly to: number;
		readonly streamDomain: string;
	}[];
	readonly seed: number;
	readonly offset: number;
	readonly guide: ReturnType<PortalGuide['plain']>;
};

const COUNTERS = [
	'portalRays',
	'portalHits',
	'skyRays',
	'cosineRays',
	'densityEvaluations',
	'densityMisses',
] as const satisfies readonly (keyof PortalStats)[];

export type RowBlock = Pick<
	RayRow,
	'target' | 'distance' | 'origin' | 'direction' | 'transmission' | 'chord' | 'weight'
> & {
	readonly work: CastWork;
	/** What the proposal counted, in the order of `COUNTERS`. */
	readonly counted: readonly number[];
};

/** The columns of a row, and how many values a ray has in each. */
const COLUMNS = [
	['target', 1],
	['distance', 1],
	['origin', 3],
	['direction', 3],
	['transmission', 3],
	['chord', 1],
	['weight', 1],
] as const;

export function rowBlockBuffers(block: RowBlock): ArrayBuffer[] {
	return COLUMNS.map(([name]) => block[name].buffer as ArrayBuffer);
}

export function* rowBlockSteps(
	scene: OpticalScene,
	occurrences: PatchSet['occurrences'],
	{ rows, seed, offset, guide: plain }: RowRequest,
): Generator<void, RowBlock, void> {
	const stats = newPortalStats();
	const guide = plain && new PortalGuide(plain.table, plain.shares, null, stats);
	const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
	const set = { patches: [], occurrences, index: new Map(), contacts: new Map(), h: 0 };
	const count = rows.reduce((sum, { from, to }) => sum + to - from, 0);
	const all = storage(emptyRow(''), count);
	let at = 0;
	for (const { patch, from, to, streamDomain } of rows) {
		const occurrence = scene.occurrences.get(patch.path)!;
		const own = streamForKey(seed, patch.samplingKey ?? patch.key, streamDomain);
		// The block numbers its rays from zero, the stream of a patch from its own first ray.
		const shift = from - at;
		const sample = (k: number, dimension: number) => own(k + shift, dimension);
		for (let k = from; k < to; k++, at++) {
			castInto(scene, set, patch, occurrence, sample, all, at, offset, work, guide);
			if (at % STEP_RAYS === STEP_RAYS - 1) yield;
		}
	}
	const { target, distance, origin, direction, transmission, chord, weight } = all;
	const counted = COUNTERS.map((name) => stats[name]);
	return { target, distance, origin, direction, transmission, chord, weight, work, counted };
}

/** Makes room in a row for `count` rays. */
function storage(row: RayRow, count: number): RayRow {
	row.target = grow(row.target, count);
	row.distance = grow(row.distance, count);
	row.origin = grow(row.origin, count * 3);
	row.direction = grow(row.direction, count * 3);
	row.transmission = grow(row.transmission, count * 3);
	row.chord = grow(row.chord, count);
	row.weight = grow(row.weight, count);
	return row;
}

/**
 * Store the rays that rows lack, with whoever helps; none when they are too few to share. Which
 * rays a row then reads is for the caller to say.
 */
export async function castRowsTogether(input: {
	readonly scene: OpticalScene;
	readonly set: PatchSet;
	readonly wanted: readonly {
		readonly index: number;
		readonly row: RayRow;
		readonly count: number;
	}[];
	readonly seed: number;
	readonly offset: number;
	readonly guide: PortalGuide | null;
	readonly help: PointHelp;
	readonly checkpoint: () => Promise<void>;
	readonly work: CastWork;
}): Promise<void> {
	const { scene, set, seed, offset, guide, help, checkpoint, work } = input;
	const wanted = input.wanted.filter(({ row, count }) => count > row.stored);
	if (wanted.reduce((sum, { row, count }) => sum + count - row.stored, 0) < WORTH_SHARING) return;
	const plain = guide ? guide.plain() : null;
	if (guide && !plain) return;
	type Part = {
		readonly index: number;
		readonly row: RayRow;
		readonly from: number;
		readonly to: number;
	};
	const blocks: Part[][] = [];
	let rays = BLOCK_RAYS;
	for (const { index, row, count } of wanted)
		for (let from = row.stored; from < count; ) {
			if (rays >= BLOCK_RAYS) {
				blocks.push([]);
				rays = 0;
			}
			const to = Math.min(count, from + BLOCK_RAYS - rays);
			blocks.at(-1)!.push({ index, row, from, to });
			rays += to - from;
			from = to;
		}
	const requestOf = (block: number): RowRequest => ({
		rows: blocks[block]!.map(({ index, row, from, to }) => ({
			patch: set.patches[index]!,
			from,
			to,
			streamDomain: row.streamDomain,
		})),
		seed,
		offset,
		guide: plain,
	});
	help.open(set.occurrences);
	// Kept apart until all are there: an update that stops must not leave rows with holes.
	const done: RowBlock[] = [];
	let checked = performance.now();
	await shareBlocks<RowBlock>({
		count: blocks.length,
		steps: (k) => rowBlockSteps(scene, set.occurrences, requestOf(k)),
		helpers: () =>
			help.helpers().map((helper) => ({
				get room() {
					return helper.room;
				},
				ask: (k) => helper.exchange(requestOf(k)),
			})),
		due: () => performance.now() - checked >= 2,
		async pause() {
			await checkpoint();
			checked = performance.now();
			return true;
		},
		finish: (k, block) => void (done[k] = block),
	});
	for (const { row, count } of wanted) storage(row, count);
	for (const [k, block] of done.entries()) {
		let at = 0;
		for (const { row, from, to } of blocks[k]!) {
			const n = to - from;
			for (const [name, width] of COLUMNS)
				row[name].set(block[name].subarray(at * width, (at + n) * width) as never, from * width);
			// Rays past the active ones may have had such weights from an earlier cast.
			row.spectralChord.fill(0, from, to);
			at += n;
		}
		for (const [name, n] of Object.entries(block.work) as [keyof CastWork, number][])
			work[name] = (work[name] ?? 0) + n;
		if (guide) for (const [i, name] of COUNTERS.entries()) guide.stats[name] += block.counted[i]!;
	}
	for (const { row, count } of wanted) {
		row.stored = count;
		row.proposal = guide?.key ?? '';
	}
}
