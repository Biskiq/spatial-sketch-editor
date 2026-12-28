/**
 * D2 · guarded multigrid on D1's frozen fine exchange operator.
 *
 * The coarse operator is compared against an independently assembled dense
 * Galerkin reference; the correction guard is checked against an independent
 * line search on the frozen fine matrix; cache identity, hierarchy
 * construction, compression diagnostics and production engine arms follow.
 */
import type { Material } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import {
	approximateMatvec,
	applyFine,
	buildPatchTree,
	buildPlan,
	cutBound,
	cutRow,
	type PatchTree,
} from '$lib/render/diffuse/compress';
import {
	FactorCache,
	buildCoarseOperator,
	digest,
	factorKey,
	solveCoarse,
} from '$lib/render/diffuse/coarse';
import { cloneHierarchy, splitDipoles } from '$lib/render/diffuse/dipole';
import type { FineGraph } from '$lib/render/diffuse/graph';
import { ARMS, buildHierarchy, type Arm, type Level } from '$lib/render/diffuse/hierarchy';
import { Multigrid, areaNorm } from '$lib/render/diffuse/multigrid';
import type { Operator } from '$lib/render/diffuse/operator';
import { residual, solve, sweep } from '$lib/render/diffuse/solve';
import type { DiffuseOptions, DiffuseSources } from '$lib/render/diffuse/types';
import { card, group, lambert, sealedRoom } from './fixtures';
import { opticalWorld } from './world';

type V3 = [number, number, number];

function operatorOf(areas: readonly number[], S: readonly (readonly number[])[]): Operator {
	const n = areas.length;
	const rows: { col: number; f: number }[][] = Array.from({ length: n }, () => []);
	const rowSum = new Float64Array(n);
	for (let i = 0; i < n; i++)
		for (let j = 0; j < n; j++) {
			const f = i === j ? 0 : (S[i]?.[j] ?? 0) / areas[i]!;
			if (!(f > 0)) continue;
			rows[i]!.push({ col: j, f });
			rowSum[i]! += f;
		}
	const rowPtr = new Int32Array(n + 1);
	for (let i = 0; i < n; i++) rowPtr[i + 1] = rowPtr[i]! + rows[i]!.length;
	const col = new Int32Array(rowPtr[n]!);
	const value = new Float64Array(rowPtr[n]!);
	rows.forEach((row, i) => row.forEach((e, k) => {
		col[rowPtr[i]! + k] = e.col;
		value[rowPtr[i]! + k] = e.f;
	}));
	return {
		generation: 1, n, area: Float64Array.from(areas), rowPtr, col, value, rowSum,
		observed: Float64Array.from(rowSum), projectionMass: 0, rawMass: 0,
		balance: [],
		projection: 'balance', balanceSweeps: 0, bytes: 0,
	};
}

type GraphInput = {
	areas: readonly number[];
	S?: readonly (readonly number[])[];
	contiguous?: readonly (readonly [number, number])[];
	normals?: readonly V3[];
	centroids?: readonly V3[];
	roles?: readonly (string | null)[];
	containers?: readonly string[];
	paths?: readonly string[];
};

function graphOf(input: GraphInput): FineGraph {
	const n = input.areas.length;
	const pairs = new Map<number, { s: number; c: boolean }>();
	for (let i = 0; i < n; i++)
		for (let j = i + 1; j < n; j++) {
			const s = Math.max(input.S?.[i]?.[j] ?? 0, input.S?.[j]?.[i] ?? 0);
			if (s > 0) pairs.set(i * n + j, { s, c: false });
		}
	for (const [i, j] of input.contiguous ?? []) {
		const key = Math.min(i, j) * n + Math.max(i, j);
		const entry = pairs.get(key) ?? { s: 0, c: false };
		entry.c = true;
		pairs.set(key, entry);
	}
	const sorted = [...pairs.entries()].sort((a, b) => a[0] - b[0]);
	const ptr = new Int32Array(n + 1);
	const col = new Int32Array(sorted.length * 2);
	const exchange = new Float64Array(sorted.length * 2);
	const contiguous = new Uint8Array(sorted.length * 2);
	for (const [key] of sorted) {
		const i = Math.floor(key / n);
		const j = key - i * n;
		ptr[i + 1]!++;
		ptr[j + 1]!++;
	}
	for (let i = 0; i < n; i++) ptr[i + 1]! += ptr[i]!;
	const cursor = Int32Array.from(ptr.subarray(0, n));
	for (const [key, value] of sorted) {
		const i = Math.floor(key / n);
		const j = key - i * n;
		for (const [x, y] of [[i, j], [j, i]] as const) {
			const e = cursor[x]!;
			col[e] = y;
			exchange[e] = value.s;
			contiguous[e] = value.c ? 1 : 0;
			cursor[x]!++;
		}
	}
	const rowSum = new Float64Array(n);
	for (let i = 0; i < n; i++)
		for (let k = ptr[i]!; k < ptr[i + 1]!; k++) rowSum[i]! += exchange[k]! / input.areas[i]!;
	return {
		n, area: Float64Array.from(input.areas),
		centroid: Float64Array.from(Array.from({ length: n }, (_, i) => input.centroids?.[i] ?? [i, 0, 0]).flat()),
		normal: Float64Array.from(Array.from({ length: n }, (_, i) => input.normals?.[i] ?? [0, 1, 0]).flat()),
		ptr, col, exchange, contiguous, rowSum,
		role: input.roles ?? Array.from({ length: n }, () => null),
		container: input.containers ?? Array.from({ length: n }, (_, i) => `path:m${i}`),
		path: input.paths ?? Array.from({ length: n }, (_, i) => `m${i}`),
		milliseconds: 0,
	};
}

function levelOf(pool: readonly number[], areas: ArrayLike<number>): Level {
	const count = Math.max(0, ...pool) + 1;
	const members: number[][] = Array.from({ length: count }, () => []);
	pool.forEach((g, i) => members[g]!.push(i));
	return {
		finePool: Int32Array.from(pool),
		count,
		area: Float64Array.from({ length: count }, (_, g) =>
			members[g]!.reduce((sum, i) => sum + areas[i]!, 0),
		),
		centroid: new Float64Array(3 * count),
		normal: new Float64Array(3 * count),
		seed: Array.from({ length: count }, () => ''),
		members: members.map((list) => Int32Array.from(list)),
		ptr: new Int32Array(count + 1),
		col: new Int32Array(0),
		exchange: new Float64Array(0),
	};
}

function treeOf(leaves: readonly number[], areas: readonly number[]): PatchTree {
	const n = leaves.length;
	const nodeCount = Math.max(1, 2 * n - 1);
	const left = new Int32Array(nodeCount).fill(-1);
	const right = new Int32Array(nodeCount).fill(-1);
	const parent = new Int32Array(nodeCount).fill(-1);
	const area = new Float64Array(nodeCount);
	const patch = new Int32Array(nodeCount).fill(-1);
	const leafOf = new Int32Array(Math.max(0, ...leaves) + 1).fill(-1);
	leaves.forEach((patchIndex, i) => {
		area[i] = areas[patchIndex]!;
		patch[i] = patchIndex;
		leafOf[patchIndex] = i;
	});
	let next = n;
	const build = (lo: number, hi: number): number => {
		if (hi - lo === 1) return lo;
		const mid = lo + Math.floor((hi - lo) / 2);
		const a = build(lo, mid);
		const b = build(mid, hi);
		const id = next++;
		left[id] = a; right[id] = b; parent[a] = id; parent[b] = id;
		area[id] = area[a]! + area[b]!;
		return id;
	};
	if (n > 0) build(0, n);
	return { leaves: n, nodeCount: next, left, right, parent, area, patch, leafOf };
}

function solveDense(matrix: readonly (readonly number[])[], rhs: readonly number[]): number[] {
	const n = matrix.length;
	const rows = matrix.map((row, i) => [...row, rhs[i]!]);
	for (let k = 0; k < n; k++) {
		let pivot = k;
		for (let i = k + 1; i < n; i++)
			if (Math.abs(rows[i]![k]!) > Math.abs(rows[pivot]![k]!)) pivot = i;
		[rows[k], rows[pivot]] = [rows[pivot]!, rows[k]!];
		const diagonal = rows[k]![k]!;
		for (let j = k; j <= n; j++) rows[k]![j]! /= diagonal;
		for (let i = 0; i < n; i++) {
			if (i === k) continue;
			const factor = rows[i]![k]!;
			for (let j = k; j <= n; j++) rows[i]![j]! -= factor * rows[k]![j]!;
		}
	}
	return rows.map((row) => row[n]!);
}

function applyDense(matrix: readonly (readonly number[])[], x: readonly number[]): number[] {
	return matrix.map((row) => row.reduce((sum, a, j) => sum + a * x[j]!, 0));
}

function galerkin(
	op: Operator,
	rho: Float64Array,
	pool: readonly number[],
	{ skipInternal = false }: { skipInternal?: boolean } = {},
): { count: number; mass: number[]; dense: number[][][] } {
	const count = Math.max(-1, ...pool) + 1;
	const mass = new Array<number>(count).fill(0);
	for (let i = 0; i < op.n; i++) mass[pool[i]!]! += op.area[i]!;
	const dense: number[][][] = [];
	for (let c = 0; c < 3; c++) {
		const matrix: number[][] = Array.from({ length: count }, () =>
			new Array<number>(count).fill(0),
		);
		for (let i = 0; i < op.n; i++) {
			const row = pool[i]!;
			matrix[row]![row]! += op.area[i]!;
			for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++) {
				const col = pool[op.col[e]!]!;
				if (skipInternal && col === row) continue;
				matrix[row]![col]! -= op.area[i]! * rho[i * 3 + c]! * op.value[e]!;
			}
		}
		for (let row = 0; row < count; row++)
			for (let col = 0; col < count; col++)
				matrix[row]![col]! /= mass[row]! > 0 ? mass[row]! : 1;
		dense.push(matrix);
	}
	return { count, mass, dense };
}

function fromCoarse(coarse: {
	count: number;
	ptr: Int32Array;
	col: Int32Array;
	value: Float64Array;
	diagonal: Float64Array;
}): number[][][] {
	const n = coarse.count;
	const out: number[][][] = [];
	for (let c = 0; c < 3; c++) {
		const matrix: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
		for (let row = 0; row < n; row++) matrix[row]![row] = coarse.diagonal[row * 3 + c]!;
		for (let row = 0; row < n; row++)
			for (let e = coarse.ptr[row]!; e < coarse.ptr[row + 1]!; e++)
				matrix[row]![coarse.col[e]!] = -coarse.value[e * 3 + c]!;
		out.push(matrix);
	}
	return out;
}

function fourPatch() {
	const areas = [1, 1.4, 1, 0.6];
	const exchange = [
		[0, 0.91, 0, 0],
		[0.91, 0, 0.33, 0],
		[0, 0.33, 0, 0.55],
		[0, 0, 0.55, 0],
	];
	const system = (reflectance: readonly number[]) =>
		exchange.map((row, i) =>
			row.map((s, j) => (i === j ? 1 : 0) - (reflectance[i]! * s) / areas[i]!),
		);
	return {
		areas,
		exchange,
		old: system([0.98, 0.98, 0.98, 0.98]),
		new: system([0.22, 0.5, 0.92, 0.35]),
		forcing: [1, 0, 0, 0],
	};
}

function compare(actual: ReadonlyArray<ReadonlyArray<number>>, expected: ReadonlyArray<ReadonlyArray<number>>) {
	let worst = 0;
	for (let i = 0; i < expected.length; i++)
		for (let j = 0; j < expected[i]!.length; j++)
			worst = Math.max(worst, Math.abs(actual[i]![j]! - expected[i]![j]!));
	return worst;
}

function coarseFixture() {
	const areas = [0.25, 2, 0.5, 1.5, 0.8, 0.4, 3, 0.6, 1.2, 0.9];
	const n = areas.length;
	const S = Array.from({ length: n }, () => new Array<number>(n).fill(0));
	const link = (i: number, j: number, share: number) => {
		const s = share * Math.min(areas[i]!, areas[j]!);
		S[i]![j] = s; S[j]![i] = s;
	};
	for (const [i, j, share] of [[0, 1, 0.35], [0, 2, 0.6], [1, 2, 0.45], [2, 3, 0.02], [3, 4, 0.9], [4, 5, 0.03], [5, 6, 0.55], [6, 7, 0.7], [7, 8, 0.4], [5, 8, 0.25]] as const)
		link(i, j, share);
	const pool = [0, 0, 0, 1, 1, 2, 2, 2, 2, 3];
	const rho = new Float64Array(3 * n);
	for (let i = 0; i < n; i++)
		for (let c = 0; c < 3; c++) rho[i * 3 + c] = 0.04 + 0.09 * i + 0.07 * c;
	return { areas, S, pool, rho, op: operatorOf(areas, S) };
}

function alphaOf(area: Float64Array, r: Float64Array, v: Float64Array) {
	return [0, 1, 2].map((c) => {
		let num = 0;
		let den = 0;
		for (let i = 0; i < area.length; i++) {
			num += area[i]! * r[i * 3 + c]! * v[i * 3 + c]!;
			den += area[i]! * v[i * 3 + c]! ** 2;
		}
		return den > 0 && Number.isFinite(num) ? Math.min(1, Math.max(0, num / den)) : 0;
	});
}

function coarseDirection(
	op: Operator,
	coarseRho: Float64Array,
	pool: readonly number[],
	r: Float64Array,
) {
	const bottom = levelOf(pool, op.area);
	const coarse = buildCoarseOperator(op, coarseRho, bottom);
	const count = coarse.count;
	const rhs = [0, 1, 2].map(() => new Float64Array(count));
	for (let i = 0; i < op.n; i++) {
		const g = pool[i]!;
		for (let c = 0; c < 3; c++) rhs[c]![g]! += op.area[i]! * r[i * 3 + c]!;
	}
	for (let g = 0; g < count; g++) {
		const scale = coarse.mass[g]! > 0 ? 1 / coarse.mass[g]! : 0;
		for (let c = 0; c < 3; c++) rhs[c]![g]! *= scale;
	}
	const error = [0, 1, 2].map(() => new Float64Array(count));
	const solved = solveCoarse(coarse, rhs, error);
	const d = new Float64Array(3 * op.n);
	if (solved)
		for (let i = 0; i < op.n; i++)
			for (let c = 0; c < 3; c++) d[i * 3 + c] = error[c]![pool[i]!]!;
	return { d, coarse, solved };
}

function lineSearch(op: Operator, rho: Float64Array, r: Float64Array, d: Float64Array) {
	const v = new Float64Array(3 * op.n);
	applyFine(op, rho, d, v);
	const alpha = alphaOf(op.area, r, v);
	const next = new Float64Array(r.length);
	if (!alpha.some((a) => a > 0)) next.set(r);
	else for (let k = 0; k < r.length; k++) next[k] = r[k]! - alpha[k % 3]! * v[k]!;
	return { v, alpha, next };
}

const three = (values: readonly number[]) => Float64Array.from(values.flatMap((v) => [v, v, v]));

describe('D2 mass-normalized Galerkin coarse operator', () => {
	it('matches dense R A P, publishes directed blocks and internal diagonal, solves the bottom and refuses non-finite albedo', () => {
		const system = coarseFixture();
		const bottom = levelOf(system.pool, system.op.area);
		const coarse = buildCoarseOperator(system.op, system.rho, bottom);
		const reference = galerkin(system.op, system.rho, system.pool);
		expect(coarse.count).toBe(reference.count);
		expect(coarse.lu).not.toBeNull();
		for (let c = 0; c < 3; c++) {
			const dense = Array.from({ length: coarse.count }, (_, i) =>
				Array.from(coarse.dense[c]!.subarray(i * coarse.count, (i + 1) * coarse.count)),
			);
			expect(compare(dense, reference.dense[c]!), `channel ${c}`).toBeLessThan(1e-12);
		}
		const published = fromCoarse(coarse);
		for (let c = 0; c < 3; c++)
			expect(compare(published[c]!, reference.dense[c]!)).toBeLessThan(1e-12);
		for (let g = 0; g < coarse.count; g++)
			expect(coarse.mass[g]!).toBeCloseTo(reference.mass[g]!, 15);

		let asymmetry = 0;
		for (let j = 0; j < reference.count; j++)
			for (let k = 0; k < reference.count; k++)
				asymmetry = Math.max(
					asymmetry,
					Math.abs(reference.dense[0]![j]![k]! - reference.dense[0]![k]![j]!),
				);
		expect(asymmetry).toBeGreaterThan(1e-4);

		const withoutInternal = galerkin(system.op, system.rho, system.pool, { skipInternal: true });
		for (const group of [0, 1, 2])
			for (let c = 0; c < 3; c++) {
				let internal = 0;
				for (let i = 0; i < system.op.n; i++) {
					if (system.pool[i] !== group) continue;
					for (let e = system.op.rowPtr[i]!; e < system.op.rowPtr[i + 1]!; e++)
						if (system.pool[system.op.col[e]!] === group)
							internal += system.op.area[i]! * system.rho[i * 3 + c]! * system.op.value[e]!;
				}
				expect(1 - coarse.diagonal[group * 3 + c]!).toBeCloseTo(internal / reference.mass[group]!, 15);
			}
		expect(coarse.diagonal[3 * 3]!).toBeCloseTo(1, 15);
		const gap = compare(
			Array.from({ length: coarse.count }, (_, i) =>
				Array.from(coarse.dense[0]!.subarray(i * coarse.count, (i + 1) * coarse.count)),
			),
			withoutInternal.dense[0]!,
		);
		expect(gap).toBeGreaterThan(1e-3);

		const rhs = [
			[0.4, -1.2, 0.7, 0.05],
			[0.9, 0.3, -0.5, 0.2],
			[-0.2, 0.6, 1.1, -0.4],
		].map((values) => Float64Array.from(values));
		const out = [0, 1, 2].map(() => new Float64Array(coarse.count));
		expect(solveCoarse(coarse, rhs, out)).toBe(true);
		for (let c = 0; c < 3; c++) {
			const dense = solveDense(reference.dense[c]!, Array.from(rhs[c]!));
			for (let g = 0; g < coarse.count; g++) expect(out[c]![g]!).toBeCloseTo(dense[g]!, 10);
		}

		const broken = Float64Array.from(system.rho);
		broken[3 * 4] = Number.NaN;
		const refused = buildCoarseOperator(system.op, broken, bottom);
		expect(refused.lu).toBeNull();
		expect(refused.factored).toBe(false);
	});
});

describe('D2 correction-only guard', () => {
	it('accepts the independently measured correction step and publishes pre-sweep + αd + post-sweep', () => {
		const system = fourPatch();
		const op = operatorOf(system.areas, system.exchange);
		const rho = Float64Array.from([0.22, 0.5, 0.92, 0.35].flatMap((v) => [v, v, v]));
		const h0 = Float64Array.from(
			system.forcing.flatMap((v, i) => [
				v / rho[i * 3]!,
				v / rho[i * 3 + 1]!,
				v / rho[i * 3 + 2]!,
			]),
		);
		const b = new Float64Array(12);
		for (let k = 0; k < b.length; k++) b[k] = rho[k]! * h0[k]!;
		const graph = graphOf({ areas: system.areas, S: system.exchange });
		const hierarchy = buildHierarchy(graph, 'geometric', 2);
		const withheld = new Uint8Array(4);

		const base = new Float64Array(12);
		const r = Float64Array.from(b);
		sweep(op, rho, b, base, withheld, r);
		residual(op, rho, b, base, r);
		const normBase = areaNorm(op.area, r);

		const bottom = levelOf(Array.from(hierarchy.bottom.finePool), op.area);
		const coarse = buildCoarseOperator(op, rho, bottom);
		expect(coarse.lu).not.toBeNull();
		const rhs = [0, 1, 2].map(() => new Float64Array(coarse.count));
		for (let i = 0; i < op.n; i++) {
			const g = hierarchy.bottom.finePool[i]!;
			for (let c = 0; c < 3; c++) rhs[c]![g]! += op.area[i]! * r[i * 3 + c]!;
		}
		for (let g = 0; g < coarse.count; g++)
			for (let c = 0; c < 3; c++) rhs[c]![g]! /= coarse.mass[g]!;
		const error = [0, 1, 2].map(() => new Float64Array(coarse.count));
		expect(solveCoarse(coarse, rhs, error)).toBe(true);
		const d = new Float64Array(12);
		for (let i = 0; i < op.n; i++)
			for (let c = 0; c < 3; c++) d[i * 3 + c] = error[c]![hierarchy.bottom.finePool[i]!]!;
		const v = new Float64Array(12);
		applyFine(op, rho, d, v);
		const alpha = alphaOf(op.area, r, v);
		const step = Float64Array.from(r);
		for (let k = 0; k < step.length; k++) step[k] -= alpha[k % 3]! * v[k]!;
		const ratio = areaNorm(op.area, step) / normBase;
		expect(ratio).toBeLessThan(1);

		const result = solve(
			op,
			rho,
			h0,
			new Float64Array(12),
			{ tolerance: 0, maxSweeps: 2, solver: 'sweep' },
			{ graph, hierarchy },
		);
		const mg = result.multigrid!;
		expect(mg).toMatchObject({
			cycles: 1,
			attempted: 1,
			accepted: 1,
			refused: 0,
			preSweeps: 1,
			postSweeps: 1,
			fineSweeps: 2,
			acceptedSweeps: 2,
			rejectedSweeps: 0,
			worstIncrease: 0,
		});
		expect(mg.reduction).toBeCloseTo(ratio, 12);

		const expected = Float64Array.from(base);
		for (let k = 0; k < expected.length; k++)
			expected[k] = base[k]! + alpha[k % 3]! * d[k]!;
		sweep(op, rho, b, expected, withheld, step);
		for (let k = 0; k < expected.length; k++)
			expect(result.x[k]!).toBeCloseTo(expected[k]!, 12);
	});

	it('keeps the fine residual non-increasing for stale and crossed directions and refuses a rounding-floor cycle', () => {
		const system = fourPatch();
		const op = operatorOf(system.areas, system.exchange);
		const prior = solveDense(system.old, system.forcing);
		const applied = applyDense(system.new, prior);
		const residualVector = system.forcing.map((value, i) => value - applied[i]!);
		const rhoNew = Float64Array.from([0.22, 0.5, 0.92, 0.35].flatMap((v) => [v, v, v]));
		const rhoOld = new Float64Array(12).fill(0.98);
		const r = three(residualVector);
		const correction = solveDense(system.new, residualVector);
		const exact = solveDense(system.new, system.forcing);
		for (let i = 0; i < exact.length; i++)
			expect(prior[i]! + correction[i]!).toBeCloseTo(exact[i]!, 12);

		const before = areaNorm(op.area, r);
		for (const [rho, pool] of [
			[rhoNew, [0, 0, 1, 1]],
			[rhoOld, [0, 0, 1, 1]],
			[rhoNew, [0, 1, 0, 1]],
		] as const) {
			const { d, solved } = coarseDirection(op, rho, pool, r);
			expect(solved).toBe(true);
			const step = lineSearch(op, rhoNew, r, d);
			for (const alpha of step.alpha) {
				expect(alpha).toBeGreaterThanOrEqual(0);
				expect(alpha).toBeLessThanOrEqual(1);
			}
			expect(areaNorm(op.area, step.next)).toBeLessThanOrEqual(before * (1 + 1e-12));
		}
		const nan = new Float64Array(12).fill(Number.NaN);
		const refused = lineSearch(op, rhoNew, r, nan);
		expect(refused.alpha.every((alpha) => alpha === 0)).toBe(true);
		expect(areaNorm(op.area, refused.next)).toBeCloseTo(before, 15);

		const twoAreas = [1, 1];
		const twoS = [
			[0, 0.5],
			[0.5, 0],
		];
		const twoOp = operatorOf(twoAreas, twoS);
		const twoRho = new Float64Array(6).fill(0.5);
		const graph = graphOf({ areas: twoAreas, S: twoS });
		const hierarchy = buildHierarchy(graph, 'geometric', 1);
		const twoB = Float64Array.from([1, 0.25, 0.5, 0.75, 0.5, 0.25]);
		const twoX = new Float64Array(6);
		const matrix = [
			[1, -0.25],
			[-0.25, 1],
		];
		for (let c = 0; c < 3; c++) {
			const rhs = [twoB[c]!, twoB[3 + c]!];
			const det = matrix[0]![0]! * matrix[1]![1]! - matrix[0]![1]! * matrix[1]![0]!;
			twoX[c] = (rhs[0]! * matrix[1]![1]! - matrix[0]![1]! * rhs[1]!) / det;
			twoX[3 + c] = (matrix[0]![0]! * rhs[1]! - matrix[1]![0]! * rhs[0]!) / det;
		}
		const withheld = new Uint8Array(2);
		const twoR = new Float64Array(6);
		residual(twoOp, twoRho, twoB, twoX, twoR);
		const mg = new Multigrid(twoOp, twoRho, twoB, withheld, { graph, hierarchy });
		expect(mg.enabled).toBe(true);
		const beforeCycle = Float64Array.from(twoX);
		const now = vi.spyOn(performance, 'now');
		now.mockReturnValueOnce(1_000).mockReturnValue(1_040);
		let spent = 0;
		try {
			spent = mg.cycle(twoX, twoR);
		} finally {
			now.mockRestore();
		}
		expect(spent).toBe(2);
		expect(mg.stats).toMatchObject({
			cycleMs: 40, cycles: 1, attempted: 0, accepted: 0, refused: 1,
			refusedRounding: 1, fallsBack: 1, preSweeps: 1, postSweeps: 0,
			fineSweeps: 2, acceptedSweeps: 0, rejectedSweeps: 2, worstIncrease: 0,
		});
		for (let k = 0; k < twoX.length; k++) expect(twoX[k]!).toBeCloseTo(beforeCycle[k]!, 15);
		const exactResidual = new Float64Array(6);
		residual(twoOp, twoRho, twoB, twoX, exactResidual);
		expect(mg.lastNorm).toBeCloseTo(Math.max(...exactResidual.map(Math.abs)), 15);
	});
});

function eightPatchFixture() {
	const n = 8;
	const areas = Array.from({ length: n }, () => 1);
	const S = Array.from({ length: n }, () => new Array<number>(n).fill(0));
	for (let i = 0; i < n; i++)
		for (let j = i + 1; j < n; j++) S[i]![j] = S[j]![i] = 0.1;
	const rho = new Float64Array(3 * n).fill(0.7);
	return {
		graph: graphOf({ areas, S, roles: Array.from({ length: n }, () => 'room-floor:r1'), containers: Array.from({ length: n }, () => 'room:r1') }),
		op: operatorOf(areas, S), rho,
	};
}

describe('D2 factorization identity and cache', () => {
	it('reuses only the exact final basis and albedo bits, splits dipoles and rejects a digest collision', () => {
		const system = eightPatchFixture();
		const base = buildHierarchy(system.graph, 'constructive', 2);
		expect(base.usable).toBe(true);
		expect(base.counts.coarse).toBe(2);
		const split = cloneHierarchy(base);
		const dipole = three([1, -1, 1, -1, 1, -1, 1, -1]);
		expect(splitDipoles(system.graph, split, dipole).splits).toBeGreaterThan(0);
		expect(split.bottom.count).toBeGreaterThan(base.bottom.count);

		const cache = new FactorCache();
		const key = factorKey('hall|constructive|64', split.bottom, system.rho);
		const first = buildCoarseOperator(system.op, system.rho, split.bottom, cache, key);
		expect(first).toMatchObject({ factored: true, fromCache: false });
		const second = buildCoarseOperator(system.op, system.rho, split.bottom, cache, key);
		expect(second).toMatchObject({ factored: false, fromCache: true });
		expect(cache.hits).toBe(1);
		const repainted = Float64Array.from(system.rho);
		repainted[7] = 0.31;
		const third = buildCoarseOperator(system.op, repainted, split.bottom, cache, key);
		expect(third).toMatchObject({ factored: true, fromCache: false });

		const poolA = [1, 3, 0, 0, 2, 2, 0, 3, 2, 3, 3, 3];
		const poolB = [2, 2, 1, 3, 0, 3, 0, 3, 1, 1, 0, 2];
		expect(poolA).not.toEqual(poolB);
		expect(digest(poolA)).toBe(digest(poolB));
		expect(digest(poolA)).toBe('1erbt2t');
		const n = 12;
		const areas = Array.from({ length: n }, () => 1);
		const S = Array.from({ length: n }, () => new Array<number>(n).fill(0));
		for (let i = 0; i + 1 < n; i++) {
			S[i]![i + 1] = 0.2;
			S[i + 1]![i] = 0.2;
		}
		const op = operatorOf(areas, S);
		const denseRho = new Float64Array(3 * n).fill(0.6);
		const levelA = levelOf(poolA, op.area);
		const levelB = levelOf(poolB, op.area);
		expect(levelA.count).toBe(4);
		expect(levelB.count).toBe(4);
		const collisionKey = factorKey('collision', levelA, denseRho);
		expect(factorKey('collision', levelB, denseRho)).toBe(collisionKey);
		const collisionCache = new FactorCache();
		const collisionFirst = buildCoarseOperator(op, denseRho, levelA, collisionCache, collisionKey);
		expect(collisionFirst.factored).toBe(true);
		const collisionSecond = buildCoarseOperator(op, denseRho, levelB, collisionCache, collisionKey);
		expect(collisionSecond).toMatchObject({ fromCache: false, factored: true });
		const reference = buildCoarseOperator(op, denseRho, levelB);
		for (let c = 0; c < 3; c++)
			for (let k = 0; k < 16; k++)
				expect(collisionSecond.dense[c]![k]!).toBeCloseTo(reference.dense[c]![k]!, 15);
		let gap = 0;
		for (let c = 0; c < 3; c++)
			for (let k = 0; k < 16; k++)
				gap = Math.max(gap, Math.abs(collisionFirst.dense[c]![k]! - reference.dense[c]![k]!));
		expect(gap).toBeGreaterThan(1e-3);
		expect(collisionCache.hits).toBe(0);
		const collisionThird = buildCoarseOperator(op, denseRho, levelB, collisionCache, collisionKey);
		expect(collisionThird.fromCache).toBe(true);
		expect(collisionCache.hits).toBe(1);
	});
});

function twoRooms() {
	const n = 24;
	const areas = Array.from({ length: n }, () => 1);
	const S = Array.from({ length: n }, () => new Array<number>(n).fill(0));
	for (let i = 0; i < n; i++)
		for (let j = i + 1; j < n; j++) {
			const s = Math.floor(i / 12) === Math.floor(j / 12) ? 0.2 : 0.002;
			S[i]![j] = S[j]![i] = s;
		}
	return graphOf({
		areas, S,
		centroids: Array.from({ length: n }, (_, i) => [i % 12, Math.floor(i / 12), 0] as [number, number, number]),
		roles: Array.from({ length: n }, (_, i) => `room-floor:r${1 + Math.floor(i / 12)}`),
		containers: Array.from({ length: n }, (_, i) => `room:r${1 + Math.floor(i / 12)}`),
		paths: Array.from({ length: n }, (_, i) => `room${Math.floor(i / 12)}`),
	});
}

function chain(n: number) {
	const areas = Array.from({ length: n }, () => 1);
	const S = Array.from({ length: n }, () => new Array<number>(n).fill(0));
	for (let i = 0; i + 1 < n; i++) S[i]![i + 1] = S[i + 1]![i] = 0.5;
	return graphOf({ areas, S, centroids: Array.from({ length: n }, (_, i) => [i, 0, 0] as [number, number, number]) });
}

describe('D2 hierarchy', () => {
	it('keeps verified connectivity, respects dividers and rooms, and builds multiple levels deterministically', () => {
		const graph = twoRooms();
		for (const arm of ARMS) {
			const hierarchy = buildHierarchy(graph, arm, 6);
			expect(hierarchy.usable, arm).toBe(true);
			expect(hierarchy.counts.coarse, arm).toBe(6);
			expect(hierarchy.counts.levels, arm).toBeGreaterThanOrEqual(1);
			const pool = hierarchy.bottom.finePool;
			const groups = new Map<number, number[]>();
			for (let i = 0; i < graph.n; i++)
				groups.set(pool[i]!, [...(groups.get(pool[i]!) ?? []), i]);
			for (const members of groups.values()) {
				const inside = new Set(members);
				const seen = new Set([members[0]!]);
				const stack = [members[0]!];
				while (stack.length) {
					const i = stack.pop()!;
					for (let e = graph.ptr[i]!; e < graph.ptr[i + 1]!; e++) {
						const j = graph.col[e]!;
						if (!inside.has(j) || seen.has(j)) continue;
						seen.add(j);
						stack.push(j);
					}
				}
				expect(seen.size, `${arm} aggregate connectivity`).toBe(members.length);
			}
			const again = buildHierarchy(graph, arm, 6).bottom.finePool;
			expect(Array.from(again), arm).toEqual(Array.from(pool));
		}

		const divider = graphOf({
			areas: [1, 1, 1, 1],
			S: [
				[0, 0.6, 0, 0],
				[0.6, 0, 0, 0],
				[0, 0, 0, 0.6],
				[0, 0, 0.6, 0],
			],
			roles: Array.from({ length: 4 }, () => 'wall-side:divider:left'),
			containers: Array.from({ length: 4 }, () => 'wall:divider'),
		});
		const dividerPool = buildHierarchy(divider, 'constructive', 2).bottom.finePool;
		expect(dividerPool[0]).toBe(dividerPool[1]);
		expect(dividerPool[2]).toBe(dividerPool[3]);
		expect(dividerPool[0]).not.toBe(dividerPool[2]);

		const long = buildHierarchy(chain(1000), 'graph', 16);
		expect(long.counts.levels).toBeGreaterThanOrEqual(2);
		expect(long.counts.coarse).toBeLessThanOrEqual(16);
		expect(long.counts.coarse).toBeGreaterThanOrEqual(2);
		expect(long.counts.fine).toBe(1000);
	});
});

describe('D2 tree cut and diagnostic compression', () => {
	it('bounds the cut, packs fewer entries and keeps a corrupted cut diagnostic only', () => {
		const areas = [1, 1, 1];
		const vector = (a: readonly [number, number, number]) =>
			Float64Array.from(a.flatMap((v) => [v, v, v]));
		const S = [
			[0, 0.75, 0.25],
			[0.75, 0, 0],
			[0.25, 0, 0],
		];
		const tree = treeOf([0, 1, 2], areas);
		const op = operatorOf(areas, S);
		const cut = cutRow(
			tree,
			new Map([
				[1, 0.75],
				[2, 0.25],
			]),
			1,
		);
		expect(cut.nodes.length).toBe(1);
		expect(tree.patch[cut.nodes[0]!]).toBe(-1);
		expect(cut.mass[0]).toBeCloseTo(1, 15);
		const plan = {
			cuts: [cut],
			budget: 1,
			entries: 1,
			exactRows: 0,
			leafVisits: cut.visits,
			constructionMs: 0,
			bytes: 0,
			bound: new Float64Array(3),
			fineBytes: 0,
		};
		const gathered = new Float64Array(3);
		approximateMatvec(tree, plan, vector([2, 2, 2]), gathered);
		expect(gathered[0]).toBeCloseTo(2, 12);
		const spike = vector([0, 1, 0]);
		approximateMatvec(tree, plan, spike, gathered);
		expect(gathered[0]).toBeCloseTo(0.5, 12);
		expect(Math.abs(gathered[0]! - 0.75)).toBeCloseTo(0.25, 12);
		const bound = cutBound(tree, plan, spike, (w) => w);
		expect(bound[0]!).toBeGreaterThanOrEqual(Math.abs(gathered[0]! - 0.75));
		expect(bound[0]!).toBeCloseTo(0.25, 12);

		const graph = graphOf({ areas, S });
		const built = buildPatchTree(graph);
		const builtPlan = buildPlan(built, op, 1, op.bytes);
		expect(builtPlan.fineBytes).toBe(op.bytes);
		expect(builtPlan.entries).toBeLessThanOrEqual(op.col.length);
		expect(builtPlan.entries).toBeGreaterThan(0);

		const n = 4;
		const heights = [0.9, 0.4, 0.7, 0.2];
		const heightsS = Array.from({ length: n }, (_, i) =>
			Array.from({ length: n }, (_, j) => (i === j ? 0 : 0.2 * heights[i]! * heights[j]!)),
		);
		const fineOp = operatorOf([1, 1, 1, 1], heightsS);
		const fineGraph = graphOf({ areas: [1, 1, 1, 1], S: heightsS });
		const hierarchy = buildHierarchy(fineGraph, 'geometric', 2);
		const fineTree = buildPatchTree(fineGraph);
		const finePlan = buildPlan(fineTree, fineOp, 1);
		const rho = new Float64Array(12).fill(0.6);
		const h0 = Float64Array.from([1, 0.2, 0.5, 0.4, 1, 0.3, 0.6, 0.2, 1, 0.5, 0.4, 0.7]);
		const running = { tolerance: 1e-8, maxSweeps: 64, solver: 'sweep' as const };
		const start = new Float64Array(12);
		const clean = solve(fineOp, rho, h0, start, running, {
			graph: fineGraph,
			hierarchy,
			compression: { tree: fineTree, plan: finePlan },
		});
		for (const row of finePlan.cuts) {
			row.mass.fill(0);
			row.nodes.fill(0);
		}
		const corrupted = solve(fineOp, rho, h0, start, running, {
			graph: fineGraph,
			hierarchy,
			compression: { tree: fineTree, plan: finePlan },
		});
		expect(Array.from(corrupted.x)).toEqual(Array.from(clean.x));
		expect(corrupted.residual).toBe(clean.residual);
		const stats = corrupted.multigrid!.compression!;
		expect(stats.mode).toBe('diagnostic');
		expect(stats.proposal).toBe(false);
		expect(stats.estimates).toBeGreaterThan(0);
		expect(stats.worstAlphaError).toBeGreaterThan(1e-3);
	});
});

const light: DiffuseSources = {
	sky: null,
	lights: [{ kind: 'point', key: 'p', position: [1.3, 1.7, 2.1], intensity: [40, 38, 34] }],
	key: 'point',
};

const engineOptions = (
	arm: 'off' | Arm,
	extra: Partial<DiffuseOptions> = {},
): Partial<DiffuseOptions> => ({
	patch: 1.5,
	rays: 16,
	maxRays: 16,
	tolerance: 1e-6,
	mgTarget: 8,
	multigrid: arm,
	...extra,
});

function engineScene() {
	return opticalWorld([
		group(
			sealedRoom([3, 2, 4], lambert(0.82)),
			card([1.5, 0.05, 2], [0, 1, 0], 1, lambert(0.08)),
			card([2.4, 1.1, 2], [-1, 0, 0], 1, lambert(0.35)),
		),
	]);
}

async function runEngine(
	world: ReturnType<typeof engineScene>,
	engine: DiffuseEngine,
	reflectance = world.reflectance(),
): Promise<DiffuseResult> {
	const result = await engine.update(world.scene, {
		reflectance,
		sources: light,
		receivers: [{ position: [1.5, 0.8, 2], normal: [0, 1, 0] }],
		changes: world.take(),
		gatherRays: 64,
	});
	if (result === 'cancelled') throw new Error('cancelled');
	return result;
}

function relativeDifference(a: Float64Array, b: Float64Array) {
	let peak = 1e-12;
	let worst = 0;
	for (let i = 0; i < a.length; i++) peak = Math.max(peak, Math.abs(b[i]!));
	for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i]! - b[i]!));
	return worst / peak;
}

describe('D2 production engine integration', () => {
	it('matches the conventional sweep across arms and reuses factors', async () => {
		const world = engineScene();
		await world.install();
		const reference = await runEngine(world, new DiffuseEngine(engineOptions('off')));
		expect(reference.status).toBe('converged');
		expect(reference.quality).toBe('qualified');
		for (const arm of ARMS) {
			const result = await runEngine(world, new DiffuseEngine(engineOptions(arm)));
			expect(result.status, arm).toBe(reference.status);
			expect(result.quality, arm).toBe(reference.quality);
			expect(relativeDifference(result.patches.b, reference.patches.b), arm).toBeLessThan(1e-4);
			const mg = result.solve.multigrid!;
			expect(mg, arm).not.toBeNull();
			expect(mg.coarse, arm).toBeGreaterThan(1);
			expect(mg.coarse, arm).toBeLessThanOrEqual(result.patches.keys.length);
			expect(mg.worstIncrease, arm).toBeLessThanOrEqual(1e-9);
			expect(mg.accepted + mg.refused, arm).toBe(mg.cycles);
			expect(mg.fineSweeps, arm).toBe(2 * mg.cycles);
			expect(mg.preSweeps, arm).toBe(mg.cycles);
			expect(mg.factorizations + mg.cacheHits, arm).toBe(1);
			const injected = (r: DiffuseResult) => {
				let sum = 0;
				for (let i = 0; i < r.patches.area.length; i++)
					sum += r.patches.area[i]! * r.patches.h0[i * 3]!;
				return sum;
			};
			expect(injected(result), arm).toBeCloseTo(injected(reference), 6);
			expect(Math.min(...result.patches.b), arm).toBeGreaterThanOrEqual(-1e-9);
		}

		const warm = new DiffuseEngine(engineOptions('geometric'));
		const before = await runEngine(world, warm);
		const dark = (material: Material) => {
			const colour = (material as { color?: { r: number; g: number; b: number } }).color;
			if (!colour) return undefined;
			return Math.abs(colour.r - 0.82) < 1e-6
				? ([0.05, 0.05, 0.05] as [number, number, number])
				: ([colour.r, colour.g, colour.b] as [number, number, number]);
		};
		const table = world.reflectance(dark);
		const after = await runEngine(world, warm, table);
		const cold = await runEngine(
			world,
			new DiffuseEngine(engineOptions('geometric', { patch: 1.5 })),
			table,
		);
		expect(after.status).toBe(cold.status);
		expect(after.solve.multigrid!.worstIncrease).toBeLessThanOrEqual(1e-9);
		expect(relativeDifference(after.patches.b, cold.patches.b)).toBeLessThan(2e-4);
		expect(Math.max(...after.patches.b)).toBeLessThan(Math.max(...before.patches.b));

		const reuseWorld = engineScene();
		await reuseWorld.install();
		const engine = new DiffuseEngine(engineOptions('geometric'));
		const first = await runEngine(reuseWorld, engine);
		const firstMg = first.solve.multigrid!;
		expect(firstMg.factorizations).toBe(1);
		expect(firstMg.cacheHits).toBe(0);
		const again = await runEngine(reuseWorld, engine);
		const reuse = again.solve.multigrid!;
		expect(reuse.basis).toBe(firstMg.basis);
		expect(reuse.factorizations).toBe(0);
		expect(reuse.cacheHits).toBe(1);
		const repaintTable = reuseWorld.reflectance((material) => {
			const colour = (material as { color?: { r: number; g: number; b: number } }).color;
			return colour
				? ([colour.r * 0.5, colour.g * 0.5, colour.b * 0.5] as [number, number, number])
				: undefined;
		});
		const repaint = await runEngine(reuseWorld, engine, repaintTable);
		const changed = repaint.solve.multigrid!;
		expect(changed.basis).toBe(firstMg.basis);
		expect(changed.factorizations).toBe(1);
		expect(changed.cacheHits).toBe(0);

	});
});
