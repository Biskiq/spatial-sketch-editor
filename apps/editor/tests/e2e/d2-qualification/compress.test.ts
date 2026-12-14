/**
 * D2 bounded transfer-row compression against the recorded tree-cut counterexample.
 * A compressed cut is a proposal: it can break reciprocity, so every accepted step
 * and every settlement stays on the original reciprocal fine operator.
 */
import { describe, expect, it } from 'vitest';
import {
  approximateMatvec,
  buildPatchTree,
  buildPlan,
  cutBound,
  cutRow,
} from '$lib/render/diffuse/compress';
import { buildHierarchy } from '$lib/render/diffuse/hierarchy';
import { solve } from '$lib/render/diffuse/solve';
import { graphOf, operatorOf, treeOf } from './model';

const areas = [1, 1, 1];
/** Per-patch vectors are three channels per patch. */
const vector = (a: readonly [number, number, number]) => Float64Array.from(a.flatMap((v) => [v, v, v]));
const S = [
  [0, 0.75, 0.25],
  [0.75, 0, 0],
  [0.25, 0, 0],
];

/** The recorded test: leaves at x = 0, 10, 11, so [1,3) is one node. */
const tree = treeOf([0, 1, 2], areas);
const op = operatorOf(areas, S);

describe('D2 tree cut', () => {
  it('drops a zero-mass sibling and emits the donor node [1,3)', () => {
    const row = new Map([
      [1, 0.75],
      [2, 0.25],
    ]);
    const cut = cutRow(tree, row, 1);
    expect(cut.nodes.length).toBe(1);
    // Node 3 covers patches 1 and 2; it is the right child of the root.
    expect(tree.patch[cut.nodes[0]!]).toBe(-1);
    expect(cut.mass[0]).toBeCloseTo(1, 15);
    const out = new Float64Array(3);
    approximateMatvec(
      tree,
      { cuts: [cut], budget: 1, entries: 1, exactRows: 0, leafVisits: 0, constructionMs: 0, bytes: 0, bound: new Float64Array(3), fineBytes: 0 },
      vector([0, 1, 0]),
      out,
    );
    expect(out[0]).toBeCloseTo(0.5, 12);
  });

  it('is exact for constant exitance and attains W·TV on (0,1,0)', () => {
    const row = new Map([
      [1, 0.75],
      [2, 0.25],
    ]);
    const cut = cutRow(tree, row, 1);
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
    const constant = vector([2, 2, 2]);
    const gathered = new Float64Array(3);
    approximateMatvec(tree, plan, constant, gathered);
    expect(gathered[0]).toBeCloseTo(2, 12);
    const spike = vector([0, 1, 0]);
    approximateMatvec(tree, plan, spike, gathered);
    // Effective row (0, ½, ½) against the true (0, ¾, ¼): error ¼.
    expect(gathered[0]).toBeCloseTo(0.5, 12);
    expect(Math.abs(gathered[0]! - 0.75)).toBeCloseTo(0.25, 12);
    // The cut bound equals the measured error and W·TV·(max B − min B).
    const bound = cutBound(tree, plan, spike, (w) => w);
    expect(bound[0]!).toBeGreaterThanOrEqual(Math.abs(gathered[0]! - 0.75));
    expect(bound[0]!).toBeCloseTo(0.25, 12);
  });

  it('keeps short rows exact', () => {
    const row = new Map([[1, 0.75]]);
    const cut = cutRow(tree, row, 2);
    expect(cut.exact).toBe(true);
    expect(cut.nodes.length).toBe(1);
    const plan = {
      cuts: [cut],
      budget: 2,
      entries: 1,
      exactRows: 1,
      leafVisits: 0,
      constructionMs: 0,
      bytes: 0,
      bound: new Float64Array(3),
      fineBytes: 0,
    };
    const out = new Float64Array(3);
    approximateMatvec(tree, plan, vector([0, 1, 0]), out);
    expect(out[0]).toBeCloseTo(0.75, 12);
  });

  it('charges weight quantization and reports the bound', () => {
    const row = new Map([
      [1, 0.7],
      [2, 0.65],
    ]);
    const cut = cutRow(tree, row, 1);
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
    const b = vector([0, 4, 0]);
    const fine = cutBound(tree, plan, b, (w) => w);
    const coarse = cutBound(tree, plan, b, (w) => Math.round(w * 4) / 4);
    expect(coarse[0]!).toBeGreaterThanOrEqual(fine[0]!);
    expect(coarse[0]!).toBeGreaterThan(0);
  });

  it('packs fewer entries than the fine operator and keeps its bytes in the plan', () => {
    const graph = graphOf({ areas, S });
    const built = buildPatchTree(graph);
    const plan = buildPlan(built, op, 1, op.bytes);
    expect(plan.fineBytes).toBe(op.bytes);
    expect(plan.entries).toBeLessThanOrEqual(op.col.length);
    expect(plan.entries).toBeGreaterThan(0);
    expect(plan.constructionMs).toBeGreaterThanOrEqual(0);
    expect(plan.leafVisits).toBeGreaterThan(0);
  });

  it('is a diagnostic only: a corrupted cut cannot change the published solve', () => {
    const n = 4;
    const heights = [0.9, 0.4, 0.7, 0.2];
    const S = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) => (i === j ? 0 : 0.2 * heights[i]! * heights[j]!)),
    );
    const op = operatorOf([1, 1, 1, 1], S);
    const graph = graphOf({ areas: [1, 1, 1, 1], S });
    const hierarchy = buildHierarchy(graph, 'geometric', 2);
    const tree = buildPatchTree(graph);
    const plan = buildPlan(tree, op, 1);
    const rho = new Float64Array(12).fill(0.6);
    const h0 = Float64Array.from([1, 0.2, 0.5, 0.4, 1, 0.3, 0.6, 0.2, 1, 0.5, 0.4, 0.7]);
    const running = { tolerance: 1e-8, maxSweeps: 64, solver: 'sweep' as const };
    const start = new Float64Array(12);
    const clean = solve(op, rho, h0, start, running, {
      graph,
      hierarchy,
      compression: { tree, plan },
    });
    // Scramble the cut: the diagnostic sees a nonsense gather, the solution must not.
    for (const cut of plan.cuts) {
      cut.mass.fill(0);
      cut.nodes.fill(0);
    }
    const corrupted = solve(op, rho, h0, start, running, {
      graph,
      hierarchy,
      compression: { tree, plan },
    });
    expect(Array.from(corrupted.x)).toEqual(Array.from(clean.x));
    expect(corrupted.residual).toBe(clean.residual);
    const stats = corrupted.multigrid!.compression!;
    expect(stats.mode).toBe('diagnostic');
    expect(stats.proposal).toBe(false);
    expect(stats.estimates).toBeGreaterThan(0);
    expect(stats.worstAlphaError).toBeGreaterThan(1e-3);
  });

  it('shows why a compressed cut cannot replace the reciprocal operator', () => {
    // The settled cut operator differs from the fine operator on (0,1,0): the
    // row becomes (0, ½, ½), so the remote result changes even with exact weights.
    const row = new Map([
      [1, 0.75],
      [2, 0.25],
    ]);
    const cut = cutRow(tree, row, 1);
    const plan = {
      cuts: [cut],
      budget: 1,
      entries: 1,
      exactRows: 0,
      leafVisits: 0,
      constructionMs: 0,
      bytes: 0,
      bound: new Float64Array(3),
      fineBytes: 0,
    };
    const out = new Float64Array(3);
    approximateMatvec(tree, plan, vector([0, 1, 0]), out);
    // Fine row 0 on B = (0,1,0) is 0.75.
    expect(out[0]).toBeCloseTo(0.5, 12);
    expect(Math.abs(out[0]! - 0.75)).toBeGreaterThan(0.1);
  });
});
