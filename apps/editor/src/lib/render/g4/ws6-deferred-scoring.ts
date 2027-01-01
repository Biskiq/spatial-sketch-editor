/**
 * What is kept of the roots of a base until the goals are named that they have to be counted by.
 *
 * The goals come with the fine plan, and the base is traced before it. Each trace leaves words that say
 * which cells every root lit, and with which channels; counted later, they give what would have been
 * counted at once. Every root is there: one that lit nothing, one that lit more cells than a note names,
 * and one that the CPU traced. Each record says which roots it holds, and is taken only when it has every
 * one of them once: numbers of records do not tell a lost root from a dark one. Words are charged while they are held and let go once they are counted.
 * A source whose words are not all there says so, and is then `unproven`: nobody guesses its counts.
 */
import {
	addScoredRootsSteps,
	noScoredRoots,
	scoredLightBytes,
	type ScoredOfLight,
	type ScoredRoots,
	type ScoredTable,
} from '../gpu-photons/scored-counts';
import { NOTE_MANY_LEAVES, NOTE_NO_LEAF } from '../gpu-photons/wgsl/resident-photons';
import { NOTE_LEAF_BITS, NOTE_LEAF_MASK } from '../gpu-photons/wgsl/scored-counts';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { PreparedOrderedBlock } from './measure-types';

export type DeferredLoss =
	| 'capacity'
	/** The trace left no words, or only counts by goals of its own. */
	| 'no-records'
	/** Roots that no note can name, and that nobody finished. */
	| 'unnamed-roots'
	/** Records that do not say whose they are, or that are of another source, replicate or range. */
	| 'identity'
	/** Roots without a record, with two, or with one that cannot be read. */
	| 'incomplete'
	/** Roots that do not go on from the last ones. */
	| 'range';

type Held = {
	readonly parts: ScoredOfLight[];
	/** Roots of each replicate so far. */
	readonly ends: number[];
	lease: CapacityLease | null;
	bytes: number;
	loss: DeferredLoss | null;
};

/** Eight words of a root: what it met, and the cells that it lit. */
const NOTE = 8;

/** The records of roots that a CPU finished, or null where they do not add up to whole ones. */
function looseRoots(own: ScoredOfLight, places: Uint32Array) {
	const { loose, cellIds } = own;
	const roots: { readonly replicate: number; readonly place: number }[] = [];
	for (let at = 0; at < loose.length; ) {
		const end = at + 2 + loose[at + 1]!;
		if (!(end <= loose.length) || roots.length >= places.length) return null;
		for (let k = at + 2; k < end; k++)
			if ((loose[k]! & NOTE_LEAF_MASK) >>> 0 >= cellIds.length) return null;
		roots.push({ replicate: loose[at]!, place: places[roots.length]! });
		at = end;
	}
	return roots.length === places.length ? roots : null;
}

/**
 * Whether a record has each root that it speaks for once, and no other. Without notes every root is in
 * `loose`, in order, also one that lit nothing. With notes every root that was asked for has written its
 * own, the others none, and `loose` has just those that their notes leave open.
 */
function coverageLoss(
	own: ScoredOfLight,
	of: NonNullable<ScoredOfLight['of']>,
	replicates: number,
): DeferredLoss | null {
	const { notes, stride, cellIds } = own;
	const { count, asked } = of;
	const finished = looseRoots(own, of.loose);
	if (!finished) return 'incomplete';
	if (stride === 0) {
		const all = of.replicates.length * count;
		const inOrder = finished.every(
			({ replicate, place }, i) =>
				replicate === of.replicates[Math.floor(i / count)] && place === i % count,
		);
		return notes!.length === 0 && !asked && finished.length === all && inOrder
			? null
			: 'incomplete';
	}
	if (of.replicates.length !== replicates) return 'incomplete';
	if (stride !== count || notes!.length !== NOTE * replicates * count) return 'incomplete';
	const slices = asked && asked.slice > 0 ? Math.ceil(count / asked.slice) : 0;
	if (!asked || slices === 0 || asked.roots.length !== replicates * slices) return 'incomplete';
	const open = new Set<number>();
	for (let r = 0; r < replicates; r++)
		for (let i = 0; i < count; i++) {
			const root = r * count + i;
			const at = NOTE * root;
			const lit = at + 4;
			const sent = asked.roots[r * slices + Math.floor(i / asked.slice)]!;
			// A note that was written names no cell by a word of its own, so it is never blank.
			const blank = !(notes![lit]! | notes![lit + 1]! | notes![lit + 2]! | notes![lit + 3]!);
			if (blank === i % asked.slice < sent) return 'incomplete';
			if (blank) continue;
			if (notes![lit] === NOTE_MANY_LEAVES || undecidedNote(notes!, at)) open.add(root);
			else
				for (let k = lit; k < lit + 4; k++)
					if (notes![k] !== NOTE_NO_LEAF && (notes![k]! & NOTE_LEAF_MASK) >= cellIds.length)
						return 'incomplete';
		}
	for (const { replicate, place } of finished)
		if (replicate >= replicates || place >= count || !open.delete(replicate * count + place))
			return 'incomplete';
	return open.size === 0 ? null : 'unnamed-roots';
}

/** As the kernel notes a root that it left to the CPU. */
const undecidedNote = (notes: Uint32Array, at: number): boolean =>
	notes[at] === 0xffffffff &&
	notes[at + 1] === 0xffffffff &&
	notes[at + 2] === 0 &&
	notes[at + 3] === 0xffffffff &&
	notes[at + 4] === NOTE_NO_LEAF;

/**
 * The roots of one block that the CPU traced, each with a record of its own, also those that lit nothing.
 * Nothing where the block does not hold the roots that it names, or lit a cell that is not among these.
 */
export function scoredOfBlock(
	replicate: number,
	block: Pick<
		PreparedOrderedBlock,
		'sourceId' | 'replicateId' | 'firstOrdinal' | 'count' | 'leaves'
	>,
	cellIds: readonly string[],
	cellOf: ReadonlyMap<string, number>,
	/** Width from the frozen layout, independent of the received values. */
	dimension: number,
): ScoredOfLight | undefined {
	const { sourceId, firstOrdinal, count } = block;
	const { names, place, sums, ends } = block.leaves;
	if (block.replicateId !== `r${replicate}` || ends.length !== count) return undefined;
	if ((ends[count - 1] ?? 0) !== place.length) return undefined;
	if (!Number.isSafeInteger(dimension) || dimension < 3 || sums.length !== place.length * dimension)
		return undefined;
	const words: number[] = [];
	let entry = 0;
	for (const end of ends) {
		if (end < entry) return undefined;
		const at = words.length;
		words.push(replicate, 0);
		for (; entry < end; entry++) {
			let mask = 0;
			for (let c = 0; c < 3; c++) if (sums[entry * dimension + c]) mask |= 1 << c;
			const cell = cellOf.get(names[place[entry]!]!);
			if (cell === undefined) return undefined;
			if (mask) words.push((cell | (mask << NOTE_LEAF_BITS)) >>> 0);
		}
		words[at + 1] = words.length - at - 2;
	}
	return {
		key: null,
		lit: [],
		counts: new Uint32Array(),
		notes: new Uint32Array(),
		stride: 0,
		loose: Uint32Array.from(words),
		cellIds,
		of: {
			sourceId,
			firstOrdinal,
			count,
			replicates: [replicate],
			loose: Uint32Array.from(ends, (_, i) => i),
			asked: null,
		},
	};
}

export function holdDeferredScoring(input: {
	readonly replicates: number;
	/** The one ledger, scoped by who opens this to the job that the base belongs to. */
	readonly capacity: Pick<OpticalCapacity, 'reserve'> | null;
}) {
	const { replicates, capacity } = input;
	const held = new Map<string, Held>();
	let released = false;

	const sourceOf = (sourceId: string): Held => {
		let own = held.get(sourceId);
		if (!own) {
			own = {
				parts: [],
				ends: new Array<number>(replicates).fill(0),
				lease: null,
				bytes: 0,
				loss: null,
			};
			held.set(sourceId, own);
		}
		return own;
	};
	const drop = (own: Held) => {
		own.parts.length = 0;
		own.lease?.release();
		own.lease = null;
		own.bytes = 0;
	};
	const lose = (own: Held, loss: DeferredLoss): false => {
		drop(own);
		own.loss = loss;
		return false;
	};
	const charge = (own: Held, bytes: number): boolean => {
		if (!capacity || bytes === own.bytes) return true;
		if (own.lease) return own.lease.resize({ gpu: 0, cpu: bytes });
		own.lease = capacity.reserve('g4-deferred-scoring', { gpu: 0, cpu: bytes }, 'job-scratch');
		return own.lease !== null;
	};

	return {
		/**
		 * Keeps what a trace of roots `firstOrdinal … firstOrdinal + count` left, of every replicate or of
		 * `only` one. False where the source can no longer be counted; the light itself is not touched.
		 */
		keep(
			sourceId: string,
			range: { readonly firstOrdinal: number; readonly count: number; readonly only?: number },
			own: ScoredOfLight | undefined,
		): boolean {
			// What ends late belongs to nobody any more.
			if (released) return false;
			const into = sourceOf(sourceId);
			if (into.loss) return false;
			const { firstOrdinal, count, only } = range;
			const whose = only === undefined ? [...into.ends.keys()] : [only];
			if (!(count > 0) || whose.some((r) => into.ends[r] !== firstOrdinal))
				return lose(into, 'range');
			if (!own?.notes || own.key !== null) return lose(into, 'no-records');
			const { of } = own;
			if (
				of?.sourceId !== sourceId ||
				of.firstOrdinal !== firstOrdinal ||
				of.count !== count ||
				of.replicates.length !== whose.length ||
				of.replicates.some((r, i) => r !== whose[i])
			)
				return lose(into, 'identity');
			const lacks = coverageLoss(own, of, replicates);
			if (lacks) return lose(into, lacks);
			const bytes = into.bytes + scoredLightBytes(own);
			if (!charge(into, bytes)) return lose(into, 'capacity');
			into.bytes = bytes;
			into.parts.push(own);
			for (const r of whose) into.ends[r] = firstOrdinal + count;
			return true;
		},
		/** The roots of a source are traced again elsewhere, from the first one on. */
		forget(sourceId: string): void {
			const own = held.get(sourceId);
			if (own) drop(own);
			held.delete(sourceId);
		},
		/** Whether the first `count` roots of every replicate of a source, and no others, can be counted. */
		countable: (sourceId: string, count: number): boolean => {
			const own = held.get(sourceId);
			return !released && !!own && !own.loss && own.ends.every((end) => end === count);
		},
		lossOf: (sourceId: string): DeferredLoss | null => held.get(sourceId)?.loss ?? null,
		bytes: (): number => [...held.values()].reduce((sum, { bytes }) => sum + bytes, 0),
		/**
		 * Counts the first `count` roots of each replicate by the goals of `table`, and lets their words go.
		 * Null where they are not all there: the source is then unproven. What the counts and their scratch
		 * hold (`scoredRootsBytes`) is charged by whoever asks.
		 */
		*countSteps(
			sourceId: string,
			table: ScoredTable,
			count: number,
		): Generator<void, ScoredRoots | null, void> {
			if (!this.countable(sourceId, count)) return null;
			const own = held.get(sourceId)!;
			const into = noScoredRoots(table, replicates);
			for (const part of [...own.parts]) {
				if (!(yield* addScoredRootsSteps(into, part, table, replicates))) return null;
				// Let go, or traced again, between two steps.
				if (released || held.get(sourceId) !== own) return null;
			}
			this.forget(sourceId);
			return into;
		},
		/** Lets everything go; nothing is kept after it. */
		release(): void {
			released = true;
			for (const own of held.values()) drop(own);
			held.clear();
		},
	};
}
