/**
 * The reciprocal sparse exchange operator.
 *
 * F̂ij is the fraction of patch i's accepted cosine rays whose first opaque hit is
 * the receiving side of patch j. Exchange areas are symmetrized,
 * Sij = ½(Ai F̂ij + Aj F̂ji), and projected so that each row gives away at most the
 * diffuse exchange area it observed, ai = Ai Σj F̂ij:
 * - `clamp` (the transport.md baseline) scales Sij by min(1, ci, cj), ci = ai / Σj Sij.
 *   With noisy estimates a pair's two c fall below one most of the time, so a closed
 *   room loses energy systematically (measured by the D1 furnace);
 * - `balance` finds the symmetric diagonal scaling s with Σj si sj Sij = ai
 *   (symmetric Sinkhorn sweeps), keeping reciprocity and conserving every row, then
 *   applies the clamp as a guard wherever balancing did not converge.
 * The mass moved by projection is recorded. Empty rows stay empty (ai = 0 ⇒ si = 0).
 * F = S / A is frozen for one solve; new rays make a new generation.
 */
import { drainSteps } from '../optics/cooperative';
import { rayBeer, type Fog } from '../weather/bounds';
import {
	chordModeScalar,
	chordModeWeight,
	hasChromaticChords,
	type ChordMode,
	type PatchSet,
	type RayRow,
} from './exchange';

export type Operator = {
	generation: number;
	n: number;
	/** Covered area: geometric area × accepted / cast. */
	area: Float64Array;
	rowPtr: Int32Array;
	col: Int32Array;
	/** F values (row-normalized reciprocal exchange areas), RGB mean when chromatic. */
	value: Float64Array;
	/** Per-entry F for each channel when a chromatic chord is present. */
	valueRgb?: Float64Array;
	/** Σj Fij after projection, and the raw hit fraction Σj F̂ij. */
	rowSum: Float64Array;
	rowSumRgb?: Float64Array;
	observed: Float64Array;
	observedRgb?: Float64Array;
	/** Σ |A F − A F̂| over all entries, and Σ A F̂. */
	projectionMass: number;
	rawMass: number;
	projection: Projection;
	balanceSweeps: number;
	bytes: number;
};

/** Per-channel F for one operator entry (falls back to the neutral scalar). */
export const operatorValue = (op: Operator, e: number, channel: number) =>
	op.valueRgb ? op.valueRgb[e * 3 + channel]! : op.value[e]!;
export const operatorRowSum = (op: Operator, i: number, channel: number) =>
	op.rowSumRgb ? op.rowSumRgb[i * 3 + channel]! : op.rowSum[i]!;
export const operatorObserved = (op: Operator, i: number, channel: number) =>
	op.observedRgb ? op.observedRgb[i * 3 + channel]! : op.observed[i]!;

/** Exchange entries handled between two pauses of an assembly; about a third of a millisecond. */
const ENTRIES_PER_PAUSE = 4096;

/** Says when `ENTRIES_PER_PAUSE` entries have been handled since the last pause. */
class Pacer {
	private entries = 0;
	did(entries: number): boolean {
		// One is added so that empty rows count too.
		this.entries += entries + 1;
		if (this.entries < ENTRIES_PER_PAUSE) return false;
		this.entries = 0;
		return true;
	}
}

/** Hit counts per (i → j) from retained rows. */
export function countRows(rows: readonly RayRow[], fog?: Fog, chordMode: ChordMode = 'rgb') {
	return rows.map((row) => countRow(row, fog, chordMode));
}

function countRow(row: RayRow, fog: Fog | undefined, chordMode: ChordMode) {
	const counts = new Map<number, number>();
	for (let k = 0; k < row.cast; k++) {
		const t = row.target[k]!;
		if (t >= 0)
			counts.set(
				t,
				(counts.get(t) ?? 0) +
					row.weight[k]! * chordModeScalar(row, k, chordMode) * rayBeer(fog, row, k),
			);
	}
	return counts;
}

export function coveredArea(set: PatchSet, rows: readonly RayRow[]) {
	return Float64Array.from(set.patches, (patch, i) => {
		const row = rows[i]!;
		return row.cast ? (patch.area * row.accepted) / row.cast : patch.area;
	});
}

export type Projection = 'clamp' | 'balance';

function* chromaticOperatorSteps(
	set: PatchSet,
	rows: readonly RayRow[],
	generation: number,
	projection: Projection,
	fog: Fog | undefined,
	chordMode: ChordMode,
): Generator<void, Operator, void> {
	const pacer = new Pacer();
	const n = set.patches.length;
	const area = coveredArea(set, rows);
	const counts: [Map<number, number>, Map<number, number>, Map<number, number>][] = [];
	for (const row of rows) {
		const maps: [Map<number, number>, Map<number, number>, Map<number, number>] = [
			new Map(),
			new Map(),
			new Map(),
		];
		for (let k = 0; k < row.cast; k++) {
			const t = row.target[k]!;
			if (t < 0) continue;
			const base = row.weight[k]! * rayBeer(fog, row, k);
			for (let c = 0; c < 3; c++) {
				const value = base * chordModeWeight(row, k, c as 0 | 1 | 2, chordMode);
				if (!(value > 0)) continue;
				const map = maps[c]!;
				map.set(t, (map.get(t) ?? 0) + value);
			}
		}
		counts.push(maps);
		if (pacer.did(3 * row.cast)) yield;
	}
	const raw = (channel: number, i: number, j: number) => {
		const row = rows[i]!;
		return row.accepted ? (counts[i]![channel]!.get(j) ?? 0) / row.accepted : 0;
	};
	const observedRgb = new Float64Array(3 * n);
	for (let i = 0; i < n; i++) {
		const accepted = rows[i]!.accepted;
		for (let c = 0; c < 3; c++) {
			let hits = 0;
			for (const value of counts[i]![c]!.values()) hits += value;
			observedRgb[i * 3 + c] = accepted ? hits / accepted : 0;
		}
	}
	yield;
	const pairSet = new Set<number>();
	const pairs: [number, number][] = [];
	for (let i = 0; i < n; i++) {
		let seen = 0;
		for (let c = 0; c < 3; c++)
			for (const j of counts[i]![c]!.keys()) {
				seen++;
				const a = Math.min(i, j);
				const b = Math.max(i, j);
				const key = a * n + b;
				if (pairSet.has(key)) continue;
				pairSet.add(key);
				pairs.push([a, b]);
			}
		if (pacer.did(seen)) yield;
	}
	const neighbours = [0, 1, 2].map(() =>
		Array.from({ length: n }, () => new Map<number, number>()),
	);
	for (const [a, b] of pairs) {
		for (let c = 0; c < 3; c++) {
			const s = 0.5 * (area[a]! * raw(c, a, b) + area[b]! * raw(c, b, a));
			if (!(s > 0)) continue;
			neighbours[c]![a]!.set(b, s);
			neighbours[c]![b]!.set(a, s);
		}
		if (pacer.did(6)) yield;
	}
	const scales = [0, 1, 2].map(() => new Float64Array(n).fill(1));
	const clamps = [0, 1, 2].map(() => new Float64Array(n).fill(1));
	let balanceSweeps = 0;
	for (let c = 0; c < 3; c++) {
		const scale = scales[c]!;
		const adj = neighbours[c]!;
		const available = Float64Array.from(area, (a, i) => a * observedRgb[i * 3 + c]!);
		if (projection === 'balance') {
			let sweeps = 0;
			for (; sweeps < 500; sweeps++) {
				let deviation = 0;
				for (let i = 0; i < n; i++) {
					let sum = 0;
					for (const [j, s] of adj[i]!) sum += s * scale[j]!;
					if (!(sum > 0)) continue;
					const factor = available[i]! > 0 ? Math.sqrt(available[i]! / (scale[i]! * sum)) : 0;
					deviation = Math.max(deviation, Math.abs(factor - 1));
					scale[i] *= factor;
					if (pacer.did(adj[i]!.size)) yield;
				}
				if (deviation < 1e-12) break;
			}
			balanceSweeps = Math.max(balanceSweeps, sweeps);
		}
		const clamp = clamps[c]!;
		for (let i = 0; i < n; i++) {
			let sum = 0;
			for (const [j, s] of adj[i]!) sum += s * scale[i]! * scale[j]!;
			clamp[i] = sum > 0 ? available[i]! / sum : 1;
			if (pacer.did(adj[i]!.size)) yield;
		}
	}
	const directed = Array.from({ length: n }, () => new Set<number>());
	for (let c = 0; c < 3; c++)
		for (let i = 0; i < n; i++) {
			for (const j of neighbours[c]![i]!.keys()) directed[i]!.add(j);
			if (pacer.did(neighbours[c]![i]!.size)) yield;
		}
	const rowPtr = new Int32Array(n + 1);
	const sorted: number[][] = [];
	for (const targets of directed) {
		sorted.push([...targets].sort((a, b) => a - b));
		if (pacer.did(4 * targets.size)) yield;
	}
	for (let i = 0; i < n; i++) rowPtr[i + 1] = rowPtr[i]! + sorted[i]!.length;
	const col = new Int32Array(rowPtr[n]!);
	const value = new Float64Array(col.length);
	const valueRgb = new Float64Array(col.length * 3);
	const rowSum = new Float64Array(n);
	const rowSumRgb = new Float64Array(n * 3);
	let projectionMass = 0;
	let rawMass = 0;
	for (let i = 0; i < n; i++) {
		let e = rowPtr[i]!;
		for (const j of sorted[i]!) {
			let mean = 0;
			for (let c = 0; c < 3; c++) {
				const adj = neighbours[c]![i]!;
				const s = adj.get(j) ?? 0;
				const scaled =
					s > 0
						? s * scales[c]![i]! * scales[c]![j]! * Math.min(1, clamps[c]![i]!, clamps[c]![j]!)
						: 0;
				const f = area[i]! > 0 ? scaled / area[i]! : 0;
				valueRgb[e * 3 + c] = f;
				rowSumRgb[i * 3 + c] += f;
				mean += f;
				projectionMass += Math.abs(scaled - area[i]! * raw(c, i, j));
				rawMass += area[i]! * raw(c, i, j);
			}
			value[e] = mean / 3;
			rowSum[i] = rowSum[i]! + mean / 3;
			col[e++] = j;
		}
		if (pacer.did(6 * sorted[i]!.length)) yield;
	}
	const observed = Float64Array.from(
		{ length: n },
		(_, i) => (observedRgb[i * 3]! + observedRgb[i * 3 + 1]! + observedRgb[i * 3 + 2]!) / 3,
	);
	return {
		generation,
		n,
		area,
		rowPtr,
		col,
		value,
		valueRgb,
		rowSum,
		rowSumRgb,
		observed,
		observedRgb,
		projectionMass,
		rawMass,
		projection,
		balanceSweeps,
		bytes:
			rowPtr.byteLength +
			col.byteLength +
			value.byteLength +
			valueRgb.byteLength +
			3 * n * 8 +
			rowSumRgb.byteLength +
			observedRgb.byteLength,
	};
}

export function buildOperator(
	set: PatchSet,
	rows: readonly RayRow[],
	generation: number,
	projection: Projection = 'balance',
	fog?: Fog,
	chordMode: ChordMode = 'rgb',
): Operator {
	return drainSteps(operatorSteps(set, rows, generation, projection, fog, chordMode));
}

/** The same assembly, pausing after every few thousand exchange entries. */
export function* operatorSteps(
	set: PatchSet,
	rows: readonly RayRow[],
	generation: number,
	projection: Projection = 'balance',
	fog?: Fog,
	chordMode: ChordMode = 'rgb',
): Generator<void, Operator, void> {
	if (hasChromaticChords(rows, chordMode))
		return yield* chromaticOperatorSteps(set, rows, generation, projection, fog, chordMode);
	const pacer = new Pacer();
	const n = set.patches.length;
	const area = coveredArea(set, rows);
	const counts: Map<number, number>[] = [];
	for (const row of rows) {
		counts.push(countRow(row, fog, chordMode));
		if (pacer.did(row.cast)) yield;
	}
	const raw = (i: number, j: number) => {
		const row = rows[i]!;
		return row.accepted ? (counts[i]!.get(j) ?? 0) / row.accepted : 0;
	};
	const observed = Float64Array.from(counts, (c, i) => {
		let hits = 0;
		for (const v of c.values()) hits += v;
		return rows[i]!.accepted ? hits / rows[i]!.accepted : 0;
	});
	const neighbours: Map<number, number>[] = Array.from({ length: n }, () => new Map());
	for (let i = 0; i < n; i++) {
		for (const j of counts[i]!.keys()) {
			if (neighbours[i]!.has(j)) continue;
			const s = 0.5 * (area[i]! * raw(i, j) + area[j]! * raw(j, i));
			neighbours[i]!.set(j, s);
			neighbours[j]!.set(i, s);
		}
		if (pacer.did(2 * counts[i]!.size)) yield;
	}
	const available = Float64Array.from(area, (a, i) => a * observed[i]!);
	const scale = new Float64Array(n).fill(1);
	let balanceSweeps = 0;
	if (projection === 'balance')
		for (; balanceSweeps < 500; balanceSweeps++) {
			let deviation = 0;
			for (let i = 0; i < n; i++) {
				let sum = 0;
				for (const [j, s] of neighbours[i]!) sum += s * scale[j]!;
				if (!(sum > 0)) continue;
				const factor = available[i]! > 0 ? Math.sqrt(available[i]! / (scale[i]! * sum)) : 0;
				deviation = Math.max(deviation, Math.abs(factor - 1));
				scale[i] *= factor;
				if (pacer.did(neighbours[i]!.size)) yield;
			}
			if (deviation < 1e-12) break;
		}
	const balanced: Map<number, number>[] = [];
	for (let i = 0; i < n; i++) {
		const out = new Map<number, number>();
		for (const [j, s] of neighbours[i]!) out.set(j, s * scale[i]! * scale[j]!);
		balanced.push(out);
		if (pacer.did(2 * out.size)) yield;
	}
	// Guard: no row gives away more than it observed (exact when balancing converged).
	const c = new Float64Array(n);
	for (let i = 0; i < n; i++) {
		let sum = 0;
		for (const s of balanced[i]!.values()) sum += s;
		c[i] = sum > 0 ? available[i]! / sum : 1;
	}
	const rowPtr = new Int32Array(n + 1);
	for (let i = 0; i < n; i++) rowPtr[i + 1] = rowPtr[i]! + balanced[i]!.size;
	const col = new Int32Array(rowPtr[n]!);
	const value = new Float64Array(rowPtr[n]!);
	const rowSum = new Float64Array(n);
	let projectionMass = 0;
	let rawMass = 0;
	for (let i = 0; i < n; i++) {
		let e = rowPtr[i]!;
		for (const [j, s] of [...balanced[i]!].sort((a, b) => a[0] - b[0])) {
			const scaled = s * Math.min(1, c[i]!, c[j]!);
			const f = area[i]! > 0 ? scaled / area[i]! : 0;
			col[e] = j;
			value[e++] = f;
			rowSum[i] += f;
			projectionMass += Math.abs(scaled - area[i]! * raw(i, j));
			rawMass += area[i]! * raw(i, j);
		}
		if (pacer.did(4 * balanced[i]!.size)) yield;
	}
	return {
		generation,
		n,
		area,
		rowPtr,
		col,
		value,
		rowSum,
		observed,
		projectionMass,
		rawMass,
		projection,
		balanceSweeps,
		bytes: rowPtr.byteLength + col.byteLength + value.byteLength + 3 * n * 8,
	};
}

/**
 * Reciprocity disagreement per row: mean z² of Ai F̂ij − Aj F̂ji over the row's
 * pairs, with Poisson variances. Rows above `threshold` are refined.
 */
export function disagreement(set: PatchSet, rows: readonly RayRow[]): Float64Array {
	const n = set.patches.length;
	const area = coveredArea(set, rows);
	const counts = countRows(rows);
	const out = new Float64Array(n);
	const pairs = new Float64Array(n);
	for (let i = 0; i < n; i++)
		for (const [j, cij] of counts[i]!) {
			if (j < i && counts[j]!.has(i)) continue;
			const cji = counts[j]!.get(i) ?? 0;
			const ni = rows[i]!.accepted;
			const nj = rows[j]!.accepted;
			if (!ni || !nj) continue;
			const a = (area[i]! * cij) / ni;
			const b = (area[j]! * cji) / nj;
			const variance =
				(area[i]! ** 2 * Math.max(cij, 1)) / ni ** 2 + (area[j]! ** 2 * Math.max(cji, 1)) / nj ** 2;
			const z2 = (a - b) ** 2 / variance;
			out[i] += z2;
			out[j] += z2;
			pairs[i]++;
			pairs[j]++;
		}
	for (let i = 0; i < n; i++) out[i] = pairs[i] ? out[i]! / pairs[i]! : 0;
	return out;
}
