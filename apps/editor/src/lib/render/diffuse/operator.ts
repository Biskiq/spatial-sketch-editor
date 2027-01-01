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
 *   applies the clamp as a guard wherever balancing did not converge. `balance` in the
 *   result says which parts did, and proves why the others cannot (see balance.ts).
 * The mass moved by projection is recorded. Empty rows stay empty (ai = 0 ⇒ si = 0).
 * F = S / A is frozen for one solve; new rays make a new generation.
 */
import { createSliceClock, drainSteps, runCooperativeSteps } from '../optics/cooperative';
import { balanceSteps, exchanged, type BalanceReport } from './balance';
import { Pacer } from './pacer';
import { rayBeer, type Fog } from '../weather/bounds';
import {
	chordModeScalar,
	chordModeWeight,
	hasChromaticChords,
	WEIGHT_STEP,
	type ChordMode,
	type PatchSet,
	type RayRow,
} from './exchange';
import type { SummedRows } from './resident-exchange';
import type { HeldLinks, OwnLinks } from './resident-rays';

/** Exchange rays that the host holds, or what those on the device add up to. */
export type ExchangeRows = readonly RayRow[] | SummedRows;
const isSummed = (rows: ExchangeRows): rows is SummedRows => 'patchAt' in rows;
/** How many rays of each row count. */
const countsOf = (rows: ExchangeRows): readonly { cast: number; accepted: number }[] =>
	isSummed(rows) ? rows.rows : rows;

/** What is known of an operator without its entries. */
type Totals = {
	generation: number;
	n: number;
	/** Covered area: geometric area × accepted / cast. */
	area: Float64Array;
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
	/** How each part of the exchange balanced, per channel. Empty for `clamp`. */
	balance: readonly BalanceReport[];
	/** What the device did, where it assembled and balanced this. `balance` then has what it left. */
	device?: Pick<OwnLinks, 'steps' | 'off' | 'proof' | 'host' | 'keptRows'>;
	bytes: number;
};
export type Operator = Totals & {
	rowPtr: Int32Array;
	col: Int32Array;
	/** F values (row-normalized reciprocal exchange areas), RGB mean when chromatic. */
	value: Float64Array;
	/** Per-entry F for each channel when a chromatic chord is present. */
	valueRgb?: Float64Array;
	/**
	 * Where the entries are not those of the balance in 64 bits: the logarithm of each is within the
	 * sum of this for its patches of that, three colours each. A bound of the light counts it in.
	 */
	off?: Float64Array;
};
/** An operator whose entries stay on the device that assembled it. */
export type HeldOperator = Totals & {
	readonly nonzeros: number;
	readonly links: HeldLinks;
	/** `OwnLinks.parts` */
	readonly parts: Uint32Array;
};
export type AnyOperator = Operator | HeldOperator;
export const isHeld = (op: AnyOperator): op is HeldOperator => 'links' in op;

/** Per-channel F for one operator entry (falls back to the neutral scalar). */
export const operatorValue = (op: Operator, e: number, channel: number) =>
	op.valueRgb ? op.valueRgb[e * 3 + channel]! : op.value[e]!;
export const operatorRowSum = (op: AnyOperator, i: number, channel: number) =>
	op.rowSumRgb ? op.rowSumRgb[i * 3 + channel]! : op.rowSum[i]!;
export const operatorObserved = (op: AnyOperator, i: number, channel: number) =>
	op.observedRgb ? op.observedRgb[i * 3 + channel]! : op.observed[i]!;

/** Hit counts per (i → j) from retained rows. */
export function countRows(rows: readonly RayRow[], fog?: Fog, chordMode: ChordMode = 'rgb') {
	return rows.map((row) => countRow(row, fog, chordMode));
}

const countSums = ({ ptr, col, value }: Hits) =>
	Array.from(
		{ length: ptr.length - 1 },
		(_, i) =>
			new Map(
				Array.from({ length: ptr[i + 1]! - ptr[i]! }, (_, e) => [
					col[ptr[i]! + e]!,
					value[0]![ptr[i]! + e]!,
				]),
			),
	);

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

export function coveredArea(set: PatchSet, exchange: ExchangeRows) {
	const rows = countsOf(exchange);
	return Float64Array.from(set.patches, (patch, i) => {
		const row = rows[i]!;
		return row.cast ? (patch.area * row.accepted) / row.cast : patch.area;
	});
}

export type Projection = 'clamp' | 'balance';

/** Directed hit weights in compressed rows; `value[c]` holds channel `c`. */
type Hits = { ptr: Int32Array; col: Int32Array; value: Float64Array[] };

/**
 * A weight that glass takes a share of, in whole steps like every other: what adds them up in 32
 * bits then has the same sums.
 */
export const shared = (weight: number, share: number) =>
	share === 1
		? weight
		: Math.floor(
				Math.fround(Math.fround(Math.fround(weight / WEIGHT_STEP) * Math.fround(share)) + 0.5),
			) * WEIGHT_STEP;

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
			if (channels === 1) value[0]![e]! += shared(base, chordModeScalar(row, k, chordMode));
			else
				for (let c = 0; c < 3; c++) {
					const w = shared(base, chordModeWeight(row, k, c as 0 | 1 | 2, chordMode));
					if (w > 0) value[c]![e]! += w;
				}
		}
		ptr[i + 1] = used;
		if (pacer.did(row.cast)) yield;
	}
	return { ptr, col: col.subarray(0, used), value: value.map((v) => v.subarray(0, used)) };
}

/** Whether the light of a patch comes to another in a colour that glass gave it. */
export const chromaticSums = ({ rows }: SummedRows): boolean =>
	rows.some(({ chunks }) =>
		chunks.some(({ sums }) =>
			sums.dimmed.some(
				({ seat, left: [r, g, b] }) =>
					seat >= 0 && (Math.fround(r) !== Math.fround(g) || Math.fround(g) !== Math.fround(b)),
			),
		),
	);
/** Whether any light passes glass from patch to patch. */
export const dimmedSums = ({ rows }: SummedRows): boolean =>
	rows.some(({ chunks }) => chunks.some(({ sums }) => sums.dimmed.some(({ seat }) => seat >= 0)));

/** `hitSteps` of rays that the device added up. */
function* summedSteps(
	{ rows, patchAt }: SummedRows,
	channels: 1 | 3,
	foggy: boolean,
	pacer: Pacer,
): Generator<void, Hits, void> {
	const n = rows.length;
	let most = 0;
	for (const { chunks } of rows)
		for (const { sums } of chunks) most += sums.seats.length + sums.dimmed.length;
	const ptr = new Int32Array(n + 1);
	const col = new Int32Array(most);
	const value = Array.from({ length: channels }, () => new Float64Array(most));
	const seenBy = new Int32Array(n).fill(-1);
	const slot = new Int32Array(n);
	let used = 0;
	for (let i = 0; i < n; i++) {
		const start = used;
		const slotOf = (seat: number) => {
			const t = patchAt[seat]!;
			if (t < 0) throw new RangeError('exchange-place');
			if (seenBy[t] !== i) {
				seenBy[t] = i;
				slot[t] = used;
				col[used++] = t;
			}
			return slot[t]!;
		};
		const { chunks, weigh } = rows[i]!;
		for (const { from, sums } of chunks) {
			for (const [e, seat] of sums.seats.entries()) {
				const at = slotOf(seat);
				const weight = (foggy ? sums.through : sums.hits)[e]! * WEIGHT_STEP;
				for (const own of value) own[at]! += weight;
			}
			for (const { seat, left, k } of sums.dimmed) {
				if (seat < 0) continue;
				const ray = weigh(from + k);
				const base = foggy ? ray.through : ray.weight;
				const at = slotOf(seat);
				const [r, g, b] = left.map(Math.fround) as [number, number, number];
				if (channels === 1) value[0]![at]! += shared(base, (r + g + b) / 3);
				else for (const [c, w] of [r, g, b].entries()) value[c]![at]! += shared(base, w);
			}
		}
		ptr[i + 1] = used;
		if (pacer.did(used - start)) yield;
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
	rows: ExchangeRows,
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
	rows: ExchangeRows,
	generation: number,
	projection: Projection = 'balance',
	fog?: Fog,
	chordMode: ChordMode = 'rgb',
): Generator<void, Operator, void> {
	const summed = isSummed(rows);
	const channels = (summed ? chromaticSums(rows) : hasChromaticChords(rows, chordMode)) ? 3 : 1;
	const pacer = new Pacer();
	const n = set.patches.length;
	const area = coveredArea(set, rows);
	const hits = summed
		? yield* summedSteps(rows, channels, true, pacer)
		: yield* hitSteps(rows, channels, fog, chordMode, pacer);
	const from = yield* transposeSteps(hits, pacer);
	const to = yield* transposeSteps(from, pacer);
	const share = Float64Array.from(countsOf(rows), (row) => (row.accepted ? 1 / row.accepted : 0));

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
	const balance: BalanceReport[] = [];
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
		const balanced =
			projection === 'balance'
				? yield* balanceSteps({ n, rowPtr, col, mean, available }, pacer)
				: null;
		const scaled = (e: number, i: number) =>
			balanced ? exchanged(balanced, mean[e]!, i, col[e]!) : mean[e]!;
		if (balanced) {
			balanceSweeps = Math.max(balanceSweeps, balanced.sweeps);
			balance.push(balanced.report);
		}
		// Guard: no row gives away more than it observed (exact when balancing converged).
		const clamp = new Float64Array(n);
		for (let i = 0; i < n; i++) {
			let sum = 0;
			for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) sum += scaled(e, i);
			clamp[i] = sum > 0 ? available[i]! / sum : 1;
			if (pacer.did(rowPtr[i + 1]! - rowPtr[i]!)) yield;
		}
		for (let i = 0; i < n; i++) {
			let given = 0;
			for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) {
				const j = col[e]!;
				const gives = scaled(e, i) * Math.min(1, clamp[i]!, clamp[j]!);
				const f = area[i]! > 0 ? gives / area[i]! : 0;
				value[e]! += f / channels;
				rowSum[i]! += f / channels;
				if (valueRgb) valueRgb[e * 3 + c] = f;
				if (rowSumRgb) rowSumRgb[i * 3 + c]! += f;
				projectionMass += Math.abs(gives - own[e]!);
				rawMass += own[e]!;
				given += gives;
			}
			const part = balanced?.report.member[i] ?? -1;
			if (part >= 0) balanced!.report.components[part]!.missing += available[i]! - given;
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
		balance,
		bytes:
			rowPtr.byteLength +
			col.byteLength +
			value.byteLength +
			3 * n * 8 +
			balance.reduce((sum, { member }) => sum + member.byteLength, 0) +
			// The solve weight kept with the operator, with the ρ and withheld patches it holds for.
			(6 * 8 + 1) * n +
			(valueRgb?.byteLength ?? 0) +
			(rowSumRgb?.byteLength ?? 0) +
			(observedRgb?.byteLength ?? 0),
	};
}

/** The operator of what the device assembled. Both directions of a link give the same area. */
export function operatorOfLinks(
	set: PatchSet,
	exchange: SummedRows,
	generation: number,
	links: OwnLinks,
): HeldOperator {
	const { count, rows, parts, steps, off, proof, host, keptRows, components, held } = links;
	const n = set.patches.length;
	const channels = chromaticSums(exchange) ? 3 : 1;
	const area = coveredArea(set, exchange);
	const rowSum = new Float64Array(n);
	const rowSumRgb = channels === 3 ? new Float64Array(3 * n) : null;
	const observed = new Float64Array(n);
	const observedRgb = channels === 3 ? new Float64Array(3 * n) : null;
	let projectionMass = 0;
	let rawMass = 0;
	for (let i = 0; i < n; i++)
		for (let c = 0; c < channels; c++) {
			const share = (at: number) => (area[i]! > 0 ? rows[12 * i + at + c]! / area[i]! : 0);
			rowSum[i]! += share(0) / channels;
			if (rowSumRgb) rowSumRgb[3 * i + c] = share(0);
			observed[i]! += share(8) / channels;
			if (observedRgb) observedRgb[3 * i + c] = share(8);
			projectionMass += rows[12 * i + 4 + c]!;
			rawMass += rows[12 * i + 8 + c]!;
		}
	return {
		generation,
		n,
		nonzeros: count,
		area,
		links: held,
		parts,
		rowSum,
		...(rowSumRgb ? { rowSumRgb } : {}),
		observed,
		...(observedRgb ? { observedRgb } : {}),
		projectionMass,
		rawMass,
		projection: 'balance',
		balanceSweeps: steps,
		balance: Array.from({ length: channels }, (_, c) => ({
			closed: 0,
			components: components.filter(({ channel }) => channel === c),
			member: new Int32Array(0),
		})),
		device: { steps, off, proof, host, keptRows },
		bytes:
			3 * n * 8 + parts.byteLength + (rowSumRgb?.byteLength ?? 0) + (observedRgb?.byteLength ?? 0),
	};
}

/** The operator with its entries, for who needs them on the host; `null` where they are gone. */
export async function operatorRows(op: AnyOperator): Promise<Operator | null> {
	if (!isHeld(op)) return op;
	const read = await op.links.rows();
	if (!read) return null;
	return (await runCooperativeSteps(entriesSteps(op, read), createSliceClock()))!.value;
}

/** Links between two pauses. */
const ENTRIES_STEP = 4096;

function* entriesSteps(
	op: HeldOperator,
	read: NonNullable<Awaited<ReturnType<HeldLinks['rows']>>>,
): Generator<void, Operator | null, void> {
	const { links, nonzeros, parts, ...totals } = op;
	const { n, area } = op;
	const { ends, gives } = read;
	if (ends.length % 2 !== 0) return null;
	const actual = ends.length >>> 1;
	if (actual !== nonzeros || gives.length < 4 * actual || read.off.length < 4 * n) return null;
	const off = new Float64Array(3 * n);
	for (let k = 0; k < off.length; k++) {
		const own = read.off[4 * Math.floor(k / 3) + (k % 3)]!;
		if (!Number.isFinite(own)) return null;
		off[k] = own;
	}
	yield;
	const rowPtr = new Int32Array(n + 1);
	const col = new Int32Array(actual);
	const value = new Float64Array(actual);
	const channels = op.rowSumRgb ? 3 : 1;
	const valueRgb = channels === 3 ? new Float64Array(3 * actual) : null;
	const rowSum = new Float64Array(n);
	const rowSumRgb = channels === 3 ? new Float64Array(3 * n) : null;
	let prevRow = 0;
	for (let e = 0; e < actual; e++) {
		const i = ends[2 * e]!;
		const j = ends[2 * e + 1]!;
		if (i < prevRow || i >= n || j >= n) return null;
		prevRow = i;
		if (e % ENTRIES_STEP === 0) yield;
		rowPtr[i + 1]!++;
		col[e] = j;
		for (let c = 0; c < channels; c++) {
			const g = gives[4 * e + c]!;
			if (!Number.isFinite(g) || g < 0) return null;
			const f = area[i]! > 0 ? g / area[i]! : 0;
			value[e]! += f / channels;
			rowSum[i]! += f / channels;
			if (valueRgb) valueRgb[3 * e + c] = f;
			if (rowSumRgb) rowSumRgb[3 * i + c]! += f;
		}
	}
	for (let i = 0; i < n; i++) rowPtr[i + 1]! += rowPtr[i]!;
	return {
		...totals,
		rowPtr,
		col,
		value,
		...(valueRgb ? { valueRgb } : {}),
		off,
		rowSum,
		...(rowSumRgb ? { rowSumRgb } : {}),
		bytes:
			op.bytes +
			rowPtr.byteLength +
			col.byteLength +
			value.byteLength +
			off.byteLength +
			(6 * 8 + 1) * n +
			(valueRgb?.byteLength ?? 0),
	};
}

/**
 * Reciprocity disagreement per row: mean z² of Ai F̂ij − Aj F̂ji over the row's
 * pairs, with Poisson variances. Rows above `threshold` are refined.
 */
export function disagreement(set: PatchSet, exchange: ExchangeRows): Float64Array {
	const rows = countsOf(exchange);
	const n = set.patches.length;
	const area = coveredArea(set, exchange);
	const counts = isSummed(exchange)
		? countSums(drainSteps(summedSteps(exchange, 1, false, new Pacer())))
		: countRows(exchange);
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
