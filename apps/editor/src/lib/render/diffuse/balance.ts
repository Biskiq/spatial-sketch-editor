/**
 * Symmetric scaling of the paired exchange areas `M` to the budgets `a`: positive `s` with
 * `s_i Σ_j M_ij s_j = a_i`, which says that every patch gives away just what it saw.
 *
 * A row without budget gives nothing, whatever others saw of it, so its scale is zero and it asks
 * nothing of the rest. What is left falls apart into components that do not touch, and each is swept
 * until it settles. One that never does is named by evidence, not by how long it took: any set `S` of
 * rows with neighbours `N(S)` needs `a(S) ≤ a(N(S))`, and a set that breaks it proves that no
 * exchange on these links meets the budgets.
 */
import type { Pacer } from './pacer';

export const BALANCE_SWEEPS = 500;
export const BALANCE_TOLERANCE = 1e-12;

export type BalanceOutcome =
	/** Swept to the tolerance. Its exchange is positive on every link and meets every budget. */
	| 'settled'
	/** No evidence against it, but the sweeps ran out. */
	| 'slow'
	/** The budgets are met only where some links carry nothing, which scaling nears but never reaches. */
	| 'boundary'
	/** A set of rows saw more than all that they are linked to. */
	| 'infeasible'
	/** A scale left the range of 64-bit numbers. */
	| 'failed';

export type BalanceComponent = {
	readonly outcome: BalanceOutcome;
	readonly rows: number;
	readonly entries: number;
	readonly sweeps: number;
	/** Largest change of a scale in the last sweep, as a share of it. */
	readonly deviation: number;
	/** Rows of the set that proves it, and by how much area it saw more than its neighbours. */
	readonly witness: { readonly rows: number; readonly excess: number } | null;
	/** Area that its rows saw and do not give away once scaled and guarded, set by the operator. */
	missing: number;
};

export type BalanceReport = {
	/** Rows that saw nothing though others saw them. Their links carry nothing. */
	readonly closed: number;
	readonly components: BalanceComponent[];
	/** Component of each row, or -1 where the row has no part in the scaling. */
	readonly member: Int32Array;
};

export type BalanceInput = {
	readonly n: number;
	readonly rowPtr: Int32Array;
	readonly col: Int32Array;
	readonly mean: Float64Array;
	readonly available: Float64Array;
};

export type Balance = {
	readonly scale: Float64Array;
	readonly sweeps: number;
	readonly report: BalanceReport;
};

/** Rows that still exchange, grouped by what they can reach. Groups and rows ascend. */
export function balanceComponents({ n, rowPtr, col, mean, available }: BalanceInput) {
	const member = new Int32Array(n).fill(-1);
	const groups: number[][] = [];
	let closed = 0;
	for (let s = 0; s < n; s++) {
		if (!(available[s]! > 0)) {
			for (let e = rowPtr[s]!; e < rowPtr[s + 1]!; e++)
				if (mean[e]! > 0) {
					closed++;
					break;
				}
			continue;
		}
		if (member[s]! >= 0) continue;
		const group = [s];
		member[s] = groups.length;
		for (let at = 0; at < group.length; at++) {
			const i = group[at]!;
			for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) {
				const j = col[e]!;
				if (!(mean[e]! > 0) || !(available[j]! > 0) || member[j]! >= 0) continue;
				member[j] = groups.length;
				group.push(j);
			}
		}
		groups.push(group.sort((a, b) => a - b));
	}
	return { member, groups, closed };
}

/**
 * Looks for a set of rows that saw more than its neighbours. Scaling drives the scales of such a set
 * up without end, so the sets tried are those of the largest scales. The test itself does not depend
 * on how a set was found.
 */
export function overdrawn(
	{ rowPtr, col, mean, available }: BalanceInput,
	group: readonly number[],
	scale: Float64Array,
): { readonly rows: number; readonly excess: number; readonly tight: boolean } | null {
	const order = [...group].sort((a, b) => scale[b]! - scale[a]! || a - b);
	const inside = new Set<number>();
	const near = new Set<number>();
	let total = 0;
	for (const i of group) total += available[i]!;
	// Rounding of the budgets and of both sums, each of at most as many terms as there are rows.
	const slack = 4 * (group.length + 8) * 2 ** -53 * total;
	let own = 0;
	let theirs = 0;
	let best = { rows: 0, excess: -Infinity };
	for (const i of order) {
		inside.add(i);
		own += available[i]!;
		for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) {
			const j = col[e]!;
			if (!(mean[e]! > 0) || !(available[j]! > 0) || near.has(j)) continue;
			near.add(j);
			theirs += available[j]!;
		}
		if (own - theirs > best.excess) best = { rows: inside.size, excess: own - theirs };
	}
	if (best.excess > slack) return { ...best, tight: false };
	if (best.excess < -slack) return null;
	// Such a set takes all that its neighbours have, so their links to other rows carry nothing.
	const set = new Set<number>();
	const around = new Set<number>();
	own = theirs = 0;
	for (const i of order) {
		set.add(i);
		own += available[i]!;
		for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) {
			const j = col[e]!;
			if (!(mean[e]! > 0) || !(available[j]! > 0) || around.has(j)) continue;
			around.add(j);
			theirs += available[j]!;
		}
		if (Math.abs(own - theirs) > slack) continue;
		for (const j of around)
			for (let e = rowPtr[j]!; e < rowPtr[j + 1]!; e++)
				if (mean[e]! > 0 && available[col[e]!]! > 0 && !set.has(col[e]!))
					return { rows: set.size, excess: own - theirs, tight: true };
	}
	return null;
}

/** The two sides of a component whose links all run between them, or null. */
function sides({ rowPtr, col, mean, available }: BalanceInput, group: readonly number[]) {
	const side = new Map<number, boolean>([[group[0]!, true]]);
	const queue = [group[0]!];
	for (let at = 0; at < queue.length; at++) {
		const i = queue[at]!;
		for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) {
			const j = col[e]!;
			if (!(mean[e]! > 0) || !(available[j]! > 0)) continue;
			const known = side.get(j);
			if (known === side.get(i)) return null;
			if (known !== undefined) continue;
			side.set(j, !side.get(i));
			queue.push(j);
		}
	}
	return side;
}

/** Scales are brought back once one passes this. A power of two leaves every product as it was. */
const FAR = 2 ** 400;

function recentre(side: ReadonlyMap<number, boolean>, scale: Float64Array): void {
	let most = 0;
	let least = Infinity;
	for (const [i, up] of side)
		if (up) most = Math.max(most, scale[i]!);
		else least = Math.min(least, scale[i]!);
	if (!(most > FAR || least < 1 / FAR || most < 1 / FAR || least > FAR)) return;
	const by = 2 ** Math.round((Math.log2(least) - Math.log2(most)) / 2);
	if (!(by > 0 && Number.isFinite(by))) return;
	for (const [i, up] of side) scale[i]! *= up ? by : 1 / by;
}

/** Scales every component on its own, in the order of rows that a sweep over all of them has. */
export function* balanceSteps(input: BalanceInput, pacer: Pacer): Generator<void, Balance, void> {
	const { n, rowPtr, col, mean, available } = input;
	const scale = new Float64Array(n).fill(1);
	const visit = (i: number): number => {
		const end = rowPtr[i + 1]!;
		let sum = 0;
		for (let e = rowPtr[i]!; e < end; e++) sum += mean[e]! * scale[col[e]!]!;
		if (!(sum > 0)) return 0;
		const factor = available[i]! > 0 ? Math.sqrt(available[i]! / (scale[i]! * sum)) : 0;
		scale[i]! *= factor;
		return available[i]! > 0 ? Math.abs(factor - 1) : 0;
	};
	// The first sweep takes every row in turn: a row without budget counts until its turn has come.
	const first = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		first[i] = visit(i);
		if (pacer.did((rowPtr[i + 1]! - rowPtr[i]!) >> 2)) yield;
	}
	const { member, groups, closed } = balanceComponents(input);
	const components: BalanceComponent[] = [];
	let most = groups.length ? 1 : 0;
	for (const group of groups) {
		let entries = 0;
		let deviation = 0;
		for (const i of group) {
			deviation = Math.max(deviation, first[i]!);
			for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++)
				if (mean[e]! > 0 && available[col[e]!]! > 0) entries++;
		}
		const about = { rows: group.length, entries };
		if (!entries) {
			// It saw only rows that saw nothing: there is no link left to give anything over.
			const witness = { rows: 1, excess: available[group[0]!]! };
			components.push({
				...about,
				outcome: 'infeasible',
				sweeps: 1,
				deviation,
				witness,
				missing: 0,
			});
			continue;
		}
		let sweeps = 1;
		let side: ReadonlyMap<number, boolean> | null | undefined;
		// The first sweep may have counted rows that have no part any more: it settles nothing.
		deviation = Infinity;
		let sound = true;
		while (sound && deviation >= BALANCE_TOLERANCE && sweeps < BALANCE_SWEEPS) {
			deviation = 0;
			for (const i of group) {
				const moved = visit(i);
				if (!Number.isFinite(moved) || !(scale[i]! > 0) || scale[i] === Infinity) sound = false;
				deviation = Math.max(deviation, moved);
				if (pacer.did((rowPtr[i + 1]! - rowPtr[i]!) >> 2)) yield;
			}
			sweeps++;
			if (sound && sweeps % 32 === 0) {
				if (side === undefined) side = sides(input, group);
				if (side) recentre(side, scale);
			}
		}
		most = Math.max(most, sweeps);
		const settled = sound && deviation < BALANCE_TOLERANCE;
		const found = settled ? null : overdrawn(input, group, scale);
		if (!settled) yield;
		const witness = found && { rows: found.rows, excess: found.excess };
		const outcome: BalanceOutcome = settled
			? 'settled'
			: found && !found.tight
				? 'infeasible'
				: !sound
					? 'failed'
					: found
						? 'boundary'
						: 'slow';
		components.push({ ...about, outcome, sweeps, deviation, witness, missing: 0 });
	}
	return { scale, sweeps: most, report: { closed, components, member } };
}
