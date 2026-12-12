// Unbiased spectral Monte Carlo of full multiple scattering in the spherical shell with a
// Lambertian spherical ground, for the E1 reference.
//
// Estimator (per path, one wavelength):
//   * lambda ~ U(360, 830), stratified across the paths of one batch (each path's marginal is
//     uniform); X,Y,Z contributions are 683 * 470 nm * L(lambda) * cmf(lambda).
//   * Backward path from the observer. Every path segment (to the ground hit or the top) is
//     tabulated: breakpoints at shell crossings, closest approach and the planetary-shadow
//     boundaries, with cumulative Gauss-Legendre column integrals of the three unit density
//     profiles. Distances are sampled by exact inversion of the SCATTERING optical depth (Newton
//     inside the piece); absorption (ozone, aerosol absorption) is continuous attenuation of the
//     path weight exp(-tau_abs). Unbiased up to the column quadrature error (< 1e-8 relative,
//     selftest.mjs).
//   * Next-event estimation toward the Sun (point source at infinity, transmittance to the top,
//     zero when the Sun ray enters the ground sphere):
//       - at every ground vertex (rho/pi * cos * E * T_sun);
//       - for every path segment, at a point drawn from the free-flight distribution conditioned
//         on the sunlit part of the segment, weighted by the probability of scattering there
//         ("segment NEE", neeMode 'segment', default). Scattering vertices then only continue the
//         path. neeMode 'vertex' does classic NEE at the sampled scattering vertex instead; both
//         estimate the same radiance and are cross-checked in selftest.mjs.
//   * Continuation: atmospheric vertices pick Rayleigh / aerosol in proportion to their
//     scattering coefficients and sample that phase function exactly (weight 1); ground vertices
//     sample the cosine lobe (weight rho). Optional defensive mixture (mixU, used for the Sun below
//     the horizon): with probability mixU the collision distance is uniform on the segment, and
//     the weight is T * sigma_s / (mixU / L + (1 - mixU) sigma_s T_s), which is bounded.
//   * Russian roulette from the fourth vertex on.
//   * "single" collects only the first segment's Sun contribution (one atmospheric scattering)
//     plus the directly lit terminal ground at depth 0: the counterpart of deterministic.mjs.

import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { cpus } from 'node:os';
import {
  R_TOP,
  LAMBDA_MIN,
  LAMBDA_SPAN,
  GL6,
  makeMedium,
  spectralCoefficients,
  phaseRayleigh,
  phaseHG,
  sampleRayleighCos,
  sampleHGCos,
  exitSphere,
  hitGround,
  rayBreakpoints,
  addPieceColumns,
  columnIntegrals,
  cmfX,
  cmfY,
  cmfZ,
  solarIrradiance,
  directionFromElevAz,
  ATMOSPHERES,
} from './physics.mjs';

// ---------------------------------------------------------------------------------------------
// PRNG: xoshiro128** seeded through cyrb128 of a string key
// ---------------------------------------------------------------------------------------------

export function cyrb128(str) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0, k; i < str.length; i++) {
    k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

export class Xoshiro128ss {
  constructor(seed) {
    this.s = Uint32Array.from(seed);
    if ((this.s[0] | this.s[1] | this.s[2] | this.s[3]) === 0) this.s[0] = 1;
    for (let i = 0; i < 16; i++) this.nextU32();
  }
  nextU32() {
    const s = this.s;
    const r = Math.imul(rotl(Math.imul(s[1], 5), 7), 9) >>> 0;
    const t = s[1] << 9;
    s[2] ^= s[0];
    s[3] ^= s[1];
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl(s[3], 11);
    return r;
  }
  /** Uniform double in [0, 1) with 53 random bits. */
  next() {
    const a = this.nextU32() >>> 5, b = this.nextU32() >>> 6;
    return (a * 67108864 + b) / 9007199254740992;
  }
}
function rotl(x, k) {
  return (x << k) | (x >>> (32 - k));
}

// ---------------------------------------------------------------------------------------------
// Free-flight sampling by inversion of the scattering optical depth
// ---------------------------------------------------------------------------------------------

const _col = new Float64Array(3);

/**
 * Sample the distance to the next scattering event along p + t d, t in [0, tEnd], with density
 * sigma_s(t) exp(-tau_s(t)). Writes out[0] = t (tEnd when no event), out[1] = absorption optical
 * depth from 0 to t, out[2] = 1 when a scattering event occurred.
 */
export function sampleFlight(M, px, py, pz, dx, dy, dz, tEnd, sR, sA, aA, aO, target, buf, out) {
  const n = rayBreakpoints(M, px, py, pz, dx, dy, dz, tEnd, buf);
  const r0sq = px * px + py * py + pz * pz;
  const b2 = 2 * (px * dx + py * dy + pz * dz);
  let cumS = 0, cumAbs = 0;
  const col = _col;
  for (let i = 0; i + 1 < n; i++) {
    const ta = buf[i], tb = buf[i + 1];
    col[0] = 0; col[1] = 0; col[2] = 0;
    addPieceColumns(M, r0sq, b2, ta, tb, GL6, col);
    const ts = sR * col[0] + sA * col[1];
    if (cumS + ts >= target && ts > 0) {
      const rem = target - cumS;
      let lo = ta, hi = tb;
      let t = ta + ((tb - ta) * rem) / ts;
      for (let it = 0; it < 60; it++) {
        col[0] = 0; col[1] = 0; col[2] = 0;
        addPieceColumns(M, r0sq, b2, ta, t, GL6, col);
        const f = sR * col[0] + sA * col[1] - rem;
        if (Math.abs(f) <= 1e-13 * rem) break;
        if (f > 0) hi = t; else lo = t;
        const r = Math.sqrt(r0sq + t * (b2 + t));
        const deriv = sR * Math.exp(-(r - 6360000) * M.invHR) + sA * Math.exp(-(r - M.Rg) * M.invHa);
        let tn = deriv > 0 ? t - f / deriv : 0.5 * (lo + hi);
        if (!(tn > lo && tn < hi)) tn = 0.5 * (lo + hi);
        if (Math.abs(tn - t) < 1e-10 * (1 + t) || hi - lo < 1e-9 * (1 + t)) {
          t = tn;
          col[0] = 0; col[1] = 0; col[2] = 0;
          addPieceColumns(M, r0sq, b2, ta, t, GL6, col);
          break;
        }
        t = tn;
      }
      out[0] = t;
      out[1] = cumAbs + aA * col[1] + aO * col[2];
      out[2] = 1;
      return out;
    }
    cumS += ts;
    cumAbs += aA * col[1] + aO * col[2];
  }
  out[0] = tEnd;
  out[1] = cumAbs;
  out[2] = 0;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Path tracing
// ---------------------------------------------------------------------------------------------

/** Per-wavelength constants used by a path. */
function pathSpectral(M, lambda) {
  const c = spectralCoefficients(M, lambda);
  return { ...c, E: solarIrradiance(lambda) };
}

const MAXB = 512;
/** Breakpoints of one ray segment with cumulative unit-density columns at each breakpoint. */
export class RayTable {
  constructor() {
    this.t = new Float64Array(MAXB);
    this.R = new Float64Array(MAXB);
    this.A = new Float64Array(MAXB);
    this.O = new Float64Array(MAXB);
    this.n = 0;
    this.r0sq = 0;
    this.b2 = 0;
    this.lit0 = 0; this.lit1 = 0; this.lit2 = 0; this.lit3 = 0; // lit intervals [lit0,lit1] U [lit2,lit3]
    this.nLit = 0;
  }
}

/**
 * Shadow interval of the ray p + t d, t in [0, tEnd]: points whose Sun ray (toward unit s)
 * enters the ground sphere, i.e. x.s < 0 and |x - (x.s)s| < Rg. Returns [s0, s1] clipped to the
 * segment or null.
 */
function shadowInterval(Rg, px, py, pz, dx, dy, dz, sx, sy, sz, tEnd) {
  const ps = px * sx + py * sy + pz * sz;
  const ds = dx * sx + dy * sy + dz * sz;
  // half-line where x.s < 0
  let lo = 0, hi = tEnd;
  if (ds > 0) hi = Math.min(hi, -ps / ds);
  else if (ds < 0) lo = Math.max(lo, -ps / ds);
  else if (ps >= 0) return null;
  if (!(hi > lo)) return null;
  // cylinder interior |x_perp| < Rg
  const qx = px - ps * sx, qy = py - ps * sy, qz = pz - ps * sz;
  const ex = dx - ds * sx, ey = dy - ds * sy, ez = dz - ds * sz;
  const qa = ex * ex + ey * ey + ez * ez;
  const qb = qx * ex + qy * ey + qz * ez;
  const ql = Math.sqrt(qx * qx + qy * qy + qz * qz);
  const qc = (ql - Rg) * (ql + Rg);
  if (qa < 1e-24) {
    if (qc >= 0) return null;
  } else {
    const disc = qb * qb - qa * qc;
    if (disc <= 0) return null;
    const sq = Math.sqrt(disc);
    const r1 = qb > 0 ? qc / (-qb - sq) : (-qb + sq) / qa; // stable roots
    const r2 = qb > 0 ? (-qb - sq) / qa : qc / (-qb + sq);
    const a = Math.min(r1, r2), b = Math.max(r1, r2);
    lo = Math.max(lo, a);
    hi = Math.min(hi, b);
  }
  if (!(hi > lo)) return null;
  return [lo, hi];
}

function insertBreak(T, v) {
  const t = T.t;
  let n = T.n;
  if (!(v > 0 && v < t[n - 1])) return;
  let i = n - 1;
  while (i > 0 && t[i - 1] >= v) i--;
  if (t[i - 1] === v || t[i] === v) return;
  for (let j = n; j > i; j--) t[j] = t[j - 1];
  t[i] = v;
  T.n = n + 1;
}

/** Build the table for p + t d, t in [0, tEnd], including shadow-boundary breakpoints. */
export function buildTable(M, px, py, pz, dx, dy, dz, tEnd, sx, sy, sz, T) {
  T.n = rayBreakpoints(M, px, py, pz, dx, dy, dz, tEnd, T.t);
  const sh = shadowInterval(M.Rg, px, py, pz, dx, dy, dz, sx, sy, sz, tEnd);
  if (sh) {
    insertBreak(T, sh[0]);
    insertBreak(T, sh[1]);
    T.nLit = 0;
    if (sh[0] > 0) { T.lit0 = 0; T.lit1 = sh[0]; T.nLit = 1; }
    if (sh[1] < tEnd) {
      if (T.nLit === 0) { T.lit0 = sh[1]; T.lit1 = tEnd; T.nLit = 1; }
      else { T.lit2 = sh[1]; T.lit3 = tEnd; T.nLit = 2; }
    }
  } else {
    T.lit0 = 0; T.lit1 = tEnd; T.nLit = tEnd > 0 ? 1 : 0;
  }
  const r0sq = px * px + py * py + pz * pz;
  const b2 = 2 * (px * dx + py * dy + pz * dz);
  T.r0sq = r0sq; T.b2 = b2;
  T.R[0] = 0; T.A[0] = 0; T.O[0] = 0;
  const col = _col;
  for (let i = 0; i + 1 < T.n; i++) {
    col[0] = 0; col[1] = 0; col[2] = 0;
    addPieceColumns(M, r0sq, b2, T.t[i], T.t[i + 1], GL6, col);
    T.R[i + 1] = T.R[i] + col[0];
    T.A[i + 1] = T.A[i] + col[1];
    T.O[i + 1] = T.O[i] + col[2];
  }
  return T;
}

/** Index of breakpoint with value v (exact), by binary search. */
function indexOf(T, v) {
  let lo = 0, hi = T.n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (T.t[mid] < v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * Find t with tau_s(t) = target (tau_s = sR * R + sA * A). Writes out[0] = t, out[1..3] =
 * cumulative unit columns at t.
 */
export function locateTau(M, T, sR, sA, target, out) {
  const n = T.n;
  let k = 0;
  // linear scan (n is small)
  while (k + 2 < n && sR * T.R[k + 1] + sA * T.A[k + 1] < target) k++;
  const ta = T.t[k], tb = T.t[k + 1];
  const tauA = sR * T.R[k] + sA * T.A[k];
  const tauB = sR * T.R[k + 1] + sA * T.A[k + 1];
  const rem = target - tauA;
  const col = _col;
  let t;
  if (!(tauB > tauA)) {
    t = ta; col[0] = 0; col[1] = 0; col[2] = 0;
  } else {
    let lo = ta, hi = tb;
    t = ta + ((tb - ta) * Math.min(1, Math.max(0, rem / (tauB - tauA))));
    for (let it = 0; it < 60; it++) {
      col[0] = 0; col[1] = 0; col[2] = 0;
      addPieceColumns(M, T.r0sq, T.b2, ta, t, GL6, col);
      const f = sR * col[0] + sA * col[1] - rem;
      if (Math.abs(f) <= 1e-13 * Math.max(rem, 1e-300)) break;
      if (f > 0) hi = t; else lo = t;
      const r = Math.sqrt(T.r0sq + t * (T.b2 + t));
      const deriv = sR * Math.exp(-(r - 6360000) * M.invHR) + sA * Math.exp(-(r - M.Rg) * M.invHa);
      let tn = deriv > 0 ? t - f / deriv : 0.5 * (lo + hi);
      if (!(tn > lo && tn < hi)) tn = 0.5 * (lo + hi);
      if (Math.abs(tn - t) < 1e-10 * (1 + t) || hi - lo < 1e-9 * (1 + t)) {
        t = tn;
        col[0] = 0; col[1] = 0; col[2] = 0;
        addPieceColumns(M, T.r0sq, T.b2, ta, t, GL6, col);
        break;
      }
      t = tn;
    }
  }
  out[0] = t;
  out[1] = T.R[k] + col[0];
  out[2] = T.A[k] + col[1];
  out[3] = T.O[k] + col[2];
  return out;
}

/** Cumulative unit columns at distance t (out[0] = t, out[1..3] = R, A, O). */
export function locateDistance(M, T, t, out) {
  let k = 0;
  while (k + 2 < T.n && T.t[k + 1] < t) k++;
  const col = _col;
  col[0] = 0; col[1] = 0; col[2] = 0;
  if (t > T.t[k]) addPieceColumns(M, T.r0sq, T.b2, T.t[k], t, GL6, col);
  out[0] = t;
  out[1] = T.R[k] + col[0];
  out[2] = T.A[k] + col[1];
  out[3] = T.O[k] + col[2];
  return out;
}

const _T = new RayTable();
const _loc = new Float64Array(4);
const _J = new Float64Array(3);

/**
 * One backward path at a single wavelength. res[0] = single-scattering part, res[1] = total.
 * neeMode 'segment' (default): next-event estimation toward the Sun is done once per path
 * segment at a point drawn from the free-flight distribution conditioned on the sunlit part of
 * the segment (weight = probability of scattering in the lit part); scattering vertices then only
 * continue the path. neeMode 'vertex': classic next-event estimation at every scattering vertex.
 * Both are unbiased estimators of the same radiance; ground vertices always use NEE.
 */
export function tracePath(M, spec, ox, oy, oz, dx, dy, dz, sx, sy, sz, rng, buf, fl, res, startOnGround = false, neeMode = 'segment', mixU = 0) {
  const { sR, sA, aA, aO, extA, E } = spec;
  const Rg = M.Rg, rho = M.rho, g = M.g;
  const segmentNee = neeMode !== 'vertex';
  let px = ox, py = oy, pz = oz;
  let onGround = startOnGround;
  let beta = 1;
  let total = 0, single = 0;
  const J = _J, T = _T, loc = _loc;
  for (let depth = 0; depth < 100000; depth++) {
    const tTop = exitSphere(px, py, pz, dx, dy, dz, R_TOP);
    const tG = onGround ? Infinity : hitGround(px, py, pz, dx, dy, dz, Rg);
    const hitG = tG < tTop;
    const tEnd = hitG ? tG : tTop;
    buildTable(M, px, py, pz, dx, dy, dz, tEnd, sx, sy, sz, T);
    const nT = T.n - 1;
    const tauTot = sR * T.R[nT] + sA * T.A[nT];
    const nu = dx * sx + dy * sy + dz * sz;
    let contrib = 0;

    if (segmentNee && T.nLit > 0) {
      // lit intervals as index ranges in the table
      const i0 = indexOf(T, T.lit0), i1 = indexOf(T, T.lit1);
      const ta0 = sR * T.R[i0] + sA * T.A[i0], tb0 = sR * T.R[i1] + sA * T.A[i1];
      const m0 = Math.exp(-ta0) * -Math.expm1(-(tb0 - ta0));
      let m1 = 0, ta1 = 0, tb1 = 0;
      if (T.nLit === 2) {
        const i2 = indexOf(T, T.lit2), i3 = indexOf(T, T.lit3);
        ta1 = sR * T.R[i2] + sA * T.A[i2]; tb1 = sR * T.R[i3] + sA * T.A[i3];
        m1 = Math.exp(-ta1) * -Math.expm1(-(tb1 - ta1));
      }
      const P = m0 + m1;
      if (P > 0) {
        const u = rng.next() * P;
        let target;
        if (u < m0 || m1 === 0) target = ta0 - Math.log1p(Math.expm1(-(tb0 - ta0)) * (rng.next()));
        else target = ta1 - Math.log1p(Math.expm1(-(tb1 - ta1)) * (rng.next()));
        locateTau(M, T, sR, sA, target, loc);
        const t = loc[0];
        const x = px + t * dx, y = py + t * dy, z = pz + t * dz;
        if (hitGround(x, y, z, sx, sy, sz, Rg) === Infinity) {
          const r = Math.sqrt(x * x + y * y + z * z);
          const ssR = sR * Math.exp(-(r - 6360000) * M.invHR);
          const ssA = sA * Math.exp(-(r - Rg) * M.invHa);
          const tS = exitSphere(x, y, z, sx, sy, sz, R_TOP);
          columnIntegrals(M, x, y, z, sx, sy, sz, tS, J, buf);
          const Ts = Math.exp(-(sR * J[0] + extA * J[1] + aO * J[2]));
          const Tabs = Math.exp(-(aA * loc[2] + aO * loc[3]));
          contrib += (beta * P * Tabs * (ssR * phaseRayleigh(nu) + ssA * phaseHG(nu, g)) / (ssR + ssA)) * E * Ts;
        }
      }
    }

    // Continuation. Free flight by inversion of the scattering optical depth; optionally
    // (mixU > 0, one-sample defensive mixture) a uniform-in-distance collision with probability
    // mixU, weighted by T * sigma_s / q with q = mixU / tEnd + (1 - mixU) sigma_s T_s.
    let collide = false;
    let endWeight = 1;
    if (mixU > 0 && tauTot > 0) {
      if (rng.next() < mixU) {
        locateDistance(M, T, tEnd * rng.next(), loc);
        collide = true;
      } else {
        const target = -Math.log(1 - rng.next());
        if (target < tauTot) { locateTau(M, T, sR, sA, target, loc); collide = true; }
        else endWeight = 1 / (1 - mixU);
      }
      if (collide) {
        const t = loc[0];
        const r = Math.sqrt(T.r0sq + t * (T.b2 + t));
        const ssT = sR * Math.exp(-(r - 6360000) * M.invHR) + sA * Math.exp(-(r - Rg) * M.invHa);
        const Ts = Math.exp(-(sR * loc[1] + sA * loc[2]));
        const q = mixU / tEnd + (1 - mixU) * ssT * Ts;
        beta *= (Ts * ssT) / q;
      }
    } else {
      const target = -Math.log(1 - rng.next());
      if (target < tauTot) { locateTau(M, T, sR, sA, target, loc); collide = true; }
    }
    if (collide) {
      beta *= Math.exp(-(aA * loc[2] + aO * loc[3]));
      const t = loc[0];
      const x = px + t * dx, y = py + t * dy, z = pz + t * dz;
      const r = Math.sqrt(x * x + y * y + z * z);
      const ssR = sR * Math.exp(-(r - 6360000) * M.invHR);
      const ssA = sA * Math.exp(-(r - Rg) * M.invHa);
      const ss = ssR + ssA;
      if (!segmentNee && hitGround(x, y, z, sx, sy, sz, Rg) === Infinity) {
        const tS = exitSphere(x, y, z, sx, sy, sz, R_TOP);
        columnIntegrals(M, x, y, z, sx, sy, sz, tS, J, buf);
        const Ts = Math.exp(-(sR * J[0] + extA * J[1] + aO * J[2]));
        contrib += (beta * (ssR * phaseRayleigh(nu) + ssA * phaseHG(nu, g)) / ss) * E * Ts;
      }
      // Sample the mixture phase function (weight 1).
      const mu = rng.next() * ss < ssR ? sampleRayleighCos(rng.next()) : sampleHGCos(rng.next(), g);
      const phi = 2 * Math.PI * rng.next();
      const st = Math.sqrt(Math.max(0, 1 - mu * mu));
      const sign = dz >= 0 ? 1 : -1;
      const a = -1 / (sign + dz);
      const bb = dx * dy * a;
      const t1x = 1 + sign * dx * dx * a, t1y = sign * bb, t1z = -sign * dx;
      const t2x = bb, t2y = sign + dy * dy * a, t2z = -dy;
      const c = st * Math.cos(phi), s = st * Math.sin(phi);
      const nx = mu * dx + c * t1x + s * t2x;
      const ny = mu * dy + c * t1y + s * t2y;
      const nz = mu * dz + c * t1z + s * t2z;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      dx = nx * inv; dy = ny * inv; dz = nz * inv;
      px = x; py = y; pz = z;
      onGround = false;
    } else if (hitG) {
      beta *= endWeight * Math.exp(-(aA * T.A[nT] + aO * T.O[nT]));
      let x = px + tEnd * dx, y = py + tEnd * dy, z = pz + tEnd * dz;
      const r = Math.sqrt(x * x + y * y + z * z);
      const k = Rg / r;
      x *= k; y *= k; z *= k; // snap to the ground sphere
      const nX = x / Rg, nY = y / Rg, nZ = z / Rg;
      const cosS = nX * sx + nY * sy + nZ * sz;
      if (cosS > 0) {
        const tS = exitSphere(x, y, z, sx, sy, sz, R_TOP);
        columnIntegrals(M, x, y, z, sx, sy, sz, tS, J, buf);
        const Ts = Math.exp(-(sR * J[0] + extA * J[1] + aO * J[2]));
        contrib += beta * (rho / Math.PI) * cosS * E * Ts;
      }
      beta *= rho;
      const u1 = rng.next(), phi = 2 * Math.PI * rng.next();
      const rr = Math.sqrt(u1);
      const cz = Math.sqrt(Math.max(0, 1 - u1));
      const sign = nZ >= 0 ? 1 : -1;
      const a = -1 / (sign + nZ);
      const bb = nX * nY * a;
      const t1x = 1 + sign * nX * nX * a, t1y = sign * bb, t1z = -sign * nX;
      const t2x = bb, t2y = sign + nY * nY * a, t2z = -nY;
      const c = rr * Math.cos(phi), s = rr * Math.sin(phi);
      const ndx = cz * nX + c * t1x + s * t2x;
      const ndy = cz * nY + c * t1y + s * t2y;
      const ndz = cz * nZ + c * t1z + s * t2z;
      const inv = 1 / Math.sqrt(ndx * ndx + ndy * ndy + ndz * ndz);
      dx = ndx * inv; dy = ndy * inv; dz = ndz * inv;
      px = x; py = y; pz = z;
      onGround = true;
    } else {
      total += contrib;
      if (depth === 0) single = contrib;
      break; // escaped: the Sun is a delta source, nothing more is seen
    }
    total += contrib;
    if (depth === 0) single = contrib;
    if (!(beta > 0)) break;
    if (depth >= 3) {
      const q = Math.min(0.95, Math.max(0.05, beta));
      if (rng.next() >= q) break;
      beta /= q;
    }
  }
  res[0] = single;
  res[1] = total;
  return res;
}

// ---------------------------------------------------------------------------------------------
// Batch estimator
// ---------------------------------------------------------------------------------------------

/**
 * Task fields: atmosphere (object) | atmosphereId, overrides, sunElevation, mode
 * ('view' | 'diffuse' | 'toa'), viewElevation, relativeAzimuth, nPaths, seedKey.
 * Returns batch means of single and total X, Y, Z (view: radiance cd/m^2; diffuse: illuminance
 * lux; toa: mean outgoing radiance estimate at the TOA for the energy check).
 */
export function runBatch(task) {
  const atm = task.atmosphere ?? ATMOSPHERES[task.atmosphereId];
  const M = makeMedium(atm, task.overrides);
  const rng = new Xoshiro128ss(cyrb128(task.seedKey));
  const [sx, sy, sz] = directionFromElevAz(task.sunElevation, 0);
  const buf = new Float64Array(4 * M.shells.length + 16);
  const fl = new Float64Array(3);
  const res = new Float64Array(2);
  const n = task.nPaths;
  let sX = 0, sY = 0, sZ = 0, tX = 0, tY = 0, tZ = 0;
  const ox0 = 0, oy0 = M.robs, oz0 = 0;
  let vdx = 0, vdy = 1, vdz = 0;
  if (task.mode === 'view') [vdx, vdy, vdz] = directionFromElevAz(task.viewElevation, task.relativeAzimuth);
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    const lambda = LAMBDA_MIN + (LAMBDA_SPAN * (i + rng.next())) / n;
    const spec = pathSpectral(M, lambda);
    let ox = ox0, oy = oy0, oz = oz0, dx = vdx, dy = vdy, dz = vdz;
    let scale = 1;
    if (task.mode === 'diffuse') {
      // cosine-weighted upward hemisphere about the local up (+y): E = pi * L
      const u1 = rng.next(), phi = 2 * Math.PI * rng.next();
      const rr = Math.sqrt(u1);
      dx = rr * Math.cos(phi); dz = rr * Math.sin(phi); dy = Math.sqrt(Math.max(0, 1 - u1));
      scale = Math.PI;
    } else if (task.mode === 'toa') {
      // uniform point on the TOA sphere, cosine-weighted inward direction
      const zc = 2 * rng.next() - 1, ph = 2 * Math.PI * rng.next();
      const rs = Math.sqrt(Math.max(0, 1 - zc * zc));
      const nX = rs * Math.cos(ph), nY = rs * Math.sin(ph), nZ = zc;
      ox = R_TOP * nX; oy = R_TOP * nY; oz = R_TOP * nZ;
      const u1 = rng.next(), phi = 2 * Math.PI * rng.next();
      const rr = Math.sqrt(u1), cz = Math.sqrt(Math.max(0, 1 - u1));
      const mX = -nX, mY = -nY, mZ = -nZ;
      const sign = mZ >= 0 ? 1 : -1;
      const a = -1 / (sign + mZ);
      const bb = mX * mY * a;
      const c = rr * Math.cos(phi), s = rr * Math.sin(phi);
      dx = cz * mX + c * (1 + sign * mX * mX * a) + s * bb;
      dy = cz * mY + c * (sign * bb) + s * (sign + mY * mY * a);
      dz = cz * mZ + c * (-sign * mX) + s * -mY;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
      dx *= inv; dy *= inv; dz *= inv;
    }
    let extra = 0;
    if (task.mode === 'ground') {
      // Energy-check mode: uniform point on the ground sphere; total irradiance there
      // (pi * diffuse radiance with a cosine-sampled upward direction + direct solar beam).
      const zc = 2 * rng.next() - 1, ph = 2 * Math.PI * rng.next();
      const rs = Math.sqrt(Math.max(0, 1 - zc * zc));
      const nX = rs * Math.cos(ph), nY = rs * Math.sin(ph), nZ = zc;
      ox = M.Rg * nX; oy = M.Rg * nY; oz = M.Rg * nZ;
      const u1 = rng.next(), phi = 2 * Math.PI * rng.next();
      const rr = Math.sqrt(u1), cz = Math.sqrt(Math.max(0, 1 - u1));
      const sign = nZ >= 0 ? 1 : -1;
      const a = -1 / (sign + nZ);
      const bb = nX * nY * a;
      const c = rr * Math.cos(phi), s = rr * Math.sin(phi);
      dx = cz * nX + c * (1 + sign * nX * nX * a) + s * bb;
      dy = cz * nY + c * (sign * bb) + s * (sign + nY * nY * a);
      dz = cz * nZ + c * (-sign * nX) + s * -nY;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
      dx *= inv; dy *= inv; dz *= inv;
      scale = Math.PI;
      const cosS = nX * sx + nY * sy + nZ * sz;
      if (cosS > 0) {
        const J = new Float64Array(3);
        columnIntegrals(M, ox, oy, oz, sx, sy, sz, exitSphere(ox, oy, oz, sx, sy, sz, R_TOP), J, buf);
        extra = spec.E * cosS * Math.exp(-(spec.sR * J[0] + spec.extA * J[1] + spec.aO * J[2]));
      }
    }
    tracePath(M, spec, ox, oy, oz, dx, dy, dz, sx, sy, sz, rng, buf, fl, res, task.mode === 'ground', task.neeMode ?? 'segment', task.mixU ?? 0);
    if (extra) {
      res[1] += extra / scale;
      res[0] += extra / scale;
    }
    const w = 683 * LAMBDA_SPAN * scale;
    const cx = cmfX(lambda), cy = cmfY(lambda), cz = cmfZ(lambda);
    sX += w * res[0] * cx; sY += w * res[0] * cy; sZ += w * res[0] * cz;
    tX += w * res[1] * cx; tY += w * res[1] * cy; tZ += w * res[1] * cz;
  }
  return {
    n,
    single: [sX / n, sY / n, sZ / n],
    total: [tX / n, tY / n, tZ / n],
    ms: performance.now() - t0,
  };
}

// ---------------------------------------------------------------------------------------------
// Statistics: seed mean and 95 % half-width (Student t, seeds - 1 dof)
// ---------------------------------------------------------------------------------------------

export function tQuantile975(dof) {
  // Inverse Student-t at 0.975 via bisection on the regularized incomplete beta CDF.
  if (dof <= 0) return Infinity;
  const cdf = (t) => {
    const x = dof / (dof + t * t);
    return 1 - 0.5 * incBeta(x, dof / 2, 0.5);
  };
  let lo = 0, hi = 100;
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi);
    if (cdf(mid) < 0.975) lo = mid; else hi = mid;
  }
  return 0.5 * (lo + hi);
}
function lgamma(z) {
  const g = 7;
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  z -= 1;
  let x = c[0];
  for (let i = 1; i < g + 2; i++) x += c[i] / (z + i);
  const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}
function incBeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(x, a, b)) / a;
  return 1 - (bt * betacf(1 - x, b, a)) / b;
}
function betacf(x, a, b) {
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - (qab * x) / qap;
  if (Math.abs(d) < 1e-300) d = 1e-300;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = 1 + aa / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = 1 + aa / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 3e-16) break;
  }
  return h;
}

/** Mean and 95 % half-width of equal-weight batch means. */
export function seedStats(values) {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, half95: Infinity, n };
  let ss = 0;
  for (const v of values) ss += (v - mean) * (v - mean);
  const sd = Math.sqrt(ss / (n - 1));
  return { mean, half95: (tQuantile975(n - 1) * sd) / Math.sqrt(n), n };
}

export function combineBatches(batches, key) {
  const out = { mean: {}, half95: {} };
  ['X', 'Y', 'Z'].forEach((c, i) => {
    const s = seedStats(batches.map((b) => b[key][i]));
    out.mean[c] = s.mean;
    out.half95[c] = s.half95;
  });
  out.seeds = batches.length;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Worker pool
// ---------------------------------------------------------------------------------------------

export class Pool {
  constructor(size = Math.min(6, cpus().length)) {
    this.size = size;
    this.workers = [];
    this.idle = [];
    this.queue = [];
    for (let i = 0; i < size; i++) {
      const w = new Worker(new URL(import.meta.url), { workerData: { mcWorker: true } });
      w.unref();
      w.on('message', (msg) => {
        const job = w._job;
        w._job = null;
        this.idle.push(w);
        if (msg.error) job.reject(new Error(msg.error));
        else job.resolve(msg.result);
        this._pump();
      });
      w.on('error', (e) => {
        if (w._job) w._job.reject(e);
      });
      this.workers.push(w);
      this.idle.push(w);
    }
  }
  run(task) {
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve, reject });
      this._pump();
    });
  }
  _pump() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop();
      const job = this.queue.shift();
      w._job = job;
      w.postMessage(job.task);
    }
  }
  async close() {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}

if (!isMainThread && workerData?.mcWorker) {
  parentPort.on('message', (task) => {
    try {
      parentPort.postMessage({ result: runBatch(task) });
    } catch (e) {
      parentPort.postMessage({ error: String(e?.stack ?? e) });
    }
  });
}
