/**
 * How many forward roots of each replicate lit each goal. A source launches one number of roots; how
 * many of them reached a region is another, and only the roots themselves tell it.
 *
 * The photon kernel counts the roots that it traces while the goals are known. Roots traced before
 * that (the first look), and roots that a repair kept, are counted here from what is noted of them.
 * A noted root that lit more cells than a note names is left out of the notes' count. The kernel
 * counts it where it knows the goals, and elsewhere the CPU traces it again and hands it on as `loose`.
 *
 * Dense numbers of goals and cells are those of one trace only. Everything that leaves it names the
 * goal (its objective, and the cell of a peak) or the cell, so that counts can be asked for by
 * region, and nothing holds every source against every cell of the World.
 */
import { digest128Steps } from '../g4/measure-stage';
import { drainSteps } from '../optics/cooperative';
import type { LightSlot } from './resident-light';
import { NOTE_MANY_LEAVES, NOTE_NO_LEAF } from './wgsl/resident-photons';
import { NOTE_LEAF_BITS, NOTE_LEAF_MASK } from './wgsl/scored-counts';

/** Goals, or roots, between two pauses. */
const STEP = 4096;

/** Goals by cell and channel: `list[offsets[3 * cell + channel] … offsets[… + 1]]`, rising. */
export type ScoredTable = {
	readonly goals: number;
	/** The stable name of each goal, and of each cell that the numbers of this table count. */
	readonly names: readonly string[];
	readonly cellIds: readonly string[];
	readonly offsets: Uint32Array;
	readonly list: Uint32Array;
	/** Names the goals and their cells, for whoever keeps counts and asks whether they are of these. */
	readonly key: string;
};

/** The goals of the slots that belong to an objective, numbered in their order, as `names` names them. */
export function* scoredTableSteps(
	slots: readonly LightSlot[],
	cellIds: readonly string[],
	names: readonly string[],
): Generator<void, ScoredTable, void> {
	const own: LightSlot[] = [];
	for (let i = 0; i < slots.length; i++) {
		if (slots[i]!.objective !== undefined) own.push(slots[i]!);
		if (i % STEP === STEP - 1) yield;
	}
	if (own.length !== names.length) throw new Error('scored-goals-unnamed');
	const offsets = new Uint32Array(3 * cellIds.length + 1);
	yield;
	let since = 0;
	/** Goals have one cell, or thousands. */
	const due = (cells: number) => (since += 1 + cells) >= STEP && ((since = 0), true);
	for (const { cells, channel } of own) {
		for (let i = 0; i < cells.length; i++) offsets[3 * cells[i]! + channel + 1]! += 1;
		if (due(cells.length)) yield;
	}
	for (let i = 1; i < offsets.length; i++) offsets[i]! += offsets[i - 1]!;
	const list = new Uint32Array(offsets[offsets.length - 1]!);
	const filled = offsets.slice();
	let hash = 0x811c9dc5;
	const mix = (value: number) => (hash = Math.imul(hash ^ value, 0x01000193) >>> 0);
	for (const [goal, { cells, channel }] of own.entries()) {
		if (due(cells.length)) yield;
		mix(channel);
		mix(cells.length);
		for (let i = 0; i < cells.length; i++) {
			list[filled[3 * cells[i]! + channel]!++] = goal;
			mix(cells[i]!);
		}
	}
	yield;
	const named = `${names.join('\n')}\n\n${cellIds.join('\n')}`;
	const key = `${yield* digest128Steps(named)}:${hash}`;
	return { goals: own.length, names, cellIds, offsets, list, key };
}

/** The same at once. */
export const scoredTable = (...given: Parameters<typeof scoredTableSteps>): ScoredTable =>
	drainSteps(scoredTableSteps(...given));

/**
 * Which roots a trace speaks for, root by root. Counts of records do not tell a root that is missing
 * from one that lit nothing, so every root is here by its place: among the notes, or in `loose`.
 */
export type TracedRoots = {
	readonly sourceId: string;
	/** Of each of `replicates`, the roots `firstOrdinal … firstOrdinal + count`. */
	readonly firstOrdinal: number;
	readonly count: number;
	readonly replicates: readonly number[];
	/**
	 * The place of each root of `loose` among those of its replicate: that of its note, or, where there
	 * are no notes, its ordinal after the first.
	 */
	readonly loose: Uint32Array;
	/**
	 * How many roots of each slice were sent to the kernel, slice after slice in each replicate. They
	 * have the first notes of the slice. The others can meet nothing, and their notes stay blank.
	 */
	readonly asked: { readonly slice: number; readonly roots: Uint32Array } | null;
};

/** What one trace of a source left to count its roots by. */
export type ScoredOfLight = {
	/** Of the goals that the kernel counted by; `null` where it knew none. */
	readonly key: string | null;
	/** The goals that the kernel saw lit, in the order of their numbers, and `[at][replicate]` roots of each. */
	readonly lit: readonly string[];
	readonly counts: Uint32Array;
	/** Root notes, `stride` to a replicate, where not every root was counted by the kernel. */
	readonly notes: Uint32Array | null;
	readonly stride: number;
	/** Roots that the CPU finished, one after another: `[replicate, cells, (cell | channels)…]`. */
	readonly loose: Uint32Array;
	/** The cells that `notes` and `loose` number. */
	readonly cellIds: readonly string[];
	/** Whose records these are. Without it they can be counted at once, and not kept for later. */
	readonly of?: TracedRoots;
};

/** The lit goals of the dense counts that a kernel wrote, `[replicate * goals + goal]`. */
export function litCounts(
	table: ScoredTable,
	dense: Uint32Array,
	replicates: number,
): { readonly lit: readonly string[]; readonly counts: Uint32Array } {
	const lit: number[] = [];
	for (let goal = 0; goal < table.goals; goal++)
		for (let r = 0; r < replicates; r++)
			if (dense[r * table.goals + goal]) {
				lit.push(goal);
				break;
			}
	const counts = new Uint32Array(lit.length * replicates);
	for (const [at, goal] of lit.entries())
		for (let r = 0; r < replicates; r++)
			counts[at * replicates + r] = dense[r * table.goals + goal]!;
	return { lit: lit.map((goal) => table.names[goal]!), counts };
}

/** Host bytes of a table: its numbers, and a word for each name, whose text others hold too. */
export const scoredTableBytes = ({ offsets, list, names }: ScoredTable): number =>
	offsets.byteLength + list.byteLength + 8 * names.length;

/** Host bytes of what `noScoredRoots` makes for one source, and what `addScoredRoots` needs beside it. */
export const scoredRootsBytes = ({ goals }: ScoredTable, replicates: number) => ({
	counts: 4 * goals * replicates,
	scratch: 4 * goals * (replicates + 1),
});

/** Host bytes of what one trace says of its roots. */
export const scoredLightBytes = ({ lit, counts, notes, loose, of }: ScoredOfLight): number =>
	counts.byteLength +
	8 * lit.length +
	(notes?.byteLength ?? 0) +
	loose.byteLength +
	(of ? of.loose.byteLength + (of.asked?.roots.byteLength ?? 0) : 0);

/**
 * Roots of one source that lit each goal of a table in each replicate, `[goal * replicates + replicate]`.
 * Numbers in one piece: a World has hundreds of thousands of goals, and an object for each of them and
 * each source is a sixth of a gigabyte of the heap that all threads of a page share.
 */
export type ScoredRoots = Uint32Array;

export const noScoredRoots = (table: ScoredTable, replicates: number): ScoredRoots =>
	new Uint32Array(table.goals * replicates);

/** Adds what one trace counted; false where it cannot say what these goals were lit by. */
export const addScoredRoots = (...given: Parameters<typeof addScoredRootsSteps>): boolean =>
	drainSteps(addScoredRootsSteps(...given));

/** The same in small steps. Counts are whole only once it has ended. */
export function* addScoredRootsSteps(
	into: ScoredRoots,
	own: ScoredOfLight,
	table: ScoredTable,
	replicates: number,
): Generator<void, boolean, void> {
	if (own.key !== null && own.key !== table.key) return false;
	if (own.key === null && !own.notes) return false;
	// The same key names the same goals in the same order.
	let goal = 0;
	for (const [at, name] of own.lit.entries()) {
		if (at % STEP === 0) yield;
		while (goal < table.goals && table.names[goal] !== name) goal++;
		if (goal === table.goals) return false;
		for (let r = 0; r < replicates; r++)
			into[goal * replicates + r]! += own.counts[at * replicates + r]!;
	}
	if (!own.notes && !own.loose.length) return true;
	// Notes number the cells of their trace; the table may number them otherwise.
	const cellAt =
		own.cellIds === table.cellIds
			? null
			: new Map(table.cellIds.map((id, cell) => [id, cell] as const));
	const cellOf = (cell: number): number | undefined =>
		cellAt ? cellAt.get(own.cellIds[cell]!) : cell;
	const dense = new Uint32Array(replicates * table.goals);
	const tally = new ScoredTally(table, dense, cellOf);
	if (own.notes)
		for (let r = 0; r < replicates; r++) {
			yield;
			tally.notes(r, own.notes, r * own.stride, own.stride);
		}
	for (let at = 0; at < own.loose.length; ) {
		const replicate = own.loose[at++]!;
		const end = own.loose[at++]! + at;
		tally.root();
		for (; at < end; at++) {
			const word = own.loose[at]!;
			tally.lit(replicate, word & NOTE_LEAF_MASK, word >>> NOTE_LEAF_BITS);
		}
	}
	for (let r = 0; r < replicates; r++) {
		yield;
		for (let own = 0; own < table.goals; own++)
			into[own * replicates + r]! += dense[r * table.goals + own]!;
	}
	return true;
}

/** Noted roots that lit more cells than a note names: `at` is the place among those of its replicate. */
export function* unnamedNotes(
	notes: Uint32Array,
	stride: number,
	replicates: number,
): Generator<{ readonly replicate: number; readonly at: number }, void> {
	for (let replicate = 0; replicate < replicates; replicate++)
		for (let at = 0; at < stride; at++)
			if (notes[8 * (replicate * stride + at) + 4] === NOTE_MANY_LEAVES) yield { replicate, at };
}

/** Counts roots one at a time into `counts[replicate * goals + goal]`. */
export class ScoredTally {
	private readonly seen: Int32Array;
	private stamp = 0;

	constructor(
		private readonly table: ScoredTable,
		readonly counts: Uint32Array,
		/** Where the table has a cell that a root names; its own number, unless said otherwise. */
		private readonly cellOf: (cell: number) => number | undefined = (cell) => cell,
	) {
		this.seen = new Int32Array(table.goals);
	}

	/** Begins the next root. */
	root(): void {
		this.stamp += 1;
	}

	/** A cell that the current root lit, with the channels that it brought as bits. */
	lit(replicate: number, cell: number, mask: number): void {
		const { offsets, list, goals } = this.table;
		const leaf = this.cellOf(cell);
		if (leaf === undefined || 3 * leaf + 3 >= offsets.length) return;
		for (let channel = 0; channel < 3; channel++) {
			if (!((mask >> channel) & 1)) continue;
			const end = offsets[3 * leaf + channel + 1]!;
			for (let e = offsets[3 * leaf + channel]!; e < end; e++) {
				const goal = list[e]!;
				if (this.seen[goal] === this.stamp) continue;
				this.seen[goal] = this.stamp;
				this.counts[replicate * goals + goal]! += 1;
			}
		}
	}

	/** The lit words of noted roots of one replicate. */
	notes(replicate: number, words: Uint32Array, first: number, roots: number): void {
		for (let root = first; root < first + roots; root++) {
			const at = 8 * root + 4;
			// The kernel counts a root that lit more cells than its note names.
			if (words[at] === NOTE_MANY_LEAVES) continue;
			this.root();
			// An unwritten note, and a cell that no root named, bring nothing.
			for (let k = 0; k < 4; k++) {
				const word = words[at + k]!;
				const mask = word >>> NOTE_LEAF_BITS;
				if (word !== NOTE_NO_LEAF && mask) this.lit(replicate, word & NOTE_LEAF_MASK, mask);
			}
		}
	}
}
