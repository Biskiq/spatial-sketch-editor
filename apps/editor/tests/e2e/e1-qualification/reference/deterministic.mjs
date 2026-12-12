// Converged deterministic integrals for the E1 reference: transmittance, direct normal
// illuminance and single-scattering radiance. Refinement doubles the subdivision of every
// quadrature piece until the relative change is below the tolerance (default 1e-4, i.e. 0.01 %,
// ten times tighter than the 0.1 % the specification asks for).

import {
  R_TOP,
  GL6,
  glRule,
  makeMedium,
  spectralCoefficients,
  densityR,
  densityA,
  phaseRayleigh,
  phaseHG,
  exitSphere,
  hitGround,
  rayBreakpoints,
  addPieceColumns,
  columnIntegrals,
  spectralGrid,
  spectrumToXYZ,
  solarIrradiance,
  directionFromElevAz,
} from './physics.mjs';

export const DEFAULT_TOL = 1e-4;
const GRID = spectralGrid(1);

/** Per-wavelength coefficient arrays on a spectral grid. */
export function spectralTables(M, grid = GRID) {
  const n = grid.n;
  const t = {
    sR: new Float64Array(n), sA: new Float64Array(n), extA: new Float64Array(n), extO: new Float64Array(n), E: new Float64Array(n),
  };
  for (let i = 0; i < n; i++) {
    const c = spectralCoefficients(M, grid.lambdas[i]);
    t.sR[i] = c.sR; t.sA[i] = c.sA; t.extA[i] = c.extA; t.extO[i] = c.extO;
    t.E[i] = solarIrradiance(grid.lambdas[i]);
  }
  return t;
}

function relChange(a, b) {
  let m = 0;
  for (const k of ['X', 'Y', 'Z']) {
    const den = Math.max(Math.abs(a[k]), Math.abs(b[k]), 1e-300);
    const r = Math.abs(a[k] - b[k]) / den;
    // Values that are identically zero (fully shadowed) are converged.
    if (a[k] === 0 && b[k] === 0) continue;
    if (r > m) m = r;
  }
  return m;
}

function refine(evalAt, tol, startSub = 1, maxSub = 256) {
  let sub = startSub;
  let prev = evalAt(sub);
  for (;;) {
    const next = evalAt(sub * 2);
    const change = relChange(prev.xyz, next.xyz);
    if (change < tol || sub * 2 >= maxSub) return { ...next, sub: sub * 2, relChange: change };
    prev = next;
    sub *= 2;
  }
}

export function observerPosition(M) {
  return [0, M.robs, 0];
}

// ---------------------------------------------------------------------------------------------
// Transmittance along a known-length segment
// ---------------------------------------------------------------------------------------------

export function segmentTransmittance(M, p, d, length, lambdas, tol = 1e-7) {
  const buf = new Float64Array(4 * M.shells.length + 16);
  const col = new Float64Array(3);
  const tGround = hitGround(p[0], p[1], p[2], d[0], d[1], d[2], M.Rg);
  if (tGround < length) return { blocked: true, values: lambdas.map(() => 0) };
  const tauAt = (sub) => {
    columnIntegrals(M, p[0], p[1], p[2], d[0], d[1], d[2], length, col, buf, sub);
    return [col[0], col[1], col[2]];
  };
  let sub = 1;
  let c = tauAt(sub);
  for (;;) {
    const c2 = tauAt(sub * 2);
    const ch = Math.max(...c.map((v, i) => Math.abs(v - c2[i]) / Math.max(Math.abs(c2[i]), 1e-300)));
    c = c2;
    sub *= 2;
    if (ch < tol || sub >= 256) break;
  }
  return {
    blocked: false,
    columns: { R: c[0], A: c[1], O: c[2] },
    values: lambdas.map((l) => {
      const k = spectralCoefficients(M, l);
      return Math.exp(-(k.extR * c[0] + k.extA * c[1] + k.extO * c[2]));
    }),
  };
}

export function knownLengthTransmittances(atm, paths, lambdas) {
  const M = makeMedium(atm);
  const p = observerPosition(M);
  const out = {};
  for (const kp of paths) {
    const d = directionFromElevAz(kp.elevation, 90); // azimuth irrelevant (spherical symmetry)
    const r = segmentTransmittance(M, p, d, kp.length, lambdas);
    out[kp.key] = { elevation: kp.elevation, length: kp.length, wavelengths: lambdas, T: r.values };
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Direct normal illuminance at the observer
// ---------------------------------------------------------------------------------------------

export function directNormal(atm, sunElevation, tol = DEFAULT_TOL, overrides) {
  const M = makeMedium(atm, overrides);
  const p = observerPosition(M);
  const s = directionFromElevAz(sunElevation, 0);
  const grid = GRID;
  const tab = spectralTables(M, grid);
  if (hitGround(p[0], p[1], p[2], s[0], s[1], s[2], M.Rg) !== Infinity) {
    return { X: 0, Y: 0, Z: 0, blocked: true };
  }
  const buf = new Float64Array(4 * M.shells.length + 16);
  const col = new Float64Array(3);
  const tTop = exitSphere(p[0], p[1], p[2], s[0], s[1], s[2], R_TOP);
  const res = refine((sub) => {
    columnIntegrals(M, p[0], p[1], p[2], s[0], s[1], s[2], tTop, col, buf, sub);
    const spec = new Float64Array(grid.n);
    for (let i = 0; i < grid.n; i++) spec[i] = tab.E[i] * Math.exp(-(tab.sR[i] * col[0] + tab.extA[i] * col[1] + tab.extO[i] * col[2]));
    return { xyz: spectrumToXYZ(spec, grid), spec };
  }, Math.min(tol, 1e-6));
  return { ...res.xyz, blocked: false, sub: res.sub, relChange: res.relChange };
}

// ---------------------------------------------------------------------------------------------
// Single-scattering radiance along a view ray (with directly lit ground at the ray end)
// ---------------------------------------------------------------------------------------------

/**
 * Spectral single-scattering radiance for one subdivision level.
 * Returns { spec, xyz, single parts }.
 */
function singleScatterAt(M, tab, grid, o, d, s, sub, rule, includeGround = true) {
  const n = grid.n;
  const spec = new Float64Array(n);
  const buf = new Float64Array(4 * M.shells.length + 16);
  const sbuf = new Float64Array(4 * M.shells.length + 16);
  const J = new Float64Array(3);
  const tTop = exitSphere(o[0], o[1], o[2], d[0], d[1], d[2], R_TOP);
  const tG = hitGround(o[0], o[1], o[2], d[0], d[1], d[2], M.Rg);
  const hitG = tG < tTop;
  const tEnd = hitG ? tG : tTop;

  // Breakpoints: shells, closest approach, and the shadow-cylinder boundary (where the
  // sample->Sun ray becomes tangent to the ground sphere).
  const nb = rayBreakpoints(M, o[0], o[1], o[2], d[0], d[1], d[2], tEnd, buf);
  const pts = Array.from(buf.subarray(0, nb));
  const ods = o[0] * s[0] + o[1] * s[1] + o[2] * s[2];
  const dds = d[0] * s[0] + d[1] * s[1] + d[2] * s[2];
  const op = [o[0] - ods * s[0], o[1] - ods * s[1], o[2] - ods * s[2]];
  const dp = [d[0] - dds * s[0], d[1] - dds * s[1], d[2] - dds * s[2]];
  const qa = dp[0] * dp[0] + dp[1] * dp[1] + dp[2] * dp[2];
  if (qa > 1e-30) {
    const qb = op[0] * dp[0] + op[1] * dp[1] + op[2] * dp[2];
    const opl = Math.hypot(op[0], op[1], op[2]);
    const qc = (opl - M.Rg) * (opl + M.Rg);
    const disc = qb * qb - qa * qc;
    if (disc > 0) {
      const sq = Math.sqrt(disc);
      for (const t of [(-qb - sq) / qa, (-qb + sq) / qa]) if (t > 0 && t < tEnd) pts.push(t);
    }
  }
  pts.sort((a, b) => a - b);

  const nu = dds; // cosine between view direction and direction toward the Sun
  const pR = phaseRayleigh(nu);
  const pA = phaseHG(nu, M.g);
  const r0sq = o[0] * o[0] + o[1] * o[1] + o[2] * o[2];
  const b2 = 2 * (o[0] * d[0] + o[1] * d[1] + o[2] * d[2]);
  const cum = new Float64Array(3);
  const loc = new Float64Array(3);
  const xs = rule.x, ws = rule.w;

  const addSource = (x, weight, col, isGround) => {
    if (hitGround(x[0], x[1], x[2], s[0], s[1], s[2], M.Rg) !== Infinity) return; // planetary shadow
    const tS = exitSphere(x[0], x[1], x[2], s[0], s[1], s[2], R_TOP);
    columnIntegrals(M, x[0], x[1], x[2], s[0], s[1], s[2], tS, J, sbuf, sub, rule);
    const cR = col[0] + J[0], cA = col[1] + J[1], cO = col[2] + J[2];
    if (isGround) {
      const r = Math.hypot(x[0], x[1], x[2]);
      const cosS = (x[0] * s[0] + x[1] * s[1] + x[2] * s[2]) / r;
      if (cosS <= 0) return;
      const f = (M.rho / Math.PI) * cosS;
      for (let i = 0; i < n; i++) spec[i] += f * tab.E[i] * Math.exp(-(tab.sR[i] * cR + tab.extA[i] * cA + tab.extO[i] * cO));
      return;
    }
    const r = Math.hypot(x[0], x[1], x[2]);
    const dR = densityR(M, r) * pR * weight;
    const dA = densityA(M, r) * pA * weight;
    for (let i = 0; i < n; i++) {
      spec[i] += (tab.sR[i] * dR + tab.sA[i] * dA) * tab.E[i] * Math.exp(-(tab.sR[i] * cR + tab.extA[i] * cA + tab.extO[i] * cO));
    }
  };

  for (let k = 0; k + 1 < pts.length; k++) {
    const A = pts[k], B = pts[k + 1];
    if (!(B > A)) continue;
    const dt = (B - A) / sub;
    for (let j = 0; j < sub; j++) {
      const a = A + j * dt;
      const bEnd = j === sub - 1 ? B : a + dt;
      const h = 0.5 * (bEnd - a), mid = 0.5 * (bEnd + a);
      for (let q = 0; q < rule.n; q++) {
        const t = mid + h * xs[q];
        loc[0] = cum[0]; loc[1] = cum[1]; loc[2] = cum[2];
        addPieceColumns(M, r0sq, b2, a, t, rule, loc);
        addSource([o[0] + t * d[0], o[1] + t * d[1], o[2] + t * d[2]], h * ws[q], loc, false);
      }
      addPieceColumns(M, r0sq, b2, a, bEnd, rule, cum);
    }
  }
  if (hitG && includeGround) {
    const x = [o[0] + tEnd * d[0], o[1] + tEnd * d[1], o[2] + tEnd * d[2]];
    const r = Math.hypot(x[0], x[1], x[2]);
    for (let i = 0; i < 3; i++) x[i] *= M.Rg / r; // snap to the ground sphere
    addSource(x, 1, cum, true);
  }
  return { spec, xyz: spectrumToXYZ(spec, grid), hitGround: hitG, tEnd };
}

export function singleScatter(atm, sunElevation, viewElevation, relativeAzimuth, opts = {}) {
  const tol = opts.tol ?? DEFAULT_TOL;
  const M = makeMedium(atm, opts.overrides);
  const grid = opts.grid ?? GRID;
  const tab = spectralTables(M, grid);
  const o = opts.origin ?? observerPosition(M);
  const d = opts.direction ?? directionFromElevAz(viewElevation, relativeAzimuth);
  const s = directionFromElevAz(sunElevation, 0);
  const res = refine((sub) => singleScatterAt(M, tab, grid, o, d, s, sub, GL6, opts.includeGround ?? true), tol, 1, 128);
  // Independent check of the quadrature order at the converged subdivision.
  const hi = opts.checkOrder ? singleScatterAt(M, tab, grid, o, d, s, res.sub, glRule(10)) : null;
  return {
    ...res.xyz,
    sub: res.sub,
    relChange: res.relChange,
    orderCheck: hi ? relChange(res.xyz, hi.xyz) : undefined,
    hitGround: res.hitGround,
    spec: opts.keepSpectrum ? res.spec : undefined,
  };
}
