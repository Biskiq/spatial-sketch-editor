/**
 * G4 CP2 · ordinary light that was solved before an edit, kept for the World that comes back.
 *
 * An undo makes a World that was solved already. Its solve is found by the content that it was made
 * for and taken up as it stands, under the new epoch. A solve is never written to after it was
 * published, so one that is kept shares what the present one still uses. Forgetting it costs time only.
 */
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { unsharedSolveBytes, type DiffuseSolve } from './engine';

export type KeptSolve<Told> = {
	/** Everything that the light depends on. */
	readonly key: string;
	readonly solve: DiffuseSolve;
	/** What was said of it when it was published. */
	readonly told: Told;
	readonly costMs: number;
};

/** Solves besides the present one: an undo and a redo each find theirs. */
const SOLVES = 2;
const OWNER = 'd1-kept-solve';

export function createKeptSolves<Told>(capacity?: OpticalCapacity) {
	type Entry = {
		readonly id: string;
		readonly kept: KeptSolve<Told>;
		readonly lease: CapacityLease | null;
	};
	let present: KeptSolve<Told> | null = null;
	/** The one that was left last comes first. */
	let left: readonly Entry[] = [];
	let serial = 0;
	const counts = { found: 0, evicted: 0 };

	const forget = (entry: Entry) => {
		if (!left.includes(entry)) return;
		left = left.filter((other) => other !== entry);
		capacity?.unregisterCache(entry.id);
		entry.lease?.release();
	};
	/** Charge what each holds that neither the present solve nor a newer one does. */
	function settle(wanted: readonly KeptSolve<Told>[]): void {
		for (const entry of left) forget(entry);
		const sizes = unsharedSolveBytes(
			present?.solve ?? null,
			wanted.map(({ solve }) => solve),
		);
		for (const [i, kept] of wanted.entries()) {
			const bytes = { gpu: 0, cpu: sizes[i]! };
			const lease = capacity?.reserve(OWNER, bytes, 'reproducible-cache', kept.costMs) ?? null;
			if (capacity && !lease) continue;
			const entry: Entry = { id: `${OWNER}:${++serial}`, kept, lease };
			left = [...left, entry];
			capacity?.registerCache({
				id: entry.id,
				owner: OWNER,
				bytes,
				recomputeCostMs: kept.costMs,
				yields: true,
				evict: () => {
					counts.evicted++;
					forget(entry);
				},
			});
		}
	}
	const others = (key: string) => left.map(({ kept }) => kept).filter((kept) => kept.key !== key);

	return {
		/** This solve is the present one; the one before it is kept if its World was another. */
		published(kept: KeptSolve<Told>): void {
			const before = present;
			present = kept;
			if (before && before.key !== kept.key)
				settle(
					[before, ...others(before.key).filter(({ key }) => key !== kept.key)].slice(0, SOLVES),
				);
			else if (left.length) settle(others(kept.key));
		},
		/** The solve of this World, which is the present one from now on. */
		take(key: string): KeptSolve<Told> | null {
			if (present?.key === key) {
				counts.found++;
				return present;
			}
			const found = left.find(({ kept }) => kept.key === key)?.kept;
			if (!found) return null;
			counts.found++;
			const before = present;
			present = found;
			settle([...(before ? [before] : []), ...others(key)].slice(0, SOLVES));
			return found;
		},
		stats: () => ({ kept: left.length, ...counts }),
		release(): void {
			for (const entry of left) forget(entry);
			present = null;
		},
	};
}
