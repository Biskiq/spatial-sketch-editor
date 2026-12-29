/**
 * G4 · CP3C.2 the forward roots that lit an objective, counted from their own deposits.
 *
 * A technique launches one number of roots for a whole source; how many of them reached a region is
 * another number, and only the roots themselves tell it. Evidence only: nobody counts unless an
 * observer asked for the full tables.
 */
import type { PreparedOrderedBlock } from './measure-types';
import type { Ws6TerminalTargets } from './ws6-terminal-checks';

export class Ws6ScoredRoots {
	private readonly slotsByLeaf = new Map<string, number[]>();
	private readonly channelOf: number[] = [];
	private readonly bySource = new Map<
		string,
		{ readonly roots: Float64Array; readonly seen: Int32Array; counted: number; stamp: number }
	>();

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

	/** One block of `count` consecutive roots, also those that lit nothing. */
	add(sourceId: string, { leaves, count }: Pick<PreparedOrderedBlock, 'leaves' | 'count'>): void {
		let own = this.bySource.get(sourceId);
		if (!own) {
			const slots = this.channelOf.length;
			own = {
				roots: new Float64Array(slots),
				seen: new Int32Array(slots),
				counted: 0,
				stamp: 0,
			};
			this.bySource.set(sourceId, own);
		}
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
					own.roots[slot]! += 1;
				}
		}
		own.counted += count;
	}

	/** What was counted of a source is taken back: its roots are traced again elsewhere. */
	forget(sourceId: string): void {
		this.bySource.delete(sourceId);
	}

	/** Per objective slot; `null` unless every one of the source's `drawn` roots was counted. */
	read(sourceId: string, drawn: number): readonly number[] | null {
		const own = this.bySource.get(sourceId);
		return own && own.counted === drawn ? Array.from(own.roots) : null;
	}
}
