/**
 * D2 factorization identity. A factor is reused only for the same final refined
 * basis and albedo; a residual-dependent dipole split changes the basis, and an
 * equal-albedo solve with a different residual partition must miss. The engine
 * path is exercised through `solve`, which appends the post-split basis to the key.
 */
import { describe, expect, it } from 'vitest';
import {
  buildCoarseOperator,
  buildHierarchy,
  cloneHierarchy,
  digest,
  FactorCache,
  factorKey,
  splitDipoles,
} from '$lib/render/diffuse/hierarchy';
import { solve } from '$lib/render/diffuse/solve';
import { graphOf, levelOf, operatorOf } from './model';

const three = (values: readonly number[]) => Float64Array.from(values.flatMap((v) => [v, v, v]));

/** Eight equal patches, all verified links, so a constructive level has 4+4. */
function fixture() {
  const n = 8;
  const areas = Array.from({ length: n }, () => 1);
  const S = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      S[i]![j] = 0.1;
      S[j]![i] = 0.1;
    }
  const rho = new Float64Array(3 * n).fill(0.7);
  return {
    graph: graphOf({
      areas,
      S,
      roles: Array.from({ length: n }, () => 'room-floor:r1'),
      containers: Array.from({ length: n }, () => 'room:r1'),
    }),
    op: operatorOf(areas, S),
    rho,
  };
}

describe('D2 factorization identity', () => {
  const system = fixture();
  const base = buildHierarchy(system.graph, 'constructive', 2);
  expect(base.usable).toBe(true);

  const split = cloneHierarchy(base);
  const dipole = three([1, -1, 1, -1, 1, -1, 1, -1]);
  expect(splitDipoles(system.graph, split, dipole).splits).toBeGreaterThan(0);

  it('reuses only the exact final basis and albedo', () => {
    const cache = new FactorCache();
    const key = factorKey('hall|geometric|64', split.bottom, system.rho);
    const first = buildCoarseOperator(system.op, system.rho, split.bottom, cache, key);
    expect(first.factored).toBe(true);
    expect(first.fromCache).toBe(false);
    const second = buildCoarseOperator(system.op, system.rho, split.bottom, cache, key);
    expect(second.fromCache).toBe(true);
    expect(second.factored).toBe(false);
    expect(cache.hits).toBe(1);
    // A different albedo under the same key must miss: the cache compares bits.
    const repainted = Float64Array.from(system.rho);
    repainted[7] = 0.31;
    const third = buildCoarseOperator(system.op, repainted, split.bottom, cache, key);
    expect(third.fromCache).toBe(false);
    expect(third.factored).toBe(true);
  });

  it('invalidates on a residual dipole split that changes the basis', () => {
    const cache = new FactorCache();
    const baseKey = factorKey('hall|constructive|64', base.bottom, system.rho);
    const splitKey = factorKey('hall|constructive|64', split.bottom, system.rho);
    expect(splitKey).not.toBe(baseKey);
    // The two operators really differ: a stale hit would solve the wrong system.
    const a = buildCoarseOperator(system.op, system.rho, base.bottom);
    const b = buildCoarseOperator(system.op, system.rho, split.bottom);
    expect(a.count).not.toBe(b.count);
    expect(a.factored && b.factored).toBe(true);
    const first = buildCoarseOperator(system.op, system.rho, base.bottom, cache, baseKey);
    expect(first.factored).toBe(true);
    const second = buildCoarseOperator(system.op, system.rho, split.bottom, cache, splitKey);
    expect(second.fromCache).toBe(false);
    expect(second.factored).toBe(true);
    expect(cache.hits).toBe(0);
  });

  it('binds the solve key to the post-split basis', () => {
    const cache = new FactorCache();
    const accelerator = { graph: system.graph, hierarchy: base, cache, cacheKey: 'unit' };
    const running = { tolerance: 1e-12, maxSweeps: 64, solver: 'sweep' as const };
    // A residual dipole refines the constructive bottom before the first cycle.
    const dipoleRun = solve(system.op, system.rho, dipole, new Float64Array(24), running, accelerator);
    		expect(dipoleRun.multigrid!.dipoles).toBeGreaterThan(0);
		expect(dipoleRun.multigrid!.basis).not.toBe(digest(base.bottom.finePool));
    expect(dipoleRun.multigrid!.factorizations).toBe(1);
    // A uniform residual does not split, so the basis and the key differ.
    const uniform = three([1, 1, 1, 1, 1, 1, 1, 1]);
    const flatRun = solve(system.op, system.rho, uniform, new Float64Array(24), running, accelerator);
    expect(flatRun.multigrid!.dipoles).toBe(0);
    expect(flatRun.multigrid!.basis).not.toBe(dipoleRun.multigrid!.basis);
    expect(flatRun.multigrid!.factorizations).toBe(1);
    expect(flatRun.multigrid!.cacheHits).toBe(0);
    // Repeating the same basis and albedo reuses the factor.
    const again = solve(system.op, system.rho, uniform, new Float64Array(24), running, accelerator);
    expect(again.multigrid!.factorizations).toBe(0);
    expect(again.multigrid!.cacheHits).toBe(1);
    expect(again.multigrid!.basis).toBe(flatRun.multigrid!.basis);
  });
});

/** The hierarchy-level key must also see a different pool at the same dimension. */
describe('D2 factor key', () => {
  it('hashes the final pool, not only the count', () => {
    const a = levelOf([0, 0, 1, 1], [1, 1, 1, 1]);
    const b = levelOf([0, 1, 0, 1], [1, 1, 1, 1]);
    const rho = new Float64Array(12).fill(0.5);
    expect(a.count).toBe(b.count);
    expect(factorKey('k', a, rho)).not.toBe(factorKey('k', b, rho));
    expect(factorKey('k', a, rho)).toBe(factorKey('k', a, rho));
  });
});
