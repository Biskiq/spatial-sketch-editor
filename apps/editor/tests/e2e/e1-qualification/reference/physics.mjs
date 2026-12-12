// Independent physical model for the E1 reference, written only from MATCHED-INPUTS.md.
// Plain Node ESM, no dependencies. All lengths in metres, wavelengths in nm.
//
// Design: every constituent has a wavelength-independent density profile times a
// wavelength-dependent coefficient, so every optical depth along a ray is
//   tau(lambda) = cR(lambda) * I_R + cA(lambda) * I_A + cO(lambda) * I_O
// where I_X are geometric column integrals of the density profiles. Column integrals are
// computed piecewise between shell crossings with Gauss-Legendre quadrature (validated in
// selftest.mjs against brute-force integration).

export const R_SEA = 6_360_000;
export const R_TOP = 6_460_000;
export const LAMBDA_MIN = 360;
export const LAMBDA_MAX = 830;
export const LAMBDA_SPAN = LAMBDA_MAX - LAMBDA_MIN; // 470 nm
export const DOBSON = 2.6867e20; // molecules / m^2 per DU
export const RAYLEIGH_K = 1.24062e-6;

// ---------------------------------------------------------------------------------------------
// Predeclared atmospheres
// ---------------------------------------------------------------------------------------------

export const ATMOSPHERES = {
  natural: { id: 'natural', e: 0, ho: 0, tauA: 0.0077, alpha: 0, omega: 0.9, g: 0.8, Ha: 1200, HR: 8000, D: 300, rho: 0.2 },
  hazy: { id: 'hazy', e: 0, ho: 0, tauA: 0.4, alpha: 1.3, omega: 0.93, g: 0.7, Ha: 1500, HR: 8000, D: 300, rho: 0.2 },
  dense: { id: 'dense', e: 0, ho: 0, tauA: 2.0, alpha: 0.5, omega: 0.95, g: 0.6, Ha: 2000, HR: 8000, D: 300, rho: 0.2 },
  highsite: { id: 'highsite', e: 3000, ho: 0, tauA: 0.0077, alpha: 0, omega: 0.9, g: 0.8, Ha: 1200, HR: 8000, D: 300, rho: 0.2 },
  noozone: { id: 'noozone', e: 0, ho: 0, tauA: 0.0077, alpha: 0, omega: 0.9, g: 0.8, Ha: 1200, HR: 8000, D: 0, rho: 0.2 },
  aloft: { id: 'aloft', e: 0, ho: 1000, tauA: 0.0077, alpha: 0, omega: 0.9, g: 0.8, Ha: 1200, HR: 8000, D: 300, rho: 0.2 },
};

export const ATMOSPHERE_ORDER = ['natural', 'hazy', 'dense', 'highsite', 'noozone', 'aloft'];

export function sunElevationsFor(id) {
  return id === 'natural' ? [45, 10, 0, -3, -6, -9, -12] : [45, 0, -3, -6];
}

export function viewDirectionsFor(id) {
  const dirs = [{ elevation: 90, relativeAzimuth: 0 }];
  for (const el of [45, 15, 5, 1]) for (const az of [0, 90, 180]) dirs.push({ elevation: el, relativeAzimuth: az });
  if (id === 'aloft') for (const el of [-5, -30]) for (const az of [0, 180]) dirs.push({ elevation: el, relativeAzimuth: az });
  return dirs;
}

export const TRANSMITTANCE_WAVELENGTHS = [400, 450, 500, 550, 600, 650, 700];
export const KNOWN_PATHS = [
  { key: 'horizontal_1km', elevation: 0, length: 1000 },
  { key: 'horizontal_10km', elevation: 0, length: 10000 },
  { key: 'elev30_5km', elevation: 30, length: 5000 },
];

// ---------------------------------------------------------------------------------------------
// Ozone cross-section (m^2/molecule), 10 nm knots 360..830, linear interpolation
// ---------------------------------------------------------------------------------------------

export const OZONE_KNOTS = Float64Array.from([
  1.18e-27, 2.182e-28, 2.818e-28, 6.636e-28, 1.527e-27, 2.763e-27, 5.52e-27, 8.451e-27,
  1.582e-26, 2.316e-26, 3.669e-26, 4.924e-26, 7.752e-26, 9.016e-26, 1.48e-25, 1.602e-25,
  2.139e-25, 2.755e-25, 3.091e-25, 3.5e-25, 4.266e-25, 4.672e-25, 4.398e-25, 4.701e-25,
  5.019e-25, 4.305e-25, 3.74e-25, 3.215e-25, 2.662e-25, 2.238e-25, 1.852e-25, 1.473e-25,
  1.209e-25, 9.423e-26, 7.455e-26, 6.566e-26, 5.105e-26, 4.15e-26, 4.228e-26, 3.237e-26,
  2.451e-26, 2.801e-26, 2.534e-26, 1.624e-26, 1.465e-26, 2.078e-26, 1.383e-26, 7.105e-27,
]);
if (OZONE_KNOTS.length !== 48) throw new Error('ozone table must have 48 knots (360..830 step 10)');

export function ozoneCrossSection(lambda) {
  let x = (lambda - LAMBDA_MIN) / 10;
  if (x <= 0) return OZONE_KNOTS[0];
  if (x >= 47) return OZONE_KNOTS[47];
  const i = Math.floor(x);
  const f = x - i;
  return OZONE_KNOTS[i] * (1 - f) + OZONE_KNOTS[i + 1] * f;
}

// ---------------------------------------------------------------------------------------------
// Medium: geometry-derived constants and spectral coefficients
// ---------------------------------------------------------------------------------------------

/**
 * Build the derived description of an atmosphere. `rayleighScale` is a test-only multiplier
 * (default 1) used by selftest.mjs for optically thin / vacuum checks.
 */
export function makeMedium(atm, overrides = {}) {
  const a = { rayleighScale: 1, ...atm, ...overrides };
  const Rg = R_SEA + a.e;
  const robs = Rg + a.ho;
  const aerosolNorm = a.tauA > 0 ? 1 / (a.Ha * (1 - Math.exp(-(R_TOP - Rg) / a.Ha))) : 0;
  const nPeak = (a.D * DOBSON) / 15000;
  // Shell radii (piece breakpoints): 1 km above the local ground to 16 km, every 4 km of
  // sea-level altitude to 100 km, and the ozone tent kinks at 10, 25, 40 km.
  const set = new Set();
  for (let k = 0; k <= 16; k++) set.add(Rg + 1000 * k);
  for (let z = 0; z <= 100000; z += 4000) set.add(R_SEA + z);
  for (const z of [10000, 25000, 40000]) set.add(R_SEA + z);
  set.add(R_TOP);
  const sorted = [...set].filter((r) => r >= Rg - 1e-6 && r <= R_TOP + 1e-6).sort((x, y) => x - y);
  const shells = [];
  for (const r of sorted) if (shells.length === 0 || r - shells[shells.length - 1] > 1) shells.push(r);
  return {
    atm: a,
    Rg,
    robs,
    HR: a.HR,
    Ha: a.Ha,
    invHR: 1 / a.HR,
    invHa: 1 / a.Ha,
    aerosolNorm,
    nPeak,
    omega: a.omega,
    g: a.g,
    rho: a.rho,
    shells: Float64Array.from(shells),
  };
}

/** Wavelength-dependent coefficients multiplying the unit density profiles. */
export function spectralCoefficients(M, lambda) {
  const a = M.atm;
  const sR = a.rayleighScale * RAYLEIGH_K * Math.pow(lambda / 1000, -4) * (8000 / a.HR);
  const extA = a.tauA * Math.pow(lambda / 550, -a.alpha) * M.aerosolNorm;
  const sA = a.omega * extA;
  const aA = (1 - a.omega) * extA;
  const aO = M.nPeak * ozoneCrossSection(lambda);
  return { sR, sA, aA, aO, extR: sR, extA: sA + aA, extO: aO };
}

// Unit density profiles as functions of radius.
export function densityR(M, r) {
  return Math.exp(-(r - R_SEA) * M.invHR);
}
export function densityA(M, r) {
  return Math.exp(-(r - M.Rg) * M.invHa);
}
export function densityO(r) {
  const v = 1 - Math.abs(r - R_SEA - 25000) / 15000;
  return v > 0 ? v : 0;
}

// ---------------------------------------------------------------------------------------------
// Phase functions (nu = cos of angle between propagation directions; 1 = forward)
// ---------------------------------------------------------------------------------------------

export function phaseRayleigh(nu) {
  return (3 * (1 + nu * nu)) / (16 * Math.PI);
}
export function phaseHG(nu, g) {
  const d = 1 + g * g - 2 * g * nu;
  return (1 - g * g) / (4 * Math.PI * d * Math.sqrt(d));
}
/** Sample cos(theta) from the Rayleigh phase function (exact Cardano inversion). */
export function sampleRayleighCos(u) {
  const z = 4 * u - 2;
  const s = Math.sqrt(z * z + 1);
  const mu = Math.cbrt(z + s) + Math.cbrt(z - s);
  return mu > 1 ? 1 : mu < -1 ? -1 : mu;
}
/** Sample cos(theta) from Henyey-Greenstein (forward peak at +1 for g > 0). */
export function sampleHGCos(u, g) {
  if (Math.abs(g) < 1e-6) return 2 * u - 1;
  const s = (1 - g * g) / (1 - g + 2 * g * u);
  const mu = (1 + g * g - s * s) / (2 * g);
  return mu > 1 ? 1 : mu < -1 ? -1 : mu;
}

// ---------------------------------------------------------------------------------------------
// Spherical geometry (planet-centred coordinates, unit directions)
// ---------------------------------------------------------------------------------------------

/** Distance from p along unit d to the exit of the sphere of radius R (p inside or on it). */
export function exitSphere(px, py, pz, dx, dy, dz, R) {
  const r0 = Math.sqrt(px * px + py * py + pz * pz);
  const b = px * dx + py * dy + pz * dz;
  const c = (r0 - R) * (r0 + R);
  const disc = b * b - c;
  if (disc <= 0) return 0;
  const t = -b + Math.sqrt(disc);
  return t > 0 ? t : 0;
}

/**
 * First distance t > 0 at which the ray enters the ground sphere of radius Rg, Infinity if it
 * never does. A ray from a point on the sphere that does not go below it (tangent or outward)
 * is not blocked; a ray from the surface heading inward is blocked at t = 0.
 */
export function hitGround(px, py, pz, dx, dy, dz, Rg) {
  const r0 = Math.sqrt(px * px + py * py + pz * pz);
  const b = px * dx + py * dy + pz * dz;
  const c = (r0 - Rg) * (r0 + Rg);
  if (b >= 0) return r0 - Rg < -1e-6 ? 0 : Infinity; // moving outward: blocked only if inside
  const disc = b * b - c;
  if (disc < 0) return Infinity;
  const t = c / (-b + Math.sqrt(disc)); // stable near root
  return t > 0 ? t : 0;
}

/** True when the ray from p toward unit s enters the ground sphere. */
export function sunBlocked(px, py, pz, sx, sy, sz, Rg) {
  return hitGround(px, py, pz, sx, sy, sz, Rg) !== Infinity;
}

// Gauss-Legendre nodes/weights on [-1, 1].
function glRule(n) {
  const x = new Float64Array(n);
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let z = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5));
    for (let it = 0; it < 100; it++) {
      let p1 = 1, p2 = 0;
      for (let j = 1; j <= n; j++) {
        const p3 = p2;
        p2 = p1;
        p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j;
      }
      const pp = (n * (z * p1 - p2)) / (z * z - 1);
      const dz = p1 / pp;
      z -= dz;
      if (Math.abs(dz) < 1e-16) {
        x[i] = z;
        w[i] = 2 / ((1 - z * z) * pp * pp);
        break;
      }
    }
    if (w[i] === 0) {
      // final evaluation if loop exited by count
      let p1 = 1, p2 = 0;
      for (let j = 1; j <= n; j++) { const p3 = p2; p2 = p1; p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j; }
      const pp = (n * (z * p1 - p2)) / (z * z - 1);
      x[i] = z; w[i] = 2 / ((1 - z * z) * pp * pp);
    }
  }
  return { x, w, n };
}
export const GL6 = glRule(6);
export { glRule };

/**
 * Fill `buf` with the ordered breakpoints in [0, tEnd] of the ray p + t d: start, every shell
 * crossing, the closest-approach point, and tEnd. Returns the number of breakpoints.
 */
export function rayBreakpoints(M, px, py, pz, dx, dy, dz, tEnd, buf) {
  const shells = M.shells;
  const ns = shells.length;
  const r0sq = px * px + py * py + pz * pz;
  const r0 = Math.sqrt(r0sq);
  const b = px * dx + py * dy + pz * dz;
  const tStar = -b;
  let rMinSq = r0sq - b * b;
  if (rMinSq < 0) rMinSq = 0;
  const rMin = Math.sqrt(rMinSq);
  let n = 0;
  buf[n++] = 0;
  if (tStar > 0) {
    // descending: shells with rMin < R < r0, in decreasing R -> increasing t
    for (let k = ns - 1; k >= 0; k--) {
      const R = shells[k];
      if (R >= r0 || R <= rMin) continue;
      const disc = b * b - (r0 - R) * (r0 + R);
      if (disc <= 0) continue;
      const t = -b - Math.sqrt(disc);
      if (t > buf[n - 1] && t < tEnd) buf[n++] = t;
    }
    if (tStar < tEnd && tStar > buf[n - 1]) buf[n++] = tStar;
    for (let k = 0; k < ns; k++) {
      const R = shells[k];
      if (R <= rMin) continue;
      const disc = b * b - (r0 - R) * (r0 + R);
      if (disc <= 0) continue;
      const t = -b + Math.sqrt(disc);
      if (t >= tEnd) break;
      if (t > buf[n - 1]) buf[n++] = t;
    }
  } else {
    for (let k = 0; k < ns; k++) {
      const R = shells[k];
      if (R <= r0) continue;
      const disc = b * b - (r0 - R) * (r0 + R);
      if (disc <= 0) continue;
      const t = -b + Math.sqrt(disc);
      if (t >= tEnd) break;
      if (t > buf[n - 1]) buf[n++] = t;
    }
  }
  if (tEnd > buf[n - 1]) buf[n++] = tEnd;
  return n;
}

/**
 * Gauss-Legendre integral of the three unit density profiles over [ta, tb] of the ray.
 * Adds into out[0..2] (R, A, O). r0sq = |p|^2, b2 = 2 p.d.
 */
export function addPieceColumns(M, r0sq, b2, ta, tb, rule, out) {
  const h = 0.5 * (tb - ta);
  const m = 0.5 * (tb + ta);
  const xs = rule.x, ws = rule.w;
  let sR = 0, sA = 0, sO = 0;
  const invHR = M.invHR, invHa = M.invHa, Rg = M.Rg;
  for (let i = 0; i < rule.n; i++) {
    const t = m + h * xs[i];
    const r = Math.sqrt(r0sq + t * (b2 + t));
    const w = ws[i];
    sR += w * Math.exp(-(r - R_SEA) * invHR);
    sA += w * Math.exp(-(r - Rg) * invHa);
    const o = 1 - Math.abs(r - R_SEA - 25000) / 15000;
    if (o > 0) sO += w * o;
  }
  out[0] += h * sR;
  out[1] += h * sA;
  out[2] += h * sO;
}

/**
 * Column integrals (I_R, I_A, I_O) along p + t d for t in [0, tEnd]. `sub` subdivides each
 * piece (refinement for the deterministic integrals). Result in out[0..2].
 */
export function columnIntegrals(M, px, py, pz, dx, dy, dz, tEnd, out, buf, sub = 1, rule = GL6) {
  out[0] = 0; out[1] = 0; out[2] = 0;
  if (!(tEnd > 0)) return out;
  const n = rayBreakpoints(M, px, py, pz, dx, dy, dz, tEnd, buf);
  const r0sq = px * px + py * py + pz * pz;
  const b2 = 2 * (px * dx + py * dy + pz * dz);
  for (let i = 0; i + 1 < n; i++) {
    const ta = buf[i], tb = buf[i + 1];
    if (sub === 1) addPieceColumns(M, r0sq, b2, ta, tb, rule, out);
    else {
      const dt = (tb - ta) / sub;
      for (let j = 0; j < sub; j++) addPieceColumns(M, r0sq, b2, ta + j * dt, j === sub - 1 ? tb : ta + (j + 1) * dt, rule, out);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Colour matching: Wyman-Sloan-Shirley (2013) multi-lobe fit to CIE 1931 2 deg
// ---------------------------------------------------------------------------------------------

function lobe(l, mu, s1, s2) {
  const t = (l - mu) / (l < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
}
export function cmfX(l) {
  return 1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
}
export function cmfY(l) {
  return 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
}
export function cmfZ(l) {
  return 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
}

export function uvPrime(X, Y, Z) {
  const den = X + 15 * Y + 3 * Z;
  if (!(den > 0)) return { u: null, v: null };
  return { u: (4 * X) / den, v: (9 * Y) / den };
}

// ---------------------------------------------------------------------------------------------
// Solar spectrum: E(lambda) = k * B(lambda, 5772 K), 683 * int E ybar = 127 500 lx
// ---------------------------------------------------------------------------------------------

const H_PLANCK = 6.62607015e-34;
const C_LIGHT = 299792458;
const K_BOLTZ = 1.380649e-23;
export const T_SUN = 5772;
export const SOLAR_LUX = 127500;

/** Planck spectral radiance shape B(lambda, T) per nm (W m^-2 sr^-1 nm^-1). */
export function planck(lambda, T = T_SUN) {
  const l = lambda * 1e-9;
  return ((2 * H_PLANCK * C_LIGHT * C_LIGHT) / (l ** 5 * Math.expm1((H_PLANCK * C_LIGHT) / (l * K_BOLTZ * T)))) * 1e-9;
}

/** 1 nm grid 360..830 with trapezoid weights (the reference's spectral quadrature). */
export function spectralGrid(step = 1) {
  const n = Math.round(LAMBDA_SPAN / step) + 1;
  const lambdas = new Float64Array(n);
  const weights = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    lambdas[i] = LAMBDA_MIN + i * step;
    weights[i] = step * (i === 0 || i === n - 1 ? 0.5 : 1);
  }
  return { lambdas, weights, n, step };
}

function integrate(fn, step) {
  const { lambdas, weights, n } = spectralGrid(step);
  let s = 0;
  for (let i = 0; i < n; i++) s += weights[i] * fn(lambdas[i]);
  return s;
}

/** Photometric normalization constant k (from the 1 nm trapezoid rule). */
export const SOLAR_K = SOLAR_LUX / (683 * integrate((l) => planck(l) * cmfY(l), 1));

export function solarIrradiance(lambda) {
  return SOLAR_K * planck(lambda);
}

export { integrate as integrateSpectrum };

/** Integrate a spectral array on the 1 nm grid to XYZ (683 * int S cmf). */
export function spectrumToXYZ(spec, grid) {
  let X = 0, Y = 0, Z = 0;
  for (let i = 0; i < grid.n; i++) {
    const l = grid.lambdas[i];
    const w = 683 * grid.weights[i] * spec[i];
    X += w * cmfX(l);
    Y += w * cmfY(l);
    Z += w * cmfZ(l);
  }
  return { X, Y, Z };
}

// ---------------------------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------------------------

/**
 * Observer frame: observer at (0, robs, 0), local up +y. Sun at azimuth 0 along +x.
 * Directions: (cos el cos az, sin el, cos el sin az).
 */
export function directionFromElevAz(elevationDeg, azimuthDeg) {
  const e = (elevationDeg * Math.PI) / 180;
  const a = (azimuthDeg * Math.PI) / 180;
  // Exact values at the declared angles keep tangent cases exact (sin 0 = 0, cos 90 = 0).
  const se = elevationDeg === 0 ? 0 : elevationDeg === 90 ? 1 : Math.sin(e);
  const ce = elevationDeg === 90 ? 0 : elevationDeg === 0 ? 1 : Math.cos(e);
  const sa = azimuthDeg === 0 || azimuthDeg === 180 ? 0 : azimuthDeg === 90 ? 1 : Math.sin(a);
  const ca = azimuthDeg === 0 ? 1 : azimuthDeg === 180 ? -1 : azimuthDeg === 90 ? 0 : Math.cos(a);
  return [ce * ca, se, ce * sa];
}

/** Build an orthonormal basis around unit n; returns [t1, t2] (Frisvad / Duff et al.). */
export function basis(nx, ny, nz) {
  const sign = nz >= 0 ? 1 : -1;
  const a = -1 / (sign + nz);
  const b = nx * ny * a;
  return [
    [1 + sign * nx * nx * a, sign * b, -sign * nx],
    [b, sign + ny * ny * a, -ny],
  ];
}
