/** Exact small systems for the D2 hierarchy, guard and compression discriminators. */
import type { FineGraph } from '$lib/render/diffuse/graph';
import type { Level } from '$lib/render/diffuse/hierarchy';
import type { Operator } from '$lib/render/diffuse/operator';
import type { PatchTree } from '$lib/render/diffuse/compress';

export type V3 = [number, number, number];

/** A symmetric fine exchange-area matrix becomes the frozen D1 operator F = S/a. */
export function operatorOf(areas: readonly number[], S: readonly (readonly number[])[]): Operator {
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
  let entries = 0;
  for (let i = 0; i < n; i++) {
    rowPtr[i + 1] = rowPtr[i]! + rows[i]!.length;
    entries += rows[i]!.length;
  }
  const col = new Int32Array(entries);
  const value = new Float64Array(entries);
  rows.forEach((row, i) =>
    row.forEach((entry, k) => {
      col[rowPtr[i]! + k] = entry.col;
      value[rowPtr[i]! + k] = entry.f;
    }),
  );
  return {
    generation: 1,
    n,
    area: Float64Array.from(areas),
    rowPtr,
    col,
    value,
    rowSum,
    observed: Float64Array.from(rowSum),
    projectionMass: 0,
    rawMass: 0,
    projection: 'balance',
    balanceSweeps: 0,
    bytes: 0,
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

/** A verified fine graph with CSR links, matching what buildFineGraph derives. */
export function graphOf(input: GraphInput): FineGraph {
  const n = input.areas.length;
  const pairs = new Map<number, { s: number; c: boolean }>();
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const s = Math.max(input.S?.[i]?.[j] ?? 0, input.S?.[j]?.[i] ?? 0);
      if (s > 0) pairs.set(i * n + j, { s, c: false });
    }
  for (const [i, j] of input.contiguous ?? []) {
    const a = Math.min(i, j);
    const b = Math.max(i, j);
    const key = a * n + b;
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
	// Fill row by row: CSR rows are contiguous, unlike the pair order of `sorted`.
	const cursor = Int32Array.from(ptr.subarray(0, n));
	for (const [key, value] of sorted) {
		const i = Math.floor(key / n);
		const j = key - i * n;
		for (const [x, y] of [
			[i, j],
			[j, i],
		] as const) {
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
    n,
    area: Float64Array.from(input.areas),
    centroid: Float64Array.from(
      Array.from({ length: n }, (_, i) => input.centroids?.[i] ?? [i, 0, 0]).flat(),
    ),
    normal: Float64Array.from(Array.from({ length: n }, (_, i) => input.normals?.[i] ?? [0, 1, 0]).flat()),
    ptr,
    col,
    exchange,
    contiguous,
    rowSum,
    role: input.roles ?? Array.from({ length: n }, () => null),
    container: input.containers ?? Array.from({ length: n }, (_, i) => `path:m${i}`),
    path: input.paths ?? Array.from({ length: n }, (_, i) => `m${i}`),
    milliseconds: 0,
  };
}

/** A bottom partition without links (only the coarse solve reads it). */
export function levelOf(pool: readonly number[], areas: ArrayLike<number>): Level {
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

/** A balanced binary tree over leaves in the given order (the donor's 1-D layout). */
export function treeOf(leaves: readonly number[], areas: readonly number[]): PatchTree {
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
  // Balanced by leaf count: three leaves become [0,1) and [1,3), the donor layout.
  const build = (lo: number, hi: number): number => {
    if (hi - lo === 1) return lo;
    const mid = lo + Math.floor((hi - lo) / 2);
    const a = build(lo, mid);
    const b = build(mid, hi);
    const id = next++;
    left[id] = a;
    right[id] = b;
    parent[a] = id;
    parent[b] = id;
    area[id] = area[a]! + area[b]!;
    return id;
  };
  if (n > 0) build(0, n);
  return { leaves: n, nodeCount: next, left, right, parent, area, patch, leafOf };
}

/** Dense Gaussian elimination for an exact reference. */
export function solveDense(matrix: readonly (readonly number[])[], rhs: readonly number[]): number[] {
  const n = matrix.length;
  const rows = matrix.map((row, i) => [...row, rhs[i]!]);
  for (let k = 0; k < n; k++) {
    let pivot = k;
    for (let i = k + 1; i < n; i++) if (Math.abs(rows[i]![k]!) > Math.abs(rows[pivot]![k]!)) pivot = i;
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

export function applyDense(matrix: readonly (readonly number[])[], x: readonly number[]): number[] {
  return matrix.map((row) => row.reduce((sum, a, j) => sum + a * x[j]!, 0));
}

/**
 * Independent dense Galerkin reference `(R A P) / m` per channel, assembled from
 * the frozen fine system without the production block decomposition. R weighs by
 * patch area, P is the piecewise-constant indicator of `pool`, and the identity
 * term and every directed albedo-weighted edge stay in the product. `skipInternal`
 * reproduces the discarded diagonal bug so a test can prove the reference is
 * sensitive to it.
 */
export function galerkin(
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
      for (let col = 0; col < count; col++) matrix[row]![col]! /= mass[row]! > 0 ? mass[row]! : 1;
    dense.push(matrix);
  }
  return { count, mass, dense };
}

/** Reconstruct the production dense matrix from its published CSR and diagonal. */
export function fromCoarse(
  coarse: { count: number; ptr: Int32Array; col: Int32Array; value: Float64Array; diagonal: Float64Array },
): number[][][] {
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

/** The approved four-patch discriminator from edit-correction.py. */
export function fourPatch() {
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
