// Runs every predeclared E1 case and writes a self-describing results file.
//
//   node run.mjs                 full run -> results.json
//   node run.mjs --quick         smoke run (tiny path counts) -> results.quick.json
//   node run.mjs --only=natural  one atmosphere -> results.natural.json
//   options: --budget-min=80 (MC wall budget), --workers=6, --out=<file>
//
// Monte Carlo schedule: a pilot of B0 independent seeds (batches) per estimate, then extra seeds
// allocated from the observed spread to reach the precision goals within the wall budget
// (requirement first in priority order natural > hazy > dense > highsite > noozone > aloft, then
// stretch goals). Every batch is an independent seed of equal size; reported values are the
// seed mean and the Student-t 95 % half-width of the seed means.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ATMOSPHERES, ATMOSPHERE_ORDER, sunElevationsFor, viewDirectionsFor, TRANSMITTANCE_WAVELENGTHS, KNOWN_PATHS,
  uvPrime, SOLAR_K, R_SEA, R_TOP,
} from './physics.mjs';
import { directNormal, singleScatter, knownLengthTransmittances } from './deterministic.mjs';
import { Pool, combineBatches, tQuantile975 } from './montecarlo.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? true];
}));
const QUICK = !!args.quick;
const ONLY = args.only && args.only !== true ? String(args.only) : null;
const WORKERS = +(args.workers ?? 6);
const BUDGET_MS = (+(args['budget-min'] ?? (QUICK ? 1 : 80))) * 60_000;
const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const OUT = args.out ? String(args.out) : here(QUICK ? 'results.quick.json' : ONLY ? `results.${ONLY}.json` : 'results.json');

const B0 = QUICK ? 4 : 8; // pilot seeds per estimate (>= 4)
const PATHS_PER_BATCH = QUICK ? 2000 : 25000;
const MAX_BATCHES = QUICK ? 4 : 1600; // 40 M paths per estimate at most
const REQUIRED = (sunEl) => (sunEl >= 0 ? 0.02 : 0.05);
const STRETCH = (sunEl) => (sunEl >= 0 ? 0.01 : 0.03);
const MIX_U = (sunEl) => (sunEl < 0 ? 0.2 : 0); // defensive uniform-collision mixture in twilight
const SEED_SCHEME = 'xoshiro128** seeded with cyrb128("e1ref/v1/<atm>/<sun>/<mode>/<elev>/<az>/b<batch>")';

if (args.resummarize) {
  // Recompute derived summaries of an existing results file without rerunning anything.
  const file = args.out ? String(args.out) : here('results.json');
  const r = JSON.parse(readFileSync(file, 'utf8'));
  r.meta.singleScatterAgreement = singleScatterSummary(r.atmospheres);
  writeFileSync(file, JSON.stringify(r, null, 1));
  console.log(JSON.stringify(r.meta.singleScatterAgreement, null, 1));
  process.exit(0);
}
const t0 = Date.now();
const specPath = here('MATCHED-INPUTS.md');
const specHash = createHash('sha256').update(readFileSync(specPath)).digest('hex');
const atmIds = ONLY ? [ONLY] : ATMOSPHERE_ORDER;
for (const id of atmIds) if (!ATMOSPHERES[id]) throw new Error(`unknown atmosphere ${id}`);

const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

// ---------------------------------------------------------------------------------------------
// Deterministic part
// ---------------------------------------------------------------------------------------------

const results = {};
for (const id of atmIds) {
  const atm = ATMOSPHERES[id];
  const trans = knownLengthTransmittances(atm, KNOWN_PATHS, TRANSMITTANCE_WAVELENGTHS);
  results[id] = { parameters: atm, sunElevations: {} };
  for (const se of sunElevationsFor(id)) {
    const dn = directNormal(atm, se);
    const entry = {
      sunElevation: se,
      directNormal: { X: dn.X, Y: dn.Y, Z: dn.Z, blockedByGround: dn.blocked, unit: 'lux' },
      diffuseHorizontal: null,
      transmittance: trans,
      directions: [],
    };
    for (const v of viewDirectionsFor(id)) {
      const ss = singleScatter(atm, se, v.elevation, v.relativeAzimuth);
      entry.directions.push({
        elevation: v.elevation,
        relativeAzimuth: v.relativeAzimuth,
        hitsGround: ss.hitGround,
        singleDeterministic: { X: ss.X, Y: ss.Y, Z: ss.Z, subdivision: ss.sub, lastRefinementRelChange: ss.relChange },
        mcSingle: null,
        mcTotal: null,
        uPrimeVPrime: null,
      });
    }
    results[id].sunElevations[String(se)] = entry;
  }
}
log('deterministic part done');

// ---------------------------------------------------------------------------------------------
// Monte Carlo estimates
// ---------------------------------------------------------------------------------------------

const estimates = [];
for (const id of atmIds) {
  for (const se of sunElevationsFor(id)) {
    const entry = results[id].sunElevations[String(se)];
    estimates.push({ id, se, mode: 'diffuse', target: entry, key: `e1ref/v1/${id}/${se}/diffuse/-/-`, batches: [] });
    for (const d of entry.directions) {
      estimates.push({ id, se, mode: 'view', ve: d.elevation, az: d.relativeAzimuth, target: d, key: `e1ref/v1/${id}/${se}/view/${d.elevation}/${d.relativeAzimuth}`, batches: [] });
    }
  }
}
const priority = (e) => atmIds.indexOf(e.id);

const pool = new Pool(WORKERS);
let spentCoreMs = 0;
async function runBatches(e, from, to) {
  const jobs = [];
  for (let k = from; k < to; k++) {
    jobs.push(pool.run({
      atmosphereId: e.id, sunElevation: e.se, mode: e.mode, viewElevation: e.ve, relativeAzimuth: e.az,
      nPaths: PATHS_PER_BATCH, seedKey: `${e.key}/b${k}`, neeMode: 'segment', mixU: MIX_U(e.se),
    }).then((b) => { e.batches[k] = b; spentCoreMs += b.ms; }));
  }
  await Promise.all(jobs);
}
function stats(e) {
  const tot = combineBatches(e.batches, 'total');
  const rel = tot.mean.Y > 0 ? tot.half95.Y / tot.mean.Y : (tot.half95.Y === 0 ? 0 : Infinity);
  const ms = e.batches.reduce((a, b) => a + b.ms, 0) / e.batches.length;
  return { rel, ms, n: e.batches.length };
}
function batchesFor(e, goal) {
  const s = stats(e);
  if (s.rel === 0) return s.n;
  if (!Number.isFinite(s.rel)) return MAX_BATCHES;
  // half-width scales as t(B-1)/sqrt(B); 1.15 safety factor on the noisy variance estimate.
  const tNow = tQuantile975(s.n - 1);
  const sdOverMean = (s.rel * Math.sqrt(s.n)) / tNow;
  const need = Math.ceil(1.15 * ((1.98 * sdOverMean) / goal) ** 2);
  return Math.min(MAX_BATCHES, Math.max(s.n, need));
}

// Round 1: pilot.
await Promise.all(estimates.map((e) => runBatches(e, 0, B0)));
log(`pilot done: ${estimates.length} estimates x ${B0} seeds x ${PATHS_PER_BATCH} paths, ${(spentCoreMs / 1000).toFixed(0)} core-s`);
writeResults('pilot');

// Rounds 2..: allocate extra seeds within the budget, requirement first then stretch goals.
for (let round = 2; round <= 4 && !QUICK; round++) {
  const remainingCoreMs = (BUDGET_MS - (Date.now() - t0)) * WORKERS * 0.92;
  if (remainingCoreMs <= 0) break;
  const plan = new Map();
  let left = remainingCoreMs;
  const sorted = [...estimates].sort((a, b) => priority(a) - priority(b));
  for (const goalFn of [REQUIRED, STRETCH]) {
    for (const e of sorted) {
      const s = stats(e);
      const want = batchesFor(e, goalFn(e.se));
      const have = s.n + (plan.get(e) ?? 0);
      if (want <= have) continue;
      const extra = want - have;
      const affordable = Math.min(extra, Math.floor(left / s.ms));
      if (affordable <= 0) continue;
      plan.set(e, (plan.get(e) ?? 0) + affordable);
      left -= affordable * s.ms;
    }
  }
  if (plan.size === 0) break;
  const totalExtra = [...plan.values()].reduce((a, b) => a + b, 0);
  log(`round ${round}: ${plan.size} estimates, ${totalExtra} extra seeds, predicted ${((remainingCoreMs - left) / WORKERS / 60000).toFixed(1)} min`);
  await Promise.all([...plan.entries()].map(([e, k]) => runBatches(e, e.batches.length, e.batches.length + k)));
  writeResults(`round${round}`);
  // Stop early when every estimate meets its stretch goal.
  if (estimates.every((e) => stats(e).rel <= STRETCH(e.se))) break;
}
await pool.close();
writeResults('final');
log(`done -> ${OUT}`);

// ---------------------------------------------------------------------------------------------

function uvWithUncertainty(batches, mean) {
  const { u, v } = uvPrime(mean.X, mean.Y, mean.Z);
  if (u === null) return { u: null, v: null, half95: null };
  // Linearized (delta-method) seed spread of u', v'.
  const h = 1e-6;
  const grad = (f) => ['X', 'Y', 'Z'].map((c) => {
    const p = { ...mean };
    const dx = Math.abs(mean[c]) * h + 1e-30;
    p[c] += dx;
    return (f(p) - f(mean)) / dx;
  });
  const fu = (m) => uvPrime(m.X, m.Y, m.Z).u, fv = (m) => uvPrime(m.X, m.Y, m.Z).v;
  const gu = grad(fu), gv = grad(fv);
  const lin = (g) => batches.map((b) => g[0] * (b.total[0] - mean.X) + g[1] * (b.total[1] - mean.Y) + g[2] * (b.total[2] - mean.Z));
  const hw = (vals) => {
    const n = vals.length;
    const sd = Math.sqrt(vals.reduce((a, x) => a + x * x, 0) / (n - 1));
    return (tQuantile975(n - 1) * sd) / Math.sqrt(n);
  };
  return { u, v, half95: { u: hw(lin(gu)), v: hw(lin(gv)) } };
}

function writeResults(stage) {
  const notMet = [];
  const groups = {};
  for (const e of estimates) {
    if (!e.batches.length || e.batches.some((b) => !b)) continue;
    const tot = combineBatches(e.batches, 'total');
    const sin = combineBatches(e.batches, 'single');
    const rel = tot.mean.Y > 0 ? tot.half95.Y / tot.mean.Y : null;
    const req = REQUIRED(e.se);
    const precision = { relHalf95Y: rel, requiredRelHalf95Y: req, meetsRequirement: rel !== null && rel <= req, seeds: e.batches.length, pathsPerSeed: PATHS_PER_BATCH, totalPaths: e.batches.length * PATHS_PER_BATCH };
    const gk = `${e.id}/${e.se >= 0 ? 'day(sun>=0)' : 'twilight(sun<0)'}`;
    (groups[gk] ??= []).push(rel);
    if (!precision.meetsRequirement) notMet.push({ atmosphere: e.id, sunElevation: e.se, mode: e.mode, viewElevation: e.ve, relativeAzimuth: e.az, relHalf95Y: rel, meanY: tot.mean.Y });
    if (e.mode === 'diffuse') {
      e.target.diffuseHorizontal = { mean: tot.mean, half95: tot.half95, unit: 'lux', ...precision };
    } else {
      const d = e.target;
      d.mcSingle = { mean: sin.mean, half95: sin.half95 };
      d.mcTotal = { mean: tot.mean, half95: tot.half95, ...precision };
      d.uPrimeVPrime = uvWithUncertainty(e.batches, tot.mean);
      const det = d.singleDeterministic.Y;
      const z = sin.half95.Y > 0 ? Math.abs(sin.mean.Y - det) / (sin.half95.Y / tQuantile975(e.batches.length - 1)) : (sin.mean.Y === det ? 0 : Infinity);
      d.singleScatterCheck = { relDiffY: det > 0 ? (sin.mean.Y - det) / det : null, relHalf95Y: sin.mean.Y > 0 ? sin.half95.Y / sin.mean.Y : null, zScoreY: z };
    }
  }
  const groupSummary = Object.fromEntries(Object.entries(groups).map(([k, v]) => {
    const vals = v.filter((x) => x !== null);
    return [k, { estimates: v.length, maxRelHalf95Y: Math.max(...vals), medianRelHalf95Y: vals.sort((a, b) => a - b)[Math.floor(vals.length / 2)] }];
  }));
  const out = {
    schema: {
      description: 'Independent E1 reference: atmospheres -> sunElevations -> {directNormal (lux, XYZ), diffuseHorizontal (lux, MC mean & 95% half-width), transmittance (known-length paths at the observer, per wavelength), directions[] (view elevation/relative azimuth: singleDeterministic = converged single-scattering radiance incl. directly lit ground at ray end; mcSingle = MC first-vertex next-event contribution, same quantity; mcTotal = MC all orders; uPrimeVPrime of mcTotal)}',
      units: { radiance: 'cd/m^2 (Y), XYZ with 683 lm/W', illuminance: 'lux', lengths: 'm', wavelengths: 'nm', angles: 'deg' },
      uncertainty: 'half95 = t(0.975, seeds-1) * sd(seed means) / sqrt(seeds); every seed is an equal-size independent batch',
    },
    meta: {
      stage,
      date: new Date().toISOString(),
      node: process.version,
      specFile: 'MATCHED-INPUTS.md',
      specSha256: specHash,
      wallTimeSeconds: (Date.now() - t0) / 1000,
      mcCoreSeconds: spentCoreMs / 1000,
      workers: WORKERS,
      quick: QUICK,
      only: ONLY,
      estimator: { neeMode: 'segment', uniformCollisionMixture: { sunAtOrAboveHorizon: 0, twilight: 0.2 }, russianRouletteFromVertex: 4 },
      seeds: { scheme: SEED_SCHEME, pilotSeedsPerEstimate: B0, pathsPerSeed: PATHS_PER_BATCH, maxSeedsPerEstimate: MAX_BATCHES },
      precisionTargets: { required: { sunAtOrAboveHorizon: 0.02, twilight: 0.05 }, stretch: { sunAtOrAboveHorizon: 0.01, twilight: 0.03 }, metric: 'relative 95% half-width of total luminance Y' },
      spectral: { domain: [360, 830], deterministicQuadrature: '1 nm trapezoid', mcSampling: 'lambda ~ U(360,830) stratified per batch; weight 683*470 nm', solarK: SOLAR_K },
      geometry: { R_sea: R_SEA, R_top: R_TOP },
      precisionByGroup: groupSummary,
      notMeetingRequirement: notMet,
      singleScatterAgreement: singleScatterSummary(results),
    },
    atmospheres: results,
  };
  writeFileSync(OUT, JSON.stringify(out, null, 1));
}

/**
 * Agreement of the MC first-order estimate with the deterministic single-scattering integral.
 * Directions whose single scattering is negligible (< 1e-6 of the MC total, e.g. dense haze with
 * the Sun on the horizon, where the first-order term is 1e-9..1e-30 of the total and the MC
 * first-order estimator is a rare-event estimator) are listed separately and excluded from the z
 * statistics.
 */
export function singleScatterSummary(atmospheres) {
  const rows = [];
  for (const [id, a] of Object.entries(atmospheres)) {
    for (const [se, e] of Object.entries(a.sunElevations)) {
      for (const d of e.directions) {
        if (!d.mcSingle || !d.mcTotal) continue;
        const det = d.singleDeterministic.Y;
        const c = d.singleScatterCheck;
        rows.push({ case: `${id}/sun${se}/view(${d.elevation},${d.relativeAzimuth})`, det, mc: d.mcSingle.mean.Y, tot: d.mcTotal.mean.Y, ...c });
      }
    }
  }
  const negligible = rows.filter((r) => r.det < 1e-6 * r.tot);
  const zeroBoth = rows.filter((r) => r.det === 0 && r.mc === 0);
  const tested = rows.filter((r) => !(r.det < 1e-6 * r.tot) && r.det > 0 && Number.isFinite(r.zScoreY));
  const zs = tested.map((r) => r.zScoreY).sort((a, b) => a - b);
  const precise = tested.filter((r) => r.relHalf95Y !== null && r.relHalf95Y < 0.02);
  const worst = [...tested].sort((a, b) => b.zScoreY - a.zScoreY).slice(0, 8)
    .map((r) => ({ case: r.case, relDiffY: r.relDiffY, relHalf95Y: r.relHalf95Y, zScoreY: r.zScoreY }));
  return {
    directions: rows.length,
    tested: tested.length,
    zeroInBoth: zeroBoth.length,
    negligibleSingleScattering: negligible.filter((r) => !(r.det === 0 && r.mc === 0)).map((r) => ({ case: r.case, deterministicY: r.det, mcSingleY: r.mc, mcTotalY: r.tot })),
    zScore: zs.length ? { median: zs[Math.floor(zs.length / 2)], p95: zs[Math.floor(0.95 * (zs.length - 1))], max: zs[zs.length - 1], fractionBelow2: zs.filter((z) => z < 2).length / zs.length, fractionBelow3: zs.filter((z) => z < 3).length / zs.length } : null,
    meanRelDiffY: tested.length ? tested.reduce((a, r) => a + r.relDiffY, 0) / tested.length : null,
    whereRelHalf95Below2pct: { count: precise.length, maxAbsRelDiffY: Math.max(0, ...precise.map((r) => Math.abs(r.relDiffY))), medianAbsRelDiffY: precise.map((r) => Math.abs(r.relDiffY)).sort((a, b) => a - b)[Math.floor(precise.length / 2)] ?? null },
    worstZ: worst,
  };
}
