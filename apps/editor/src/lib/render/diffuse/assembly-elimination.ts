/**
 * D4 · exact block elimination baseline.
 *
 * For repeated assemblies with identical local-frame discretization and fixed
 * material factors, the interior block A_II is block diagonal (no direct
 * interior-to-interior rays across occurrences). This module builds the frozen
 * D4 operator whose interior diagonal blocks come from one prototype local
 * block, factors each distinct `(definition, material)` block once, solves
 * several right-hand sides with that factor, and eliminates the interior into
 * the exterior Schur complement. The held-out residual is then measured on the
 * original D1 operator; a failure rejects the arm and the caller keeps the
 * conventional solve.
 */
import type { PatchSet } from './exchange';
import type { Operator } from './operator';
import type { AssemblyGroup, AssemblyPlan } from './assemblies';
import { contraction, residual, weights, type Solution } from './solve';
import type { DiffuseOptions } from './types';

const MAX_DENSE_EXTERIOR = 768;

export type ExactWork = {
  arm: 'exact' | 'off';
  groups: number;
  promoted: number;
  eliminatedOccurrences: number;
  localPatches: number;
  factorsFactored: number;
  factorHits: number;
  factorMisses: number;
  multiRhsSolves: number;
  exteriorPatches: number;
  heldOutResidual: number;
  crossCoupledEntries: number;
  iterations: number;
  accepted: boolean;
  fallbackReason: string | null;
  bytes: number;
  milliseconds: number;
};

export const emptyExactWork = (): ExactWork => ({
  arm: 'off',
  groups: 0,
  promoted: 0,
  eliminatedOccurrences: 0,
  localPatches: 0,
  factorsFactored: 0,
  factorHits: 0,
  factorMisses: 0,
  multiRhsSolves: 0,
  exteriorPatches: 0,
  heldOutResidual: 0,
  crossCoupledEntries: 0,
  iterations: 0,
  accepted: false,
  fallbackReason: null,
  bytes: 0,
  milliseconds: 0,
});

export type Lu = { factors: Float64Array; pivot: Int32Array; smallest: number };

export function luFactor(matrix: Float64Array, n: number): Lu | null {
  const a = Float64Array.from(matrix);
  const pivot = new Int32Array(n);
  let scale = 0;
  for (let i = 0; i < a.length; i++) scale = Math.max(scale, Math.abs(a[i]!));
  const epsilon = 1e-12 * Math.max(1, scale);
  let smallest = Infinity;
  for (let k = 0; k < n; k++) {
    let best = k;
    let bestValue = Math.abs(a[k * n + k]!);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(a[i * n + k]!);
      if (v > bestValue) {
        best = i;
        bestValue = v;
      }
    }
    smallest = Math.min(smallest, bestValue);
    if (!(bestValue > epsilon)) return null;
    if (best !== k) {
      for (let j = 0; j < n; j++) {
        const t = a[k * n + j]!;
        a[k * n + j] = a[best * n + j]!;
        a[best * n + j] = t;
      }
    }
    pivot[k] = best;
    const diagonal = a[k * n + k]!;
    for (let i = k + 1; i < n; i++) {
      const factor = (a[i * n + k]! /= diagonal);
      if (factor === 0) continue;
      for (let j = k + 1; j < n; j++) a[i * n + j]! -= factor * a[k * n + j]!;
    }
  }
  return { factors: a, pivot, smallest };
}

export function luSolve(lu: Lu, n: number, rhs: Float64Array, out: Float64Array) {
  out.set(rhs);
  const a = lu.factors;
  for (let k = 0; k < n; k++) {
    const p = lu.pivot[k]!;
    if (p !== k) {
      const t = out[k]!;
      out[k] = out[p]!;
      out[p] = t;
    }
    const diagonal = a[k * n + k]!;
    const xk = (out[k]! /= diagonal);
    for (let i = k + 1; i < n; i++) out[i]! -= a[i * n + k]! * xk;
  }
  for (let k = n - 1; k >= 0; k--) {
    let sum = out[k]!;
    for (let j = k + 1; j < n; j++) sum -= a[k * n + j]! * out[j]!;
    out[k] = sum;
  }
}

export type FactorEntry = {
  groupKey: string;
  height: number;
  count: number;
  f: Float64Array;
  rhoSignature: string;
  rho: Float64Array;
  lu: (Lu | null)[];
  bytes: number;
  lastUse: number;
};

function bits(values: ArrayLike<number>): string {
  const view = new DataView(new ArrayBuffer(8));
  let out = '';
  for (let i = 0; i < values.length; i++) {
    view.setFloat64(0, values[i]!);
    out += view.getUint32(0).toString(16).padStart(8, '0') + view.getUint32(4).toString(16).padStart(8, '0');
  }
  return out;
}

function rhoSignatureOf(rho: Float64Array, globalMap: Int32Array): string {
  const local = new Float64Array(globalMap.length * 3);
  for (let p = 0; p < globalMap.length; p++) {
    const g = globalMap[p]!;
    local[p * 3] = rho[g * 3]!;
    local[p * 3 + 1] = rho[g * 3 + 1]!;
    local[p * 3 + 2] = rho[g * 3 + 2]!;
  }
  return bits(local);
}

/** Bounded exact-factor cache; every hit verifies matrix bits and albedo bits. */
export class ExactFactorCache {
  #entries = new Map<string, FactorEntry>();
  #clock = 0;
  #hits = 0;
  #misses = 0;
  #factored = 0;
  #evictions = 0;
  readonly limit: number;

  constructor(limit = 32) {
    this.limit = limit;
  }

  get bytes() {
    let sum = 0;
    for (const entry of this.#entries.values()) sum += entry.bytes;
    return sum;
  }

  get stats() {
    return {
      entries: this.#entries.size,
      bytes: this.bytes,
      hits: this.#hits,
      misses: this.#misses,
      factored: this.#factored,
      evictions: this.#evictions,
    };
  }

  clear() {
    this.#entries.clear();
  }

  lookup(
    groupKey: string,
    height: number,
    f: Float64Array,
    rhoLocal: Float64Array,
  ): FactorEntry | null {
    const signature = bits(rhoLocal);
    const key = `${groupKey}|${height}|${signature}`;
    const existing = this.#entries.get(key);
    if (!existing) return null;
    if (
      existing.height !== height ||
      existing.f.length !== f.length ||
      existing.rho.length !== rhoLocal.length ||
      !existing.f.every((v, i) => Object.is(v, f[i])) ||
      !existing.rho.every((v, i) => Object.is(v, rhoLocal[i]))
    )
      return null;
    existing.lastUse = ++this.#clock;
    return existing;
  }

  noteHit() {
    this.#hits += 1;
  }

  noteMiss() {
    this.#misses += 1;
  }

  store(
    groupKey: string,
    height: number,
    f: Float64Array,
    rhoLocal: Float64Array,
    count: number,
  ): FactorEntry {
    const signature = bits(rhoLocal);
    const key = `${groupKey}|${height}|${signature}`;
    const lu: (Lu | null)[] = [];
    const n = count;
    for (let c = 0; c < 3; c++) {
      const matrix = new Float64Array(n * n);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          const fij = f[i * n + j]!;
          matrix[i * n + j] = (i === j ? 1 : 0) - rhoLocal[i * 3 + c]! * fij;
        }
      }
      lu.push(luFactor(matrix, n));
    }
    const entry: FactorEntry = {
      groupKey,
      height,
      count,
      f: Float64Array.from(f),
      rhoSignature: signature,
      rho: Float64Array.from(rhoLocal),
      lu,
      lastUse: ++this.#clock,
      bytes: f.byteLength + rhoLocal.byteLength + 4 * count * 3 + n * n * 8 * 3,
    };
    this.#entries.set(key, entry);
    this.#factored += 1;
    while (this.#entries.size > this.limit) {
      let oldestKey = '';
      let oldest = Infinity;
      for (const [k, v] of this.#entries)
        if (v.lastUse < oldest) {
          oldest = v.lastUse;
          oldestKey = k;
        }
      if (!oldestKey) break;
      this.#entries.delete(oldestKey);
      this.#evictions += 1;
    }
    return entry;
  }
}

/** Relative area-weighted residual on a physical operator, with sup guard. */
export function relativeResidual(
  op: Operator,
  rho: Float64Array,
  h0: Float64Array,
  x: Float64Array,
): { rms: number; max: number; ratio: number } {
  const n = op.n;
  const b = new Float64Array(3 * n);
  for (let k = 0; k < 3 * n; k++) b[k] = rho[k]! * h0[k]!;
  const r = new Float64Array(3 * n);
  residual(op, rho, b, x, r);
  let wr = 0;
  let wb = 0;
  let maxR = 0;
  let maxB = 0;
  let areaSum = 0;
  for (let i = 0; i < n; i++) {
    const a = op.area[i]!;
    areaSum += a;
    for (let c = 0; c < 3; c++) {
      const rv = r[i * 3 + c]!;
      const bv = b[i * 3 + c]!;
      wr += a * rv * rv;
      wb += a * bv * bv;
      maxR = Math.max(maxR, Math.abs(rv));
      maxB = Math.max(maxB, Math.abs(bv));
    }
  }
  const rms = wb > 0 ? Math.sqrt(wr / wb) : areaSum > 0 ? Math.sqrt(wr / Math.max(areaSum, 1e-30)) : 0;
  const max = maxB > 0 ? maxR / maxB : maxR;
  return { rms, max, ratio: Math.max(rms, max) };
}

/** BiCGSTAB on a full vector system with a right preconditioner and warm start. */
function bicgstabPreconditioned(
  apply: (x: Float64Array, out: Float64Array) => void,
  precond: (x: Float64Array, out: Float64Array) => void,
  rhs: Float64Array,
  initial: Float64Array,
  tolerance: number,
  maxIter: number,
): { x: Float64Array; iterations: number; residual: number; converged: boolean } {
  const len = rhs.length;
  const x = Float64Array.from(initial);
  const r = new Float64Array(len);
  const Ax = new Float64Array(len);
  let rhsNorm = 0;
  for (let i = 0; i < len; i++) rhsNorm += rhs[i]! * rhs[i]!;
  rhsNorm = Math.sqrt(rhsNorm);
  if (!(rhsNorm > 0)) return { x, iterations: 0, residual: 0, converged: true };
  apply(x, Ax);
  for (let i = 0; i < len; i++) r[i] = rhs[i]! - Ax[i]!;
  const dot = (a: Float64Array, b: Float64Array) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += a[i]! * b[i]!;
    return sum;
  };
  const norm = (a: Float64Array) => Math.sqrt(Math.max(0, dot(a, a)));
  let residual = norm(r) / rhsNorm;
  if (residual <= tolerance) return { x, iterations: 0, residual, converged: true };
  const rhat = Float64Array.from(r);
  const p = new Float64Array(len);
  const phat = new Float64Array(len);
  const v = new Float64Array(len);
  const s = new Float64Array(len);
  const shat = new Float64Array(len);
  const t = new Float64Array(len);
  let rho = 1;
  let alpha = 1;
  let omega = 1;
  let iterations = 0;
  for (; iterations < maxIter; iterations++) {
    const rhoNew = dot(rhat, r);
    if (!(Math.abs(rhoNew) > 1e-300)) break;
    if (iterations === 0) p.set(r);
    else {
      if (!(Math.abs(omega) > 1e-300)) break;
      const beta = (rhoNew / rho) * (alpha / omega);
      for (let i = 0; i < len; i++) p[i] = r[i]! + beta * (p[i]! - omega * v[i]!);
    }
    precond(p, phat);
    apply(phat, v);
    const denom = dot(rhat, v);
    if (!(Math.abs(denom) > 1e-300)) break;
    alpha = rhoNew / denom;
    for (let i = 0; i < len; i++) s[i] = r[i]! - alpha * v[i]!;
    if (norm(s) / rhsNorm <= tolerance) {
      for (let i = 0; i < len; i++) x[i]! += alpha * phat[i]!;
      iterations += 1;
      return { x, iterations, residual: norm(s) / rhsNorm, converged: true };
    }
    precond(s, shat);
    apply(shat, t);
    const tt = dot(t, t);
    if (!(tt > 1e-300)) break;
    omega = dot(t, s) / tt;
    if (!Number.isFinite(omega) || !(Math.abs(omega) > 1e-300)) break;
    for (let i = 0; i < len; i++) {
      x[i]! += alpha * phat[i]! + omega * shat[i]!;
      r[i] = s[i]! - omega * t[i]!;
    }
    residual = norm(r) / rhsNorm;
    if (residual <= tolerance) {
      iterations += 1;
      return { x, iterations, residual, converged: true };
    }
    rho = rhoNew;
  }
  apply(x, Ax);
  for (let i = 0; i < len; i++) r[i] = rhs[i]! - Ax[i]!;
  residual = norm(r) / rhsNorm;
  return { x, iterations, residual, converged: residual <= tolerance };
}

function extractLocalF(op: Operator, globalMap: Int32Array): Float64Array {
  const count = globalMap.length;
  const localOf = new Map<number, number>();
  for (let p = 0; p < count; p++) localOf.set(globalMap[p]!, p);
  const f = new Float64Array(count * count);
  for (let p = 0; p < count; p++) {
    const g = globalMap[p]!;
    for (let e = op.rowPtr[g]!; e < op.rowPtr[g + 1]!; e++) {
      const q = localOf.get(op.col[e]!);
      if (q !== undefined) f[p * count + q] = op.value[e]!;
    }
  }
  return f;
}

type InteriorOccurrence = {
  path: string;
  group: AssemblyGroup;
  map: Int32Array;
  /** global index → local patch of this occurrence. */
  localOf: Map<number, number>;
};

function promotedOccurrences(plan: AssemblyPlan): InteriorOccurrence[] {
  const out: InteriorOccurrence[] = [];
  for (const group of plan.groups) {
    for (const path of group.eligible) {
      const map = group.map.get(path);
      if (!map || map.length === 0) continue;
      const localOf = new Map<number, number>();
      for (let p = 0; p < map.length; p++) localOf.set(map[p]!, p);
      out.push({ path, group, map, localOf });
    }
  }
  return out;
}

/** Build the shared-local-block operator, or explain why exact elimination cannot apply. */
export function buildExactOperator(
  op: Operator,
  plan: AssemblyPlan,
  height: number,
  cache: ExactFactorCache,
  rho: Float64Array,
): {
  operator: Operator;
  fByGroup: Map<string, Float64Array>;
  occurrences: InteriorOccurrence[];
  factorHits: number;
  factorMisses: number;
  factorsFactored: number;
  multiRhsSolves: number;
  factors: Map<string, FactorEntry>;
  bytes: number;
} | { reason: string } {
  const occurrences = promotedOccurrences(plan);
  if (occurrences.length === 0) return { reason: 'no-promoted-occurrences' };
  const interiorOwner = new Map<number, InteriorOccurrence>();
  for (const occurrence of occurrences)
    for (const g of occurrence.map) interiorOwner.set(g, occurrence);

  const fByGroup = new Map<string, Float64Array>();
  for (const group of plan.groups) {
    if (!group.eligible.length) continue;
    const proto = group.eligible[0]!;
    const map = group.map.get(proto);
    if (!map) continue;
    fByGroup.set(group.key, extractLocalF(op, map));
  }

  // Build D4 operator: interior rows keep their exterior entries and take the
  // prototype's exact local exchange block mapped to their own local patches.
  const n = op.n;
  const rowPtr = new Int32Array(n + 1);
  const cols: number[] = [];
  const values: number[] = [];
  const rowSum = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const owner = interiorOwner.get(i);
    if (!owner) {
      for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++) {
        cols.push(op.col[e]!);
        values.push(op.value[e]!);
      }
    } else {
      const p = owner.localOf.get(i)!;
      const map = owner.map;
      // Keep every coupling outside this occurrence's own local block: true
      // exterior patches and direct rays to other occurrences. Own local block
      // entries are replaced by the shared prototype block below.
      const exterior: { col: number; value: number }[] = [];
      for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++) {
        const j = op.col[e]!;
        if (interiorOwner.get(j) === owner) continue;
        exterior.push({ col: j, value: op.value[e]! });
      }
      const f = fByGroup.get(owner.group.key)!;
      const count = map.length;
      for (let q = 0; q < count; q++) {
        const v = f[p * count + q]!;
        if (v !== 0) exterior.push({ col: map[q]!, value: v });
      }
      exterior.sort((a, b) => a.col - b.col);
      for (const entry of exterior) {
        cols.push(entry.col);
        values.push(entry.value);
      }
    }
    const row = i;
    rowPtr[row + 1] = cols.length;
  }
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let e = rowPtr[i]!; e < rowPtr[i + 1]!; e++) sum += values[e]!;
    rowSum[i] = sum;
  }
  const operator: Operator = {
    generation: op.generation,
    n,
    area: op.area,
    rowPtr,
    col: Int32Array.from(cols),
    value: Float64Array.from(values),
    rowSum,
    observed: op.observed,
    projectionMass: op.projectionMass,
    rawMass: op.rawMass,
    projection: op.projection,
    balanceSweeps: op.balanceSweeps,
    bytes:
      rowPtr.byteLength +
      cols.length * 4 +
      cols.length * 8 +
      3 * n * 8,
  };

  let factorHits = 0;
  let factorMisses = 0;
  let factorsFactored = 0;
  let multiRhsSolves = 0;
  let bytes = operator.bytes + fByGroup.size * occurrences[0]!.map.length ** 2 * 8;
  // Resolve factors for each occurrence; distinct material keys factor once,
  // identical (definition, material, height, local block) keys hit the cache.
  const resolved = new Map<string, FactorEntry>();
  for (const occurrence of occurrences) {
    const f = fByGroup.get(occurrence.group.key)!;
    const count = occurrence.map.length;
    const rhoLocal = new Float64Array(count * 3);
    for (let p = 0; p < count; p++) {
      const g = occurrence.map[p]!;
      rhoLocal[p * 3] = rho[g * 3]!;
      rhoLocal[p * 3 + 1] = rho[g * 3 + 1]!;
      rhoLocal[p * 3 + 2] = rho[g * 3 + 2]!;
    }
    const signature = bits(rhoLocal);
    const key = `${occurrence.group.key}|${signature}`;
    let entry = resolved.get(key) ?? cache.lookup(occurrence.group.key, height, f, rhoLocal);
    if (entry) {
      cache.noteHit();
      factorHits += 1;
    } else {
      cache.noteMiss();
      factorMisses += 1;
      entry = cache.store(occurrence.group.key, height, f, rhoLocal, count);
      factorsFactored += 1;
    }
    if (entry.lu.some((lu) => lu === null)) return { reason: 'singular-local-block' };
    resolved.set(key, entry);
    bytes += entry.bytes;
  }
  return {
    operator,
    fByGroup,
    occurrences,
    factorHits,
    factorMisses,
    factorsFactored,
    multiRhsSolves,
    factors: resolved,
    bytes,
  };
}

export type ExactSolveResult =
  | {
      ok: true;
      solution: Solution;
      heldOutResidual: { rms: number; max: number; ratio: number };
      stats: ExactWork;
      operatorUsed: Operator;
      bytes: number;
    }
  | { ok: false; reason: string; heldOutResidual?: number; bytes: number; factorHits?: number; factorMisses?: number; factorsFactored?: number };

/**
 * Solve the shared-local exact system by block elimination. `original` is the
 * frozen D1 operator; it is used only for the held-out residual certificate.
 */
export function solveExactAssemblies(args: {
  original: Operator;
  set: PatchSet;
  plan: AssemblyPlan;
  rho: Float64Array;
  h0: Float64Array;
  options: DiffuseOptions;
  cache: ExactFactorCache;
}): ExactSolveResult {
  const start = performance.now();
  const { original, set, plan, rho, h0, options: o, cache } = args;
  const built = buildExactOperator(original, plan, set.h, cache, rho);
  if ('reason' in built) {
    return {
      ok: false,
      reason: built.reason,
      bytes: 0,
    };
  }
  const op = built.operator;
  const n = op.n;
  const occurrences = built.occurrences;
  const interiorGlobal = new Set<number>();
  for (const occurrence of occurrences) for (const g of occurrence.map) interiorGlobal.add(g);
  const extGlobals: number[] = [];
  const extOfGlobal = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++)
    if (!interiorGlobal.has(i)) {
      extOfGlobal[i] = extGlobals.length;
      extGlobals.push(i);
    }
  const nE = extGlobals.length;
  if (nE > MAX_DENSE_EXTERIOR) {
    return { ok: false, reason: 'exterior-too-large', bytes: built.bytes };
  }
  const work: ExactWork = {
    ...emptyExactWork(),
    arm: 'exact',
    groups: plan.groups.length,
    promoted: occurrences.length,
    eliminatedOccurrences: occurrences.length,
    localPatches: occurrences.reduce((s, x) => s + x.map.length, 0),
    factorsFactored: built.factorsFactored,
    factorHits: built.factorHits,
    factorMisses: built.factorMisses,
    exteriorPatches: nE,
  };

  // Lossless/unbounded handling stays with the conventional solve.
  for (let k = 0; k < rho.length; k++) {
    if (!Number.isFinite(rho[k]!) || !Number.isFinite(h0[k]!) || rho[k]! >= 1 - 1e-12) {
      return { ok: false, reason: 'lossless-or-nonfinite', bytes: built.bytes };
    }
  }

  // Use the exact factor entries resolved during the build. Re-looking them up
  // in a bounded cache can evict earlier finishes before elimination reads them.
  const factors = built.factors;

  // Extract local-to-exterior and exterior-to-local blocks from the D4 operator.
  const kExt = occurrences.map((occurrence) => {
    const count = occurrence.map.length;
    const rows: { e: number; f: number }[][] = Array.from({ length: count }, () => []);
    for (let p = 0; p < count; p++) {
      const g = occurrence.map[p]!;
      for (let entry = op.rowPtr[g]!; entry < op.rowPtr[g + 1]!; entry++) {
        const e = extOfGlobal[op.col[entry]!]!;
        if (e >= 0) {
          const value = op.value[entry]!;
          if (value !== 0) rows[p]!.push({ e, f: value });
        }
      }
    }
    return rows;
  });
  const extRows = extGlobals.map((g) => {
    const toExt: { e: number; f: number }[] = [];
    const toInt: { k: number; p: number; f: number }[] = [];
    for (let entry = op.rowPtr[g]!; entry < op.rowPtr[g + 1]!; entry++) {
      const col = op.col[entry]!;
      const value = op.value[entry]!;
      if (!(value !== 0)) continue;
      const e = extOfGlobal[col]!;
      if (e >= 0) toExt.push({ e, f: value });
      else {
        for (let k = 0; k < occurrences.length; k++) {
          const p = occurrences[k]!.localOf.get(col);
          if (p !== undefined) {
            toInt.push({ k, p, f: value });
            break;
          }
        }
      }
    }
    return { toExt, toInt };
  });

  // Dense exterior Schur system per channel for the block-diagonal local
  // approximation M (all local A_kk identical/cached, cross-occurrence direct
  // rays kept for the exact closure correction).
  const S: Float64Array[] = [0, 1, 2].map(() => new Float64Array(nE * nE));
  const factorFor = (k: number) => {
    const occurrence = occurrences[k]!;
    const count = occurrence.map.length;
    const rhoLocal = new Float64Array(count * 3);
    for (let p = 0; p < count; p++) {
      const g = occurrence.map[p]!;
      rhoLocal[p * 3] = rho[g * 3]!;
      rhoLocal[p * 3 + 1] = rho[g * 3 + 1]!;
      rhoLocal[p * 3 + 2] = rho[g * 3 + 2]!;
    }
    return factors.get(`${occurrence.group.key}|${bits(rhoLocal)}`)!;
  };
  const kFactors = occurrences.map((_, k) => factorFor(k));
  const solveLocal = (k: number, c: number, rhsLocal: Float64Array, out: Float64Array) => {
    const entry = kFactors[k]!;
    const lu = entry.lu[c]!;
    const count = occurrences[k]!.map.length;
    luSolve(lu, count, rhsLocal, out);
    work.multiRhsSolves += 1;
  };
  for (let c = 0; c < 3; c++) {
    const matrix = S[c]!;
    for (let e = 0; e < nE; e++) {
      const g = extGlobals[e]!;
      const rhoE = rho[g * 3 + c]!;
      for (const { e: e2, f } of extRows[e]!.toExt) {
        matrix[e * nE + e2] = (e === e2 ? 1 : 0) - rhoE * f;
      }
      if (extRows[e]!.toExt.every((entry) => entry.e !== e)) matrix[e * nE + e] = 1;
    }
    // S -= Σ A_Ek A_kk^{-1} A_kE. Every occurrence reuses its cached local LU.
    for (let k = 0; k < occurrences.length; k++) {
      const occurrence = occurrences[k]!;
      const count = occurrence.map.length;
      const cols = new Set<number>();
      for (let p = 0; p < count; p++)
        for (const { e } of kExt[k]![p]!) cols.add(e);
      const z = new Float64Array(count);
      const rhsLocal = new Float64Array(count);
      for (const eCol of cols) {
        rhsLocal.fill(0);
        let any = false;
        for (let p = 0; p < count; p++) {
          for (const { e, f } of kExt[k]![p]!) {
            if (e !== eCol) continue;
            const g = occurrence.map[p]!;
            rhsLocal[p] = -rho[g * 3 + c]! * f;
            any = true;
          }
        }
        if (!any) continue;
        solveLocal(k, c, rhsLocal, z);
        for (let eRow = 0; eRow < nE; eRow++) {
          let sum = 0;
          for (const entry of extRows[eRow]!.toInt)
            if (entry.k === k) sum += entry.f * z[entry.p]!;
          if (sum === 0) continue;
          const gRow = extGlobals[eRow]!;
          matrix[eRow * nE + eCol]! += rho[gRow * 3 + c]! * sum;
        }
      }
    }
  }
  const schurLu: (Lu | null)[] = [];
  for (let c = 0; c < 3; c++) {
    if (nE === 0) {
      schurLu.push(null);
      continue;
    }
    const lu = luFactor(S[c]!, nE);
    if (!lu) return { ok: false, reason: 'singular-schur', bytes: built.bytes };
    schurLu.push(lu);
  }

  // RHS per channel; x0 is ignored because block elimination yields the direct
  // solution (and preconditioned refinement when occurrences cross-couple).
  const b = new Float64Array(3 * n);
  for (let k = 0; k < b.length; k++) b[k] = rho[k]! * h0[k]!;
  const x = new Float64Array(3 * n);

  // Apply M^{-1} with the cached local LU factors and the exterior Schur LU.
  // M keeps each occurrence's local block and all exterior coupling, omitting
  // only direct cross-occurrence interior coupling (handled by refinement).
  const applyPreconditioner = (r: Float64Array, out: Float64Array) => {
    out.fill(0);
    for (let c = 0; c < 3; c++) {
      const yLocal: Float64Array[] = [];
      for (let k = 0; k < occurrences.length; k++) {
        const occurrence = occurrences[k]!;
        const count = occurrence.map.length;
        const rhsLocal = new Float64Array(count);
        for (let p = 0; p < count; p++) rhsLocal[p] = r[occurrence.map[p]! * 3 + c]!;
        const y = new Float64Array(count);
        solveLocal(k, c, rhsLocal, y);
        yLocal.push(y);
      }
      const rhsE = new Float64Array(nE);
      for (let e = 0; e < nE; e++) {
        const g = extGlobals[e]!;
        const rhoE = rho[g * 3 + c]!;
        let sum = r[g * 3 + c]!;
        for (const entry of extRows[e]!.toInt)
          sum += rhoE * entry.f * yLocal[entry.k]![entry.p]!;
        rhsE[e] = sum;
      }
      const xE = new Float64Array(nE);
      if (nE > 0) luSolve(schurLu[c]!, nE, rhsE, xE);
      for (let e = 0; e < nE; e++) out[extGlobals[e]! * 3 + c] = xE[e]!;
      for (let k = 0; k < occurrences.length; k++) {
        const occurrence = occurrences[k]!;
        const count = occurrence.map.length;
        const rhsLocal = new Float64Array(count);
        for (let p = 0; p < count; p++) {
          let sum = 0;
          for (const { e, f } of kExt[k]![p]!) sum += f * xE[e]!;
          const g = occurrence.map[p]!;
          rhsLocal[p] = rho[g * 3 + c]! * sum;
        }
        const z = new Float64Array(count);
        solveLocal(k, c, rhsLocal, z);
        for (let p = 0; p < count; p++) {
          out[occurrence.map[p]! * 3 + c] = yLocal[k]![p]! + z[p]!;
        }
      }
    }
  };

  const interiorOwner = new Map<number, InteriorOccurrence>();
  for (const occurrence of occurrences)
    for (const g of occurrence.map) interiorOwner.set(g, occurrence);
  let crossCoupledEntries = 0;
  for (const occurrence of occurrences) {
    for (const g of occurrence.map) {
      for (let entry = op.rowPtr[g]!; entry < op.rowPtr[g + 1]!; entry++) {
        const other = interiorOwner.get(op.col[entry]!);
        if (other && other !== occurrence && op.value[entry]! !== 0) crossCoupledEntries += 1;
      }
    }
  }
  work.crossCoupledEntries = crossCoupledEntries;

  applyPreconditioner(b, x);
  // Refine against the full D4 operator even without cross-occurrence direct
  // coupling: this keeps the held-out certificate at solver tolerance when a
  // single occurrence is promoted or the dense Schur solve is ill-conditioned.
  {
    const applyFull = (vec: Float64Array, out: Float64Array) => {
      out.fill(0);
      for (let i = 0; i < n; i++) {
        let s0 = 0;
        let s1 = 0;
        let s2 = 0;
        for (let entry = op.rowPtr[i]!; entry < op.rowPtr[i + 1]!; entry++) {
          const j = op.col[entry]! * 3;
          const f = op.value[entry]!;
          s0 += f * vec[j]!;
          s1 += f * vec[j + 1]!;
          s2 += f * vec[j + 2]!;
        }
        out[i * 3] = vec[i * 3]! - rho[i * 3]! * s0;
        out[i * 3 + 1] = vec[i * 3 + 1]! - rho[i * 3 + 1]! * s1;
        out[i * 3 + 2] = vec[i * 3 + 2]! - rho[i * 3 + 2]! * s2;
      }
    };
    const refined = bicgstabPreconditioned(
      applyFull,
      applyPreconditioner,
      b,
      x,
      Math.min(1e-9, Math.max(1e-12, o.tolerance * 1e-4)),
      300,
    );
    work.iterations = refined.iterations;
    if (!refined.converged && refined.residual > 1e-6) {
      return {
        ok: false,
        reason: 'exact-not-converged',
        bytes: built.bytes,
        factorHits: built.factorHits,
        factorMisses: built.factorMisses,
        factorsFactored: built.factorsFactored,
      };
    }
    x.set(refined.x);
  }

  if (!x.every(Number.isFinite)) {
    return { ok: false, reason: 'non-finite-solution', bytes: built.bytes };
  }

  // Certify on the D4 operator and then on the untouched D1 physical operator.
  const withheld = new Uint8Array(n);
  const fullB = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) fullB[i * 3 + c] = rho[i * 3 + c]! * h0[i * 3 + c]!;
  const r = new Float64Array(3 * n);
  const resNorm = residual(op, rho, fullB, x, r);
  const q = contraction(op, rho, withheld);
  const { w } = weights(op, rho, withheld);
  let peakWeight = 0;
  for (const v of w) peakWeight = Math.max(peakWeight, v);
  let weighted = 0;
  for (let i = 0; i < r.length; i++) weighted = Math.max(weighted, Math.abs(r[i]!) / Math.max(w[i]!, 1e-30));
  const bound = q < 1 ? (peakWeight * weighted) / (1 - q) : Infinity;
  let scale = 0;
  for (const v of fullB) scale = Math.max(scale, v);
  for (const v of x) scale = Math.max(scale, Math.abs(v));
  const target = o.tolerance * Math.max(scale, 1e-30);
  const heldOut = relativeResidual(original, rho, h0, x);
  work.heldOutResidual = heldOut.ratio;
  if (!(heldOut.ratio <= o.assemblyResidualTolerance)) {
    return {
      ok: false,
      reason: 'held-out-residual',
      heldOutResidual: heldOut.ratio,
      bytes: built.bytes,
      factorHits: built.factorHits,
      factorMisses: built.factorMisses,
      factorsFactored: built.factorsFactored,
    };
  }
  work.accepted = true;
  work.bytes = built.bytes;
  work.milliseconds = performance.now() - start;
  const solution: Solution = {
    x,
    residual: resNorm,
    bound,
    q,
    sweeps: work.multiRhsSolves,
    multigrid: null,
    status: bound <= target ? 'converged' : Number.isFinite(bound) ? 'unconverged' : 'unbounded',
    withheld,
    milliseconds: work.milliseconds,
  };
  return {
    ok: true,
    solution,
    heldOutResidual: heldOut,
    stats: work,
    operatorUsed: op,
    bytes: built.bytes,
  };
}
