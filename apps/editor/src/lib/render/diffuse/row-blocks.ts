/**
 * The exchange rays of many patches, cut into blocks. A ray depends on nothing but the scene, the
 * patches, the proposal and the random stream of its own patch, so whoever casts it gets the same.
 */
import { shareBlocks } from '../optics/shared-blocks';
import type { OpticalScene } from '../optics/scene';
import {
	castPatchRay,
	emptyRow,
	grow,
	rayOf,
	rejectRay,
	type CastWork,
	type PatchRay,
	type PatchSet,
	type RayRow,
} from './exchange';
import type { PatchGeometry } from './patches';
import { shared, type PointHelp } from './point-blocks';
import { newPortalStats, PortalGuide, type PortalStats } from './portal';
import { streamForKey } from './random';

/** Rays of a block, about 20 ms of work, and between two looks at the clock. */
const BLOCK_RAYS = 2048;
const STEP_RAYS = 32;
/** Fewer rays than this are cast before a helper could start. */
const WORTH_SHARING = 100_000;

export type RowRequest = {
	/** Rays `from … to` of each of these patches, or those at `places` of its row. */
	readonly rows: readonly {
		readonly patch: PatchGeometry;
		readonly from: number;
		readonly to: number;
		readonly places?: readonly number[];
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

/** A block to be cast: its storage, and every ray that belongs in it. */
export function openRowBlock(
	scene: OpticalScene,
	{ rows, seed, offset, guide: plain }: RowRequest,
) {
	const stats = newPortalStats();
	const guide = plain && new PortalGuide(plain.table, plain.shares, null, stats);
	const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
	const count = rows.reduce((sum, { from, to }) => sum + to - from, 0);
	const all = storage(emptyRow(''), count);
	return {
		count,
		all,
		work,
		/** The rays in order, `null` where covered material lies on the patch. */
		*rays(): Generator<PatchRay | null, void, undefined> {
			for (const { patch, from, to, places, streamDomain } of rows) {
				const occurrence = scene.occurrences.get(patch.path)!;
				const sample = streamForKey(seed, patch.samplingKey ?? patch.key, streamDomain);
				for (let k = from; k < to; k++)
					yield rayOf(patch, occurrence, sample, places ? places[k - from]! : k, offset, guide);
			}
		},
		block(): RowBlock {
			const { target, distance, origin, direction, transmission, chord, weight } = all;
			const counted = COUNTERS.map((name) => stats[name]);
			return { target, distance, origin, direction, transmission, chord, weight, work, counted };
		},
	};
}

export function* rowBlockSteps(
	scene: OpticalScene,
	occurrences: PatchSet['occurrences'],
	request: RowRequest,
): Generator<void, RowBlock, void> {
	const { all, work, rays, block } = openRowBlock(scene, request);
	let at = 0;
	for (const ray of rays()) {
		if (ray) castPatchRay(scene, { occurrences }, all, at, ray, work);
		else rejectRay(all, at);
		if (++at % STEP_RAYS === 0) yield;
	}
	return block();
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
 * Store the rays that rows lack, or those at `stale` anew, with whoever helps; false, and none, when
 * they are too few to share. Which rays a row then reads is for the caller to say.
 */
export async function castRowsTogether(input: {
	readonly scene: OpticalScene;
	readonly set: PatchSet;
	readonly wanted: readonly {
		readonly index: number;
		readonly row: RayRow;
		readonly count: number;
		readonly stale?: readonly number[];
	}[];
	readonly seed: number;
	readonly offset: number;
	readonly guide: PortalGuide | null;
	readonly help: PointHelp;
	readonly checkpoint: () => Promise<void>;
	readonly work: CastWork;
}): Promise<boolean> {
	const { scene, set, seed, offset, guide, help, checkpoint, work } = input;
	const wanted = input.wanted
		.map((want) => ({
			...want,
			first: want.stale ? 0 : want.row.stored,
			end: want.stale ? want.stale.length : want.count,
		}))
		.filter(({ first, end }) => end > first);
	if (wanted.reduce((sum, { first, end }) => sum + end - first, 0) < (help.fewest ?? WORTH_SHARING))
		return false;
	const plain = guide ? guide.plain() : null;
	if (guide && !plain) return false;
	type Part = {
		readonly index: number;
		readonly row: RayRow;
		readonly from: number;
		readonly to: number;
		readonly stale: readonly number[] | undefined;
	};
	const blocks: Part[][] = [];
	let rays = BLOCK_RAYS;
	for (const { index, row, stale, first, end } of wanted)
		for (let from = first; from < end; ) {
			if (rays >= BLOCK_RAYS) {
				blocks.push([]);
				rays = 0;
			}
			const to = Math.min(end, from + BLOCK_RAYS - rays);
			blocks.at(-1)!.push({ index, row, from, to, stale });
			rays += to - from;
			from = to;
		}
	const requestOf = (block: number): RowRequest => ({
		rows: blocks[block]!.map(({ index, row, from, to, stale }) => ({
			patch: set.patches[index]!,
			from,
			to,
			...(stale ? { places: stale.slice(from, to) } : {}),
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
			help.helpers().map((helper) => shared(helper, (k) => helper.exchange(requestOf(k)))),
		due: () => performance.now() - checked >= 2,
		async pause() {
			await checkpoint();
			checked = performance.now();
			return true;
		},
		finish: (k, block) => void (done[k] = block),
	});
	for (const { row, count, stale } of wanted) if (!stale) storage(row, count);
	for (const [k, block] of done.entries()) {
		let at = 0;
		const land = (row: RayRow, to: number, n: number) => {
			for (const [name, width] of COLUMNS)
				row[name].set(block[name].subarray(at * width, (at + n) * width) as never, to * width);
			// A ray there may have had such weights from an earlier cast.
			row.spectralChord.fill(0, to, to + n);
			at += n;
		};
		for (const { row, from, to, stale } of blocks[k]!)
			if (!stale) land(row, from, to - from);
			else for (let i = from; i < to; i++) land(row, stale[i]!, 1);
		for (const [name, n] of Object.entries(block.work) as [keyof CastWork, number][])
			work[name] = (work[name] ?? 0) + n;
		if (guide) for (const [i, name] of COUNTERS.entries()) guide.stats[name] += block.counted[i]!;
	}
	for (const { row, count, stale } of wanted)
		if (!stale) {
			row.stored = count;
			row.proposal = guide?.key ?? '';
		}
	return true;
}
