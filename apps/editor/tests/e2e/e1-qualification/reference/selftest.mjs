// Validation of the independent reference with checks that have analytic or conservation
// answers. Run: node selftest.mjs [--quick]. Writes selftest.json next to this file.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  R_SEA, R_TOP, ATMOSPHERES, GL6, glRule, makeMedium, spectralCoefficients, densityR, densityA, densityO,
  phaseRayleigh, phaseHG, sampleRayleighCos, sampleHGCos, exitSphere, hitGround, columnIntegrals,
  cmfX, cmfY, cmfZ, planck, SOLAR_K, SOLAR_LUX, integrateSpectrum, spectralGrid, solarIrradiance,
  directionFromElevAz,
} from './physics.mjs';
import { singleScatter, directNormal, spectralTables } from './deterministic.mjs';
import { Pool, combineBatches, sampleFlight, Xoshiro128ss, cyrb128 } from './montecarlo.mjs';

const quick = process.argv.includes('--quick');
const results = [];
function report(name, pass, detail) {
  results.push({ name, pass, ...detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`);
}
const rel = (a, b) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-300);

// 1. Colour matching and photometric normalization -----------------------------------------
{
  const iy = integrateSpectrum(cmfY, 1);
  report('CMF integral of ybar over 360-830 nm (WSS fit, 1 nm trapezoid) vs CIE 106.86 nm', rel(iy, 106.86) < 1e-3, {
    intX: +integrateSpectrum(cmfX, 1).toFixed(4), intY: +iy.toFixed(4), intZ: +integrateSpectrum(cmfZ, 1).toFixed(4), relToCIE: +rel(iy, 106.86).toExponential(2),
  });
  const y1 = 683 * integrateSpectrum((l) => SOLAR_K * planck(l) * cmfY(l), 1);
  const y01 = 683 * integrateSpectrum((l) => SOLAR_K * planck(l) * cmfY(l), 0.01);
  report('Photometric normalization 683*int(E*ybar) = 127500 lx', rel(y1, SOLAR_LUX) < 1e-12 && rel(y01, SOLAR_LUX) < 1e-4, {
    k: SOLAR_K, lux_1nm: y1, lux_continuous_0p01nm: y01, rel_1nm_vs_continuous: rel(y1, y01),
  });
}

// 2. Vertical columns -------------------------------------------------------------------------
{
  for (const id of ['natural', 'highsite', 'dense']) {
    const M = makeMedium(ATMOSPHERES[id]);
    const buf = new Float64Array(400), col = new Float64Array(3);
    const tTop = exitSphere(0, M.Rg, 0, 0, 1, 0, R_TOP);
    columnIntegrals(M, 0, M.Rg, 0, 0, 1, 0, tTop, col, buf);
    const c = spectralCoefficients(M, 550);
    const tauA = c.extA * col[1];
    const zg = M.Rg - R_SEA;
    const rayAnalytic = c.sR * M.HR * (Math.exp(-zg / M.HR) - Math.exp(-(R_TOP - R_SEA) / M.HR));
    const ozoneAnalytic = 15000; // area of the unit tent (fully above both grounds)
    report(`Vertical columns ${id} (aerosol tau_550 = tau_a, Rayleigh, ozone tent area)`,
      rel(tauA, ATMOSPHERES[id].tauA) < 1e-9 && rel(c.sR * col[0], rayAnalytic) < 1e-9 && rel(col[2], ozoneAnalytic) < 1e-9, {
        tauA550: tauA, tauR550: c.sR * col[0], tauR550analytic: rayAnalytic, ozoneColumnDU: (col[2] * M.nPeak) / 2.6867e20,
      });
  }
}

// 3. Column quadrature vs brute force ---------------------------------------------------------
{
  const M = makeMedium(ATMOSPHERES.aloft);
  const buf = new Float64Array(400), col = new Float64Array(3);
  const rays = [
    ['zenith from 1 km', [0, M.robs, 0], directionFromElevAz(90, 0)],
    ['elev 1 deg', [0, M.robs, 0], directionFromElevAz(1, 0)],
    ['horizontal (tangent) from 1 km', [0, M.robs, 0], directionFromElevAz(0, 0)],
    ['elev -0.9 deg (dips, misses ground)', [0, M.robs, 0], directionFromElevAz(-0.9, 0)],
    ['elev -5 deg (to ground)', [0, M.robs, 0], directionFromElevAz(-5, 0)],
    ['grazing chord tangent at 12.3 km', [0, R_SEA + 12300, 0], [1, 0, 0]],
  ];
  let worst = 0;
  const detail = {};
  for (const [name, p, d] of rays) {
    const tG = hitGround(p[0], p[1], p[2], d[0], d[1], d[2], M.Rg);
    const tEnd = Math.min(tG, exitSphere(p[0], p[1], p[2], d[0], d[1], d[2], R_TOP));
    columnIntegrals(M, p[0], p[1], p[2], d[0], d[1], d[2], tEnd, col, buf);
    const fast = [col[0], col[1], col[2]];
    // brute force: composite midpoint with 2e6 steps
    const N = quick ? 200000 : 2000000;
    const h = tEnd / N;
    let bR = 0, bA = 0, bO = 0;
    for (let i = 0; i < N; i++) {
      const t = (i + 0.5) * h;
      const x = p[0] + t * d[0], y = p[1] + t * d[1], z = p[2] + t * d[2];
      const r = Math.sqrt(x * x + y * y + z * z);
      bR += densityR(M, r); bA += densityA(M, r); bO += densityO(r);
    }
    const brute = [bR * h, bA * h, bO * h];
    const errs = fast.map((v, i) => (brute[i] > 1e-6 ? rel(v, brute[i]) : Math.abs(v - brute[i])));
    detail[name] = errs.map((e) => +e.toExponential(2));
    worst = Math.max(worst, ...errs);
  }
  report('Column integrals (GL6 between shell crossings) vs brute-force midpoint', worst < 2e-6, { maxRelErr: worst, perRay: detail });
}

// 4. Phase functions: normalization and sampling moments -------------------------------------
{
  const rule = glRule(200);
  let nR = 0, nH = 0, mH = 0;
  for (let i = 0; i < rule.n; i++) {
    const nu = rule.x[i];
    nR += 2 * Math.PI * rule.w[i] * phaseRayleigh(nu);
    nH += 2 * Math.PI * rule.w[i] * phaseHG(nu, 0.6);
    mH += 2 * Math.PI * rule.w[i] * phaseHG(nu, 0.6) * nu;
  }
  const rng = new Xoshiro128ss(cyrb128('phase'));
  const N = 2_000_000;
  let r1 = 0, r2 = 0;
  const hg = { 0.8: 0, 0.7: 0, 0.6: 0 };
  for (let i = 0; i < N; i++) {
    const mu = sampleRayleighCos(rng.next());
    r1 += mu; r2 += mu * mu;
    for (const g of [0.8, 0.7, 0.6]) hg[g] += sampleHGCos(rng.next(), g);
  }
  const ok = Math.abs(nR - 1) < 1e-10 && Math.abs(nH - 1) < 1e-6 && Math.abs(mH - 0.6) < 1e-6 &&
    Math.abs(r1 / N) < 2e-3 && Math.abs(r2 / N - 0.4) < 2e-3 && [0.8, 0.7, 0.6].every((g) => Math.abs(hg[g] / N - g) < 2e-3);
  report('Phase functions normalized; sampled moments (Rayleigh <mu>=0, <mu^2>=0.4; HG <mu>=g)', ok, {
    normRayleigh: nR, normHG06: nH, meanHG06_quadrature: mH, rayleighMeanMu: r1 / N, rayleighMeanMu2: r2 / N,
    hgMean: Object.fromEntries(Object.entries(hg).map(([g, v]) => [g, v / N])),
  });
}

// 5. Free-flight sampler: escape probability and KS uniformity of the sampled optical depth ---
{
  const cases = [['natural', 550, 30], ['hazy', 700, 10], ['dense', 450, 10], ['natural', 360, 0.5]];
  for (const [id, lambda, elev] of cases) {
    const M = makeMedium(ATMOSPHERES[id]);
    const c = spectralCoefficients(M, lambda);
    const p = [0, M.robs, 0], d = directionFromElevAz(elev, 0);
    const tEnd = exitSphere(p[0], p[1], p[2], d[0], d[1], d[2], R_TOP);
    const buf = new Float64Array(400), col = new Float64Array(3), fl = new Float64Array(3);
    const rng = new Xoshiro128ss(cyrb128('flight' + id));
    const N = quick ? 20000 : 100000;
    let esc = 0;
    const us = [];
    let maxAbsErr = 0;
    columnIntegrals(M, p[0], p[1], p[2], d[0], d[1], d[2], tEnd, col, buf);
    const tauTot = c.sR * col[0] + c.sA * col[1];
    for (let i = 0; i < N; i++) {
      sampleFlight(M, p[0], p[1], p[2], d[0], d[1], d[2], tEnd, c.sR, c.sA, c.aA, c.aO, -Math.log(1 - rng.next()), buf, fl);
      if (fl[2] === 0) { esc++; continue; }
      if (i % 50 === 0) {
        columnIntegrals(M, p[0], p[1], p[2], d[0], d[1], d[2], fl[0], col, buf, 4);
        const tauS = c.sR * col[0] + c.sA * col[1];
        const tauAbs = c.aA * col[1] + c.aO * col[2];
        maxAbsErr = Math.max(maxAbsErr, Math.abs(tauAbs - fl[1]) / Math.max(tauAbs, 1e-12));
        us.push((1 - Math.exp(-tauS)) / (1 - Math.exp(-tauTot)));
      }
    }
    us.sort((a, b) => a - b);
    let ks = 0;
    us.forEach((u, i) => { ks = Math.max(ks, Math.abs(u - (i + 1) / us.length), Math.abs(u - i / us.length)); });
    const ksCrit = 1.63 / Math.sqrt(us.length); // 1 % level
    const pEsc = Math.exp(-tauTot);
    const sdEsc = Math.sqrt((pEsc * (1 - pEsc)) / N);
    const ok = Math.abs(esc / N - pEsc) < 4 * sdEsc && ks < ksCrit && maxAbsErr < 1e-6;
    report(`Free-flight inversion ${id} ${lambda} nm elev ${elev}: escape fraction, KS of sampled tau, absorption depth`, ok, {
      escapeFraction: esc / N, expected: pEsc, sigma: sdEsc, ks, ksCrit1pct: ksCrit, maxRelErrAbsorptionDepth: maxAbsErr,
    });
  }
}

// 6. Deterministic single-scatter: spectral step and quadrature order ------------------------
{
  const a = ATMOSPHERES.natural;
  const r1 = singleScatter(a, 10, 15, 90, { checkOrder: true });
  const r05 = singleScatter(a, 10, 15, 90, { grid: spectralGrid(0.5) });
  const r5 = singleScatter(a, 10, 15, 90, { grid: spectralGrid(5) });
  const tw = singleScatter(a, -6, 5, 0, { checkOrder: true });
  report('Deterministic single scattering: refinement, GL order, spectral step', r1.relChange < 1e-4 && r1.orderCheck < 1e-4 && rel(r05.Y, r1.Y) < 1e-4 && tw.orderCheck < 1e-4, {
    sub: r1.sub, lastRefinementChange: r1.relChange, gl6VsGl10: r1.orderCheck, rel_1nm_vs_0p5nm_Y: rel(r1.Y, r05.Y), rel_1nm_vs_5nm_Y: rel(r1.Y, r5.Y),
    twilight_m6_el5_gl6VsGl10: tw.orderCheck, twilight_refinementChange: tw.relChange,
  });
}

// 7. Thin-limit analytic single scattering ----------------------------------------------------
{
  const ov = { rayleighScale: 1e-5, tauA: 0.0077e-5, D: 0, rho: 0 };
  const a = ATMOSPHERES.natural;
  const M = makeMedium(a, ov);
  const s = directionFromElevAz(45, 0);
  const nu = s[1]; // zenith view
  const grid = spectralGrid(1);
  let Y = 0;
  for (let i = 0; i < grid.n; i++) {
    const l = grid.lambdas[i];
    const c = spectralCoefficients(M, l);
    const colR = M.HR * (1 - Math.exp(-(R_TOP - R_SEA) / M.HR));
    const L = solarIrradiance(l) * (c.sR * colR * phaseRayleigh(nu) + (c.sA / M.aerosolNorm) * phaseHG(nu, M.g));
    Y += 683 * grid.weights[i] * L * cmfY(l);
  }
  const det = singleScatter(a, 45, 90, 0, { overrides: ov });
  report('Optically thin limit: deterministic single scattering vs analytic column x phase (zenith, Sun 45)', rel(det.Y, Y) < 1e-4, {
    analyticY: Y, deterministicY: det.Y, rel: rel(det.Y, Y),
  });
}

// 8. Monte Carlo checks (pool) ----------------------------------------------------------------
const pool = new Pool(6);
async function mc(task, batches, nPaths, tag) {
  const jobs = [];
  for (let k = 0; k < batches; k++) jobs.push(pool.run({ ...task, nPaths, seedKey: `selftest/${tag}/${k}` }));
  const bs = await Promise.all(jobs);
  return { single: combineBatches(bs, 'single'), total: combineBatches(bs, 'total') };
}
const B = 12;
const NP = quick ? 20000 : 200000;

// 8a. Vacuum: exact Lambertian ground, no sky.
{
  const ov = { rayleighScale: 0, tauA: 0, D: 0 };
  const a = ATMOSPHERES.aloft;
  const s = directionFromElevAz(45, 0);
  const view = await mc({ atmosphere: a, overrides: ov, sunElevation: 45, mode: 'view', viewElevation: -30, relativeAzimuth: 180 }, B, NP / 10, 'vac');
  const diff = await mc({ atmosphere: a, overrides: ov, sunElevation: 45, mode: 'diffuse' }, B, NP / 10, 'vacd');
  const det = singleScatter(a, 45, -30, 180, { overrides: ov });
  // analytic: hit point normal
  const M = makeMedium(a, ov);
  const d = directionFromElevAz(-30, 180);
  const t = hitGround(0, M.robs, 0, d[0], d[1], d[2], M.Rg);
  const x = [t * d[0], M.robs + t * d[1], t * d[2]];
  const cosS = (x[0] * s[0] + x[1] * s[1] + x[2] * s[2]) / Math.hypot(...x);
  const Yan = (0.2 / Math.PI) * cosS * SOLAR_LUX;
  report('Vacuum: ground radiance = rho/pi * cos * 127500 (deterministic and MC), sky = 0', rel(det.Y, Yan) < 1e-9 && rel(view.total.mean.Y, Yan) < 2e-3 && diff.total.mean.Y === 0, {
    analyticY: Yan, deterministicY: det.Y, mcY: view.total.mean.Y, mcHalf95: view.total.half95.Y, mcDiffuseY: diff.total.mean.Y,
  });
}

// 8b. Thin medium: MC single vs deterministic, total ~ single.
{
  const ov = { rayleighScale: 0.02, tauA: 0.0077 * 0.02, D: 0, rho: 0 };
  const a = ATMOSPHERES.natural;
  const det = singleScatter(a, 45, 90, 0, { overrides: ov });
  const r = await mc({ atmosphere: a, overrides: ov, sunElevation: 45, mode: 'view', viewElevation: 90, relativeAzimuth: 0 }, B, NP * 4, 'thin');
  const z = Math.abs(r.single.mean.Y - det.Y) / (r.single.half95.Y / 1.96);
  report('Thin medium (Rayleigh x0.02): MC single vs deterministic; total/single - 1 small', z < 3.5, {
    deterministicY: det.Y, mcSingleY: r.single.mean.Y, mcSingleHalf95: r.single.half95.Y, mcTotalY: r.total.mean.Y, totalOverSingle: r.total.mean.Y / r.single.mean.Y, zScore: z,
  });
}

// 8c. Energy conservation in the spherical shell (conservative atmosphere, no ozone).
function directChordFluxY(M) {
  // E * integral over impact parameters b in (Rg, Rtop) of 2 pi b T_chord(b), luminance-weighted.
  const grid = spectralGrid(1);
  const tab = spectralTables(M, grid);
  const edges = [0, 10, 100, 500, 2000, 5000, 10000, 20000, 40000, 70000, 100000 - (M.Rg - R_SEA)];
  const rule = glRule(24);
  const buf = new Float64Array(400), col = new Float64Array(3);
  const flux = new Float64Array(grid.n);
  for (let e = 0; e + 1 < edges.length; e++) {
    const a = edges[e], b = edges[e + 1];
    for (let sub = 0; sub < 4; sub++) {
      const aa = a + ((b - a) * sub) / 4, bb = a + ((b - a) * (sub + 1)) / 4;
      for (let q = 0; q < rule.n; q++) {
        const h = 0.5 * (aa + bb) + 0.5 * (bb - aa) * rule.x[q];
        const w = 0.5 * (bb - aa) * rule.w[q];
        const rb = M.Rg + h;
        const tEnd = exitSphere(0, rb, 0, 1, 0, 0, R_TOP);
        columnIntegrals(M, 0, rb, 0, 1, 0, 0, tEnd, col, buf);
        for (let i = 0; i < grid.n; i++) {
          flux[i] += w * 2 * Math.PI * rb * tab.E[i] * Math.exp(-2 * (tab.sR[i] * col[0] + tab.extA[i] * col[1] + tab.extO[i] * col[2]));
        }
      }
    }
  }
  let Y = 0;
  for (let i = 0; i < grid.n; i++) Y += 683 * grid.weights[i] * flux[i] * cmfY(grid.lambdas[i]);
  return Y;
}
for (const [label, id, ov, mixU = 0] of [
  ['natural-like, omega=1, no ozone, rho=1', 'natural', { omega: 1, D: 0, rho: 1 }],
  ['dense-like, omega=1, no ozone, rho=1', 'dense', { omega: 1, D: 0, rho: 1 }],
  ['hazy-like, omega=1, no ozone, rho=0.2 (ground absorbs)', 'hazy', { omega: 1, D: 0, rho: 0.2 }],
  ['natural-like, omega=1, no ozone, rho=1, uniform-collision mixture 0.2', 'natural', { omega: 1, D: 0, rho: 1 }, 0.2],
]) {
  const a = ATMOSPHERES[id];
  const M = makeMedium(a, ov);
  const nB = quick ? 8 : 24;
  const toa = await mc({ atmosphere: a, overrides: ov, sunElevation: 30, mode: 'toa', mixU }, nB, NP * 2, 'toa' + label);
  const grd = ov.rho < 1 ? await mc({ atmosphere: a, overrides: ov, sunElevation: 30, mode: 'ground', mixU }, nB, NP / 2, 'grd' + label) : null;
  const fin = Math.PI * R_TOP * R_TOP * SOLAR_LUX;
  const outDiffuse = 4 * Math.PI * R_TOP * R_TOP * Math.PI * toa.total.mean.Y;
  const outDiffuseHw = 4 * Math.PI * R_TOP * R_TOP * Math.PI * toa.total.half95.Y;
  const direct = directChordFluxY(M);
  const absorbed = grd ? (1 - ov.rho) * 4 * Math.PI * M.Rg * M.Rg * grd.total.mean.Y : 0;
  const absorbedHw = grd ? (1 - ov.rho) * 4 * Math.PI * M.Rg * M.Rg * grd.total.half95.Y : 0;
  const closure = (outDiffuse + direct + absorbed) / fin;
  const hw = Math.hypot(outDiffuseHw, absorbedHw) / fin;
  report(`Energy conservation (${label}): (scattered out + direct through + ground absorbed) / incident = 1`, Math.abs(closure - 1) < Math.max(2 * hw, 2e-3), {
    closure, half95: hw, fractions: { scatteredOut: outDiffuse / fin, directThrough: direct / fin, groundAbsorbed: absorbed / fin },
  });
}

// 8d. MC single vs deterministic on real cases (more in results.json).
for (const [id, se, ve, az] of [['natural', 45, 90, 0], ['natural', 0, 5, 0], ['dense', 45, 15, 180], ['aloft', 10 * 0 + 45, -30, 180], ['natural', -6, 1, 0]]) {
  const a = ATMOSPHERES[id];
  const det = singleScatter(a, se, ve, az);
  const r = await mc({ atmosphere: a, sunElevation: se, mode: 'view', viewElevation: ve, relativeAzimuth: az, mixU: se < 0 ? 0.2 : 0 }, B, NP * (se < 0 ? 4 : 1), `ss/${id}/${se}/${ve}/${az}`);
  const z = Math.abs(r.single.mean.Y - det.Y) / (r.single.half95.Y / 1.96);
  report(`MC single-scatter vs deterministic ${id} sun ${se} view (${ve}, ${az})`, z < 3.5, {
    deterministicY: det.Y, mcSingleY: r.single.mean.Y, relDiff: (r.single.mean.Y - det.Y) / det.Y, relHalf95: r.single.half95.Y / r.single.mean.Y, zScore: z,
  });
}

// 8e. Estimator cross-check: segment NEE vs classic vertex NEE vs segment NEE + uniform mixture.
for (const [id, se, ve, az] of [['natural', 10, 15, 90], ['hazy', 45, 45, 180], ['natural', -3, 90, 0], ['aloft', 0, -5, 0]]) {
  const a = ATMOSPHERES[id];
  const base = { atmosphere: a, sunElevation: se, mode: 'view', viewElevation: ve, relativeAzimuth: az };
  const nB = quick ? 8 : 24;
  const seg = await mc({ ...base, neeMode: 'segment' }, nB, NP, `x/seg/${id}/${se}`);
  const ver = await mc({ ...base, neeMode: 'vertex' }, nB, NP * 2, `x/ver/${id}/${se}`);
  const mix = await mc({ ...base, neeMode: 'segment', mixU: 0.2 }, nB, NP, `x/mix/${id}/${se}`);
  const z = (p, q) => Math.abs(p.mean.Y - q.mean.Y) / Math.hypot(p.half95.Y / 1.96, q.half95.Y / 1.96);
  const zv = z(seg.total, ver.total), zm = z(seg.total, mix.total);
  report(`Estimator cross-check ${id} sun ${se} view (${ve}, ${az}): segment NEE vs vertex NEE vs uniform mixture`, zv < 3.5 && zm < 3.5, {
    segmentY: seg.total.mean.Y, segmentRelHalf95: seg.total.half95.Y / seg.total.mean.Y,
    vertexY: ver.total.mean.Y, vertexRelHalf95: ver.total.half95.Y / ver.total.mean.Y,
    mixtureY: mix.total.mean.Y, mixtureRelHalf95: mix.total.half95.Y / mix.total.mean.Y, zSegVsVertex: zv, zSegVsMixture: zm,
  });
}

await pool.close();
const failed = results.filter((r) => !r.pass).length;
writeFileSync(fileURLToPath(new URL('./selftest.json', import.meta.url)), JSON.stringify({ date: new Date().toISOString(), node: process.version, quick, failed, results }, null, 2));
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exitCode = failed ? 1 : 0;
