/**
 * D4 · diagnostic tree cut on boundary columns.
 *
 * A D2 binary tree is built over the 96 boundary bins. Two projected-flux
 * measures drive the D2 check: the incoming measure A_b·Ω_b / ΣAΩ for forward
 * boundary gathers and the outgoing local-exit measure for the adjoint gather
 * of each boundary column R[:, j] (through plus reflected paths). Through paths
 * T stay explicit and are measured and reported separately.
 *
 * Diagnostic only: the solve always uses the flat columns. A cut is accepted
 * only when its measured errors stay within the D2 bounds and the relative
 * bound stays inside `tolerance`; otherwise the flat response stays in force.
 */
import { buildPatchTree, cutRow, subtreeSums, type PatchTree, type RowCut } from './compress';
import type { FineGraph } from './graph';
import type { LocalBoundaryResponse } from './assembly-boundary';

export type BoundaryCutResult = {
	budget: number;
	bins: number;
	columns: number;
	entriesFlat: number;
	entriesAdjFlat: number;
	entriesCut: number;
	entriesAdjCut: number;
	leafVisits: number;
	constructionMs: number;
	bytes: number;
	incomingMeasure: Float64Array;
	outgoingMeasure: Float64Array;
	/** Forward gather (rows of R over incoming bins): error and D2 bound. */
	rowError: Float64Array;
	rowBound: Float64Array;
	/** Boundary-column adjoint gather (columns of R over outgoing bins). */
	columnError: Float64Array;
	columnBound: Float64Array;
	throughEntries: number;
	throughShare: number;
	throughFlux: Float64Array;
	accepted: boolean;
	reason: string;
};

type Edge = { i: number; j: number; w: number; contiguous: boolean };

function boundaryTree(
	response: LocalBoundaryResponse,
	measureRaw: Float64Array,
): { tree: PatchTree; measure: Float64Array } {
	const B = response.bins.length;
	const total = measureRaw.reduce((a, b) => a + b, 0);
	const measure = measureRaw.map((v) => (total > 0 ? v / total : 1 / B));
	const edges: Edge[] = [];
	const seen = new Set<string>();
	const add = (i: number, j: number, w: number, contiguous: boolean) => {
		if (i === j) return;
		const a = Math.min(i, j);
		const b = Math.max(i, j);
		const key = `${a}|${b}`;
		if (seen.has(key)) return;
		seen.add(key);
		edges.push({ i: a, j: b, w: Math.max(w, 0), contiguous });
	};
	for (let b = 0; b < B; b++) {
		const face = Math.floor(b / 16);
		const rest = b % 16;
		const cell = rest >> 2;
		const q = rest & 3;
		for (let q2 = 0; q2 < 4; q2++) add(b, face * 16 + cell * 4 + q2, 1e-9, true);
		for (const [dx, dy] of [
			[1, 0],
			[0, 1],
			[1, 1],
		] as const) {
			const cx = (cell & 1) + dx;
			const cy = (cell >> 1) + dy;
			if (cx < 2 && cy < 2) add(b, face * 16 + (cx + 2 * cy) * 4 + q, 1e-9, true);
		}
	}
	for (let i = 0; i < B; i++)
		for (let j = i + 1; j < B; j++) {
			const t = Math.max(response.T[i * B + j]!, response.T[j * B + i]!);
			if (t > 0) add(i, j, t * measure[i]!, true);
		}
	const ptr = new Int32Array(B + 1);
	for (const e of edges) {
		ptr[e.i + 1]! += 1;
		ptr[e.j + 1]! += 1;
	}
	for (let i = 0; i < B; i++) ptr[i + 1]! += ptr[i]!;
	const col = new Int32Array(ptr[B]!);
	const exchange = new Float64Array(ptr[B]!);
	const contiguousFlag = new Uint8Array(ptr[B]!);
	const cursor = ptr.slice(0, B);
	for (const e of edges) {
		const a = cursor[e.i]!++;
		col[a] = e.j;
		exchange[a] = e.w;
		contiguousFlag[a] = e.contiguous ? 1 : 0;
		const b = cursor[e.j]!++;
		col[b] = e.i;
		exchange[b] = e.w;
		contiguousFlag[b] = e.contiguous ? 1 : 0;
	}
	const graph: FineGraph = {
		n: B,
		area: measure,
		centroid: new Float64Array(B * 3),
		normal: new Float64Array(B * 3),
		ptr,
		col,
		exchange,
		contiguous: contiguousFlag,
		rowSum: measure,
		role: Array.from({ length: B }, () => null),
		container: Array.from({ length: B }, () => 'boundary'),
		path: Array.from({ length: B }, (_, b) => `bin-${b}`),
		milliseconds: 0,
	};
	return { tree: buildPatchTree(graph), measure };
}

function cutRowsAgainstField(args: {
	tree: PatchTree;
	measure: Float64Array;
	/** Row i over leaves j, supplied by `weight(i,j)`. */
	weight: (i: number, j: number) => number;
	field: Float64Array;
	budget: number;
}): {
	error: number;
	bound: number;
	entriesFlat: number;
	entriesCut: number;
	visits: number;
	cuts: RowCut[];
} {
	const { tree, measure, weight, field, budget } = args;
	const B = measure.length;
	const weighted = new Float64Array(B);
	for (let j = 0; j < B; j++) weighted[j] = measure[j]! * field[j]!;
	const sums = subtreeSums(tree, weighted);
	let error = 0;
	let bound = 0;
	let entriesFlat = 0;
	let entriesCut = 0;
	let visits = 0;
	const cuts: RowCut[] = [];
	for (let i = 0; i < B; i++) {
		const row = new Map<number, number>();
		let flat = 0;
		for (let j = 0; j < B; j++) {
			const v = weight(i, j);
			flat += v * field[j]!;
			if (v > 0) row.set(j, v);
		}
		const cut = cutRow(tree, row, budget);
		cuts.push(cut);
		entriesFlat += row.size;
		entriesCut += cut.nodes.length;
		visits += cut.visits;
		let approx = 0;
		let rowBound = 0;
		for (let k = 0; k < cut.nodes.length; k++) {
			const node = cut.nodes[k]!;
			approx += (cut.mass[k]! / tree.area[node]!) * sums[node]!;
			// D2 node bound: W·TV(p,a) times the field range over its leaves.
			let lo = Infinity;
			let hi = -Infinity;
			const stack = [node];
			while (stack.length) {
				const u = stack.pop()!;
				if (tree.left[u]! < 0) {
					const v = field[tree.patch[u]!]!;
					if (v < lo) lo = v;
					if (v > hi) hi = v;
				} else stack.push(tree.left[u]!, tree.right[u]!);
			}
			if (lo === Infinity) {
				lo = 0;
				hi = 0;
			}
			rowBound += cut.weight[k]! * (hi - lo);
		}
		error = Math.max(error, Math.abs(approx - flat));
		bound = Math.max(bound, rowBound);
	}
	return { error, bound, entriesFlat, entriesCut, visits, cuts };
}

export function cutBoundaryColumns(args: {
	response: LocalBoundaryResponse;
	factor: { R: Float64Array[] };
	/** Incoming boundary radiance B per channel; defaults to a unit field. */
	incomingField?: Float64Array;
	budget: number;
	tolerance?: number;
}): BoundaryCutResult {
	const start = performance.now();
	const { response, factor, budget } = args;
	const B = response.bins.length;
	const incomingRaw = new Float64Array(B);
	const outgoingRaw = new Float64Array(B);
	for (let b = 0; b < B; b++) {
		incomingRaw[b] = response.bins[b]!.area * response.bins[b]!.omega;
		let exit = 0;
		for (let p = 0; p < response.localPatches; p++) exit += response.Qout[b * response.localPatches + p]!;
		outgoingRaw[b] = exit * response.bins[b]!.area * response.bins[b]!.omega;
	}
	const builtIn = boundaryTree(response, incomingRaw);
	const builtOut = boundaryTree(response, outgoingRaw);
	const incomingMeasure = builtIn.measure;
	const outgoingMeasure = builtOut.measure;
	const field =
		args.incomingField ??
		Float64Array.from({ length: B * 3 }, (_, k) => 0.75 + 0.25 * Math.cos((k % B) * 0.19 + Math.floor(k / B)));
	const tolerance = args.tolerance ?? 0.05;
	const rowError = new Float64Array(3);
	const rowBound = new Float64Array(3);
	const columnError = new Float64Array(3);
	const columnBound = new Float64Array(3);
	const throughFlux = new Float64Array(3);
	let entriesFlat = 0;
	let entriesAdjFlat = 0;
	let entriesCut = 0;
	let entriesAdjCut = 0;
	let leafVisits = 0;
	let throughEntries = 0;
	let totalR = 0;
	let totalT = 0;
	let bytes = incomingMeasure.byteLength + outgoingMeasure.byteLength + 512;
	for (let c = 0; c < 3; c++) {
		const R = factor.R[c]!;
		const lin = new Float64Array(B);
		for (let b = 0; b < B; b++) lin[b] = field[b * 3 + c]!;
		const forward = cutRowsAgainstField({
			tree: builtIn.tree,
			measure: incomingMeasure,
			weight: (i, j) => R[i * B + j]!,
			field: lin,
			budget,
		});
		rowError[c] = forward.error;
		rowBound[c] = forward.bound;
		if (c === 0) {
			entriesFlat += forward.entriesFlat;
			entriesCut += forward.entriesCut;
			leafVisits += forward.visits;
		}
		// Outgoing field from the flat boundary gather, then cut each boundary
		// column R[:, j] as a row of the adjoint R^T over outgoing bins.
		const lout = new Float64Array(B);
		for (let i = 0; i < B; i++) {
			let y = 0;
			for (let j = 0; j < B; j++) y += R[i * B + j]! * lin[j]!;
			lout[i] = y;
		}
		const adjoint = cutRowsAgainstField({
			tree: builtOut.tree,
			measure: outgoingMeasure,
			weight: (j, i) => R[i * B + j]!,
			field: lout,
			budget,
		});
		columnError[c] = adjoint.error;
		columnBound[c] = adjoint.bound;
		if (c === 0) {
			entriesAdjFlat += adjoint.entriesFlat;
			entriesAdjCut += adjoint.entriesCut;
			leafVisits += adjoint.visits;
		}
		const T = response.T;
		for (let i = 0; i < B; i++)
			for (let j = 0; j < B; j++) {
				const t = T[i * B + j]!;
				if (t > 0) {
					throughFlux[c]! += t * lin[j]!;
					if (c === 0) throughEntries += 1;
				}
				if (c === 0) {
					totalR += R[i * B + j]!;
					totalT += t;
				}
			}
	}
	const maxError = Math.max(...rowError, ...columnError);
	const maxBound = Math.max(...rowBound, ...columnBound);
	const finite = Number.isFinite(maxError) && Number.isFinite(maxBound);
	const within =
		rowError.every((e, c) => e <= rowBound[c]! + 1e-12) &&
		columnError.every((e, c) => e <= columnBound[c]! + 1e-12);
	const accepted = finite && within && maxBound <= tolerance;
	return {
		budget,
		bins: B,
		columns: B,
		entriesFlat,
		entriesAdjFlat,
		entriesCut,
		entriesAdjCut,
		leafVisits,
		constructionMs: performance.now() - start,
		bytes,
		incomingMeasure,
		outgoingMeasure,
		rowError,
		rowBound,
		columnError,
		columnBound,
		throughEntries,
		throughShare: totalR > 0 ? totalT / totalR : 0,
		throughFlux,
		accepted,
		reason: !finite
			? 'non-finite-cut'
			: !within
				? 'cut-error-exceeds-D2-bound'
				: maxBound > tolerance
					? 'D2-bound-exceeds-tolerance'
					: 'accepted',
	};
}
