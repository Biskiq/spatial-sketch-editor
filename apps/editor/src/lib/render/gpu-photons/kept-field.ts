/**
 * G4 C1c–d · which part of a solved field an edit leaves alone.
 *
 * Light spreads between cells only along the edges of the operator that smooths it, so cells that no
 * edge joins have nothing to do with one another. Such a part has the values that it had, bit for
 * bit, where its cells, its operator and the light that came to it are the same. The operator is
 * compared here, number by number. The light stays on the GPU, as integers: of those a digest of 128
 * bits for each part comes here. Two parts of unlike light pass for the same with a chance of 2^-128.
 */
import { NO_PLACE } from '../g4/resident-pages';
import type { PackedGpuNeumannOperator } from './resident-reconstruct-gpu';

/** Numbers of the digest of a part: 4 hash words plus 1 exact nonzero flag word. */
export const DIGEST = 5;
const MOST_TERMS = 128;

const placed = new WeakMap<PackedGpuNeumannOperator, Uint32Array>();
/** Of each cell its part, and its place among the cells of that. */
export function placesInParts(op: PackedGpuNeumannOperator): Uint32Array {
	let words = placed.get(op);
	if (!words) {
		words = new Uint32Array(2 * op.cellCount);
		for (let p = 0; p < op.compCount; p++)
			for (let k = op.compCellStart[p]!; k < op.compCellStart[p + 1]!; k++)
				words.set([p, k - op.compCellStart[p]!], 2 * op.compCellIdx[k]!);
		placed.set(op, words);
	}
	return words;
}

type ComparedEntry = { readonly snap: Uint32Array; readonly same: Int32Array };
const compared = new WeakMap<
	PackedGpuNeumannOperator,
	WeakMap<PackedGpuNeumannOperator, WeakMap<Uint32Array, ComparedEntry>>
>();
const sameMapping = (a: Uint32Array, b: Uint32Array): boolean => {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
};
/**
 * Of each part of `now` the one of `then` with the very same cells in the same order, areas and
 * edges; -1 where there is none. `cellThen` has of every cell now what it was then, or `NO_PLACE`.
 */
export function sameParts(
	then: PackedGpuNeumannOperator,
	now: PackedGpuNeumannOperator,
	cellThen: Uint32Array,
): Int32Array {
	let known = compared.get(now);
	if (!known) compared.set(now, (known = new WeakMap()));
	let byMap = known.get(then);
	if (!byMap) known.set(then, (byMap = new WeakMap()));
	const hit = byMap.get(cellThen);
	if (hit && sameMapping(hit.snap, cellThen)) return hit.same;
	const same = Int32Array.from({ length: now.compCount }, (_, p) => partThen(p));
	byMap.set(cellThen, { snap: cellThen.slice(), same });
	return same;

	function partThen(p: number): number {
		const [from, to] = [now.compCellStart[p]!, now.compCellStart[p + 1]!];
		const first = from < to ? cellThen[now.compCellIdx[from]!]! : NO_PLACE;
		if (first === NO_PLACE) return -1;
		const q = placesInParts(then)[2 * first]!;
		const other = then.compCellStart[q]!;
		if (then.compCellStart[q + 1]! - other !== to - from) return -1;
		if (then.compTermCounts[q] !== now.compTermCounts[p]) return -1;
		for (let k = 0; k < 2 * now.compTermCounts[p]!; k++)
			if (now.compTermsDf[2 * MOST_TERMS * p + k] !== then.compTermsDf[2 * MOST_TERMS * q + k])
				return -1;
		for (let k = 0; k < to - from; k++) {
			const [i, h] = [now.compCellIdx[from + k]!, then.compCellIdx[other + k]!];
			if (cellThen[i] !== h) return -1;
			for (const values of ['cellAreaDf', 'ownWeightDf', 'cellTauDf'] as const)
				if (
					now[values][2 * i] !== then[values][2 * h] ||
					now[values][2 * i + 1] !== then[values][2 * h + 1]
				)
					return -1;
			const [e, f] = [now.rowStart[i]!, then.rowStart[h]!];
			const count = now.rowStart[i + 1]! - e;
			if (then.rowStart[h + 1]! - f !== count) return -1;
			for (let n = 0; n < count; n++)
				if (
					cellThen[now.colIdx[e + n]!] !== then.colIdx[f + n] ||
					now.colWeightDf[2 * (e + n)] !== then.colWeightDf[2 * (f + n)] ||
					now.colWeightDf[2 * (e + n) + 1] !== then.colWeightDf[2 * (f + n) + 1]
				)
					return -1;
		}
		return q;
	}
}

const placedThen = new WeakMap<readonly string[], WeakMap<readonly string[], Uint32Array>>();
/** Of every cell now what it was then, by name; `NO_PLACE` for a new one. */
export function cellsThen(then: readonly string[], now: readonly string[]): Uint32Array {
	let known = placedThen.get(now);
	if (!known) placedThen.set(now, (known = new WeakMap()));
	let cells = known.get(then);
	if (!cells) {
		const at = then === now ? null : new Map(then.map((name, i) => [name, i]));
		cells = Uint32Array.from(now, (name, i) => (at ? (at.get(name) ?? NO_PLACE) : i));
		known.set(then, cells);
	}
	return cells;
}

/** Light that the CPU made of some cells, `lanes` numbers each. */
export type ExtraLight = {
	readonly cells: Uint32Array;
	readonly values: Float64Array;
	readonly lanes: number;
	/** What they are counted in. */
	readonly quantum: number;
};
/** The light that came to the parts of an operator: how it is weighed, and a digest of each. */
export type PartLight = {
	readonly key: string;
	readonly digests: Uint32Array;
	readonly extra: ExtraLight | null;
	/** Optional canonical per-part data (e.g. exact words or provenance token) to confirm digest hits. */
	readonly canonical?: readonly unknown[];
};

/** What becomes of each part, given the one that it was. */
export function statesOf(
	op: PackedGpuNeumannOperator,
	now: PartLight,
	before: {
		readonly operator: PackedGpuNeumannOperator;
		readonly light: PartLight;
		readonly same: Int32Array;
		readonly cellThen: Uint32Array;
		/** Optional canonical confirmation predicate; when supplied, false rejects a digest hit. */
		readonly confirm?: (partNow: number, partThen: number) => boolean;
	} | null,
): Uint8Array {
	const extra = extraOf(op, now.extra);
	const had = before && extraOf(before.operator, before.light.extra);
	/** Parts that the CPU gave other light than before. */
	const other = new Uint8Array(op.compCount);
	if (before && had && now.extra) {
		const place = placesInParts(op);
		const then = before.light.extra;
		const { lanes, cells, values, quantum } = now.extra;
		for (const [row, cell] of cells.entries()) {
			const old = had.rowOf.get(before.cellThen[cell]!);
			let alike = old !== undefined && then!.quantum === quantum;
			for (let l = 0; alike && l < lanes; l++)
				alike = then!.values[old! * lanes + l] === values[row * lanes + l];
			if (!alike) other[place[2 * cell]!] = 1;
		}
	}
	// Exact resident nonzero flag in word 4: never infer darkness from colliding hash words.
	const dark = (light: PartLight, count: Uint32Array, p: number) =>
		!count[p] && light.digests[DIGEST * p + 4] === 0;
	const canonicalMatch = (p: number, q: number): boolean => {
		let proved = false;
		if (before?.confirm) {
			if (!before.confirm(p, q)) return false;
			proved = true;
		}
		const a = now.canonical;
		const b = before?.light.canonical;
		if (a !== undefined || b !== undefined) {
			if (!a || !b) return false;
			const va = a[p];
			const vb = b[q];
			if (va === undefined || vb === undefined) return false;
			if (va instanceof Uint32Array && vb instanceof Uint32Array) {
				if (va.length !== vb.length) return false;
				for (let k = 0; k < va.length; k++) if (va[k] !== vb[k]) return false;
				return true;
			}
			return Object.is(va, vb);
		}
		// Never accept nonzero reuse on digest equality alone without immutable provenance or canonical confirmation.
		return proved;
	};
	return Uint8Array.from({ length: op.compCount }, (_, p) => {
		const nothing = dark(now, extra.count, p);
		const q = before ? before.same[p]! : -1;
		if (q >= 0) {
			if (nothing && dark(before!.light, had!.count, q)) return SAME;
			if (
				now.key === before!.light.key &&
				!other[p] &&
				extra.count[p] === had!.count[q] &&
				[0, 1, 2, 3, 4].every(
					(w) => now.digests[DIGEST * p + w] === before!.light.digests[DIGEST * q + w],
				) &&
				canonicalMatch(p, q)
			)
				return SAME;
		}
		return nothing ? DARK : ANEW;
	});
}
function extraOf(op: PackedGpuNeumannOperator, extra: ExtraLight | null) {
	const count = new Uint32Array(op.compCount);
	const rowOf = new Map<number, number>();
	const place = placesInParts(op);
	for (const [row, cell] of extra?.cells.entries() ?? []) {
		rowOf.set(cell, row);
		count[place[2 * cell]!]!++;
	}
	return { count, rowOf };
}

/** An operator over some parts of another, and the cell there of each of its own. */
export type SomeParts = {
	readonly operator: PackedGpuNeumannOperator;
	readonly cells: Uint32Array;
	/** Of each of its parts the number in the whole. */
	readonly parts: Uint32Array;
	/** It has all of them, so its cells are those of the whole. */
	readonly whole: boolean;
};
/** Lights of one room ask for much the same parts, one after the other. */
const KEPT = 6;
const cut = new WeakMap<PackedGpuNeumannOperator, Map<string, SomeParts>>();
/** The operator over these parts alone, in ascending order. What it solves is the same bit for bit. */
export function onlyParts(op: PackedGpuNeumannOperator, parts: Uint32Array): SomeParts {
	const key = parts.join();
	let known = cut.get(op);
	if (!known) cut.set(op, (known = new Map()));
	let made = known.get(key);
	if (made) known.delete(key);
	else made = parts.length === op.compCount ? all() : some();
	known.set(key, made);
	if (known.size > KEPT) known.delete(known.keys().next().value!);
	return made;

	function all(): SomeParts {
		const cells = Uint32Array.from({ length: op.cellCount }, (_, i) => i);
		return { operator: op, cells, parts, whole: true };
	}
	function some(): SomeParts {
		const partNow = new Int32Array(op.compCount).fill(-1);
		for (const [k, p] of parts.entries()) partNow[p] = k;
		const place = placesInParts(op);
		const cells: number[] = [];
		const cellNow = new Int32Array(op.cellCount).fill(-1);
		let edges = 0;
		for (let i = 0; i < op.cellCount; i++) {
			if (partNow[place[2 * i]!]! < 0) continue;
			cellNow[i] = cells.length;
			cells.push(i);
			edges += op.rowStart[i + 1]! - op.rowStart[i]!;
		}
		const n = cells.length;
		const rowStart = new Uint32Array(n + 1);
		const colIdx = new Uint32Array(Math.max(1, edges));
		const colWeightDf = new Float32Array(2 * Math.max(1, edges));
		const ofCells = (values: Float32Array) => {
			const out = new Float32Array(2 * Math.max(1, n));
			for (const [k, i] of cells.entries()) {
				out[2 * k] = values[2 * i]!;
				out[2 * k + 1] = values[2 * i + 1]!;
			}
			return out;
		};
		for (const [k, i] of cells.entries()) {
			const [from, to] = [op.rowStart[i]!, op.rowStart[i + 1]!];
			const at = rowStart[k]!;
			for (let e = from; e < to; e++) colIdx[at + e - from] = cellNow[op.colIdx[e]!]!;
			colWeightDf.set(op.colWeightDf.subarray(2 * from, 2 * to), 2 * at);
			rowStart[k + 1] = at + to - from;
		}
		const compCellStart = new Uint32Array(parts.length + 1);
		const compCellIdx = new Uint32Array(Math.max(1, n));
		const compTermsDf = new Float32Array(2 * MOST_TERMS * Math.max(1, parts.length));
		for (const [k, p] of parts.entries()) {
			const [from, to] = [op.compCellStart[p]!, op.compCellStart[p + 1]!];
			const at = compCellStart[k]!;
			for (let c = from; c < to; c++) compCellIdx[at + c - from] = cellNow[op.compCellIdx[c]!]!;
			compCellStart[k + 1] = at + to - from;
			compTermsDf.set(
				op.compTermsDf.subarray(2 * MOST_TERMS * p, 2 * MOST_TERMS * (p + 1)),
				2 * MOST_TERMS * k,
			);
		}
		const compTermCounts = Uint32Array.from(parts, (p) => op.compTermCounts[p]!);
		const operator: PackedGpuNeumannOperator = {
			operatorKey: `${op.operatorKey}/${++serial}`,
			cellCount: n,
			edgeCount: edges,
			maxTerms: compTermCounts.reduce((most, count) => Math.max(most, count), 0),
			allSeriesEligible: op.allSeriesEligible,
			ineligibleComponentIndices: [],
			rowStart,
			colIdx,
			colWeightDf,
			ownWeightDf: ofCells(op.ownWeightDf),
			cellTauDf: ofCells(op.cellTauDf),
			cellAreaDf: ofCells(op.cellAreaDf),
			cellComp: Uint32Array.from(cells, (i) => partNow[place[2 * i]!]!),
			compCount: parts.length,
			compCellStart,
			compCellIdx,
			compTermsDf,
			compTermCounts,
		};
		return { operator, cells: Uint32Array.from(cells), parts, whole: false };
	}
}
let serial = 0;

/** Where the values of a cell are: a row of the first run, or with this bit of the second; `NO_PLACE` for a dark one. */
export const SECOND = 0x80000000;
/** Whether light comes to a part, whether it is as before, and otherwise that it is to be solved. */
export const DARK = 0;
export const SAME = 1;
export const ANEW = 2;

export type FieldBefore = {
	readonly places: Uint32Array;
	/** Of every cell now what it was then, or `NO_PLACE`. */
	readonly cellThen: Uint32Array;
	readonly rows: readonly [first: number, second: number];
};
/** How the rows of a page come about. Lanes go in groups, each with a state for every cell. */
export type FieldPlan = {
	readonly places: Uint32Array;
	/** The run before that this one goes on from: 0 or 1, or none. */
	readonly from: 0 | 1 | null;
	/** Rows of its own, by the cell of each. */
	readonly cells: Uint32Array;
	/** `[row, place before, groups that come from there, 0]` for rows that take over some of theirs. */
	readonly carried: Uint32Array;
	readonly kept: number;
	readonly dark: number;
};

/**
 * Rows for the cells that have light, and for no others. Those that are wholly as before stay where
 * they are, if that is in the run that has most of them, and as long as half of that run is in use.
 */
export function planField(
	count: number,
	stateOf: (cell: number, group: number) => number,
	groups: number,
	before: FieldBefore | null,
): FieldPlan {
	const whole = new Uint8Array(count);
	const staying: [number, number] = [0, 0];
	for (let i = 0; i < count; i++) {
		let same = 0;
		for (let g = 0; g < groups; g++) if (stateOf(i, g) === SAME) same++;
		if (!before || same < groups) continue;
		whole[i] = 1;
		const place = before.places[before.cellThen[i]!]!;
		if (place !== NO_PLACE) staying[place >= SECOND ? 1 : 0]++;
	}
	const most = staying[1] > staying[0] ? 1 : 0;
	const from = before && staying[most] > 0 && 2 * staying[most] >= before.rows[most] ? most : null;
	const places = new Uint32Array(count).fill(NO_PLACE);
	const cells: number[] = [];
	const carried: number[] = [];
	let [kept, dark] = [0, 0];
	for (let i = 0; i < count; i++) {
		const then = before && before.cellThen[i] !== NO_PLACE ? before.cellThen[i]! : null;
		const place = then === null ? NO_PLACE : before!.places[then]!;
		if (whole[i] && place !== NO_PLACE && (place >= SECOND ? 1 : 0) === from) {
			places[i] = place >= SECOND ? place - SECOND : place;
			kept++;
			continue;
		}
		let [bits, lit] = [0, false];
		for (let g = 0; g < groups; g++) {
			const state = stateOf(i, g);
			if (state === ANEW) lit = true;
			else if (state === SAME && place !== NO_PLACE) bits |= 1 << g;
		}
		if (!lit && !bits) {
			dark++;
			continue;
		}
		places[i] = SECOND + cells.length;
		if (bits) carried.push(cells.length, place, bits, 0);
		cells.push(i);
	}
	return {
		places,
		from,
		cells: Uint32Array.from(cells),
		carried: Uint32Array.from(carried),
		kept,
		dark,
	};
}
