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
	type Entry = { readonly id: string; readonly kept: KeptSolve<Told> };
	let present: KeptSolve<Told> | null = null;
	/** The one that was left last comes first. */
	let left: readonly Entry[] = [];
	/** Pays for all of them together: what they share is held until the last of them goes. */
	let lease: CapacityLease | null = null;
	let serial = 0;
	const counts = { found: 0, evicted: 0 };
	/** What was counted since the present solve became that: every allocation of a solve is looked at. */
	let sized: { solves: readonly (DiffuseSolve | null)[]; each: readonly number[] }[] = [];

	/** What each of them holds besides the present solve. An older one answers for what it shares. */
	const sizes = (entries: readonly Entry[]): readonly number[] => {
		if (!entries.length) return [];
		const solves = [present?.solve ?? null, ...entries.map(({ kept }) => kept.solve)];
		const known = sized.find(
			(one) =>
				one.solves.length === solves.length && one.solves.every((own, i) => own === solves[i]),
		);
		if (known) return known.each;
		const each = unsharedSolveBytes(solves[0]!, solves.slice(1).toReversed() as DiffuseSolve[]);
		sized.push({ solves, each: each.toReversed() });
		return each.toReversed();
	};
	const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);

	/** Charge exactly what those that are left hold, each allocation once. */
	function account(): void {
		if (!capacity) return;
		const each = sizes(left);
		for (const [i, { id }] of left.entries()) capacity.resizeCache(id, { gpu: 0, cpu: each[i]! });
		if (left.length) lease?.commit({ gpu: 0, cpu: total(each) });
		else {
			lease?.release();
			lease = null;
		}
	}
	const forget = (entry: Entry) => {
		if (!left.includes(entry)) return;
		left = left.filter((other) => other !== entry);
		sized = [];
		capacity?.unregisterCache(entry.id);
		account();
	};
	const forgetAll = () => {
		for (const { id } of left) capacity?.unregisterCache(id);
		left = [];
		sized = [];
		account();
	};
	/** Keep one more, if there is room for what it adds. */
	function admit(kept: KeptSolve<Told>): void {
		const entry: Entry = { id: `${OWNER}:${++serial}`, kept };
		if (capacity) {
			/** What it adds to those that are left once `gone` are not: it pays for what they shared. */
			const adds = (gone: ReadonlySet<string>) => {
				const beside = left.filter(({ id }) => !gone.has(id));
				return { gpu: 0, cpu: total(sizes([...beside, entry])) - total(sizes(beside)) };
			};
			const room = capacity.reserve(OWNER, adds, 'reproducible-cache', kept.costMs);
			if (!room) {
				sized = [];
				return;
			}
			const more = room.bytes().cpu;
			if (lease) {
				room.release();
				lease.commit({ gpu: 0, cpu: lease.bytes().cpu + more });
			} else lease = room;
			capacity.registerCache({
				id: entry.id,
				owner: OWNER,
				bytes: { gpu: 0, cpu: 0 },
				recomputeCostMs: kept.costMs,
				yields: true,
				frees: (gone) => {
					const held = left.filter(({ id }) => !gone.has(id));
					return {
						gpu: 0,
						cpu: total(sizes(held)) - total(sizes(held.filter((other) => other !== entry))),
					};
				},
				evict: () => {
					counts.evicted++;
					forget(entry);
				},
			});
		}
		left = [...left, entry];
		account();
	}
	function settle(wanted: readonly KeptSolve<Told>[]): void {
		forgetAll();
		for (const kept of wanted) admit(kept);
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
			forgetAll();
			present = null;
		},
	};
}
