/**
 * D2 numerical discriminators: the four-patch edit, a stale coarse operator, a noisy
 * fine operator and sealed components. The guard must never increase the measured
 * residual of the frozen fine operator on an accepted step, even when the coarse
 * matrix is wrong.
 */
import { describe, expect, it } from 'vitest';
import { applyFine } from '$lib/render/diffuse/compress';
import { buildCoarseOperator, solveCoarse } from '$lib/render/diffuse/coarse';
import { buildHierarchy } from '$lib/render/diffuse/hierarchy';
import { splitDipoles } from '$lib/render/diffuse/dipole';
import {
  applyDense,
  fourPatch,
  graphOf,
  levelOf,
  operatorOf,
  solveDense,
} from './model';

/** Area-weighted RMS of the three-channel residual. */
function areaNorm(area: ArrayLike<number>, r: ArrayLike<number>) {
  let num = 0;
  let den = 0;
  for (let i = 0; i < area.length; i++) {
    num += area[i]! * (r[i * 3]! ** 2 + r[i * 3 + 1]! ** 2 + r[i * 3 + 2]! ** 2);
    den += area[i]!;
  }
  return Math.sqrt(num / (3 * den));
}

/** The coarse error direction R r → A_c⁻¹ → P, exactly as the cycle forms it. */
function coarseDirection(
  op: ReturnType<typeof operatorOf>,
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

function lineSearch(
  op: ReturnType<typeof operatorOf>,
  rho: Float64Array,
  r: Float64Array,
  d: Float64Array,
) {
  const v = new Float64Array(3 * op.n);
  applyFine(op, rho, d, v);
  const alpha = [0, 1, 2].map((c) => {
    let num = 0;
    let den = 0;
    for (let i = 0; i < op.n; i++) {
      const a = op.area[i]!;
      num += a * r[i * 3 + c]! * v[i * 3 + c]!;
      den += a * v[i * 3 + c]! ** 2;
    }
    return den > 0 && Number.isFinite(num) && Number.isFinite(den) ? Math.min(1, Math.max(0, num / den)) : 0;
  });
  const next = new Float64Array(r.length);
  // The cycle applies nothing when every channel refuses the step.
  if (!alpha.some((a) => a > 0)) next.set(r);
  else for (let k = 0; k < r.length; k++) next[k] = r[k]! - alpha[k % 3]! * v[k]!;
  return { v, alpha, next };
}

const three = (values: readonly number[]) => Float64Array.from(values.flatMap((v) => [v, v, v]));

describe('D2 four-patch discriminator', () => {
  const system = fourPatch();
  const op = operatorOf(system.areas, system.exchange);
  const prior = solveDense(system.old, system.forcing);
  const applied = applyDense(system.new, prior);
  const residual = system.forcing.map((value, i) => value - applied[i]!);
  const rhoNew = Float64Array.from([0.22, 0.5, 0.92, 0.35].flatMap((v) => [v, v, v]));
  const rhoOld = new Float64Array(12).fill(0.98);
  const r = three(residual);

  it('keeps the exact correction identity for the warm start', () => {
    const correction = solveDense(system.new, residual);
    const exact = solveDense(system.new, system.forcing);
    for (let i = 0; i < exact.length; i++)
      expect(prior[i]! + correction[i]!).toBeCloseTo(exact[i]!, 12);
  });

  it('reduces the frozen fine residual with the current coarse operator', () => {
    const { d, solved } = coarseDirection(op, rhoNew, [0, 0, 1, 1], r);
    expect(solved).toBe(true);
    const step = lineSearch(op, rhoNew, r, d);
    for (const alpha of step.alpha) {
      expect(alpha).toBeGreaterThanOrEqual(0);
      expect(alpha).toBeLessThanOrEqual(1);
    }
    const before = areaNorm(op.area, r);
    const after = areaNorm(op.area, step.next);
    expect(after).toBeLessThanOrEqual(before * (1 + 1e-12));
    expect(after).toBeLessThan(before);
  });

  it('never increases the fine residual with a stale coarse operator', () => {
    // The coarse error uses the old albedo: experiment 3's pre-smoothed stale
    // correction. The line search and the guard use the new fine operator.
    const { d, solved } = coarseDirection(op, rhoOld, [0, 0, 1, 1], r);
    expect(solved).toBe(true);
    const step = lineSearch(op, rhoNew, r, d);
    const before = areaNorm(op.area, r);
    const after = areaNorm(op.area, step.next);
    expect(after).toBeLessThanOrEqual(before * (1 + 1e-12));
  });

  it('holds the guard for an unrelated (crossed) partition', () => {
    const { d, solved } = coarseDirection(op, rhoNew, [0, 1, 0, 1], r);
    expect(solved).toBe(true);
    const step = lineSearch(op, rhoNew, r, d);
    expect(areaNorm(op.area, step.next)).toBeLessThanOrEqual(areaNorm(op.area, r) * (1 + 1e-12));
  });

  it('rejects a non-finite direction instead of publishing it', () => {
    const d = new Float64Array(12).fill(Number.NaN);
    const step = lineSearch(op, rhoNew, r, d);
    expect(step.alpha.every((alpha) => alpha === 0)).toBe(true);
    expect(areaNorm(op.area, step.next)).toBeCloseTo(areaNorm(op.area, r), 15);
  });
});

describe('D2 noisy and disconnected fine operators', () => {
  it('keeps the measured residual non-increasing on a noisy fine operator', () => {
    const n = 12;
    const areas = Array.from({ length: n }, () => 1);
    const clean = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      clean[i]![j] = 0.4;
      clean[j]![i] = 0.4;
      clean[i]![i] = 0;
    }
    const noisy = clean.map((row, i) =>
      row.map((s, j) => (i === j ? 0 : s * (1 + 0.08 * Math.sin(i * 7 + j * 3)))),
    );
    const op = operatorOf(areas, noisy);
    const rho = new Float64Array(3 * n).fill(0.7);
    const b = new Float64Array(3 * n);
    for (let i = 0; i < 3 * n; i += 3) b[i] = 1;
    const x = Float64Array.from(b);
    // The warm-start residual of the clean operator at x = b: r = b − A x.
    const cleanOp = operatorOf(areas, clean);
    const applied = new Float64Array(3 * n);
    applyFine(cleanOp, rho, x, applied);
    const r = new Float64Array(3 * n);
    for (let k = 0; k < r.length; k++) r[k] = b[k]! - applied[k]!;
    const { d, solved } = coarseDirection(op, rho, [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1], r);
    expect(solved).toBe(true);
    const step = lineSearch(op, rho, r, d);
    expect(areaNorm(op.area, step.next)).toBeLessThanOrEqual(areaNorm(op.area, r) * (1 + 1e-12));
  });

  it('never joins disconnected components in a geometric hierarchy', () => {
    const areas = [1, 1, 1, 1];
    const S = [
      [0, 0.5, 0, 0],
      [0.5, 0, 0, 0],
      [0, 0, 0, 0.5],
      [0, 0, 0.5, 0],
    ];
    const graph = graphOf({ areas, S });
    const hierarchy = buildHierarchy(graph, 'geometric', 2);
    expect(hierarchy.counts.coarse).toBe(2);
    const pool = hierarchy.bottom.finePool;
    expect(pool[0]).toBe(pool[1]);
    expect(pool[2]).toBe(pool[3]);
    expect(pool[0]).not.toBe(pool[2]);
  });

  it('splits a constructive aggregate at a resolvable signed dipole only', async () => {
    const n = 8;
    const areas = Array.from({ length: n }, () => 1);
    const S = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        S[i]![j] = 0.2;
        S[j]![i] = 0.2;
      }
    const graph = graphOf({
      areas,
      S,
      roles: Array.from({ length: n }, () => 'room-floor:r1'),
      containers: Array.from({ length: n }, () => 'room:r1'),
    });
    const hierarchy = buildHierarchy(graph, 'constructive', 2);
    expect(hierarchy.counts.coarse).toBe(2);
    const before = hierarchy.counts.coarse;
    const residual = new Float64Array(3 * n);
    for (const i of [0, 1]) residual[i * 3] = 1;
    for (const i of [2, 3]) residual[i * 3] = -1;
    const result = splitDipoles(graph, hierarchy, residual);
    expect(result.splits).toBeGreaterThan(0);
    expect(hierarchy.counts.coarse).toBeGreaterThan(before);
    const pool = hierarchy.bottom.finePool;
    expect(pool[0]).toBe(pool[1]);
    expect(pool[2]).toBe(pool[3]);
    expect(pool[0]).not.toBe(pool[2]);
  });
});
