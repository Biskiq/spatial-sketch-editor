/**
 * D2 guard qualification on the cycle itself. The correction is accepted on the
 * exact residual of the correction alone, measured before any post-smoothing: a
 * solve limited to one cycle is compared with an independently assembled,
 * independently line-searched step. A cycle with no correction to offer (a solved
 * system) refuses, spends one plain sweep and leaves a coherent state.
 */
import { describe, expect, it, vi } from 'vitest';
import { applyFine } from '$lib/render/diffuse/compress';
import { buildCoarseOperator, solveCoarse } from '$lib/render/diffuse/coarse';
import { buildHierarchy } from '$lib/render/diffuse/hierarchy';
import { Multigrid, areaNorm } from '$lib/render/diffuse/multigrid';
import { residual, solve, sweep } from '$lib/render/diffuse/solve';
import { fourPatch, graphOf, levelOf, operatorOf } from './model';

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

describe('D2 correction-only acceptance', () => {
  it('matches the independently measured correction step on one cycle', () => {
    const system = fourPatch();
    const op = operatorOf(system.areas, system.exchange);
    const rho = Float64Array.from([0.22, 0.5, 0.92, 0.35].flatMap((v) => [v, v, v]));
    const h0 = Float64Array.from(
      system.forcing.flatMap((v, i) => [v / rho[i * 3]!, v / rho[i * 3 + 1]!, v / rho[i * 3 + 2]!]),
    );
    const b = new Float64Array(12);
    for (let k = 0; k < b.length; k++) b[k] = rho[k]! * h0[k]!;
    const graph = graphOf({ areas: system.areas, S: system.exchange });
    const hierarchy = buildHierarchy(graph, 'geometric', 2);
    const withheld = new Uint8Array(4);

    // Reproduce the pre-sweep of the cycle from the same warm start.
    const base = new Float64Array(12);
    const r = Float64Array.from(b);
    sweep(op, rho, b, base, withheld, r);
    residual(op, rho, b, base, r);
    const normBase = areaNorm(op.area, r);

    // The exact coarse direction and its exact fine image.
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

    // One cycle only: the stopping rule permits exactly two fine sweeps.
    const result = solve(
      op,
      rho,
      h0,
      new Float64Array(12),
      { tolerance: 0, maxSweeps: 2, solver: 'sweep' },
      { graph, hierarchy },
    );
    const mg = result.multigrid!;
    	    expect(mg.cycles).toBe(1);
	    expect(mg.attempted).toBe(1);
	    expect(mg.accepted).toBe(1);
	    expect(mg.refused).toBe(0);
	    expect(mg.preSweeps).toBe(1);
	    expect(mg.postSweeps).toBe(1);
	    expect(mg.fineSweeps).toBe(2);
	    expect(mg.acceptedSweeps).toBe(2);
	    expect(mg.rejectedSweeps).toBe(0);
    expect(mg.reduction).toBeCloseTo(ratio, 12);
    expect(mg.worstIncrease).toBe(0);

    // The published state is exactly the pre-sweep + αd + the post-sweep; the
    // post-sweep did not decide the acceptance.
    const expected = Float64Array.from(base);
    for (let k = 0; k < expected.length; k++) expected[k] = base[k]! + alpha[k % 3]! * d[k]!;
    sweep(op, rho, b, expected, withheld, step);
    for (let k = 0; k < expected.length; k++) expect(result.x[k]!).toBeCloseTo(expected[k]!, 12);
  });

  it('refuses a cycle with no correction to offer and keeps the state coherent', () => {
    const areas = [1, 1];
    const S = [
      [0, 0.5],
      [0.5, 0],
    ];
    const op = operatorOf(areas, S);
    const rho = new Float64Array(6).fill(0.5);
    const graph = graphOf({ areas, S });
    const hierarchy = buildHierarchy(graph, 'geometric', 1);
    const b = Float64Array.from([1, 0.25, 0.5, 0.75, 0.5, 0.25]);
    	    // The exact solution of this 2×2 system, A = I − diag(ρ)F with ρF = 0.25.
	    const x = new Float64Array(6);
	    const matrix = [
	      [1, -0.25],
	      [-0.25, 1],
	    ];
    for (let c = 0; c < 3; c++) {
      const rhs = [b[c]!, b[3 + c]!];
      const det = matrix[0]![0]! * matrix[1]![1]! - matrix[0]![1]! * matrix[1]![0]!;
      x[c] = (rhs[0]! * matrix[1]![1]! - matrix[0]![1]! * rhs[1]!) / det;
      x[3 + c] = (matrix[0]![0]! * rhs[1]! - matrix[1]![0]! * rhs[0]!) / det;
    }
    const withheld = new Uint8Array(2);
    const r = new Float64Array(6);
    residual(op, rho, b, x, r);
    const mg = new Multigrid(op, rho, b, withheld, { graph, hierarchy });
    expect(mg.enabled).toBe(true);
    const before = Float64Array.from(x);
    // One refused cycle must time the whole attempt, not only the fallback sweep:
    // the wrapper reads the clock once at entry and once at return.
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValueOnce(1_000).mockReturnValue(1_040);
    let spent = 0;
    try {
      spent = mg.cycle(x, r);
    } finally {
      now.mockRestore();
    }
    expect(spent).toBe(2);
    expect(mg.stats.cycleMs).toBe(40);
    	    expect(mg.stats.cycles).toBe(1);
	    expect(mg.stats.attempted).toBe(0);
	    expect(mg.stats.accepted).toBe(0);
	    expect(mg.stats.refused).toBe(1);
	    expect(mg.stats.fallsBack).toBe(1);
	    expect(mg.stats.preSweeps).toBe(1);
	    expect(mg.stats.postSweeps).toBe(0);
	    expect(mg.stats.fineSweeps).toBe(2);
	    expect(mg.stats.acceptedSweeps).toBe(0);
	    expect(mg.stats.rejectedSweeps).toBe(2);
    expect(mg.stats.worstIncrease).toBe(0);
    // The solved state is a fixed point of the sweep: the refusal preserves it,
    // and the stored residual is the exact residual of the published state.
    for (let k = 0; k < x.length; k++) expect(x[k]!).toBeCloseTo(before[k]!, 15);
    const exact = new Float64Array(6);
    residual(op, rho, b, x, exact);
    expect(mg.lastNorm).toBeCloseTo(Math.max(...exact.map(Math.abs)), 15);
    expect(areaNorm(op.area, r)).toBeCloseTo(areaNorm(op.area, exact), 15);
  });
});
