/**
 * D2 at Hall scale. This is a measurement lane, not a pass/fail renderer test.
 *
 * The architectural benchmark is the four-room staggered-door Hall chain at
 * 1,484 patches, with one frozen operator, identical seeds and the same stopping
 * rule for every arm. The specified 64-unknown target and the graph arm's
 * connected-component floor are reported as two separate comparisons. A
 * high-contrast bright-to-dark warm repaint carries its own matched conventional
 * control (the same retained sequence with `multigrid: 'off'`). Compression is
 * measured as a diagnostic: it never forms an accepted proposal.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { BoxGeometry, Mesh, type MeshLambertMaterial } from 'three';
import { afterAll, expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import { ARMS, type Arm } from '$lib/render/diffuse/hierarchy';
import type { DiffuseOptions } from '$lib/render/diffuse/types';
import { chainScene, CHAIN_RECEIVERS } from '../../../e2e/d1-qualification/chain';
import { lambert } from '../../../e2e/d1-qualification/fixtures';
import { opticalWorld } from '../../../e2e/d1-qualification/world';

const report: Record<string, unknown> = {};
const receivers = CHAIN_RECEIVERS.map(({ position, normal }) => ({ position, normal }));

afterAll(() => {
  mkdirSync('tests/e2e/d2-qualification/evidence', { recursive: true });
  writeFileSync(
    'tests/e2e/d2-qualification/evidence/d2-hall.json',
    JSON.stringify(report, null, 1),
  );
});

function median(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : 0.5 * (sorted[middle - 1]! + sorted[middle]!);
}

/**
 * Give each wall box the authored surface roles its face normals imply, so the
 * constructive arm seeds on real captured roles (`wall-side:…`, `room-floor:…`).
 */
function annotate(root: ReturnType<typeof chainScene>['root']) {
  for (const child of root.children) {
    const mesh = child as Mesh;
    if (!(mesh.geometry instanceof BoxGeometry)) continue;
    const name = mesh.name.split(':')[0]!;
    const normal = mesh.geometry.getAttribute('normal');
    const roles: string[] = [];
    // BoxGeometry: six groups of four vertices, two triangles each.
    for (let face = 0; face < 12; face++) {
      const vertex = Math.floor(face / 2) * 4;
      const x = normal.getX(vertex);
      const y = normal.getY(vertex);
      const z = normal.getZ(vertex);
      if (name.startsWith('floor')) roles.push(`room-floor:${name}`);
      else if (name === 'ceiling') roles.push('room-lid:hall');
      else {
        const axis =
          Math.abs(x) >= Math.abs(y) && Math.abs(x) >= Math.abs(z)
            ? 'x'
            : Math.abs(y) >= Math.abs(z)
              ? 'y'
              : 'z';
        const sign = (axis === 'x' ? x : axis === 'y' ? y : z) >= 0 ? '+' : '-';
        roles.push(`wall-side:${name}:${axis}${sign}`);
      }
    }
    mesh.userData.physicalSurfaceRoles = roles;
  }
}

function luminance(result: DiffuseResult, i: number) {
  const c = result.receivers;
  let sum = 0;
  for (let k = 0; k < 3; k++)
    sum += c.direct[i * 3 + k]! + c.sky[i * 3 + k]! + c.bounceOne[i * 3 + k]! + c.remaining[i * 3 + k]!;
  return sum;
}

function nrm(diff: readonly number[], reference: readonly number[]) {
  let num = 0;
  let den = 0;
  for (let i = 0; i < diff.length; i++) {
    num += diff[i]! ** 2;
    den += reference[i]! ** 2;
  }
  return Math.sqrt(num / Math.max(den, 1e-30));
}

const optionBase: Partial<DiffuseOptions> = {
  patch: 0.5,
  rays: 64,
  maxRays: 128,
  tolerance: 1e-6,
  projection: 'balance',
  mgTarget: 64,
};

async function update(
  world: ReturnType<typeof opticalWorld>,
  lights: ReturnType<typeof chainScene>['lights'],
  arm: 'off' | Arm,
  extra: Partial<DiffuseOptions> = {},
): Promise<{ result: DiffuseResult; wall: number }> {
  const engine = new DiffuseEngine({ ...optionBase, multigrid: arm, ...extra });
  const start = performance.now();
  const result = await engine.update(world.scene, {
    reflectance: world.reflectance(),
    sources: { sky: null, lights, key: 'warm' },
    receivers,
    changes: world.take(),
    gatherRays: 256,
  });
  const wall = performance.now() - start;
  if (result === 'cancelled') throw new Error('cancelled');
  return { result, wall };
}

/** Three paired cold runs; median solve and wall time, last result for values. */
async function paired(
  world: ReturnType<typeof opticalWorld>,
  lights: ReturnType<typeof chainScene>['lights'],
  arm: 'off' | Arm,
  extra: Partial<DiffuseOptions> = {},
) {
  const solveMs: number[] = [];
  const wallMs: number[] = [];
  let result: DiffuseResult | null = null;
  for (let rep = 0; rep < 3; rep++) {
    const run = await update(world, lights, arm, extra);
    result = run.result;
    solveMs.push(run.result.solve.milliseconds);
    wallMs.push(run.wall);
  }
  if (!result) throw new Error('no run');
	  return {
	    result,
	    solveMs: median(solveMs),
	    solveMin: Math.min(...solveMs),
	    solveMax: Math.max(...solveMs),
	    wallMs: median(wallMs),
	  };
}

function fields(result: DiffuseResult) {
  const mg = result.solve.multigrid;
  return {
    status: result.status,
    quality: result.quality,
    coarse: mg?.coarse ?? null,
    levels: mg?.levels ?? null,
    fineSweeps: result.solve.sweeps,
    cycles: mg?.cycles ?? null,
    accepted: mg?.accepted ?? null,
    refused: mg?.refused ?? null,
    coarseFailures: mg?.coarseFailures ?? null,
	    refusedRounding: mg?.refusedRounding ?? null,
	    refusedStep: mg?.refusedStep ?? null,
	    refusedReduction: mg?.refusedReduction ?? null,
	    refusedPublish: mg?.refusedPublish ?? null,
	    reduction: mg?.reduction ?? null,
    worstIncrease: mg?.worstIncrease ?? null,
    basis: mg?.basis ?? null,
    factorizations: mg?.factorizations ?? null,
    cacheHits: mg?.cacheHits ?? null,
    fineResidual: result.solve.residual,
    bound: result.solve.bound,
    retainedBytes: result.work.memory?.retained ?? 0,
    peakBytes: result.work.memory?.peak ?? 0,
  };
}

it('compares the four arms with the conventional sweep on the Hall at 1e-6', {
  timeout: 1_800_000,
}, async () => {
  const scene = chainScene();
  annotate(scene.root);
  const world = opticalWorld([scene.root]);
	  await world.install();
	  // One unmeasured solve so the first measured arm does not pay JS/CPU warmup.
	  await update(world, scene.lights, 'off');
	  const reference = await paired(world, scene.lights, 'off');
  const referenceLum = CHAIN_RECEIVERS.map((_, i) => luminance(reference.result, i));
  const rows: Record<string, unknown>[] = [
    {
	      arm: 'off',
	      ...fields(reference.result),
	      solveMs: reference.solveMs,
	      solveMin: reference.solveMin,
	      solveMax: reference.solveMax,
	      updateMs: reference.wallMs,
	      nrmse: 0,
	    },
  ];
  for (const arm of ARMS) {
    const run = await paired(world, scene.lights, arm);
    expect(run.result.status).toBe(reference.result.status);
    expect(run.result.solve.multigrid!.worstIncrease).toBeLessThanOrEqual(1e-9);
    const values = CHAIN_RECEIVERS.map((_, i) => luminance(run.result, i));
    rows.push({
      arm,
      ...fields(run.result),
      solveMs: run.solveMs,
	      solveMin: run.solveMin,
	      solveMax: run.solveMax,
	      updateMs: run.wallMs,
	      constructionMs: run.result.solve.multigrid!.constructionMs,
      coarseMs: run.result.solve.multigrid!.coarseMs,
      cycleMs: run.result.solve.multigrid!.cycleMs,
      nrmse: nrm(
        values.map((v, i) => v - referenceLum[i]!),
        referenceLum,
      ),
    });
  }
  report.hall = rows;
  console.log('hall', JSON.stringify(rows));
  for (const row of rows.slice(1)) expect(row.nrmse as number).toBeLessThan(1e-5);
  // Every accepted correction really reduced the frozen fine residual.
  for (const row of rows.slice(1)) {
	    expect((row.refused as number) + (row.accepted as number)).toBe(row.cycles);
	    expect(
	      (row.refused as number),
	    ).toBe(
	      (row.coarseFailures as number) +
	        (row.refusedRounding as number) +
	        (row.refusedStep as number) +
	        (row.refusedReduction as number) +
	        (row.refusedPublish as number),
	    );
	  }
});

it('compares the specified 64 target and the matched connected-component floor', {
  timeout: 1_800_000,
}, async () => {
  const scene = chainScene();
  const world = opticalWorld([scene.root]);
  await world.install();
  // The graph arm's admissible unions bottom out at the component count. Run both
  // comparisons: at the specified target and at the one dimension every arm reaches.
  const probe = await update(world, scene.lights, 'graph', { mgTarget: 64 });
  const floor = probe.result.solve.multigrid!.coarse;
  const comparisons: { name: string; target: number }[] = [
    { name: 'target-64', target: 64 },
    { name: 'matched-floor', target: floor },
  ];
  const reportRows: Record<string, unknown>[] = [];
  for (const comparison of comparisons) {
    const off = await paired(world, scene.lights, 'off', { mgTarget: comparison.target });
    reportRows.push({
      comparison: comparison.name,
      requested: comparison.target,
      arm: 'off',
      coarse: null,
      fineSweeps: off.result.solve.sweeps,
      solveMs: off.solveMs,
    });
    for (const arm of ARMS) {
      const run = await paired(world, scene.lights, arm, { mgTarget: comparison.target });
      const mg = run.result.solve.multigrid!;
      reportRows.push({
        comparison: comparison.name,
        requested: comparison.target,
        arm,
        coarse: mg.coarse,
        levels: mg.levels,
        fineSweeps: run.result.solve.sweeps,
        cycles: mg.cycles,
        reduction: mg.reduction,
        solveMs: run.solveMs,
        constructionMs: mg.constructionMs,
      });
    }
  }
  report.targets = reportRows;
  console.log('targets', JSON.stringify(reportRows));
});

it('holds a high-contrast bright-to-dark repaint against a matched conventional control', {
  timeout: 1_800_000,
}, async () => {
  // Room 1 is bright, rooms 2–4 are dark. The repaint publishes room 1 dark through
  // a stale warm start; both arms keep the same operator, patch set and receiver
  // rows, so the latency compares the two warm solves directly.
  const bright = [0.95, 0.9, 0.82] as [number, number, number];
  const dark = [0.07, 0.07, 0.08] as [number, number, number];
  const scene = chainScene({
    albedo: (_box, kind) => (kind === 'floor1' || kind === 'wall1' ? bright : dark),
  });
  const world = opticalWorld([scene.root]);
  await world.install();
  const changes = world.take();
  const basis = world.reflectance();
  const repainted = world.reflectance((material) => {
    const colour = (material as MeshLambertMaterial).color;
    return colour.r > 0.5 ? [0.04, 0.05, 0.05] : [colour.r, colour.g, colour.b];
  });
  const rows: Record<string, unknown>[] = [];
  const results = new Map<string, DiffuseResult>();
  for (const arm of ['off', 'geometric'] as const) {
    const latencies: number[] = [];
    let warm: DiffuseResult | null = null;
    let cold: DiffuseResult | null = null;
    for (let round = 0; round < 3; round++) {
      const engine = new DiffuseEngine({
        ...optionBase,
        tolerance: 1e-7,
        maxSweeps: 4096,
        multigrid: arm,
      });
      const coldResult = await engine.update(world.scene, {
        reflectance: basis,
        sources: { sky: null, lights: scene.lights, key: 'warm' },
        receivers,
        changes,
        gatherRays: 64,
      });
      if (coldResult === 'cancelled') throw new Error('cancelled');
      const start = performance.now();
      const warmResult = await engine.update(world.scene, {
        reflectance: repainted,
        sources: { sky: null, lights: scene.lights, key: 'warm' },
        receivers,
        changes: [],
        gatherRays: 64,
      });
      latencies.push(performance.now() - start);
      if (warmResult === 'cancelled') throw new Error('cancelled');
      expect(warmResult.work.exchange.rays).toBe(0);
      expect(warmResult.status).toBe(coldResult.status);
      if (arm !== 'off')
        expect(warmResult.solve.multigrid!.worstIncrease).toBeLessThanOrEqual(1e-9);
      expect(Math.max(...warmResult.patches.b)).toBeLessThan(Math.max(...coldResult.patches.b));
      warm = warmResult;
      cold = coldResult;
    }
    if (!warm || !cold) throw new Error('no repaint');
    results.set(arm, warm);
    rows.push({
      arm,
      ...fields(warm),
      latencyMs: median(latencies),
	      warmMs: warm.solve.milliseconds,
	      coldSweeps: cold.solve.sweeps,
      coldMs: cold.solve.milliseconds,
      exchangeRays: warm.work.exchange.rays,
      hierarchyBuilt: warm.work.hierarchy?.built ?? null,
      dipoleSplit: warm.solve.multigrid?.dipoles ?? null,
    });
  }
  const off = results.get('off')!;
  const accelerated = results.get('geometric')!;
  const offLum = CHAIN_RECEIVERS.map((_, i) => luminance(off, i));
  const mgLum = CHAIN_RECEIVERS.map((_, i) => luminance(accelerated, i));
  report.highContrast = {
    rows,
    nrmse:
      nrm(
        mgLum.map((v, i) => v - offLum[i]!),
        offLum,
      ),
  };
  console.log('highContrast', JSON.stringify(report.highContrast));
  // The corrected accelerator is allowed to refuse a correction that does not
	  // pay on a nearly settled repaint; the evidence records why.
	  for (const row of rows) {
	    const refused = row.refused as number | null;
	    if (refused === null) continue;
	    expect(refused).toBe(
	      (row.coarseFailures as number) +
	        (row.refusedRounding as number) +
	        (row.refusedStep as number) +
	        (row.refusedReduction as number) +
	        (row.refusedPublish as number),
	    );
	    expect(refused + (row.accepted as number)).toBe(row.cycles);
	  }
});

it('measures the compression cut as a diagnostic, not a proposal', {
  timeout: 1_800_000,
}, async () => {
  const scene = chainScene();
  const world = opticalWorld([scene.root]);
  await world.install();
  const flat = await update(world, scene.lights, 'geometric');
  const rows: Record<string, unknown>[] = [
    {
      compressed: false,
      fineSweeps: flat.result.solve.sweeps,
      solveMs: flat.result.solve.milliseconds,
      residual: flat.result.solve.residual,
    },
  ];
  for (const mgBudget of [1, 4, 16]) {
    const run = await update(world, scene.lights, 'geometric', { mgBudget });
    const stats = run.result.solve.multigrid!.compression!;
    rows.push({
      compressed: true,
      budget: mgBudget,
      mode: stats.mode,
      proposal: stats.proposal,
      estimates: stats.estimates,
      entries: stats.entries,
      exactRows: stats.exactRows,
      leafVisits: stats.leafVisits,
      constructionMs: stats.constructionMs,
      cutMs: stats.cutMs,
      bytes: stats.bytes,
      worstAlphaError: stats.worstAlphaError,
      fineSweeps: run.result.solve.sweeps,
      solveMs: run.result.solve.milliseconds,
      residual: run.result.solve.residual,
      // The diagnostic cannot change the published solution.
      identical:
        run.result.patches.b.length === flat.result.patches.b.length &&
        run.result.patches.b.every((v, i) => v === flat.result.patches.b[i]),
    });
    expect(stats.mode).toBe('diagnostic');
    expect(stats.proposal).toBe(false);
    expect(rows[rows.length - 1]!.identical).toBe(true);
  }
  report.compression = rows;
  console.log('compression', JSON.stringify(rows));
});
