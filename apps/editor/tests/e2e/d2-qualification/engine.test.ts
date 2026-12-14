/**
 * D2 on the production engine: four arms against the conventional sweep with one
 * frozen fine operator, identical seeds and the same stopping rule. Every accepted
 * step is checked on that operator; a repaint with a stale warm start must settle to
 * the cold answer, and noisy fine samples must not increase the measured residual.
 */
import { describe, expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import { ARMS, type Arm } from '$lib/render/diffuse/hierarchy';
import type { DiffuseOptions, DiffuseSources } from '$lib/render/diffuse/types';
import { card, group, lambert, sealedRoom } from './../d1-qualification/fixtures';
import { opticalWorld } from './../d1-qualification/world';

const light: DiffuseSources = {
  sky: null,
  lights: [{ kind: 'point', key: 'p', position: [1.3, 1.7, 2.1], intensity: [40, 38, 34] }],
  key: 'point',
};

const options = (arm: 'off' | Arm, extra: Partial<DiffuseOptions> = {}): Partial<DiffuseOptions> => ({
  patch: 1,
  rays: 64,
  maxRays: 64,
  tolerance: 1e-6,
  mgTarget: 16,
  multigrid: arm,
  ...extra,
});

function scene() {
  return opticalWorld([
    group(
      sealedRoom([4, 3, 5], lambert(0.82)),
      card([2, 0.05, 2.5], [0, 1, 0], 1, lambert(0.08)),
      card([3.2, 1.4, 2.5], [-1, 0, 0], 1, lambert(0.35)),
    ),
  ]);
}

async function run(
  world: ReturnType<typeof scene>,
  engine: DiffuseEngine,
  sources: DiffuseSources = light,
): Promise<DiffuseResult> {
  const result = await engine.update(world.scene, {
    reflectance: world.reflectance(),
    sources,
    receivers: [{ position: [2, 1, 2.5], normal: [0, 1, 0] }],
    changes: world.take(),
    gatherRays: 128,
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

	describe('D2 engine arms', () => {
	  it('reuses a factorization for an equal-albedo repeat and misses after a repaint', async () => {
	    const world = scene();
	    await world.install();
	    const engine = new DiffuseEngine(options('geometric'));
	    const first = await run(world, engine);
	    const before = first.solve.multigrid!;
	    expect(before.factorizations).toBe(1);
	    expect(before.cacheHits).toBe(0);
	    // Same operator, same final basis and the same albedo bits: a full hit.
	    const again = await run(world, engine);
	    const reuse = again.solve.multigrid!;
	    expect(reuse.basis).toBe(before.basis);
	    expect(reuse.factorizations).toBe(0);
	    expect(reuse.cacheHits).toBe(1);
	    // A repaint keeps the operator and the hierarchy but changes the albedo, so
	    // the same basis must not reuse the old factor.
	    const table = world.reflectance((material) => {
	      const colour = (material as { color?: { r: number; g: number; b: number } }).color;
	      return colour ? ([colour.r * 0.5, colour.g * 0.5, colour.b * 0.5] as [number, number, number]) : undefined;
	    });
	    const repaint = (await engine.update(world.scene, {
	      reflectance: table,
	      sources: light,
	      receivers: [{ position: [2, 1, 2.5], normal: [0, 1, 0] }],
	      changes: world.take(),
	      gatherRays: 128,
	    })) as DiffuseResult;
	    const changed = repaint.solve.multigrid!;
	    expect(changed.basis).toBe(before.basis);
	    expect(changed.factorizations).toBe(1);
	    expect(changed.cacheHits).toBe(0);
	  }, 300_000);

  it('matches the conventional sweep at the same tolerance for all four arms', async () => {
    const world = scene();
    await world.install();
    const reference = await run(world, new DiffuseEngine(options('off')));
    expect(reference.status).toBe('converged');
    expect(reference.quality).toBe('qualified');
    const rows: Record<string, unknown>[] = [];
    for (const arm of ARMS) {
      const result = await run(world, new DiffuseEngine(options(arm)));
      expect(result.status, arm).toBe(reference.status);
      expect(result.quality, arm).toBe(reference.quality);
      const difference = relativeDifference(result.patches.b, reference.patches.b);
      expect(difference, arm).toBeLessThan(1e-4);
      const mg = result.solve.multigrid;
      expect(mg, arm).not.toBeNull();
      expect(mg!.coarse, arm).toBeGreaterThan(1);
      // An arm that runs out of admissible unions keeps its achieved dimension.
      expect(mg!.coarse, arm).toBeLessThanOrEqual(result.patches.keys.length);
      expect(mg!.worstIncrease, arm).toBeLessThanOrEqual(1e-9);
      expect(mg!.accepted + mg!.refused, arm).toBe(mg!.cycles);
	      expect(mg!.fineSweeps, arm).toBe(2 * mg!.cycles);
	      expect(mg!.preSweeps, arm).toBe(mg!.cycles);
	      expect(mg!.factorizations + mg!.cacheHits, arm).toBe(1);
      rows.push({
        arm,
        patches: result.patches.keys.length,
        coarse: mg!.coarse,
        levels: mg!.levels,
        fineSweeps: mg!.fineSweeps,
        cycles: mg!.cycles,
        accepted: mg!.accepted,
        refused: mg!.refused,
        spills: mg!.fallsBack,
        reduction: mg!.reduction,
        worstIncrease: mg!.worstIncrease,
        difference,
        ms: result.solve.milliseconds,
        bound: result.solve.bound,
      });
    }
    console.log('arms', JSON.stringify(rows));
  }, 300_000);

  it('settles a stale bright-to-dark repaint to the cold answer', async () => {
    const world = scene();
    await world.install();
    const engine = new DiffuseEngine(options('geometric'));
    const before = await run(world, engine);
    expect(before.solve.multigrid!.worstIncrease).toBeLessThanOrEqual(1e-9);
    // Repaint the 0.82 plaster through the live material, not the solver. The two
    // cards keep their albedo, so this is a partially stale warm start.
    const table = world.reflectance((material) => {
      const colour = (material as { color?: { r: number; g: number; b: number } }).color;
      if (!colour) return undefined;
      return Math.abs(colour.r - 0.82) < 1e-6
        ? ([0.05, 0.05, 0.05] as [number, number, number])
        : ([colour.r, colour.g, colour.b] as [number, number, number]);
    });
    const after = (await engine.update(world.scene, {
      reflectance: table,
      sources: light,
      receivers: [{ position: [2, 1, 2.5], normal: [0, 1, 0] }],
      changes: world.take(),
      gatherRays: 128,
    })) as DiffuseResult;
    const cold = (await new DiffuseEngine(options('geometric')).update(world.scene, {
      reflectance: table,
      sources: light,
      receivers: [{ position: [2, 1, 2.5], normal: [0, 1, 0] }],
      changes: [],
      gatherRays: 128,
    })) as DiffuseResult;
    expect(after.status).toBe(cold.status);
    expect(after.solve.multigrid!.worstIncrease).toBeLessThanOrEqual(1e-9);
    expect(relativeDifference(after.patches.b, cold.patches.b)).toBeLessThan(2e-4);
    expect(Math.max(...after.patches.b)).toBeLessThan(Math.max(...before.patches.b));
  }, 300_000);

  it('holds the guard on noisy fine samples at 16 rays', async () => {
    const world = scene();
    await world.install();
    const reference = await run(world, new DiffuseEngine(options('off', { rays: 16, maxRays: 16 })));
    for (const arm of ARMS) {
      const result = await run(world, new DiffuseEngine(options(arm, { rays: 16, maxRays: 16 })));
      expect(result.status, arm).toBe(reference.status);
      expect(result.solve.multigrid!.worstIncrease, arm).toBeLessThanOrEqual(1e-9);
      expect(relativeDifference(result.patches.b, reference.patches.b), arm).toBeLessThan(1e-3);
      expect(Math.min(...result.patches.b), arm).toBeGreaterThanOrEqual(-1e-9);
    }
  }, 300_000);

  it('keeps unequal albedo, a bright sliver and total area linear', async () => {
    const world = opticalWorld([
      group(
        sealedRoom([4, 3, 5], lambert(0.82)),
        card([2, 0.05, 2.5], [0, 1, 0], 0.25, lambert(0.98)),
        card([3.2, 1.4, 2.5], [-1, 0, 0], 2, lambert(0.04)),
        card([0.7, 1.4, 2.5], [1, 0, 0], 0.4, lambert(0.6)),
      ),
    ]);
    await world.install();
    const reference = await run(world, new DiffuseEngine(options('off')));
    expect(reference.patches.keys.length).toBeGreaterThan(8);
    const injected = (r: DiffuseResult) => {
      let sum = 0;
      for (let i = 0; i < r.patches.area.length; i++) sum += r.patches.area[i]! * r.patches.h0[i * 3]!;
      return sum;
    };
    for (const arm of ARMS) {
      const result = await run(world, new DiffuseEngine(options(arm)));
      expect(result.status, arm).toBe(reference.status);
      expect(result.solve.multigrid!.worstIncrease, arm).toBeLessThanOrEqual(1e-9);
      expect(relativeDifference(result.patches.b, reference.patches.b), arm).toBeLessThan(1e-4);
      expect(injected(result), arm).toBeCloseTo(injected(reference), 6);
      expect(Math.min(...result.patches.b), arm).toBeGreaterThanOrEqual(0);
    }
  }, 300_000);
});
