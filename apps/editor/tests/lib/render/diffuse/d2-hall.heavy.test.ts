/**
 * D2 at Hall scale: the four-room staggered-door chain, the approved aggregate
 * comparison at one frozen operator and stopping rule, a warm repaint, and the
 * bounded transfer compression. Writes the numbers the D2 qualification README
 * quotes. This is a measurement lane, not a pass/fail renderer test.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { BoxGeometry, Mesh } from 'three';
import { expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import { ARMS, type Arm } from '$lib/render/diffuse/hierarchy';
import type { DiffuseOptions } from '$lib/render/diffuse/types';
import { chainScene, CHAIN_RECEIVERS } from '../../../e2e/d1-qualification/chain';
import { lambert } from '../../../e2e/d1-qualification/fixtures';
import { opticalWorld } from '../../../e2e/d1-qualification/world';

const report: Record<string, unknown> = {};
const receivers = CHAIN_RECEIVERS.map(({ position, normal }) => ({ position, normal }));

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
        const axis = Math.abs(x) >= Math.abs(y) && Math.abs(x) >= Math.abs(z) ? 'x' : Math.abs(y) >= Math.abs(z) ? 'y' : 'z';
        const sign = (axis === 'x' ? x : axis === 'y' ? y : z) >= 0 ? '+' : '-';
        roles.push(`wall-side:${name}:${axis}${sign}`);
      }
    }
    mesh.userData.physicalSurfaceRoles = roles;
  }
}

async function solve(
  world: ReturnType<typeof opticalWorld>,
  lights: ReturnType<typeof chainScene>['lights'],
  arm: 'off' | Arm,
  extra: Partial<DiffuseOptions> = {},
): Promise<{ result: DiffuseResult; wall: number }> {
  const engine = new DiffuseEngine({
    patch: 0.5,
    rays: 64,
    maxRays: 128,
    tolerance: 1e-4,
    projection: 'balance',
    multigrid: arm,
    mgTarget: 64,
    ...extra,
  });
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

const lum = (r: DiffuseResult, i: number) => {
  const c = r.receivers;
  let sum = 0;
  for (let k = 0; k < 3; k++)
    sum += c.direct[i * 3 + k]! + c.sky[i * 3 + k]! + c.bounceOne[i * 3 + k]! + c.remaining[i * 3 + k]!;
  return sum;
};

function nrm(diff: number[], reference: number[]) {
  let num = 0;
  let den = 0;
  for (let i = 0; i < diff.length; i++) {
    num += diff[i]! ** 2;
    den += reference[i]! ** 2;
  }
  return Math.sqrt(num / Math.max(den, 1e-30));
}

it('compares the four D2 arms with the conventional sweep on the Hall chain', {
  timeout: 1_800_000,
}, async () => {
  const scene = chainScene();
  annotate(scene.root);
  const world = opticalWorld([scene.root]);
  await world.install();
  const reference = await solve(world, scene.lights, 'off');
  const referenceLum = CHAIN_RECEIVERS.map((_, i) => lum(reference.result, i));
  const rows: Record<string, unknown>[] = [
    {
      arm: 'off',
      status: reference.result.status,
      patches: reference.result.patches.keys.length,
      coarse: null,
      levels: null,
      fineSweeps: reference.result.solve.sweeps,
      accepted: null,
      refused: null,
      reduction: null,
      fineResidual: reference.result.solve.residual,
      bound: reference.result.solve.bound,
      solveMs: reference.result.solve.milliseconds,
      updateMs: reference.wall,
      nrmse: 0,
      peakBytes: reference.result.work.memory?.peak ?? 0,
      retainedBytes: reference.result.work.memory?.retained ?? 0,
    },
  ];
  for (const arm of ARMS) {
    const { result, wall } = await solve(world, scene.lights, arm);
    expect(result.status).toBe(reference.result.status);
    const mg = result.solve.multigrid!;
    expect(mg.worstIncrease).toBeLessThanOrEqual(1e-9);
    const values = CHAIN_RECEIVERS.map((_, i) => lum(result, i));
    rows.push({
      arm,
      status: result.status,
      patches: result.patches.keys.length,
      coarse: mg.coarse,
      levels: mg.levels,
      fineSweeps: result.solve.sweeps,
      accepted: mg.accepted,
      refused: mg.refused,
      reduction: mg.reduction,
      fineResidual: result.solve.residual,
      bound: result.solve.bound,
      solveMs: result.solve.milliseconds,
      updateMs: wall,
      nrmse: nrm(values.map((v, i) => v - referenceLum[i]!), referenceLum),
      peakBytes: result.work.memory?.peak ?? 0,
      retainedBytes: result.work.memory?.retained ?? 0,
      hierarchy: result.work.hierarchy,
      constructionMs: mg.constructionMs,
      coarseMs: mg.coarseMs,
      cycleMs: mg.cycleMs,
    });
  }
  report.cold = rows;
  console.log('cold', JSON.stringify(rows));
  for (const row of rows.slice(1)) expect(row.nrmse as number).toBeLessThan(0.02);
});

it('compares the arms at a tight matched tolerance', {
  timeout: 1_800_000,
}, async () => {
  const scene = chainScene();
  const world = opticalWorld([scene.root]);
  await world.install();
  const reference = await solve(world, scene.lights, 'off', { tolerance: 1e-6 });
  const referenceLum = CHAIN_RECEIVERS.map((_, i) => lum(reference.result, i));
  const rows: Record<string, unknown>[] = [];
  for (const arm of ['off', ...ARMS] as const) {
    // Three paired runs; the reported time is the best case for each arm.
    const times: number[] = [];
    let result: DiffuseResult | null = null;
    let wall = 0;
    for (let rep = 0; rep < 3; rep++) {
      const run = await solve(world, scene.lights, arm === 'off' ? 'off' : arm, { tolerance: 1e-6 });
      result = run.result;
      wall = Math.min(wall || Infinity, run.wall);
      times.push(run.result.solve.milliseconds);
    }
    if (!result) throw new Error('no run');
    const mg = result.solve.multigrid;
    const values = CHAIN_RECEIVERS.map((_, i) => lum(result, i));
    rows.push({
      arm,
      status: result.status,
      coarse: mg?.coarse ?? null,
      usable: mg ? mg.coarse > 1 && mg.fineSweeps > 0 : null,
      fineSweeps: result.solve.sweeps,
      cycles: mg?.cycles ?? null,
      accepted: mg?.accepted ?? null,
      refused: mg?.refused ?? null,
      reduction: mg?.reduction ?? null,
      fineResidual: result.solve.residual,
      bound: result.solve.bound,
      solveMs: result.solve.milliseconds,
      updateMs: wall,
      nrmse: nrm(values.map((v, i) => v - referenceLum[i]!), referenceLum),
      constructionMs: mg?.constructionMs ?? null,
      coarseMs: mg?.coarseMs ?? null,
      cycleMs: mg?.cycleMs ?? null,
      retainedBytes: result.work.memory?.retained ?? 0,
      peakBytes: result.work.memory?.peak ?? 0,
    });
  }
  report.tight = rows;
  console.log('tight', JSON.stringify(rows));
  for (const row of rows) expect(row.status).toBe(reference.result.status);
});

it('holds a matched coarse dimension for all four arms', {
  timeout: 1_800_000,
}, async () => {
  const scene = chainScene();
  const world = opticalWorld([scene.root]);
  await world.install();
  // The graph arm's admissible unions bottom out at a connected-component count.
  // Match every arm at that largest floor, so the comparison holds one dimension.
  const probe = await solve(world, scene.lights, 'graph', { mgTarget: 64, tolerance: 1e-6 });
  const target = probe.result.solve.multigrid!.coarse;
  const rows: Record<string, unknown>[] = [{ arm: 'graph', coarse: target, probe: true }];
  for (const arm of ARMS) {
    const { result } = await solve(world, scene.lights, arm, { mgTarget: target, tolerance: 1e-6 });
    const mg = result.solve.multigrid!;
    rows.push({
      arm,
      coarse: mg.coarse,
      fineSweeps: result.solve.sweeps,
      cycles: mg.cycles,
      reduction: mg.reduction,
      solveMs: result.solve.milliseconds,
      constructionMs: mg.constructionMs,
    });
    expect(mg.coarse, arm).toBe(target);
  }
  report.matched = rows;
  console.log('matched', JSON.stringify(rows));
});

it('measures the high-coupling regime where a coarse correction can pay', {
  timeout: 1_800_000,
}, async () => {
  // A bright sealed room: the operator has a slow global mode that geometric
  // aggregation should capture. This is the promotion candidate.
  const { sealedRoom, group } = await import('../../../e2e/d1-qualification/fixtures');
  const world = opticalWorld([group(sealedRoom([4, 3, 5], lambert(0.95)))]);
  await world.install();
  const sources = {
    sky: null,
    lights: [{ kind: 'point' as const, key: 'p', position: [1.3, 1.7, 2.1] as [number, number, number], intensity: [40, 38, 34] as [number, number, number] }],
    key: 'point',
  };
  const rows: Record<string, unknown>[] = [];
  for (const arm of ['off', 'geometric', 'graph', 'room', 'constructive'] as const) {
    const engine = new DiffuseEngine({
      patch: 0.5,
      rays: 64,
      maxRays: 64,
      tolerance: 1e-9,
      maxSweeps: 4096,
      multigrid: arm,
      mgTarget: 32,
    });
    const result = (await engine.update(world.scene, {
      reflectance: world.reflectance(),
      sources,
      receivers: [{ position: [2, 1, 2.5], normal: [0, 1, 0] }],
      changes: world.take(),
      gatherRays: 64,
    })) as DiffuseResult;
    rows.push({
      arm,
      status: result.status,
      patches: result.patches.keys.length,
      coarse: result.solve.multigrid?.coarse ?? null,
      fineSweeps: result.solve.sweeps,
      cycles: result.solve.multigrid?.cycles ?? null,
      reduction: result.solve.multigrid?.reduction ?? null,
      bound: result.solve.bound,
      solveMs: result.solve.milliseconds,
      constructionMs: result.solve.multigrid?.constructionMs ?? null,
    });
  }
  report.coupling = rows;
  console.log('coupling', JSON.stringify(rows));
});

it('measures a warm repaint with retained geometry and a reused hierarchy', {
  timeout: 1_800_000,
}, async () => {
  const scene = chainScene();
  const world = opticalWorld([scene.root]);
  await world.install();
  const engine = new DiffuseEngine({ patch: 0.5, rays: 64, maxRays: 128, tolerance: 1e-4, multigrid: 'geometric' });
  const first = (await engine.update(world.scene, {
    reflectance: world.reflectance(),
    sources: { sky: null, lights: scene.lights, key: 'warm' },
    receivers,
    changes: world.take(),
    gatherRays: 256,
  })) as DiffuseResult;
  expect(first.solve.multigrid!.worstIncrease).toBeLessThanOrEqual(1e-9);
  const floor = scene.root.children.find((child) => child.name.startsWith('floor1:')) as Mesh;
  floor.material = lambert(0.12);
  await world.install();
  const start = performance.now();
  const repaint = (await engine.update(world.scene, {
    reflectance: world.reflectance(),
    sources: { sky: null, lights: scene.lights, key: 'warm' },
    receivers,
    changes: world.take(),
    gatherRays: 256,
  })) as DiffuseResult;
  const latency = performance.now() - start;
  expect(repaint.work.exchange.rays).toBe(0);
  expect(repaint.solve.multigrid!.worstIncrease).toBeLessThanOrEqual(1e-9);
  const row = {
    status: repaint.status,
    exchangeRays: repaint.work.exchange.rays,
    replayed: repaint.work.exchange.recast,
    fineSweeps: repaint.solve.sweeps,
    cycles: repaint.solve.multigrid!.cycles,
    accepted: repaint.solve.multigrid!.accepted,
    refused: repaint.solve.multigrid!.refused,
    fineResidual: repaint.solve.residual,
    bound: repaint.solve.bound,
    latencyMs: latency,
    hierarchyBuilt: repaint.work.hierarchy?.built,
    constructionMs: repaint.solve.multigrid!.constructionMs,
    retainedBytes: repaint.work.memory?.retained ?? 0,
    peakBytes: repaint.work.memory?.peak ?? 0,
  };
  report.repaint = row;
  console.log('repaint', JSON.stringify(row));
});

it('measures bounded transfer compression against the flat fine operator', {
  timeout: 1_800_000,
}, async () => {
  const scene = chainScene();
  const world = opticalWorld([scene.root]);
  await world.install();
  const flat = await solve(world, scene.lights, 'geometric');
  const rows: Record<string, unknown>[] = [
    {
      arm: 'geometric',
      compressed: false,
      fineSweeps: flat.result.solve.sweeps,
      solveMs: flat.result.solve.milliseconds,
      residual: flat.result.solve.residual,
    },
  ];
  for (const mgBudget of [1, 4, 16]) {
    const { result } = await solve(world, scene.lights, 'geometric', { mgBudget });
    const stats = result.solve.multigrid!.compression!;
    rows.push({
      arm: 'geometric',
      compressed: true,
      budget: mgBudget,
      entries: stats.entries,
      exactRows: stats.exactRows,
      leafVisits: stats.leafVisits,
      constructionMs: stats.constructionMs,
      cutBytes: stats.bytes,
      worstAlphaError: stats.worstAlphaError,
      fineSweeps: result.solve.sweeps,
      solveMs: result.solve.milliseconds,
      residual: result.solve.residual,
      accepted: result.solve.multigrid!.accepted,
      refused: result.solve.multigrid!.refused,
    });
  }
  report.compression = rows;
  console.log('compression', JSON.stringify(rows));
  mkdirSync('tests/e2e/d2-qualification/evidence', { recursive: true });
  writeFileSync('tests/e2e/d2-qualification/evidence/d2-hall.json', JSON.stringify(report, null, 1));
  mkdirSync('tests/e2e/d2-qualification/evidence', { recursive: true });
  writeFileSync(
    'tests/e2e/d2-qualification/evidence/d2-hall.json',
    JSON.stringify(report, null, 1),
  );
});
