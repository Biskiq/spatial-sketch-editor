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
import type { PatchSet, RayRow } from './exchange';

export type Operator = {
	generation: number;
	n: number;
	/** Covered area: geometric area × accepted / cast. */
	area: Float64Array;
	rowPtr: Int32Array;
	col: Int32Array;
	/** F values (row-normalized reciprocal exchange areas). */
	value: Float64Array;
	/** Σj Fij after projection, and the raw hit fraction Σj F̂ij. */
	rowSum: Float64Array;
	observed: Float64Array;
	/** Σ |A F − A F̂| over all entries, and Σ A F̂. */
	projectionMass: number;
	rawMass: number;
	projection: Projection;
	balanceSweeps: number;
	bytes: number;
};

/** Hit counts per (i → j) from retained rows. */
import { rayBeer, type Fog } from '../weather/bounds';
export function countRows(rows: readonly RayRow[], fog?: Fog) {
	return rows.map((row) => {
		const counts = new Map<number, number>();
		for (let k = 0; k < row.cast; k++) {
			const t = row.target[k]!;
			if (t >= 0) counts.set(t, (counts.get(t) ?? 0) + row.weight[k]! * rayBeer(fog, row, k));
		}
		return counts;
	});
}

export function coveredArea(set: PatchSet, rows: readonly RayRow[]) {
	return Float64Array.from(set.patches, (patch, i) => {
		const row = rows[i]!;
		return row.cast ? (patch.area * row.accepted) / row.cast : patch.area;
	});
}

export type Projection = 'clamp' | 'balance';

export function buildOperator(
	set: PatchSet,
	rows: readonly RayRow[],
	generation: number,
	projection: Projection = 'balance',
	fog?: Fog,
): Operator {
	const n = set.patches.length;
	const area = coveredArea(set, rows);
	const counts = countRows(rows, fog);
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
	for (let i = 0; i < n; i++)
		for (const j of counts[i]!.keys()) {
			if (neighbours[i]!.has(j)) continue;
			const s = 0.5 * (area[i]! * raw(i, j) + area[j]! * raw(j, i));
			neighbours[i]!.set(j, s);
			neighbours[j]!.set(i, s);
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
			}
			if (deviation < 1e-12) break;
		}
	const balanced = neighbours.map((row, i) => {
		const out = new Map<number, number>();
		for (const [j, s] of row) out.set(j, s * scale[i]! * scale[j]!);
		return out;
	});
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
