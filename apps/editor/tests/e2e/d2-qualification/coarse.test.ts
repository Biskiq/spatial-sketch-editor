/**
 * D2 coarse operator qualification. Every entry of the assembled, mass-normalized
 * Galerkin product is compared with an independently assembled dense `R A P` on a
 * system with unequal areas, heterogeneous per-channel albedo and internal
 * aggregate exchange. The directed blocks and the internal diagonal are checked
 * separately, and the coarse solve is compared with a dense solve.
 */
import { describe, expect, it } from 'vitest';
import { buildCoarseOperator, solveCoarse } from '$lib/render/diffuse/hierarchy';
import { fromCoarse, galerkin, levelOf, operatorOf, solveDense } from './model';

/** 10 unequal patches in four aggregates, with strong exchange inside each group. */
function fixture() {
  const areas = [0.25, 2, 0.5, 1.5, 0.8, 0.4, 3, 0.6, 1.2, 0.9];
  const n = areas.length;
  const S = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const link = (i: number, j: number, share: number) => {
    const s = share * Math.min(areas[i]!, areas[j]!);
    S[i]![j] = s;
    S[j]![i] = s;
  };
  // Group 0 {0,1,2} and group 1 {3,4} carry strong internal exchange; group 2
  // {5,6,7,8} is a chain; group 3 {9} is sealed from everything.
  link(0, 1, 0.35);
  link(0, 2, 0.6);
  link(1, 2, 0.45);
  link(2, 3, 0.02);
  link(3, 4, 0.9);
  link(4, 5, 0.03);
  link(5, 6, 0.55);
  link(6, 7, 0.7);
  link(7, 8, 0.4);
  link(5, 8, 0.25);
  const pool = [0, 0, 0, 1, 1, 2, 2, 2, 2, 3];
  const rho = new Float64Array(3 * n);
  	  for (let i = 0; i < n; i++)
	    for (let c = 0; c < 3; c++) rho[i * 3 + c] = 0.04 + 0.09 * i + 0.07 * c;
  return { areas, S, pool, rho, op: operatorOf(areas, S) };
}

function compare(actual: ReadonlyArray<ReadonlyArray<number>>, expected: ReadonlyArray<ReadonlyArray<number>>) {
  let worst = 0;
  for (let i = 0; i < expected.length; i++)
    for (let j = 0; j < expected[i]!.length; j++)
      worst = Math.max(worst, Math.abs(actual[i]![j]! - expected[i]![j]!));
  return worst;
}

describe('D2 mass-normalized Galerkin coarse operator', () => {
  const system = fixture();
  const bottom = levelOf(system.pool, system.op.area);
  const coarse = buildCoarseOperator(system.op, system.rho, bottom);
  const reference = galerkin(system.op, system.rho, system.pool);

  it('assembles every channel entry against an independent dense R A P', () => {
    expect(coarse.count).toBe(reference.count);
    expect(coarse.lu).not.toBeNull();
    for (let c = 0; c < 3; c++) {
      const worst = compare(
        Array.from({ length: coarse.count }, (_, i) =>
          Array.from(coarse.dense[c]!.subarray(i * coarse.count, (i + 1) * coarse.count)),
        ),
        reference.dense[c]!,
      );
      expect(worst, `channel ${c}`).toBeLessThan(1e-12);
    }
  });

  it('publishes the same systems through the normalized CSR and diagonal', () => {
    const published = fromCoarse(coarse);
    for (let c = 0; c < 3; c++)
      expect(compare(published[c]!, reference.dense[c]!)).toBeLessThan(1e-12);
    // The mass is exactly the restriction weight of each aggregate.
    for (let g = 0; g < coarse.count; g++) expect(coarse.mass[g]!).toBeCloseTo(reference.mass[g]!, 15);
  });

  it('keeps the directed albedo-weighted blocks separate', () => {
    // Unequal albedo makes (J,K) different from (K,J); merging them would average
    // two different physical transfers. At least one pair must differ materially.
    let worst = 0;
    for (let j = 0; j < reference.count; j++)
      for (let k = 0; k < reference.count; k++)
        worst = Math.max(worst, Math.abs(reference.dense[0]![j]![k]! - reference.dense[0]![k]![j]!));
    	    expect(worst).toBeGreaterThan(1e-4);
    for (let c = 0; c < 3; c++)
      for (let j = 0; j < coarse.count; j++)
        for (let k = 0; k < coarse.count; k++)
          expect(coarse.dense[c]![j * coarse.count + k]!).toBeCloseTo(reference.dense[c]![j]![k]!, 12);
  });

  it('subtracts internal aggregate exchange from the diagonal', () => {
    const withoutInternal = galerkin(system.op, system.rho, system.pool, { skipInternal: true });
    const internal = (group: number, channel: number) => {
      let sum = 0;
      for (let i = 0; i < system.op.n; i++) {
        if (system.pool[i] !== group) continue;
        for (let e = system.op.rowPtr[i]!; e < system.op.rowPtr[i + 1]!; e++)
          if (system.pool[system.op.col[e]!] === group)
            sum += system.op.area[i]! * system.rho[i * 3 + channel]! * system.op.value[e]!;
      }
      return sum / reference.mass[group]!;
    };
    // Groups 0, 1 and 2 recirculate energy, so their diagonal must be below one by
    // exactly the internal transfer over the aggregate mass.
    for (const group of [0, 1, 2])
      for (let c = 0; c < 3; c++) {
        const diagonal = coarse.diagonal[group * 3 + c]!;
        expect(diagonal).toBeLessThan(1 - 1e-3);
        expect(1 - diagonal).toBeCloseTo(internal(group, c), 15);
      }
    	    // The sealed single patch has no internal exchange: its diagonal stays one.
	    expect(coarse.diagonal[3 * 3]!).toBeCloseTo(1, 15);
    // A matrix with diagonal one and the same off-diagonal blocks differs
    // materially, so a test that only checks the blocks cannot pass the old bug.
    const gap = compare(
      Array.from({ length: coarse.count }, (_, i) =>
        Array.from(coarse.dense[0]!.subarray(i * coarse.count, (i + 1) * coarse.count)),
      ),
      withoutInternal.dense[0]!,
    );
    expect(gap).toBeGreaterThan(1e-3);
  });

  it('solves the normalized bottom like a dense solve', () => {
    const rhs = [
      [0.4, -1.2, 0.7, 0.05],
      [0.9, 0.3, -0.5, 0.2],
      [-0.2, 0.6, 1.1, -0.4],
    ].map((values) => Float64Array.from(values));
    const out = [0, 1, 2].map(() => new Float64Array(coarse.count));
    expect(solveCoarse(coarse, rhs, out)).toBe(true);
    for (let c = 0; c < 3; c++) {
      const dense = solveDense(reference.dense[c]!, Array.from(rhs[c]!));
      for (let g = 0; g < coarse.count; g++)
        expect(out[c]![g]!).toBeCloseTo(dense[g]!, 10);
    }
  });

  it('refuses a non-finite albedo instead of publishing a factor', () => {
    const broken = Float64Array.from(system.rho);
    broken[3 * 4] = Number.NaN;
    const refused = buildCoarseOperator(system.op, broken, bottom);
    expect(refused.lu).toBeNull();
    expect(refused.factored).toBe(false);
  });
});
