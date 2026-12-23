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
const ENTRIES_PER_PAUSE = 16_384;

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

/** Directed hit weights in compressed rows; `value[c]` holds channel `c`. */
type Hits = { ptr: Int32Array; col: Int32Array; value: Float64Array[] };

/** Weights per (i → j), in the order each target is first hit. */
function* hitSteps(
	rows: readonly RayRow[],
	channels: 1 | 3,
	fog: Fog | undefined,
	chordMode: ChordMode,
	pacer: Pacer,
): Generator<void, Hits, void> {
	const n = rows.length;
	let casts = 0;
	for (const row of rows) casts += row.cast;
	const ptr = new Int32Array(n + 1);
	const col = new Int32Array(casts);
	const value = Array.from({ length: channels }, () => new Float64Array(casts));
	const seenBy = new Int32Array(n).fill(-1);
	const slot = new Int32Array(n);
	let used = 0;
	for (let i = 0; i < n; i++) {
		const row = rows[i]!;
		for (let k = 0; k < row.cast; k++) {
			const t = row.target[k]!;
			if (t < 0) continue;
			const base = row.weight[k]! * rayBeer(fog, row, k);
			if (seenBy[t] !== i) {
				seenBy[t] = i;
				slot[t] = used;
				col[used++] = t;
			}
			const e = slot[t]!;
			if (channels === 1) value[0]![e]! += base * chordModeScalar(row, k, chordMode);
			else
				for (let c = 0; c < 3; c++) {
					const w = base * chordModeWeight(row, k, c as 0 | 1 | 2, chordMode);
					if (w > 0) value[c]![e]! += w;
				}
		}
		ptr[i + 1] = used;
		if (pacer.did(row.cast)) yield;
	}
	return { ptr, col: col.subarray(0, used), value: value.map((v) => v.subarray(0, used)) };
}

/** Rows and columns exchanged. Its rows come out in ascending column order. */
function* transposeSteps(hits: Hits, pacer: Pacer): Generator<void, Hits, void> {
	const n = hits.ptr.length - 1;
	const ptr = new Int32Array(n + 1);
	for (const j of hits.col) ptr[j + 1]!++;
	for (let i = 0; i < n; i++) ptr[i + 1]! += ptr[i]!;
	const next = ptr.slice(0, n);
	const col = new Int32Array(hits.col.length);
	const value = hits.value.map((v) => new Float64Array(v.length));
	for (let i = 0; i < n; i++) {
		for (let e = hits.ptr[i]!; e < hits.ptr[i + 1]!; e++) {
			const at = next[hits.col[e]!]!++;
			col[at] = i;
			for (let c = 0; c < value.length; c++) value[c]![at] = hits.value[c]![e]!;
		}
		if (pacer.did(hits.ptr[i + 1]! - hits.ptr[i]!)) yield;
	}
	return { ptr, col, value };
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
	const channels = hasChromaticChords(rows, chordMode) ? 3 : 1;
	const pacer = new Pacer();
	const n = set.patches.length;
	const area = coveredArea(set, rows);
	const from = yield* transposeSteps(yield* hitSteps(rows, channels, fog, chordMode, pacer), pacer);
	const to = yield* transposeSteps(from, pacer);
	const share = Float64Array.from(rows, (row) => (row.accepted ? 1 / row.accepted : 0));

	// Every pair either side observed, with A F̂ of row i kept beside the symmetric mean.
	const rowPtr = new Int32Array(n + 1);
	const pairs = new Int32Array(from.col.length + to.col.length);
	const areas = Array.from({ length: channels }, () => ({
		mean: new Float64Array(pairs.length),
		own: new Float64Array(pairs.length),
	}));
	let used = 0;
	for (let i = 0; i < n; i++) {
		let e = to.ptr[i]!;
		let f = from.ptr[i]!;
		const eEnd = to.ptr[i + 1]!;
		const fEnd = from.ptr[i + 1]!;
		while (e < eEnd || f < fEnd) {
			const a = e < eEnd ? to.col[e]! : n;
			const b = f < fEnd ? from.col[f]! : n;
			const j = Math.min(a, b);
			let any = false;
			for (let c = 0; c < channels; c++) {
				const own = a === j ? area[i]! * to.value[c]![e]! * share[i]! : 0;
				const other = b === j ? area[j]! * from.value[c]![f]! * share[j]! : 0;
				areas[c]!.own[used] = own;
				areas[c]!.mean[used] = 0.5 * (own + other);
				any ||= own + other > 0;
			}
			if (any) pairs[used++] = j;
			if (a === j) e++;
			if (b === j) f++;
		}
		rowPtr[i + 1] = used;
		if (pacer.did(2 * (rowPtr[i + 1]! - rowPtr[i]!))) yield;
	}
	const col = pairs.slice(0, used);

	const value = new Float64Array(used);
	const valueRgb = channels === 3 ? new Float64Array(used * 3) : null;
	const rowSum = new Float64Array(n);
	const rowSumRgb = channels === 3 ? new Float64Array(n * 3) : null;
	const observed = new Float64Array(n);
	const observedRgb = channels === 3 ? new Float64Array(n * 3) : null;
	let balanceSweeps = 0;
	let projectionMass = 0;
	let rawMass = 0;
	for (let c = 0; c < channels; c++) {
		const { mean, own } = areas[c]!;
		const available = new Float64Array(n);
		for (let i = 0; i < n; i++) {
			let hits = 0;
			for (let e = to.ptr[i]!; e < to.ptr[i + 1]!; e++) hits += to.value[c]![e]!;
			const seen = hits * share[i]!;
			available[i] = area[i]! * seen;
			observed[i]! += seen / channels;
			if (observedRgb) observedRgb[i * 3 + c] = seen;
		}
		const scale = new Float64Array(n).fill(1);
		if (projection === 'balance') {
			let sweeps = 0;
			for (; sweeps < 500; sweeps++) {
				let deviation = 0;
				for (let i = 0; i < n; i++) {
					const end = rowPtr[i + 1]!;
					let sum = 0;
					for (let e = rowPtr[i]!; e < end; e++) sum += mean[e]! * scale[col[e]!]!;
					if (!(sum > 0)) continue;
					const factor = available[i]! > 0 ? Math.sqrt(available[i]! / (scale[i]! * sum)) : 0;
					deviation = Math.max(deviation, Math.abs(factor - 1));
					scale[i]! *= factor;
					if (pacer.did((end - rowPtr[i]!) >> 2)) yield;
				}
				if (deviation < 1e-12) break;
			}
			balanceSweeps = Math.max(balanceSweeps, sweeps);
		}
		// Guard: no row gives away more than it observed (exact when balancing converged).
		const clamp = new Float64Array(n);
		for (let i = 0; i < n; i++) {
			let sum = 0;
			for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++)
				sum += mean[e]! * scale[i]! * scale[col[e]!]!;
			clamp[i] = sum > 0 ? available[i]! / sum : 1;
			if (pacer.did(rowPtr[i + 1]! - rowPtr[i]!)) yield;
		}
		for (let i = 0; i < n; i++) {
			for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) {
				const j = col[e]!;
				const scaled = mean[e]! * scale[i]! * scale[j]! * Math.min(1, clamp[i]!, clamp[j]!);
				const f = area[i]! > 0 ? scaled / area[i]! : 0;
				value[e]! += f / channels;
				rowSum[i]! += f / channels;
				if (valueRgb) valueRgb[e * 3 + c] = f;
				if (rowSumRgb) rowSumRgb[i * 3 + c]! += f;
				projectionMass += Math.abs(scaled - own[e]!);
				rawMass += own[e]!;
			}
			if (pacer.did(rowPtr[i + 1]! - rowPtr[i]!)) yield;
		}
	}
	return {
		generation,
		n,
		area,
		rowPtr,
		col,
		value,
		...(valueRgb ? { valueRgb } : {}),
		rowSum,
		...(rowSumRgb ? { rowSumRgb } : {}),
		observed,
		...(observedRgb ? { observedRgb } : {}),
		projectionMass,
		rawMass,
		projection,
		balanceSweeps,
		bytes:
			rowPtr.byteLength +
			col.byteLength +
			value.byteLength +
			3 * n * 8 +
			// The solve weight kept with the operator, with the ρ and withheld patches it holds for.
			(6 * 8 + 1) * n +
			(valueRgb?.byteLength ?? 0) +
			(rowSumRgb?.byteLength ?? 0) +
			(observedRgb?.byteLength ?? 0),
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
