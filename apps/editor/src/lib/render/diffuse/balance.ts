/**
 * Symmetric scaling of the paired exchange areas `M` to the budgets `a`: positive `s` with
 * `s_i Σ_j M_ij s_j = a_i`, which says that every patch gives away just what it saw.
 *
 * A row without budget gives nothing, whatever others saw of it, so its scale is zero and it asks
 * nothing of the rest. What is left falls apart into components that do not touch, and each is swept
 * until it settles. One that never does is named by evidence, not by how long it took: any set `S` of
 * rows with neighbours `N(S)` needs `a(S) ≤ a(N(S))`, and a set that breaks it proves that no
 * exchange on these links meets the budgets.
 *
 * The exchange `s_i M_ij s_j` never passes the budgets, but where they cannot be met the scales
 * themselves run off to zero and to infinity. So a scale is a number and a power of two beside it,
 * which no part can outgrow. Powers of two are exact: a part whose scales stay near one is swept
 * bit for bit as if they were plain numbers.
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
	/**
	 * The sweeps met something that is no number, so they say nothing of the budgets, whatever
	 * `witness` holds. Its scales are no numbers either, so that no solve takes the exchange up.
	 */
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
	/** Scales to go on from, and how many sweeps those are worth; all ones and `BALANCE_SWEEPS`. */
	readonly start?: { readonly scale: Float64Array; readonly sweeps: number };
};

export type Balance = {
	/** The scale of row `i` is `scale[i] * 2 ** power[i]`. */
	readonly scale: Float64Array;
	readonly power: Int32Array;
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
	{ scale, power }: Pick<Balance, 'scale' | 'power'>,
): { readonly rows: number; readonly excess: number; readonly tight: boolean } | null {
	const size = new Map(
		group.map((i) => {
			const { value, exponent } = split(scale[i]!);
			return [i, { value, exponent: exponent + power[i]! }] as const;
		}),
	);
	const order = [...group].sort((a, b) => {
		const [x, y] = [size.get(a)!, size.get(b)!];
		return y.exponent - x.exponent || y.value - x.value || a - b;
	});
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

/** Sums under this may have lost what they were added up from. */
const TINY = 2 ** -700;

/** A plain number holds a scale up to this power of two either way, and leaves room for its products. */
const FAR = 200;

const BITS = new Float64Array(1);
const WORDS = new Uint32Array(BITS.buffer);
/** The word that holds the exponent, whichever way this machine writes numbers. */
const HIGH = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1 ? 1 : 0;

/** `v = value * 2 ** exponent` with a value in [1, 2), exactly. Zero has the least exponent of all. */
function split(v: number): { value: number; exponent: number } {
	if (!(v > 0) || v === Infinity) return { value: v, exponent: v === 0 ? -(2 ** 30) : 0 };
	const less = v < 2 ** -1022;
	BITS[0] = less ? v * 2 ** 64 : v;
	const exponent = ((WORDS[HIGH]! >>> 20) & 0x7ff) - 1023;
	WORDS[HIGH] = (WORDS[HIGH]! & 0x800fffff) | (1023 << 20);
	return { value: BITS[0]!, exponent: exponent - (less ? 64 : 0) };
}

/** `v * 2 ** power`, also where that power alone is no number. */
function lift(v: number, power: number): number {
	let [out, left] = [v, power];
	for (; left > 1000 && out !== Infinity; left -= 1000) out *= 2 ** 1000;
	for (; left < -1000 && out !== 0; left += 1000) out *= 2 ** -1000;
	return out * 2 ** Math.max(-1000, Math.min(1000, left));
}

/** What one link gives over once both its rows are scaled. */
export function exchanged(
	{ scale, power }: Pick<Balance, 'scale' | 'power'>,
	mean: number,
	i: number,
	j: number,
) {
	const by = power[i]! + power[j]!;
	if (power[i] === 0 && power[j] === 0) return mean * scale[i]! * scale[j]!;
	return lift(mean * scale[i]! * scale[j]!, by);
}

/** Scales every component on its own, in the order of rows that a sweep over all of them has. */
export function* balanceSteps(input: BalanceInput, pacer: Pacer): Generator<void, Balance, void> {
	const { n, rowPtr, col, mean, available, start } = input;
	const most = start?.sweeps ?? BALANCE_SWEEPS;
	const scale = start ? start.scale.slice() : new Float64Array(n).fill(1);
	const power = new Int32Array(n);
	const set = (i: number, value: number, exponent: number) => {
		scale[i] = value;
		power[i] = exponent;
	};
	/** The same as `visit` for numbers of any size. */
	const visitFar = (i: number): number => {
		const end = rowPtr[i + 1]!;
		const own = split(scale[i]!);
		let most = -Infinity;
		const terms: { value: number; exponent: number }[] = [];
		for (let e = rowPtr[i]!; e < end; e++) {
			const j = col[e]!;
			if (!(mean[e]! > 0) || scale[j] === 0) continue;
			const [link, other] = [split(mean[e]!), split(scale[j]!)];
			const exponent = link.exponent + other.exponent + power[j]!;
			terms.push({ value: link.value * other.value, exponent });
			most = Math.max(most, exponent);
		}
		if (!terms.length) return 0;
		// Terms that vanish here are less than the rounding of the greatest.
		let sum = 0;
		for (const { value, exponent } of terms) sum += lift(value, exponent - most);
		const budget = split(available[i]!);
		const ratio = split(budget.value / (own.value * sum));
		const twice = ratio.exponent + budget.exponent - own.exponent - power[i]! - most;
		const half = Math.floor(twice / 2);
		const root = Math.sqrt(ratio.value * (twice - 2 * half ? 2 : 1));
		const next = split(own.value * root);
		const at = next.exponent + own.exponent + power[i]! + half;
		if (!Number.isFinite(next.value * at)) set(i, Number.NaN, 0);
		else if (Math.abs(at) <= FAR) set(i, lift(next.value, at), 0);
		else set(i, next.value, at);
		return Math.abs(lift(root, half) - 1);
	};
	/** Whether some scale needs its power of two. Rows meet only those of their own component. */
	let far = false;
	const visit = (i: number): number => {
		const end = rowPtr[i + 1]!;
		if (!(available[i]! > 0)) {
			for (let e = rowPtr[i]!; e < end; e++)
				if (mean[e]! > 0) scale[i] = Number.isNaN(available[i]) ? Number.NaN : 0;
			return 0;
		}
		if (!far) {
			let sum = 0;
			for (let e = rowPtr[i]!; e < end; e++) sum += mean[e]! * scale[col[e]!]!;
			if (sum === 0 && !linked(i)) return 0;
			const factor = Math.sqrt(available[i]! / (scale[i]! * sum));
			const next = scale[i]! * factor;
			if (sum > TINY && next > 2 ** -FAR && next < 2 ** FAR) {
				scale[i] = next;
				return Math.abs(factor - 1);
			}
		}
		const moved = visitFar(i);
		far ||= power[i] !== 0;
		return moved;
	};
	/** Whether a row has a link that still carries something, however little. */
	const linked = (i: number) => {
		for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++)
			if (mean[e]! > 0 && scale[col[e]!]! !== 0) return true;
		return false;
	};
	// The first sweep takes every row in turn: a row without budget counts until its turn has come.
	const first = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		first[i] = visit(i);
		if (pacer.did((rowPtr[i + 1]! - rowPtr[i]!) >> 2)) yield;
	}
	const { member, groups, closed } = balanceComponents(input);
	const components: BalanceComponent[] = [];
	let longest = groups.length ? 1 : 0;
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
		far = group.some((i) => power[i] !== 0);
		// The first sweep may have counted rows that have no part any more: it settles nothing.
		deviation = Infinity;
		let sound = true;
		while (sound && deviation >= BALANCE_TOLERANCE && sweeps < most) {
			deviation = 0;
			for (const i of group) {
				const moved = visit(i);
				if (!(scale[i]! > 0) || Number.isNaN(moved)) sound = false;
				deviation = Math.max(deviation, moved);
				if (pacer.did((rowPtr[i + 1]! - rowPtr[i]!) >> 2)) yield;
			}
			sweeps++;
		}
		longest = Math.max(longest, sweeps);
		const settled = sound && deviation < BALANCE_TOLERANCE;
		const found = settled ? null : overdrawn(input, group, { scale, power });
		if (!settled) yield;
		let finalSettled = settled;
		let finalDeviation = deviation;
		if (sound && !settled && !found) {
			const refined = yield* refineEquilibrium(input, group, { scale, power }, pacer);
			if (refined !== null) {
				finalSettled = true;
				finalDeviation = refined;
			}
		}
		const witness = found && { rows: found.rows, excess: found.excess };
		const outcome: BalanceOutcome = !sound
			? 'failed'
			: finalSettled
				? 'settled'
				: !found
					? 'slow'
					: found.tight
						? 'boundary'
						: 'infeasible';
		if (!sound) for (const i of group) set(i, Number.NaN, 0);
		components.push({
			...about,
			outcome,
			sweeps,
			deviation: finalDeviation,
			witness,
			missing: 0,
		});
	}
	return { scale, power, sweeps: longest, report: { closed, components, member } };
}

/**
 * Scale-independent cooperative Newton-PCG equilibrium refinement for a feasible component that was
 * slow under plain Sinkhorn. Normalizes the component by an exact power-of-two factor so row sums
 * and budgets are O(1) regardless of physical area scale, solves `(diag(r) + G) z = a - r` in FP64
 * with relative Jacobi-PCG stopping, and commits updated scales only when the exact relative
 * row-sum misfit is below `BALANCE_TOLERANCE` with finite positive scales.
 */
function* refineEquilibrium(
	{ rowPtr, col, mean, available }: BalanceInput,
	group: readonly number[],
	{ scale, power }: Pick<Balance, 'scale' | 'power'>,
	pacer: Pacer,
): Generator<void, number | null, void> {
	const m = group.length;
	if (m < 2) return null;
	const localOf = new Map<number, number>();
	let maxAvail = 0;
	for (let k = 0; k < m; k++) {
		const i = group[k]!;
		localOf.set(i, k);
		const av = available[i]!;
		if (av > maxAvail) maxAvail = av;
	}
	if (!(maxAvail > 0) || !Number.isFinite(maxAvail)) return null;
	// Exact power-of-two normalization: zero rounding error, makes avail in (0, 1] with max in [0.5, 1).
	const availExp = split(maxAvail).exponent;
	const localScale = Float64Array.from(group, (i) => scale[i]!);
	const localPower = Int32Array.from(group, (i) => power[i]!);
	const ptr = new Int32Array(m + 1);
	const nbrs: number[] = [];
	const wt: number[] = [];
	for (let k = 0; k < m; k++) {
		const i = group[k]!;
		for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) {
			const l = localOf.get(col[e]!);
			if (l === undefined || !(mean[e]! > 0)) continue;
			nbrs.push(l);
			wt.push(mean[e]!);
		}
		ptr[k + 1] = nbrs.length;
		if (pacer.did((rowPtr[i + 1]! - rowPtr[i]!) >> 2)) yield;
	}
	const localCol = Int32Array.from(nbrs);
	const localMean = Float64Array.from(wt);
	const normAvail = Float64Array.from(group, (i) => lift(available[i]!, -availExp));
	const g = new Float64Array(localCol.length);
	const rowSum = new Float64Array(m);
	const rhs = new Float64Array(m);

	const evalState = (sc: Float64Array, pw: Int32Array): number => {
		let maxMisfit = 0;
		for (let k = 0; k < m; k++) {
			let sum = 0;
			for (let e = ptr[k]!; e < ptr[k + 1]!; e++) {
				const l = localCol[e]!;
				const by = pw[k]! + pw[l]! - availExp;
				const val =
					by === 0 ? localMean[e]! * sc[k]! * sc[l]! : lift(localMean[e]! * sc[k]! * sc[l]!, by);
				if (!Number.isFinite(val) || val < 0) return Number.NaN;
				g[e] = val;
				sum += val;
			}
			if (!(sum > 0) || !Number.isFinite(sum)) return Number.NaN;
			rowSum[k] = sum;
			rhs[k] = normAvail[k]! - sum;
			const misfit = Math.abs(normAvail[k]! / sum - 1);
			if (!Number.isFinite(misfit)) return Number.NaN;
			if (misfit > maxMisfit) maxMisfit = misfit;
		}
		return maxMisfit;
	};

	const applyStep = (
		srcS: Float64Array,
		srcP: Int32Array,
		z: Float64Array,
		alpha: number,
		dstS: Float64Array,
		dstP: Int32Array,
	): boolean => {
		for (let k = 0; k < m; k++) {
			const dz = alpha * z[k]!;
			if (!Number.isFinite(dz)) return false;
			const factor = Math.exp(Math.max(-2, Math.min(2, dz)));
			const own = split(srcS[k]!);
			const next = split(own.value * factor);
			const at = next.exponent + own.exponent + srcP[k]!;
			if (!Number.isFinite(next.value) || !Number.isFinite(at) || !(next.value > 0)) return false;
			if (Math.abs(at) <= FAR) {
				dstS[k] = lift(next.value, at);
				dstP[k] = 0;
			} else {
				dstS[k] = next.value;
				dstP[k] = at;
			}
		}
		return true;
	};

	let misfit = evalState(localScale, localPower);
	if (!Number.isFinite(misfit)) return null;

	const z = new Float64Array(m);
	const r = new Float64Array(m);
	const y = new Float64Array(m);
	const p = new Float64Array(m);
	const ap = new Float64Array(m);
	const candS = new Float64Array(m);
	const candP = new Int32Array(m);
	const maxCg = Math.min(m, 256);
	const edgeWork = Math.max(1, localCol.length >> 2);

	for (let step = 0; step < 24 && misfit >= BALANCE_TOLERANCE; step++) {
		// Solve (diag(rowSum) + G) z = rhs via scale-independent Jacobi-preconditioned CG.
		z.fill(0);
		let rNorm = 0;
		let ry = 0;
		for (let k = 0; k < m; k++) {
			r[k] = rhs[k]!;
			rNorm = Math.max(rNorm, Math.abs(r[k]!));
			y[k] = r[k]! / rowSum[k]!;
			p[k] = y[k]!;
			ry += r[k]! * y[k]!;
		}
		if (!(ry > 0) || !Number.isFinite(ry) || !(rNorm > 0)) break;
		const cgTarget = 1e-6 * rNorm;
		for (let iter = 0; iter < maxCg; iter++) {
			let pAp = 0;
			for (let k = 0; k < m; k++) {
				let sum = rowSum[k]! * p[k]!;
				for (let e = ptr[k]!; e < ptr[k + 1]!; e++) sum += g[e]! * p[localCol[e]!]!;
				ap[k] = sum;
				pAp += p[k]! * sum;
			}
			if (!(pAp > 0) || !Number.isFinite(pAp)) break;
			const alpha = ry / pAp;
			if (!Number.isFinite(alpha)) break;
			let maxR = 0;
			let ryNext = 0;
			for (let k = 0; k < m; k++) {
				z[k] = z[k]! + alpha * p[k]!;
				r[k] = r[k]! - alpha * ap[k]!;
				maxR = Math.max(maxR, Math.abs(r[k]!));
				y[k] = r[k]! / rowSum[k]!;
				ryNext += r[k]! * y[k]!;
			}
			if (!Number.isFinite(ryNext) || maxR <= cgTarget) break;
			const beta = ryNext / ry;
			if (!Number.isFinite(beta)) break;
			for (let k = 0; k < m; k++) p[k] = y[k]! + beta * p[k]!;
			ry = ryNext;
			if (pacer.did(edgeWork)) yield;
		}
		// Backtracking line search on exact relative misfit.
		let accepted = false;
		for (let alpha = 1; alpha >= 0.0625; alpha *= 0.5) {
			if (!applyStep(localScale, localPower, z, alpha, candS, candP)) continue;
			const nextMisfit = evalState(candS, candP);
			if (Number.isFinite(nextMisfit) && nextMisfit < misfit) {
				localScale.set(candS);
				localPower.set(candP);
				misfit = nextMisfit;
				accepted = true;
				break;
			}
			if (pacer.did(edgeWork)) yield;
		}
		if (!accepted) break;
		if (pacer.did(edgeWork)) yield;
	}

	if (!(misfit < BALANCE_TOLERANCE)) return null;
	// Verify all scales and row sums are finite and positive before committing.
	const finalMisfit = evalState(localScale, localPower);
	if (!(finalMisfit < BALANCE_TOLERANCE)) return null;
	for (let k = 0; k < m; k++) {
		scale[group[k]!] = localScale[k]!;
		power[group[k]!] = localPower[k]!;
	}
	return finalMisfit;
}
