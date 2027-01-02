/**
 * G4 · CP3C.2 the forward roots that lit an objective, counted from their own deposits.
 *
 * A technique launches one number of roots for a whole source; how many of them reached a region is
 * another number, and only the roots themselves tell it. Replicates are counted apart, since the
 * roots of one say nothing of another. A continuation counts here what the CPU traces, and by it says
 * which goals are unproven; `gpu-photons/scored-counts.ts` counts what the GPU traces.
 */
import type { PreparedOrderedBlock } from './measure-types';
import type { Ws6TerminalTargets } from './ws6-terminal-checks';

type Counted = {
	/** Per replicate and slot. */
	readonly roots: Map<number, Float64Array>;
	/** Roots looked at, per replicate. */
	readonly counted: Map<number, number>;
	readonly seen: Int32Array;
	stamp: number;
};

export class Ws6ScoredRoots {
	private readonly slotsByLeaf = new Map<string, number[]>();
	private readonly channelOf: number[] = [];
	private readonly bySource = new Map<string, Counted>();

	constructor(targets: Ws6TerminalTargets, leafIds: readonly string[]) {
		for (const { kind, leaves, channel } of targets.objectives) {
			const own = kind === 'peak' ? leaves.map((leaf) => [leaf]) : [leaves];
			for (const members of own) {
				const slot = this.channelOf.push(channel) - 1;
				for (const leaf of members) {
					const slots = this.slotsByLeaf.get(leafIds[leaf]!);
					if (slots) slots.push(slot);
					else this.slotsByLeaf.set(leafIds[leaf]!, [slot]);
				}
			}
		}
	}

	/** Host bytes of the counts of one source. */
	bytesOfSource(replicates: number): number {
		return this.channelOf.length * (8 * replicates + 4);
	}

	/** One block of `count` consecutive roots of one replicate, also those that lit nothing. */
	add(
		sourceId: string,
		replicate: number,
		{ leaves, count }: Pick<PreparedOrderedBlock, 'leaves' | 'count'>,
	): void {
		const slots = this.channelOf.length;
		let own = this.bySource.get(sourceId);
		if (!own) {
			own = { roots: new Map(), counted: new Map(), seen: new Int32Array(slots), stamp: 0 };
			this.bySource.set(sourceId, own);
		}
		let roots = own.roots.get(replicate);
		if (!roots) own.roots.set(replicate, (roots = new Float64Array(slots)));
		const { names, place, sums, ends } = leaves;
		const dimension = place.length ? sums.length / place.length : 0;
		let entry = 0;
		for (const end of ends) {
			own.stamp += 1;
			for (; entry < end; entry++)
				for (const slot of this.slotsByLeaf.get(names[place[entry]!]!) ?? []) {
					if (own.seen[slot] === own.stamp) continue;
					if (!sums[entry * dimension + this.channelOf[slot]!]) continue;
					own.seen[slot] = own.stamp;
					roots[slot]! += 1;
				}
		}
		own.counted.set(replicate, (own.counted.get(replicate) ?? 0) + count);
	}

	/** What was counted of a source is taken back: its roots are traced again elsewhere. */
	forget(sourceId: string): void {
		this.bySource.delete(sourceId);
	}

	/**
	 * Per objective slot, one count per replicate; `null` unless every root that each replicate drew
	 * was counted, and no other.
	 */
	read(
		sourceId: string,
		drawnPerReplicate: readonly number[],
	): readonly (readonly number[])[] | null {
		const own = this.bySource.get(sourceId);
		if (
			!own ||
			drawnPerReplicate.some((drawn, r) => (own.counted.get(r) ?? 0) !== drawn) ||
			[...own.counted.keys()].some((r) => !(r in drawnPerReplicate))
		)
			return null;
		return this.channelOf.map((_, slot) =>
			drawnPerReplicate.map((_, r) => own.roots.get(r)?.[slot] ?? 0),
		);
	}
}
