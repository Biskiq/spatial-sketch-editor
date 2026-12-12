// Focused partial-disc and simultaneous-body reference (E1 frontier items).
// Uses only this directory's independent reference (physics, deterministic, Monte Carlo);
// the matched inputs are MATCHED-INPUTS.md plus the two declared below.
//
//   node bodies.mjs [--workers=6] [--out=bodies.json]   (≈ 1 min on 6 workers)
//
// Partial disc (natural atmosphere). The Sun is a uniform disc of angular radius
// SUN_RADIUS_DEG whose centre is at elevation c ∈ {+0.2°, 0°, −0.2°}, azimuth 0. Every
// quantity is the disc average of the point-source reference over the disc: direct normal
// illuminance with a 48-node Gauss–Chebyshev (second kind) rule in elevation (a disc's
// chord-length weight), sky quantities with its 3-node rule (centre, c ± 0.707 r).
// Azimuthal extent is not integrated: it changes no quantity below by more than O(r²).
//
// Simultaneous bodies (natural). The Sun at −12°, azimuth 0, and a Moon of above-atmosphere
// illuminance MOON_LUX at elevation 25°, azimuth 150°. Transport is linear in its source, and
// the Moon is the solar spectral shape scaled by its flux (MATCHED-INPUTS.md), so the sky is
// L_sun(−12°, view) + (MOON_LUX / 127 500) · L_sun(25°, view azimuth − 150°). The solar part
// is the committed results.json; the lunar part is computed here.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ATMOSPHERES } from './physics.mjs';
import { directNormal } from './deterministic.mjs';
import { Pool, combineBatches, tQuantile975 } from './montecarlo.mjs';

const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? true];
}));
const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const OUT = args.out ? String(args.out) : here('bodies.json');
const WORKERS = +(args.workers ?? 6);

export const SUN_RADIUS_DEG = 0.2666;
export const DISC_CENTRES = [0.2, 0, -0.2];
export const MOON = { elevation: 25, azimuth: 150, lux: 0.27 };
export const SUN_WITH_MOON = -12;
const SUN_LUX = 127_500;
const atm = ATMOSPHERES.natural;

/** Gauss–Chebyshev (second kind) nodes and normalized weights on [−1, 1]. */
function chebyshevU(n) {
  const nodes = [];
  let total = 0;
  for (let i = 1; i <= n; i++) {
    const t = (i * Math.PI) / (n + 1);
    const w = Math.sin(t) ** 2;
    nodes.push({ x: Math.cos(t), w });
    total += w;
  }
  return nodes.map((p) => ({ x: p.x, w: p.w / total }));
}

const B0 = 8;
const PATHS = 25_000;
const MAX_BATCHES = 400;
const pool = new Pool(WORKERS);
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

/** One Monte Carlo estimate to a 95 % half-width goal (Y), seeds of equal size. */
async function estimate(key, sunElevation, mode, viewElevation, relativeAzimuth, goal) {
  const batches = [];
  const run = (from, to) =>
    Promise.all(
      Array.from({ length: to - from }, (_, i) =>
        pool
          .run({
            atmosphereId: 'natural', sunElevation, mode, viewElevation, relativeAzimuth,
            nPaths: PATHS, seedKey: `e1ref/bodies/${key}/b${from + i}`, neeMode: 'segment',
            mixU: sunElevation < 0 ? 0.2 : 0,
          })
          .then((b) => { batches[from + i] = b; }),
      ),
    );
  await run(0, B0);
  for (let round = 0; round < 3; round++) {
    const s = combineBatches(batches, 'total');
    const rel = s.mean.Y > 0 ? s.half95.Y / s.mean.Y : 0;
    if (rel <= goal) break;
    const sd = (rel * Math.sqrt(batches.length)) / tQuantile975(batches.length - 1);
    const need = Math.min(MAX_BATCHES, Math.ceil(1.15 * ((1.98 * sd) / goal) ** 2));
    if (need <= batches.length) break;
    await run(batches.length, need);
  }
  const s = combineBatches(batches, 'total');
  return { mean: s.mean, half95: s.half95, seeds: batches.length };
}

const result = {
  meta: {
    date: new Date().toISOString(),
    atmosphere: atm,
    sunRadiusDegrees: SUN_RADIUS_DEG,
    discCentres: DISC_CENTRES,
    moon: MOON,
    sunWithMoon: SUN_WITH_MOON,
    pathsPerSeed: PATHS,
  },
  partialDisc: [],
  simultaneous: null,
};

// --- Partial disc ----------------------------------------------------------------------------
const DISC_VIEWS = [
  { name: 'zenith', mode: 'view', elevation: 90, azimuth: 0 },
  { name: 'toward 5°', mode: 'view', elevation: 5, azimuth: 0 },
  { name: 'away 5°', mode: 'view', elevation: 5, azimuth: 180 },
  { name: 'diffuse', mode: 'diffuse' },
];
const fine = chebyshevU(48);
const coarse = chebyshevU(3);
for (const c of DISC_CENTRES) {
  let direct = 0;
  for (const { x, w } of fine) direct += w * directNormal(atm, c + x * SUN_RADIUS_DEG).Y;
  const point = directNormal(atm, c).Y;
  const views = [];
  for (const v of DISC_VIEWS) {
    let mean = 0;
    let variance = 0;
    const points = [];
    for (const { x, w } of coarse) {
      const se = +(c + x * SUN_RADIUS_DEG).toFixed(4);
      const e = await estimate(`disc/${c}/${v.name}/${se}`, se, v.mode, v.elevation, v.azimuth, se >= 0 ? 0.02 : 0.04);
      mean += w * e.mean.Y;
      variance += (w * e.half95.Y) ** 2;
      points.push({ sunElevation: se, weight: w, Y: e.mean.Y, half95: e.half95.Y });
    }
    views.push({ ...v, discY: mean, discHalf95: Math.sqrt(variance), points });
    log(`disc ${c}° ${v.name}: ${mean.toPrecision(4)} ± ${Math.sqrt(variance).toPrecision(2)}`);
  }
  result.partialDisc.push({ centre: c, directNormal: { discY: direct, pointY: point }, views });
}

// --- Simultaneous bodies -----------------------------------------------------------------------
const reference = JSON.parse(readFileSync(here('results.json'), 'utf8'));
const solar = reference.atmospheres.natural.sunElevations[String(SUN_WITH_MOON)];
const scale = MOON.lux / SUN_LUX;
const directions = [];
for (const d of solar.directions) {
  const lunarAzimuth = ((d.relativeAzimuth - MOON.azimuth) % 360 + 540) % 360 - 180;
  const lunar = await estimate(
    `moon/${d.elevation}/${Math.abs(lunarAzimuth)}`,
    MOON.elevation, 'view', d.elevation, Math.abs(lunarAzimuth), 0.02,
  );
  directions.push({
    elevation: d.elevation,
    relativeAzimuth: d.relativeAzimuth,
    sunY: d.mcTotal.mean.Y,
    sunHalf95: d.mcTotal.half95.Y,
    moonY: scale * lunar.mean.Y,
    moonHalf95: scale * lunar.half95.Y,
    Y: d.mcTotal.mean.Y + scale * lunar.mean.Y,
    half95: Math.hypot(d.mcTotal.half95.Y, scale * lunar.half95.Y),
  });
  log(`moon view ${d.elevation}/${d.relativeAzimuth}: sun ${d.mcTotal.mean.Y.toPrecision(3)} moon ${(scale * lunar.mean.Y).toPrecision(3)}`);
}
const lunarDiffuse = await estimate('moon/diffuse', MOON.elevation, 'diffuse', undefined, undefined, 0.02);
result.simultaneous = {
  directions,
  diffuse: {
    sunY: solar.diffuseHorizontal.mean.Y,
    moonY: scale * lunarDiffuse.mean.Y,
    Y: solar.diffuseHorizontal.mean.Y + scale * lunarDiffuse.mean.Y,
    half95: Math.hypot(solar.diffuseHorizontal.half95.Y, scale * lunarDiffuse.half95.Y),
  },
};
await pool.close();
writeFileSync(OUT, `${JSON.stringify(result, null, 1)}\n`);
log('written', OUT);
