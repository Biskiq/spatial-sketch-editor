/**
 * Retained planning experiments for the G4 contract corrections.
 * Nothing here is production code. Uses the pinned G3 spectral model
 * (transport/spectrum.ts) and exact small-model algebra.
 */

const MIN = 380, MAX = 780, STEP = 0.5;
const lobe = (l, mu, s1, s2) => {
  const t = (l - mu) / (l < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
};
const cie = (l) => [
  1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2),
  0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1),
  1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8),
];
const M = [
  [3.2404542, -1.5371385, -0.4985314],
  [-0.969266, 1.8760108, 0.041556],
  [0.0556434, -0.2040259, 1.0572252],
];
const target = (l) => {
  const x = cie(l);
  return M.map((r) => r[0] * x[0] + r[1] * x[1] + r[2] * x[2]);
};
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const basis = (l) => {
  const blue = 1 - smooth(480, 510, l);
  const red = smooth(570, 600, l);
  return [red, 1 - blue - red, blue];
};
const inv3 = (m) => {
  const [a, b, c] = m;
  const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  const cof = (r0, r1, i, j) => r0[i] * r1[j] - r0[j] * r1[i];
  return [
    [cof(b, c, 1, 2) / det, -cof(a, c, 1, 2) / det, cof(a, b, 1, 2) / det],
    [-cof(b, c, 0, 2) / det, cof(a, c, 0, 2) / det, -cof(a, b, 0, 2) / det],
    [cof(b, c, 0, 1) / det, -cof(a, c, 0, 1) / det, cof(a, b, 0, 1) / det],
  ];
};
const G = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
for (let l = MIN + STEP / 2; l < MAX; l += STEP) {
  const b = basis(l), t = target(l);
  for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) G[j][k] += b[j] * t[k] * STEP;
}
const DUAL = inv3(G);
const w = (l) => {
  const t = target(l);
  return [0, 1, 2].map((c) => t[0] * DUAL[0][c] + t[1] * DUAL[1][c] + t[2] * DUAL[2][c]);
};
const YROW = [0.2126, 0.7152, 0.0722];
const lum709 = (c) => YROW[0] * c[0] + YROW[1] * c[1] + YROW[2] * c[2];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a, b) => a.map((v, i) => v + b[i]);
const scale = (k, a) => a.map((v) => k * v);
const out = {};

// A. Spectral adjudication
let biorth = 0;
for (let j = 0; j < 3; j++)
  for (let k = 0; k < 3; k++) {
    let v = 0;
    for (let l = MIN + STEP / 2; l < MAX; l += STEP) v += basis(l)[j] * w(l)[k] * STEP;
    biorth = Math.max(biorth, Math.abs(v - (j === k ? 1 : 0)));
  }
let integralY = 0;
for (let l = MIN + STEP / 2; l < MAX; l += STEP) integralY += cie(l)[1] * STEP;
const yPhot = [0, 0, 0];
for (let j = 0; j < 3; j++) {
  let v = 0;
  for (let l = MIN + STEP / 2; l < MAX; l += STEP) v += cie(l)[1] * basis(l)[j] * STEP;
  yPhot[j] = v / integralY;
}
let photIdentityMax = 0;
for (let l = MIN; l <= MAX; l += STEP) {
  const lhs = dot(yPhot, w(l));
  const rhs = cie(l)[1] / integralY;
  photIdentityMax = Math.max(photIdentityMax, Math.abs(lhs - rhs));
}
// green-target integral (the earlier mistaken vector)
let targetGIntegral = 0;
for (let l = MIN + STEP / 2; l < MAX; l += STEP) targetGIntegral += target(l)[1] * STEP;
const yGreen = [0, 0, 0];
for (let j = 0; j < 3; j++) {
  let v = 0;
  for (let l = MIN + STEP / 2; l < MAX; l += STEP) v += target(l)[1] * basis(l)[j] * STEP;
  yGreen[j] = v / targetGIntegral;
}
let greenIdentityMax = 0;
for (let l = MIN; l <= MAX; l += STEP) {
  greenIdentityMax = Math.max(greenIdentityMax, Math.abs(dot(yGreen, w(l)) - target(l)[1] / targetGIntegral));
}
const rowY = inv3(M)[1];
let rowYErr = 0, rowYSum = 0;
for (let c = 0; c < 3; c++) { rowYErr = Math.max(rowYErr, Math.abs(rowY[c] - YROW[c])); rowYSum += rowY[c]; }
let yPhotSum = yPhot.reduce((a, b) => a + b, 0);
let yGreenSum = yGreen.reduce((a, b) => a + b, 0);
// check yPhot identity against normalized CIE Y at 0.5nm grid used for G
let photFitMax = 0;
for (let l = MIN + STEP / 2; l < MAX; l += STEP) {
  photFitMax = Math.max(photFitMax, Math.abs(dot(yPhot, w(l)) - cie(l)[1] / integralY));
}
out.spectral = {
  basisBiorthMaxError: biorth,
  integralCieY: integralY,
  photometricVector: yPhot,
  photometricVectorSum: yPhotSum,
  photometricIdentityMaxResidual: photIdentityMax,
  photometricFitMaxResidualMidpoint: photFitMax,
  greenTargetVector: yGreen,
  greenTargetVectorSum: yGreenSum,
  greenTargetIdentityMaxResidual: greenIdentityMax,
  rec709MatrixYRow: rowY,
  rec709PinnedYRow: YROW,
  rec709RowMaxDifference: rowYErr,
  rec709MatrixRowSum: rowYSum,
};

// B. Projections and their metrics
const projectRec709 = (E) => {
  const Y = lum709(E);
  if (!(Y > 0)) return [0, 0, 0];
  const m = Math.min(...E);
  if (m >= 0) return E.slice();
  const s = Y / (Y - m);
  return E.map((v) => s * (v - m));
};
const projectPhot = (E) => {
  const Y = dot(yPhot, E);
  if (!(Y > 0)) return [0, 0, 0];
  const m = Math.min(...E);
  if (m >= 0) return E.slice();
  const s = Y / (Y - m); // yPhot sum = 1
  return E.map((v) => s * (v - m));
};
let outGamut = 0, nSamples = 0;
let maxRecBound = 0, maxPhotBound = 0;
let maxPhotYChange = 0, maxRecYChange = 0;
let maxPhotChangeUnderRec = 0, maxRecChangeUnderPhot = 0;
const sumProj = [0, 0, 0], sumClamp = [0, 0, 0], sumRaw = [0, 0, 0];
let YprojRec = 0, YclampRec = 0, YprojPhot = 0, YclampPhot = 0;
let countOut = 0;
for (let l = MIN + STEP / 2; l < MAX; l += STEP) {
  const E = w(l);
  if (!(lum709(E) > 1e-12)) continue;
  nSamples++;
  if (Math.min(...E) < 0) outGamut++;
  const q = scale(1 / lum709(E), E); // unit Rec.709 display luminance
  if (Math.min(...q) < 0) countOut++;
  const pR = projectRec709(q);
  const pP = projectPhot(q);
  for (let c = 0; c < 3; c++) {
    sumProj[c] += pR[c];
    sumClamp[c] += Math.max(0, q[c]);
    sumRaw[c] += q[c];
    maxRecBound = Math.max(maxRecBound, (pR[c] * YROW[c]) / lum709(pR));
  }
  YprojRec += lum709(pR);
  YclampRec += lum709(q.map((v) => Math.max(0, v)));
  YprojPhot += dot(yPhot, pP);
  YclampPhot += dot(yPhot, q.map((v) => Math.max(0, v)));
  if (Math.abs(dot(yPhot, pR) - dot(yPhot, q)) > 1e-15) {
    maxPhotYChange = Math.max(maxPhotYChange, Math.abs(dot(yPhot, pR) - dot(yPhot, q)) / Math.max(1e-30, Math.abs(dot(yPhot, q))));
  }
  if (Math.abs(lum709(pP) - lum709(q)) > 1e-15) {
    maxRecYChange = Math.max(maxRecYChange, Math.abs(lum709(pP) - lum709(q)) / Math.max(1e-30, Math.abs(lum709(q))));
  }
}
// More meaningful projection metric on unit Rec Y normalized q (lum709(q)=1): compare physical Y preservation.
let maxRelPhotUnderRec = 0, maxRelRecUnderPhot = 0;
let meanRelPhotUnderRec = 0, meanRelRecUnderPhot = 0, countQ = 0;
for (let l = MIN + STEP / 2; l < MAX; l += STEP) {
  const E = w(l);
  if (!(lum709(E) > 1e-12)) continue;
  const q = scale(1 / lum709(E), E);
  if (Math.min(...q) >= 0) continue;
  countQ++;
  const pR = projectRec709(q);
  const pP = projectPhot(q);
  const relP = Math.abs(dot(yPhot, pR) / dot(yPhot, q) - 1);
  const relR = Math.abs(lum709(pP) / lum709(q) - 1);
  maxRelPhotUnderRec = Math.max(maxRelPhotUnderRec, relP);
  maxRelRecUnderPhot = Math.max(maxRelRecUnderPhot, relR);
  meanRelPhotUnderRec += relP;
  meanRelRecUnderPhot += relR;
}
out.gamut = {
  samples: nSamples,
  outOfGamut: `${outGamut}/${nSamples}`,
  outOfGamutUnitDisplayY: `${countOut}/${nSamples}`,
  rec709MaxComponentBoundRatio: maxRecBound,
  clampVsProjectionRec709LuminanceRatio: YclampRec / YprojRec,
  clampVsProjectionPhysicalYRatio: YclampPhot / YprojPhot,
  recProjectionMaxRelativePhysicalYChange: maxRelPhotUnderRec,
  recProjectionMeanRelativePhysicalYChange: meanRelPhotUnderRec / countQ,
  photProjectionMaxRelativeDisplayYChange: maxRelRecUnderPhot,
  photProjectionMeanRelativeDisplayYChange: meanRelRecUnderPhot / countQ,
  projectionIntegralPerNmRec: sumProj.map((v) => v * STEP / (MAX - MIN)),
  clampIntegralPerNmRec: sumClamp.map((v) => v * STEP / (MAX - MIN)),
  rawIntegralPerNmRec: sumRaw.map((v) => v * STEP / (MAX - MIN)),
};
// mixed pair 490 + 610 nm normalized per component by CIE Y (same pair as the prior brief),
// and with equal physical power.
const q490 = scale(0.5 / cie(490)[1], w(490));
const q610 = scale(0.5 / cie(610)[1], w(610));
const mixed = add(q490, q610);
const mixedProjRec = projectRec709(mixed);
const perPhotonClampSum = add(q490.map((v) => Math.max(0, v)), q610.map((v) => Math.max(0, v)));
const postSumClamp = mixed.map((v) => Math.max(0, v));
const mixed490plus610 = add(scale(0.5, w(490)), scale(0.5, w(610)));
out.mixedPair = {
  inGamut: Math.min(...mixed) >= 0,
  projectionIdentityError: Math.max(...mixedProjRec.map((v, i) => Math.abs(v - mixed[i]))),
  raw: mixed,
  recLuminance: lum709(mixed),
  perPhotonClampSum,
  perPhotonClampLuminance: lum709(perPhotonClampSum),
  perPhotonClampOverRawRecLuminance: lum709(perPhotonClampSum) / lum709(mixed),
  perPhotonClampOverRawPhysicalY: dot(yPhot, perPhotonClampSum) / dot(yPhot, mixed),
  postSumClampLuminance: lum709(postSumClamp),
  postSumClampIdentity: Math.max(...postSumClamp.map((v, i) => Math.abs(v - mixed[i]))),
  physicalY: dot(yPhot, mixed),
  equalPowerPairInGamut: Math.min(...mixed490plus610) >= 0,
  equalPowerPairProjectionError: Math.max(...projectRec709(mixed490plus610).map((v, i) => Math.abs(v - mixed490plus610[i]))),
};

// C. Separate-channel vs joint-field and spectral first-bounce material response
// single patch, P=[1], A=I; coloured receiver for the spectral material fixture.
const rhoComposition = [0.9, 0.2, 0.1];
const rho = [0.8, 0.5, 0.2];
const H0 = [0.4, 0.4, 0.4];
const E450 = w(450);
const E650 = w(650);
const Ecaust = add(scale(0.5, E450), scale(0.5, E650)); // equal-power mixed 450/650 nm
const sepE = projectRec709(Ecaust);
const sepH = add(H0, sepE);
const jointE = projectRec709(add(H0, Ecaust));
// spectral first-bounce on a coloured receiver: rho(lambda) * E_c(lambda), then project once.
// For the two monochromatic components rho(450)=rho_B, rho(650)=rho_R.
const b450 = basis(450);
const b650 = basis(650);
const rhoNam450 = dot(rhoComposition, b450);
const rhoNam650 = dot(rhoComposition, b650);
const E_spec_refl = add(scale(0.5 * rhoNam450, E450), scale(0.5 * rhoNam650, E650));
const specFirst = projectRec709(E_spec_refl);
const rgbFirstRaw = Ecaust.map((v, c) => v * rhoComposition[c]);
const rgbFirst = projectRec709(rgbFirstRaw);
out.composition = {
  rho: rhoComposition,
  H0,
  EcRawMixed: Ecaust,
  EcInGamut: Math.min(...Ecaust) >= 0,
  EcProjectedSeparate: sepE,
  H0PlusProjected: sepH,
  H0PlusEcJointProjected: jointE,
  separateVsJointMaxChannelDiff: Math.max(...sepH.map((v, i) => Math.abs(v - jointE[i]))),
  separateVsJointDisplayY: { separate: lum709(sepH), joint: lum709(jointE) },
  separateVsJointPhysicalY: { separate: dot(yPhot, sepH), joint: dot(yPhot, jointE) },
  rhoAt450: rhoNam450,
  rhoAt650: rhoNam650,
  spectralFirstReflected: specFirst,
  rgbFirstReflected: rgbFirst,
  rgbFirstRaw: rgbFirstRaw,
  rgbVsSpectralFirstMaxDiff: Math.max(...specFirst.map((v, i) => Math.abs(v - rgbFirst[i]))),
  rgbVsSpectralFirstDisplayY: { rgb: lum709(rgbFirst), spectral: lum709(specFirst) },
  rgbVsSpectralFirstPhysicalY: { rgb: dot(yPhot, rgbFirst), spectral: dot(yPhot, specFirst) },
  rgbFirstMaxChannelDiff: Math.max(...specFirst.map((v, i) => Math.abs(v - rgbFirst[i]))),
};
// two-patch coupled solve with projection location
const F = [[0.4, 0.3], [0.3, 0.4]];
const solve2 = (h) => {
  // B_i,c = rho_c (h_i,c + sum_j F_ij B_j,c); same rho on both patches, F mixes patches only.
  const B = [h[0].map((v, c) => v * rho[c]), h[1].map((v, c) => v * rho[c])];
  for (let it = 0; it < 400; it++) {
    for (let i = 0; i < 2; i++)
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let j = 0; j < 2; j++) s += F[i][j] * B[j][c];
        const nv = rho[c] * (h[i][c] + s);
        B[i][c] = nv;
      }
  }
  return B;
};
const zero = [0, 0, 0];
const H0p = [H0, H0];
const B0 = solve2(H0p);
const EcProj = [projectRec709(Ecaust), zero];
const BcSep = solve2(EcProj);
const Bsep = [add(B0[0], BcSep[0]), add(B0[1], BcSep[1])];
const Hjoint = [projectRec709(add(H0, Ecaust)), projectRec709(add(H0, zero))];
const Bjoint = solve2(Hjoint);
const Bdiff = [add(Bjoint[0], scale(-1, B0[0])), add(Bjoint[1], scale(-1, B0[1]))];
out.twoPatch = {
  Frows: F,
  B0,
  BcSeparate: BcSep,
  BSeparateTotal: Bsep,
  BJointTotal: Bjoint,
  BJointMinusB0: Bdiff,
  separateVsJointMaxDiff: Math.max(...Bsep.flatMap((v, i) => v.map((x, c) => Math.abs(x - Bjoint[i][c])))),
  separateVsJointDisplayY: {
    separate: Bsep.map((v) => lum709(v)),
    joint: Bjoint.map((v) => lum709(v)),
  },
  separateVsJointPhysicalY: {
    separate: Bsep.map((v) => dot(yPhot, v)),
    joint: Bjoint.map((v) => dot(yPhot, v)),
  },
  causticDifferenceMinChannel: Math.min(...Bdiff.flat()),
};
// projection does not commute with solve: solve(Proj(H0+Ec)) vs Proj(solve(H0+Ec))
const Bunproj = solve2([add(H0, Ecaust), H0]);
const BprojAfter = [projectRec709(Bunproj[0]), projectRec709(Bunproj[1])];
out.twoPatch.projectionCommutationMaxDiff = Math.max(
  ...BprojAfter.flatMap((v, i) => v.map((x, c) => Math.abs(x - Bjoint[i][c]))),
);
// Caustic-only fixture: projection before versus after the linear diffuse solve.
const BcRawSolve = solve2([Ecaust, zero]);
const BcProjBefore = solve2([projectRec709(Ecaust), zero]);
const BcProjAfter = [projectRec709(BcRawSolve[0]), projectRec709(BcRawSolve[1])];
out.projectionCommutation = {
  causticOnly: {
    projectBeforeSolve: BcProjBefore,
    projectAfterSolve: BcProjAfter,
    maxChannelDifference: Math.max(
      ...BcProjBefore.flatMap((v, i) => v.map((x, c) => Math.abs(x - BcProjAfter[i][c]))),
    ),
    rawSolveHasNegative: BcRawSolve.flat().some((v) => v < 0),
  },
};

// D. Normalization conventions
const N = 200, N1 = 100, N2 = 100, P1 = 0.5, P2 = 0.5, phi1 = 100, phi2 = 100;
// global mixture: weight includes 1/P and global denominator N
const global1 = N1 * (phi1 / P1) / N;
const global2 = N2 * (phi2 / P2) / N;
// per-stratum: conditional weights, per-source denominator N_i
const strat1 = N1 * phi1 / N1;
const strat2 = N2 * phi2 / N2;
// invalid mixes
const mixCondGlobal = N1 * phi1 / N; // conditional weight with global denominator
const mixMixtureStratum = N1 * (phi1 / P1) / N1; // mixture weight with stratum denominator
out.normalization = {
  global: { channel1: global1, channel2: global2, total: global1 + global2 },
  stratified: { channel1: strat1, channel2: strat2, total: strat1 + strat2 },
  invalidConditionalWeightGlobalDenominator: { channel1: mixCondGlobal, channel2: N2 * phi2 / N, total: mixCondGlobal + N2 * phi2 / N },
  invalidMixtureWeightStratumDenominator: { channel1: mixMixtureStratum, channel2: N2 * (phi2 / P2) / N2, total: mixMixtureStratum + N2 * (phi2 / P2) / N2 },
  globalMixtureGainEdit: { correct: [300, 100], wrongRecomputedP: [300 * (0.5 / 0.75), 100 * (0.5 / 0.25)] },
  zeroToPositive: {
    before: [0, 100],
    neverPositive: {
      scalingZero: 0,
      action: 'no retained channel: emit a new stratum for source 1; 0*ratio is not a usable channel',
    },
    hiddenReenable: {
      storedUnitGainKernel: 100,
      contributionWhileHiddenAtGain0: 0,
      reenabledAtGain2: 100 * 2,
      action: 'previously positive channel retained hidden: re-enable and scale by baseGain rule; no retrace',
    },
  },
  gainBasisFixture: {
    unitGainKernel: 100,
    storedAtGain3: 300,
    editToGain2WithBaseGain: 300 * (2 / 3),
    mistakenlyTreatedAsUnitGainThenApplyGain2: 300 * 2,
    ratioErrorFactor: (300 * 2) / (300 * (2 / 3)),
  },
};

// E. Closure/ownership and energy accounting
// terminal coverage with actual G3 closure: prefix L (S+ D+ | D+), suffix S* (or S* D), at least one event before E.
// We enumerate caustic sequences light-to-eye length<=7, starting S before first D.
const seqs = [];
for (let len = 1; len <= 7; len++)
  for (let mask = 0; mask < 2 ** len; mask++)
    seqs.push(Array.from({ length: len }, (_, i) => ((mask >> i) & 1 ? 'S' : 'D')));
const caustic = seqs.filter((s) => s.includes('D') && s[0] === 'S');
// Actual G3 terminal closure coverage: find a diffuse V such that:
// - light-side prefix up to V is L S+ D+ (all S prefix then all D until V) or ordinary irrelevant (caustic prefix requires S+ D+)
// - suffix after V is S* or S* D (where the optional D is the camera's first hit).
function terminalCovered(s) {
  // prefix L S+ D+ ending at some index v which is D; all before v are S then D (first D start), no S after first D within prefix
  const firstD = s.indexOf('D');
  // prefix up to v must be S^a D^b with a>=1,b>=1; v is any index in first contiguous D run that ends prefix
  // Actually B_total(V) prefix L S+ D+ may include multiple D (diffuse exchange); so v can be the last D before suffix.
  for (let v = firstD; v < s.length; v++) {
    if (s[v] !== 'D') continue;
    // prefix s[0..v] must be S+ D+ (no S after first D)
    const prefix = s.slice(0, v + 1);
    if (!/^S+D+$/.test(prefix.join(''))) continue;
    const suffix = s.slice(v + 1);
    // suffix must be S* or S* D (optional single D at end, preceded only by S)
    if (/^S*$/.test(suffix.join('')) || /^S*D$/.test(suffix.join(''))) return true;
  }
  return false;
}
function closureContinuationCovered(s) {
  // G3 closure is reached only on a continuation vertex (continuation=true), so the
  // eye-side suffix after the closure vertex must be non-empty:
  //   S+  (camera first hit specular, then specular chain) or S* D (camera first hit diffuse).
  for (let v = 0; v < s.length; v++) {
    if (s[v] !== 'D') continue;
    const prefix = s.slice(0, v + 1);
    if (!/^S+D+$/.test(prefix.join(''))) continue;
    const suffix = s.slice(v + 1);
    if (suffix.length === 0) continue;
    if (/^S+$/.test(suffix.join('')) || /^S*D$/.test(suffix.join(''))) return true;
  }
  return false;
}
let termCovered = 0, termMisses = 0;
let contCovered = 0, contMisses = 0;
const misses = [], contMissList = [];
for (const s of caustic) {
  const k = s.join('');
  if (terminalCovered(s)) termCovered++;
  else { termMisses++; if (misses.length < 8) misses.push(k); }
  if (closureContinuationCovered(s)) contCovered++;
  else { contMisses++; if (contMissList.length < 10) contMissList.push(k); }
}
let onlyPrimaryD = 0;
for (const s of caustic) if (terminalCovered(s) && !closureContinuationCovered(s)) onlyPrimaryD++;
// old pattern L S+ D+ S* E (no trailing D allowed)
function oldCovered(s) {
  const k = s.join('');
  return /^S+D+S*$/.test(k);
}
let oldCoveredCount = 0;
for (const s of caustic) if (oldCovered(s)) oldCoveredCount++;
// state-gated: full class? define eye-first closure traversal: every caustic sequence with at least one D (already)
out.closure = {
  totalSequences: seqs.length,
  causticSequences: caustic.length,
  terminalGeneralPatternCovered: termCovered,
  terminalGeneralPatternMisses: termMisses,
  terminalGeneralPatternCoverageExamplesMissed: misses,
  continuationClosureCovered: contCovered,
  continuationClosureMisses: contMisses,
  continuationClosureMissExamples: contMissList,
  primaryDirectOnlyCount: onlyPrimaryD,
  oldPatternCovered: oldCoveredCount,
  oldPatternMisses: caustic.length - oldCoveredCount,
  L_S_D_S_D_E_coveredByTerminal: terminalCovered(['S','D','S','D']),
  L_S_D_S_D_S_E_coveredByTerminal: terminalCovered(['S','D','S','D','S']),
  L_S_D_S_D_S_D_E_coveredByTerminal: terminalCovered(['S','D','S','D','S','D']),
};
// double B0 fixture
const B0byPi = 0.5, Rc = 0.1, gatedVertices = 2;
out.closureScoring = {
  B0overPi: B0byPi,
  causticTermPerQualifiedClosure: Rc,
  combinedClosureScoredAtVertices: gatedVertices * (B0byPi + Rc),
  splitClosureTotal: B0byPi + gatedVertices * Rc,
  ordinaryComponentDoubleError: (gatedVertices * B0byPi) / B0byPi,
  splitOrdinaryTerm: B0byPi,
};
// energy accounting fixture: 100 W incident at A; rho=0.4 diffuse, R_spec=0.5, absorb=0.1; specular branch 50 W reaches B; B rho=0.2, absorb 0.8.
const emitted = 100;
const incidentA = 100;
const rhoA = 0.4, specA = 0.5, absA = 0.1;
const incidentB = specA * 100;
const rhoB = 0.2, absB = 0.8;
out.accounting = {
  emitted,
  incidentDepositLedger: incidentA + incidentB,
  incidentDepositsNotPartition: incidentA + incidentB > emitted,
  exclusivePowerLedger: {
    diffuseReflectedA: rhoA * incidentA,
    absorbedA: absA * incidentA,
    diffuseReflectedB: rhoB * incidentB,
    absorbedB: absB * incidentB,
    sum: rhoA * incidentA + absA * incidentA + rhoB * incidentB + absB * incidentB,
  },
  reflectedVsIncidentAtA: { incident: incidentA, diffuseReflected: rhoA * incidentA, specularBranch: specA * incidentA },
};

// F. B0 scope and adaptive P9 ownership
out.b0Scope = {
  byteIdentityCondition: 'same ordinary inputs, same operator generation (seed, rays, patch set, projection, fog), same withheld mask',
  excludedFromByteIdentity: ['operator generation changes', 'patch lattice changes (P9 adaptive refinement)', 'ordinary reflectance edit', 'display packing/layout change', 'caustic-only RHS solve'],
  adaptiveOwnership: 'P9 publishes its own fine-level operator and patch partition; ordinary B0 is compared at matched partition or by tolerance, not byte identity',
};

// G. P2/P3 interfaces, thresholds, statistics, memory
const MiB = 1024 * 1024;
const rawDepositBytes = 20;
const defaultRoots = 2 ** 20; // 1 Mi roots
const capRoots = 4 * 2 ** 20; // 4 Mi roots
const categoriesMiB = {
  rawDepositsAt4MiRoots: 80,
  fieldCellPool: 8,
  perSourceChannelTables: 4,
  directionalRecordSlice: 8,
  scratchStaging: 8,
  reconstructionHierarchyFactors: 8,
  publishedResultDisplayTransfer: 4,
  priorEpochCoexistenceReserve: 8,
};
const totalMiB = Object.values(categoriesMiB).reduce((a, b) => a + b, 0);
if (totalMiB !== 128) throw new Error(`memory categories sum to ${totalMiB}, expected 128`);
if ((capRoots * rawDepositBytes) / MiB !== 80) throw new Error('raw deposit cap does not fit 80 MiB');
out.memoryBudget = {
  categoriesMiB,
  totalMiB,
  rawDepositBytesPerRoot: rawDepositBytes,
  defaultRoots,
  defaultRootsMiB: (defaultRoots * rawDepositBytes) / MiB,
  capRoots,
  capRootsMiB: (capRoots * rawDepositBytes) / MiB,
  rawDepositEncoding: '20 B/root planning envelope; compact P2/P3 encoding fixed at data contract; if a record exceeds 20 B, lower capRoots so raw category stays <= 80 MiB (24 B/root gives about 3.49 Mi roots at 80 MiB)',
  admissionRule: 'sum of live categories + prior-epoch reserve <= 128 MiB; old epoch non-display data released after withhold before new allocation',
};
out.prerequisites = {
  p2Exports: ['cell key and chart/site mapping', 'covered area and 2:1 hierarchy', 'conservative deposit sink', 'deferred publish field', 'patch restriction P'],
  p3Consumes: ['cell sink interface from P2', 'emitter sampler G1', 'G3 vertex handlers', 'protocol job kind'],
  p2DoesNotDependOn: ['V1', 'P3 photon records', 'D1 live solve'],
  p3DoesNotDependOn: ['D1 solve', 'final cell layout'],
  integrationOrder: 'P10 integrates P6 directional gather and P8 sampling results after their qualification; P10 is not complete on P4/P5/P7/P9 alone',
  thresholds: {
    deterministicFixture: '<= 1e-9 relative algebraic conservation and constant-field preservation in double-precision fixtures (measured 0 on 64-cell Neumann)',
    energyLedger: 'exact analytic ledger; production exclusive ledger equals launched power within combined CI and systematic bias bound',
    spotPeak: 'deterministic bias measured against finer/analytic reference; spot peak <= 5% and FWHM/shape <= 8% target only with systematic bound and combined CI stated',
    broadNoise: 'relative standard error <= 3% display field and <= 1% patches from measured variance at production counts',
    neutralLuminance: '< 0.5% qualification target with reported CI',
    statistical: 'z-score against measured variance; R >= 8 independent replicates; never a fixed percentage bias threshold from one run',
  },
  memoryAccounting: {
    workerIncrementCapMiB: 128,
    cellBytes: 32,
    cellPacking: '32 B base leaf: key/index 4, level/flags 2, area 4, flux 3xFP32 12, roots 4, bandwidth FP16 2, hierarchy link 4; optional spectral payload 16+4 B and hierarchy metadata charged inside the 8 MiB field pool',
    directionalRecordBytes: 24,
    directionalPacking: 'position 3xFP32 12 B + octahedral direction 2x16-bit 4 B + FP16 power 2 B + uint16 source 2 B + uint32 surface-key/side 4 B',
    spectralCellPayloadBytes: 20,
    retainedScratchAndTransfer: 'explicit coexistence peak charged to ledger',
    defaultRoots,
    capRoots,
  },
};

// H. Deposit/interface arithmetic fixtures
out.depositAndInterface = {
  lambertianRho: 0.4,
  incidentPower: 100,
  reflectedPower: 40,
  doubleAppliedReflected: 16,
  radianceModeLossAtAirGlass: 1 / (1.5 * 1.5),
  importanceModeFactor: 1,
};

// I. Conservative finite-volume reconstruction (Neumann diffusion) on a 64-cell chain
{
  const n = 64;
  const area = new Float64Array(n).fill(1);
  const x0 = new Float64Array(n).fill(1);
  const rhs = Float64Array.from(area, (a, i) => a * x0[i]);
  const m = 4;
  const matvec = (v) => {
    const o = new Float64Array(n);
    for (let i = 0; i < n; i++) o[i] = area[i] * v[i];
    for (let i = 0; i + 1 < n; i++) {
      const f = v[i] - v[i + 1];
      o[i] += f / m;
      o[i + 1] -= f / m;
    }
    return o;
  };
  const x = new Float64Array(n);
  const r = Float64Array.from(rhs);
  const p = Float64Array.from(r);
  let rr = 0;
  for (let i = 0; i < n; i++) rr += r[i] * r[i];
  for (let it = 0; it < 20000 && rr > 1e-26; it++) {
    const Ap = matvec(p);
    let pAp = 0, rp = 0;
    for (let i = 0; i < n; i++) { pAp += p[i] * Ap[i]; rp += r[i] * p[i]; }
    if (!(pAp > 0)) break;
    const a = rp / pAp;
    let rn = 0;
    for (let i = 0; i < n; i++) { x[i] += a * p[i]; r[i] -= a * Ap[i]; rn += r[i] * r[i]; }
    const b = rn / rr;
    for (let i = 0; i < n; i++) p[i] = r[i] + b * p[i];
    rr = rn;
  }
  let dev = 0, f0 = 0, f1 = 0;
  for (let i = 0; i < n; i++) { dev = Math.max(dev, Math.abs(x[i] - 1)); f0 += area[i]; f1 += area[i] * x[i]; }
  out.reconstruction = { cells: n, maxDeviationFromConstant: dev, fluxRelativeError: Math.abs(f1 - f0) / f0 };
}

// J. Clipped uniform-disk gather weight on a half-plane: W(p) = integral k(|x-p|)/Z(x) dA
{
  const R = 1;
  const cap = (s) => R * R * Math.acos(Math.min(1, s / R)) - s * Math.sqrt(Math.max(0, R * R - s * s));
  const Z = (x) => Math.PI * R * R - (Math.abs(x) < R ? cap(Math.abs(x)) : 0);
  function weight(px, py) {
    const NN = 260;
    const lo = Math.max(0, px - R);
    const hi = px + R;
    const dx = (hi - lo) / NN;
    const dy = (2 * R) / NN;
    let sum = 0;
    for (let i = 0; i < NN; i++) {
      const x = lo + (i + 0.5) * dx;
      for (let j = 0; j < NN; j++) {
        const y = py - R + (j + 0.5) * dy;
        if ((x - px) ** 2 + (y - py) ** 2 <= R * R) sum += 1 / Z(x);
      }
    }
    return sum * dx * dy;
  }
  out.clippedKernel = { atEdge: weight(0, 0), atR: weight(R, 0), insideFourR: weight(4 * R, 0) };
}

// K. Progressive KDE comparison with historical bandwidths (not the production estimator)
// Recurrence per chunk: D += (dE/N) * I(R(E_after)) / Z(E_after), where I is the true
// field's flux inside the kernel disk of support area Z(E_after). Z_0=0.09 m^2,
// E_ref=1000 roots, Z(E)=Z_0(1+E/E_ref)^(-1/3). Uniform phi=2 cancels Z exactly;
// the localized Gaussian spot exposes stale early-bandwidth smoothing and schedule dependence.
{
  const Z0 = 0.09, Eref = 1000, N = 4000, sigma = 0.02, uniformPhi = 2, spotFlux = 1;
  const Z = (e) => Z0 * (1 + e / Eref) ** (-1 / 3);
  const diskAverage = (e, spot) => {
    const z = Z(e);
    if (!spot) return uniformPhi;
    const r2 = z / Math.PI;
    return (spotFlux * (1 - Math.exp(-r2 / (2 * sigma * sigma)))) / z;
  };
  function runP(batches, { cap = 0.25, spot = true } = {}) {
    let E = 0, D = 0;
    for (const roots of batches) {
      let r = roots;
      while (r > 1e-12) {
        const dE = Math.min(r, Math.max(1e-9, cap * (E + Eref)));
        const Eafter = E + dE;
        D += (dE / N) * diskAverage(Eafter, spot);
        E = Eafter;
        r -= dE;
      }
    }
    return { E, D, finalReference: diskAverage(N, spot), radius: Math.sqrt(Z(E) / Math.PI) };
  }
  const uniformMerged = runP([N], { spot: false });
  const uniformSplit = runP([N / 2, N / 2], { spot: false });
  const uniformEmptyFirst = runP([0, N], { spot: false });
  const uniformCapped = runP([N], { cap: 0.05, spot: false });
  const spotMerged = runP([N]);
  const spotSplit = runP([N / 2, N / 2]);
  const spotEmptyFirst = runP([0, N]);
  const spotCapped = runP([N], { cap: 0.05 });
  const radii = [1e5, 1e6, 1e7, 1e8].map((roots) => {
    const r = runP([roots], { spot: false });
    return [Math.log(r.E), Math.log(r.radius)];
  });
  const slope = (radii[3][1] - radii[0][1]) / (radii[3][0] - radii[0][0]);
  out.progressive = {
    schedule: { Z0, Eref, ZLate: Z(N), alphaExponent: -1 / 3 },
    uniformPhi2: {
      mergedEstimate: uniformMerged.D,
      splitEstimate: uniformSplit.D,
      emptyFirstEstimate: uniformEmptyFirst.D,
      cappedChunkEstimate: uniformCapped.D,
      mergeVsSplitRelative: Math.abs(uniformMerged.D - uniformSplit.D) / uniformMerged.D,
      mergeVsCapRelative: Math.abs(uniformMerged.D - uniformCapped.D) / uniformMerged.D,
    },
    spot: {
      totalFlux: spotFlux,
      sigma,
      roots: N,
      historicalMergedEstimate: spotMerged.D,
      historicalSplitEstimate: spotSplit.D,
      finalBandwidthReference: spotMerged.finalReference,
      historicalVsFinalRelativeBias: spotMerged.D / spotMerged.finalReference - 1,
      mergeVsSplitRelative: Math.abs(spotMerged.D - spotSplit.D) / spotMerged.D,
      emptyFirstEstimate: spotEmptyFirst.D,
      emptyFirstVsMergedRelative: Math.abs(spotEmptyFirst.D - spotMerged.D) / spotMerged.D,
      cappedChunkEstimate: spotCapped.D,
      mergeVsCapRelative: Math.abs(spotMerged.D - spotCapped.D) / spotMerged.D,
    },
    radiusSlope: slope,
  };
}

// L. Zero-hit-aware variance estimator (20 roots, p=0.05, binary deposits, 20000 trials)
{
  function lcg(seed) {
    let s = seed >>> 0;
    return () => { s = (1664525 * s + 1013904223) >>> 0; return s / 4294967296; };
  }
  const rand = lcg(12345);
  const N = 20, p = 0.05, trials = 20000;
  let sumEst = 0, sumSq = 0, naive = 0, naiveCount = 0;
  for (let t = 0; t < trials; t++) {
    let S1 = 0, S2 = 0, hits = 0;
    for (let i = 0; i < N; i++) if (rand() < p) { S1 += 1; S2 += 1; hits++; }
    const est = (N * S2 - S1 * S1) / (N - 1);
    sumEst += est; sumSq += est * est;
    if (hits >= 2) { naive += N * ((S2 - (S1 * S1) / hits) / (hits - 1)); naiveCount++; }
  }
  const meanEst = sumEst / trials;
  const trueVariance = N * p * (1 - p);
  out.variance = {
    formulaMean: meanEst,
    trueSumVariance: trueVariance,
    bias: meanEst / trueVariance - 1,
    naiveMean: naiveCount ? naive / naiveCount : NaN,
    naiveBias: naiveCount ? naive / naiveCount / trueVariance - 1 : NaN,
    twoHitFraction: naiveCount / trials,
  };
}

console.log(JSON.stringify(out, null, 2));
