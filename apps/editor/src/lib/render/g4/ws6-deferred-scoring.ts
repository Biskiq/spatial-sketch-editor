/**
 * What is kept of the roots of a base until the goals are named that they have to be counted by.
 *
 * The goals come with the fine plan, and the base is traced before it. Each trace leaves words that say
 * which cells every root lit, and with which channels; counted later, they give what would have been
 * counted at once. Every root is there: one that lit nothing, one that lit more cells than a note names,
 * and one that the CPU traced. Words are charged while they are held and let go once they are counted.
 * A source whose words are not all there says so, and is then `unproven`: nobody guesses its counts.
 */
import {
	addScoredRootsSteps,
	noScoredRoots,
	scoredLightBytes,
	unnamedNotes,
	type ScoredOfLight,
	type ScoredRoots,
	type ScoredTable,
} from '../gpu-photons/scored-counts';
import { NOTE_LEAF_BITS } from '../gpu-photons/wgsl/scored-counts';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import type { PreparedOrderedBlock } from './measure-types';

export type DeferredLoss =
	| 'capacity'
	/** The trace left no words, or only counts by goals of its own. */
	| 'no-records'
	/** Roots that lit more cells than a note names, and that nobody traced again. */
	| 'unnamed-roots'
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

const rootsIn = (loose: Uint32Array): number => {
	let roots = 0;
	for (let at = 0; at < loose.length; at += 2 + loose[at + 1]!) roots++;
	return roots;
};

/** The roots of one block that the CPU traced, as a trace of the GPU would leave them. */
export function scoredOfBlock(
	replicate: number,
	{ leaves }: Pick<PreparedOrderedBlock, 'leaves'>,
	cellIds: readonly string[],
	cellOf: ReadonlyMap<string, number>,
): ScoredOfLight {
	const { names, place, sums, ends } = leaves;
	const dimension = place.length ? sums.length / place.length : 0;
	const words: number[] = [];
	let entry = 0;
	for (const end of ends) {
		const at = words.length;
		words.push(replicate, 0);
		for (; entry < end; entry++) {
			let mask = 0;
			for (let c = 0; c < 3; c++) if (sums[entry * dimension + c]) mask |= 1 << c;
			const cell = cellOf.get(names[place[entry]!]!);
			if (mask && cell !== undefined) words.push((cell | (mask << NOTE_LEAF_BITS)) >>> 0);
		}
		words[at + 1] = words.length - at - 2;
		// Nothing counts a root that lit nothing; that it was traced is in the ranges.
		if (words[at + 1] === 0) words.length = at;
	}
	return {
		key: null,
		lit: [],
		counts: new Uint32Array(),
		notes: new Uint32Array(),
		stride: 0,
		loose: Uint32Array.from(words),
		cellIds,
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
			if (own.stride !== 0 && (own.stride !== count || own.notes.length < 8 * replicates * count))
				return lose(into, 'range');
			let unnamed = 0;
			for (const _ of unnamedNotes(own.notes, own.stride, replicates)) unnamed++;
			if (unnamed > rootsIn(own.loose)) return lose(into, 'unnamed-roots');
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
