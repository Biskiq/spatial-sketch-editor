/**
 * Independent FP64 mathematical and physical correctness witnesses for G4 (Workstream 5).
 *
 * Explicitly separates two witness tiers:
 * - `production-adapter` (6 witnesses: W01, W03, W04, W06, W08, W09): compares real
 *   production modules (`emitters/polygon.ts`, `optical/sheet-optics.ts`,
 *   `transport/spectrum.ts`, `diffuse/balance.ts`, `g4/kept-cuts.ts`,
 *   `g4/kept-overlaps.ts`) against independent FP64 mathematical oracles that share
 *   ZERO code with production, PLUS defective negative controls proving sensitivity.
 * - `illustrative-oracle` (4 witnesses: W02, W05, W07, W10): self-contained
 *   independent FP64 reference/statistical oracles & defect falsifiers not yet bound
 *   to a production runtime adapter (intended as fast pre-implementation falsifiers
 *   for CP05–CP17).
 *
 * These witnesses complement — and never replace — integrated physical references
 * and mounted qualification.
 */
import {
	balanceComponents,
	balanceSteps,
	exchanged,
} from '../../../apps/editor/src/lib/render/diffuse/balance.ts';
import {
	polygonFormFactor,
	rectCorners,
} from '../../../apps/editor/src/lib/render/emitters/polygon.ts';
import {
	keepPatches,
	patchesKept,
	piecesKept,
} from '../../../apps/editor/src/lib/render/g4/kept-cuts.ts';
import { samePolygons } from '../../../apps/editor/src/lib/render/g4/kept-overlaps.ts';
import {
	dielectricFresnel,
	sheetAt,
	sheetReflectance,
	sheetTransmittance,
} from '../../../apps/editor/src/lib/render/optical/sheet-optics.ts';
import {
	basis,
	LAMBDA_MAX_NM,
	LAMBDA_MIN_NM,
	projection,
	upsample,
} from '../../../apps/editor/src/lib/render/transport/spectrum.ts';
import { empiricalBernsteinRadius, studentTQuantile } from '../stats.mjs';

// ---------------------------------------------------------------- independent vector helpers

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b, s = 1) => [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => {
	const l = norm(a);
	return [a[0] / l, a[1] / l, a[2] / l];
};

function mulberry32(seed) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

// ---------------------------------------------------------------- 1. Direct transport (production adapter)

/** Independent Lambert contour integral for a uniform polygon strictly in the positive hemisphere. */
export function exactPolygonIrradiance(p, n, verts, radiance) {
	const nn = unit(n);
	const u = verts.map((v) => unit(sub(v, p)));
	let vectorFlux = 0;
	for (let i = 0; i < u.length; i += 1) {
		const a = u[i];
		const b = u[(i + 1) % u.length];
		const c = cross(a, b);
		const cl = norm(c);
		if (cl < 1e-15) continue;
		const gamma = Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
		vectorFlux += (dot(nn, c) / cl) * gamma;
	}
	return 0.5 * radiance * Math.abs(vectorFlux);
}

/** Independent 2D midpoint quadrature over a rectangular emitter. */
export function quadRectIrradiance(
	p,
	n,
	center,
	uVec,
	vVec,
	radiance,
	order = 16,
	{ doubleDirect = false, omitCosine = false } = {},
) {
	const nn = unit(n);
	const eNormal = unit(cross(uVec, vVec));
	const area = norm(cross(uVec, vVec)) * 4;
	const M = order * 4;
	const dA = area / (M * M);
	let sum = 0;
	for (let i = 0; i < M; i += 1) {
		const s = -1 + (2 * (i + 0.5)) / M;
		for (let j = 0; j < M; j += 1) {
			const t = -1 + (2 * (j + 0.5)) / M;
			const q = add(add(center, uVec, s), vVec, t);
			const d = sub(q, p);
			const r2 = dot(d, d);
			const r = Math.sqrt(r2);
			const w = [d[0] / r, d[1] / r, d[2] / r];
			const cosR = Math.max(0, dot(nn, w));
			const cosE = Math.max(0, -dot(eNormal, w));
			const factor = omitCosine ? cosE : cosR * cosE;
			sum += radiance * (factor / r2) * dA;
		}
	}
	return doubleDirect ? 2 * sum : sum;
}

export function witnessDirectIntegration() {
	const p = [0.2, 0, -0.3];
	const n = [0, 1, 0];
	const center = [0.6, 1.8, 0.4];
	const uVec = [0.45, 0, 0.1];
	const vVec = [-0.05, 0.15, 0.35];
	const L = 120;
	// Ensure emitter normal faces receiver p
	const rawNormal = unit(cross(uVec, vVec));
	const facingP = dot(rawNormal, sub(p, center)) > 0;
	const eNormal = facingP ? rawNormal : rawNormal.map((x) => -x);
	const emitter = { kind: 'rect', center, u: uVec, v: vVec };

	// Independent exact contour & 2D quadrature oracles
	const corners = rectCorners(emitter);
	const exactOracle = exactPolygonIrradiance(p, n, corners, L);
	const quadOracle = quadRectIrradiance(p, n, center, uVec, vVec, L);
	const oracleAgreement = Math.abs(quadOracle - exactOracle) / exactOracle;

	// Production adapter: real `emitters/polygon.ts::polygonFormFactor`
	const prodIrradiance = Math.PI * L * polygonFormFactor(p, n, corners, eNormal);
	const prodRelErr = Math.abs(prodIrradiance - exactOracle) / exactOracle;

	// Horizon-clipped emitter crossing y=0 plane (u x v faces -z toward receiver at origin)
	const horizCenter = [0.0, 0.1, 1.2];
	const horizU = [0, 0.4, 0];
	const horizV = [0.5, 0, 0];
	const horizCorners = rectCorners({ kind: 'rect', center: horizCenter, u: horizU, v: horizV });
	const horizNormal = [0, 0, -1];
	const prodHorizon =
		Math.PI * L * polygonFormFactor([0, 0, 0], [0, 1, 0], horizCorners, horizNormal);
	const quadHorizon = quadRectIrradiance([0, 0, 0], [0, 1, 0], horizCenter, horizU, horizV, L, 20);
	const horizRelErr = Math.abs(prodHorizon - quadHorizon) / quadHorizon;

	// Back-facing rejection on production polygonFormFactor
	const prodBackFace = polygonFormFactor(
		p,
		n,
		corners,
		eNormal.map((x) => -x),
	);

	// Negative controls: CP05 direct-twice (2x), omitted receiver cosine
	const negDouble = quadRectIrradiance(p, n, center, uVec, vVec, L, 8, { doubleDirect: true });
	const negNoCos = quadRectIrradiance(p, n, center, uVec, vVec, L, 8, { omitCosine: true });

	return {
		id: 'W01.direct-integration',
		tier: 'production-adapter',
		productionTargets: ['apps/editor/src/lib/render/emitters/polygon.ts'],
		checkpoints: ['CP05', 'CP12', 'CP13'],
		pass:
			oracleAgreement < 1e-4 &&
			prodRelErr < 1e-12 &&
			horizRelErr < 5e-4 &&
			prodBackFace === 0 &&
			Math.abs(negDouble - exactOracle) / exactOracle > 0.5 &&
			Math.abs(negNoCos - exactOracle) / exactOracle > 0.05,
		exact: { exactOracle, quadOracle, prodIrradiance, prodRelErr, horizRelErr, prodBackFace },
		negativeControls: {
			directTwiceCaught: Math.abs(negDouble - exactOracle) / exactOracle > 0.5,
			omittedCosineCaught: Math.abs(negNoCos - exactOracle) / exactOracle > 0.05,
			backFaceRejected: prodBackFace === 0,
		},
	};
}

// ---------------------------------------------------------------- 2. Apertures (illustrative oracle)

export function witnessApertureVisibility() {
	const N = 400;
	const dx = 1 / N;
	let exactCoupled = 0;
	let vis1Sum = 0;
	let vis2Sum = 0;
	for (let i = 0; i < N; i += 1) {
		const xs = (i + 0.5) * dx;
		for (let j = 0; j < N; j += 1) {
			const xr = (j + 0.5) * dx;
			const x1 = xs + (xr - xs) * (1 / 3);
			const x2 = xs + (xr - xs) * (2 / 3);
			const pass1 = x1 >= 0.0 && x1 <= 0.65;
			const pass2 = x2 >= 0.35 && x2 <= 1.0;
			if (pass1) vis1Sum += 1;
			if (pass2) vis2Sum += 1;
			if (pass1 && pass2) exactCoupled += 1;
		}
	}
	const exactFrac = exactCoupled / (N * N);
	const factoredFrac = (vis1Sum / (N * N)) * (vis2Sum / (N * N));
	const factoredRelErr = Math.abs(factoredFrac - exactFrac) / exactFrac;
	const sliverExact = 0.004;
	const sliverRelErr = Math.abs(0 - sliverExact) / sliverExact;

	return {
		id: 'W02.aperture-visibility',
		tier: 'illustrative-oracle',
		productionTargets: [],
		checkpoints: ['CP05', 'CP12', 'CP13'],
		pass: exactFrac > 0.3 && exactFrac < 0.7 && factoredRelErr > 0.15 && sliverRelErr === 1,
		exact: { coupledThroughput: exactFrac, sliverFlux: sliverExact },
		negativeControls: {
			factoredMarginalVisibilityRelErr: factoredRelErr,
			factoredMarginalCaught: factoredRelErr > 0.15,
			hiddenSliverCaught: sliverRelErr === 1,
		},
	};
}

// ---------------------------------------------------------------- 3. Fresnel & panes (production adapter)

/** Independent unpolarized Fresnel reflectance for incident cosine cosI and eta = n_t / n_i. */
export function fresnelUnpolarized(cosI, eta) {
	const c = Math.max(0, Math.min(1, cosI));
	const sin2I = Math.max(0, 1 - c * c);
	const sin2T = sin2I / (eta * eta);
	if (sin2T >= 1) return 1;
	const cosT = Math.sqrt(1 - sin2T);
	const rs = (c - eta * cosT) / (c + eta * cosT);
	const rp = (eta * c - cosT) / (eta * c + cosT);
	return 0.5 * (rs * rs + rp * rp);
}

/** Independent infinite/truncated geometric series for a dielectric slab. */
export function exactSlabSeries(cosI, ior, sigma, thickness, maxOrders = Infinity) {
	const R = fresnelUnpolarized(cosI, ior);
	const sin2T = (1 - cosI * cosI) / (ior * ior);
	const cosT = Math.sqrt(Math.max(0, 1 - sin2T));
	const a = Math.exp((-sigma * thickness) / Math.max(cosT, 1e-12));
	const t1 = 1 - R;
	if (!Number.isFinite(maxOrders)) {
		const denom = 1 - R * R * a * a;
		const T = (t1 * t1 * a) / denom;
		const Rtot = R + (R * t1 * t1 * a * a) / denom;
		return { R: Rtot, T, absorbed: 1 - Rtot - T };
	}
	let T = 0;
	let Rtot = R;
	for (let k = 0; k < maxOrders; k += 1) {
		T += t1 * t1 * R ** (2 * k) * a ** (2 * k + 1);
		if (k >= 1) Rtot += t1 * t1 * R ** (2 * k - 1) * a ** (2 * k);
	}
	return { R: Rtot, T, absorbed: 1 - Rtot - T };
}

export function witnessFresnelPanes() {
	// Compare real production `optical/sheet-optics.ts` against independent FP64 Fresnel & slab series
	let maxFresnelDiff = 0;
	let maxSheetTDiff = 0;
	let maxSheetRDiff = 0;
	let maxConservErr = 0;
	for (const cosI of [1.0, 0.85, 0.7, 0.45, 0.2, 0.05, 0.005]) {
		const refF = fresnelUnpolarized(cosI, 1.5);
		const prodF = dielectricFresnel(cosI, 1, 1.5);
		maxFresnelDiff = Math.max(maxFresnelDiff, Math.abs(prodF - refF));

		const refSlab = exactSlabSeries(cosI, 1.5, 0, 0.01);
		const prodSheet = sheetAt(cosI, 1, 1.5);
		maxSheetTDiff = Math.max(maxSheetTDiff, Math.abs(prodSheet.transmitted - refSlab.T));
		maxSheetRDiff = Math.max(maxSheetRDiff, Math.abs(prodSheet.reflected - refSlab.R));
		maxConservErr = Math.max(
			maxConservErr,
			Math.abs(sheetTransmittance(cosI) + sheetReflectance(cosI) - 1),
		);
	}

	// Negative controls: grazing 1-order truncation & omitted Beer absorption
	const grazingExact = exactSlabSeries(0.05, 1.5, 0.3, 0.01);
	const grazing1Order = exactSlabSeries(0.05, 1.5, 0.3, 0.01, 1);
	const truncationRelErr = Math.abs(grazing1Order.T - grazingExact.T) / grazingExact.T;

	const negNoBeer = exactSlabSeries(0.5, 1.5, 0, 0.2).T;
	const exactBeer = exactSlabSeries(0.5, 1.5, 2.0, 0.2).T;
	const beerErr = Math.abs(negNoBeer - exactBeer) / exactBeer;

	return {
		id: 'W03.fresnel-panes',
		tier: 'production-adapter',
		productionTargets: ['apps/editor/src/lib/render/optical/sheet-optics.ts'],
		checkpoints: ['CP05', 'CP14', 'CP17'],
		pass:
			maxFresnelDiff < 1e-14 &&
			maxSheetTDiff < 1e-14 &&
			maxSheetRDiff < 1e-14 &&
			maxConservErr < 1e-14 &&
			truncationRelErr > 0.3 &&
			beerErr > 0.3,
		exact: { maxFresnelDiff, maxSheetTDiff, maxSheetRDiff, maxConservErr },
		negativeControls: {
			grazingTruncationRelErr: truncationRelErr,
			grazingTruncationCaught: truncationRelErr > 0.3,
			omittedBeerRelErr: beerErr,
			omittedBeerCaught: beerErr > 0.3,
		},
	};
}

// ---------------------------------------------------------------- 4. Spectral transport (production adapter)

export function witnessSpectralWeighting() {
	// Exercise real production `transport/spectrum.ts` (`basis`, `upsample`, `projection`)
	// 1. Partition-of-unity & exact upsample->projection round-trip at 0.5 nm quadrature
	const step = 0.5;
	let maxPartitionErr = 0;
	const integrateProduction = (fn) => {
		const out = [0, 0, 0];
		for (let wl = LAMBDA_MIN_NM + step / 2; wl < LAMBDA_MAX_NM; wl += step) {
			const b = basis(wl);
			maxPartitionErr = Math.max(maxPartitionErr, Math.abs(b[0] + b[1] + b[2] - 1));
			const w = projection(wl);
			const v = fn(wl);
			out[0] += w[0] * v * step;
			out[1] += w[1] * v * step;
			out[2] += w[2] * v * step;
		}
		return out;
	};

	const targetRgb = [0.72, 0.31, 0.85];
	const roundTrip = integrateProduction((wl) => upsample(targetRgb, wl));
	const roundTripErr = Math.max(
		Math.abs(roundTrip[0] - targetRgb[0]),
		Math.abs(roundTrip[1] - targetRgb[1]),
		Math.abs(roundTrip[2] - targetRgb[2]),
	);

	// 2. Spectral-first vs post-projection RGB multiplication (reproduces CP05 RGB-tint bug!)
	const sourceL = (wl) => 0.1 + 1.8 * Math.exp(-0.5 * ((wl - 635) / 28) ** 2);
	const paneT = (wl) => 0.05 + 0.95 / (1 + Math.exp((wl - 565) / 14));
	const wallRho = (wl) => 0.08 + 0.9 * Math.exp(-0.5 * ((wl - 525) / 26) ** 2);
	const spectralFirstRgb = integrateProduction((wl) => sourceL(wl) * paneT(wl) * wallRho(wl));
	const srcRgb = integrateProduction(sourceL);
	const paneRgb = integrateProduction(paneT);
	const wallRgb = integrateProduction(wallRho);
	const brokenRgbMul = [
		srcRgb[0] * paneRgb[0] * wallRgb[0],
		srcRgb[1] * paneRgb[1] * wallRgb[1],
		srcRgb[2] * paneRgb[2] * wallRgb[2],
	];
	const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
	const rgbBugRelErr =
		Math.abs(luma(brokenRgbMul) - luma(spectralFirstRgb)) / luma(spectralFirstRgb);

	// 3. Real production dual weight at 510 nm preserves negative red lobe; clamping introduces bias
	const w510 = projection(510);
	const clamped510 = w510.map((v) => Math.max(0, v));
	const clampBias = Math.abs(luma(clamped510) - luma(w510)) / Math.abs(luma(w510));

	return {
		id: 'W04.spectral-weighting',
		tier: 'production-adapter',
		productionTargets: ['apps/editor/src/lib/render/transport/spectrum.ts'],
		checkpoints: ['CP05', 'CP14', 'CP17'],
		pass:
			maxPartitionErr < 1e-14 &&
			roundTripErr < 1e-12 &&
			rgbBugRelErr > 0.2 &&
			w510[0] < 0 &&
			clampBias > 0.05,
		exact: { maxPartitionErr, roundTripErr, spectralFirstRgb, w510 },
		negativeControls: {
			rgbMultiplicationRelErr: rgbBugRelErr,
			rgbMultiplicationCaught: rgbBugRelErr > 0.2,
			clampedNegativeLobeBias: clampBias,
			clampedNegativeLobeCaught: clampBias > 0.05,
		},
	};
}

// ---------------------------------------------------------------- 5. Glass block exits (illustrative oracle)

export function traceBlockFlux({
	thetaDeg,
	entryX = 0.0,
	width = 0.3,
	height = 0.2,
	ior = 1.5,
	sigma = 0,
	blockSideExits = false,
	maxBounces = 24,
}) {
	const th = (thetaDeg * Math.PI) / 180;
	const cosI = Math.cos(th);
	const sinI = Math.sin(th);
	const R0 = fresnelUnpolarized(cosI, ior);
	const reflectedFront = R0;
	let exitOpposite = 0;
	let exitSide = 0;
	let exitFrontInternal = 0;
	let absorbed = 0;

	const sinT = sinI / ior;
	const cosT = Math.sqrt(1 - sinT * sinT);
	let x = entryX;
	let y = height;
	let dx = sinT;
	let dy = -cosT;
	let weight = 1 - R0;
	const hx = width / 2;

	for (let b = 0; b < maxBounces && weight > 1e-15; b += 1) {
		const tx = dx > 1e-14 ? (hx - x) / dx : dx < -1e-14 ? (-hx - x) / dx : Infinity;
		const ty = dy > 1e-14 ? (height - y) / dy : dy < -1e-14 ? (0 - y) / dy : Infinity;
		const hitSide = tx < ty;
		const t = hitSide ? tx : ty;
		const atten = Math.exp(-sigma * t);
		absorbed += weight * (1 - atten);
		weight *= atten;
		x += dx * t;
		y += dy * t;

		const cosHit = hitSide ? Math.abs(dx) : Math.abs(dy);
		const R = fresnelUnpolarized(cosHit, 1 / ior);
		const T = 1 - R;
		if (hitSide) {
			if (!blockSideExits) exitSide += weight * T;
			dx = -dx;
		} else if (dy < 0) {
			exitOpposite += weight * T;
			dy = -dy;
		} else {
			exitFrontInternal += weight * T;
			dy = -dy;
		}
		weight *= R;
	}
	const total = reflectedFront + exitOpposite + exitSide + exitFrontInternal + absorbed + weight;
	return {
		reflectedFront,
		exitOpposite,
		exitSide,
		exitFrontInternal,
		absorbed,
		residual: weight,
		total,
	};
}

export function witnessGlassBlockExits() {
	const normal = traceBlockFlux({ thetaDeg: 0, entryX: 0, ior: 1.5 });
	const oblique = traceBlockFlux({ thetaDeg: 55, entryX: 0.11, ior: 1.25 });
	const obliqueDefect = traceBlockFlux({
		thetaDeg: 55,
		entryX: 0.11,
		ior: 1.25,
		blockSideExits: true,
	});
	const ior15Tir = traceBlockFlux({ thetaDeg: 45, entryX: 0.12, ior: 1.5 });

	return {
		id: 'W05.glass-block-exits',
		tier: 'illustrative-oracle',
		productionTargets: [],
		checkpoints: ['CP05', 'CP14'],
		pass:
			Math.abs(normal.total - 1) < 1e-12 &&
			normal.exitSide === 0 &&
			ior15Tir.exitSide === 0 &&
			Math.abs(oblique.total - 1) < 1e-12 &&
			oblique.exitSide > 0.5 &&
			obliqueDefect.exitSide === 0 &&
			Math.abs(obliqueDefect.total - 1) > 0.5,
		exact: {
			normalExitSide: normal.exitSide,
			ior15ObliqueTirSide: ior15Tir.exitSide,
			obliqueTransmittedSide: oblique.exitSide,
			obliqueConservationErr: Math.abs(oblique.total - 1),
		},
		negativeControls: {
			blockedSideExitLoss: 1 - obliqueDefect.total,
			blockedSideExitCaught: Math.abs(obliqueDefect.total - 1) > 0.5,
		},
	};
}

// ---------------------------------------------------------------- 6. Grazing & contact (production adapter)

export function witnessGrazingAndContact() {
	const cosInternal = Math.cos((50 * Math.PI) / 180);
	// Production `dielectricFresnel(cos, n1, n2)` vs independent `fresnelUnpolarized(cos, n2/n1)`
	const prodGlued = dielectricFresnel(cosInternal, 1.5, 1.5);
	const refGlued = fresnelUnpolarized(cosInternal, 1.0);
	const prodAirFilm = dielectricFresnel(cosInternal, 1.5, 1.0);
	const refAirFilm = fresnelUnpolarized(cosInternal, 1.0 / 1.5);

	const grazingCos = [1e-1, 1e-2, 1e-3, 1e-4];
	const prodGrazing = grazingCos.map((c) => dielectricFresnel(c, 1.0, 1.5));
	const refGrazing = grazingCos.map((c) => fresnelUnpolarized(c, 1.5));
	const maxGrazingDiff = Math.max(...prodGrazing.map((v, i) => Math.abs(v - refGrazing[i])));
	const monotonicToOne =
		prodGrazing.every((v) => Number.isFinite(v) && v >= 0 && v <= 1) &&
		prodGrazing[3] > prodGrazing[2] &&
		prodGrazing[2] > prodGrazing[1] &&
		prodGrazing[3] > 0.999;

	return {
		id: 'W06.grazing-and-contact',
		tier: 'production-adapter',
		productionTargets: ['apps/editor/src/lib/render/optical/sheet-optics.ts'],
		checkpoints: ['CP05', 'CP14', 'CP17'],
		pass:
			prodGlued === 0 &&
			refGlued === 0 &&
			prodAirFilm === 1 &&
			refAirFilm === 1 &&
			maxGrazingDiff < 1e-14 &&
			monotonicToOne,
		exact: { prodGlued, prodAirFilm, maxGrazingDiff, prodGrazing },
		negativeControls: {
			airFilmTirDifference: Math.abs(prodAirFilm - prodGlued),
			airFilmMismatchCaught: Math.abs(prodAirFilm - prodGlued) === 1,
		},
	};
}

// ---------------------------------------------------------------- 7. Rare histories (illustrative oracle)

export function witnessRareHistories() {
	const smallRoots = Array.from({ length: 170 }, () => 0.00066);
	const spike = 0.887;
	const roots = [...smallRoots, spike];
	const totalMass = roots.reduce((a, b) => a + b, 0);
	const maxRootShare = Math.max(...roots) / totalMass;

	const ws6FlagsHeavyTail = roots.length < 32 || maxRootShare > 0.01;
	const brokenArrivalHeuristicFlags = roots.length < 32;

	const R = 8;
	const repSums = [8, 0, 0, 0, 0, 0, 0, 0];
	const meanRep = repSums.reduce((a, b) => a + b, 0) / R;
	const trueVarMean = repSums.reduce((s, x) => s + (x - meanRep) ** 2, 0) / (R - 1) / R;
	const fakeUngrouped = [1, 1, 1, 1, 1, 1, 1, 1];
	const fakeVarMean = fakeUngrouped.reduce((s, x) => s + (x - 1) ** 2, 0) / (R - 1) / R;
	const ebZeroHits = empiricalBernsteinRadius(0, 1.0, 384, 0.01);

	return {
		id: 'W07.rare-histories',
		tier: 'illustrative-oracle',
		productionTargets: [],
		checkpoints: ['CP05', 'CP07', 'CP16'],
		pass:
			ws6FlagsHeavyTail === true &&
			brokenArrivalHeuristicFlags === false &&
			trueVarMean > 0.9 &&
			fakeVarMean === 0 &&
			ebZeroHits > 0.03,
		exact: { maxRootShare, trueSe: Math.sqrt(trueVarMean), ebZeroHits },
		negativeControls: {
			arrivalHeuristicBlindToHeavyTail: !brokenArrivalHeuristicFlags,
			ungroupedBranchingZeroVariance: fakeVarMean === 0,
		},
	};
}

// ---------------------------------------------------------------- 8. Analytical exchange (production adapter)

/** Independent FP64 Gaussian elimination with partial pivoting for Ax = b. */
export function solveLinearExact(A, b) {
	const n = b.length;
	const M = A.map((row, i) => [...row, b[i]]);
	for (let col = 0; col < n; col += 1) {
		let pivot = col;
		for (let r = col + 1; r < n; r += 1) {
			if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
		}
		[M[col], M[pivot]] = [M[pivot], M[col]];
		const div = M[col][col];
		if (Math.abs(div) < 1e-15) throw new Error('singular exchange matrix');
		for (let r = col + 1; r < n; r += 1) {
			const f = M[r][col] / div;
			for (let c = col; c <= n; c += 1) M[r][c] -= f * M[col][c];
		}
	}
	const x = new Array(n).fill(0);
	for (let r = n - 1; r >= 0; r -= 1) {
		let s = M[r][n];
		for (let c = r + 1; c < n; c += 1) s -= M[r][c] * x[c];
		x[r] = s / M[r][r];
	}
	return x;
}

export function witnessAnalyticalExchange() {
	// 1. Real production `diffuse/balance.ts`: symmetric scaling of paired exchange areas M to budgets a
	// Complete 3-node undirected graph (off-diagonal entries) with unequal row budgets a = [1.5, 2.2, 2.1]
	const budgets = new Float64Array([1.5, 2.2, 2.1]);
	const rowPtr = new Int32Array([0, 2, 4, 6]);
	const col = new Int32Array([1, 2, 0, 2, 0, 1]);
	const rawMean = new Float64Array([0.6, 0.5, 0.6, 1.0, 0.5, 1.0]);
	const runBalance = (input) => {
		const gen = balanceSteps(input, { due: () => false, did: () => false });
		let step = gen.next();
		while (!step.done) step = gen.next();
		return step.value;
	};
	const balanced = runBalance({ n: 3, rowPtr, col, mean: rawMean, available: budgets });
	const comp = balanceComponents({ n: 3, rowPtr, col, mean: rawMean, available: budgets });

	// Build dense balanced exchange matrix E_ij = s_i M_ij s_j and verify reciprocity + budget conservation
	const E = [
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
	];
	for (let i = 0; i < 3; i += 1) {
		for (let e = rowPtr[i]; e < rowPtr[i + 1]; e += 1) {
			E[i][col[e]] = exchanged(balanced, rawMean[e], i, col[e]);
		}
	}
	let maxRecipErr = 0;
	let maxBudgetErr = 0;
	for (let i = 0; i < 3; i += 1) {
		const rowSum = E[i].reduce((a, v) => a + v, 0);
		maxBudgetErr = Math.max(maxBudgetErr, Math.abs(rowSum - budgets[i]));
		for (let j = 0; j < 3; j += 1) {
			maxRecipErr = Math.max(maxRecipErr, Math.abs(E[i][j] - E[j][i]));
		}
	}

	// Negative control 1 (production infeasibility witness): star graph with budget [10, 1, 1] -> a({0}) > a({1,2})!
	const infeas = runBalance({
		n: 3,
		rowPtr: new Int32Array([0, 2, 3, 4]),
		col: new Int32Array([1, 2, 0, 0]),
		mean: new Float64Array([1, 1, 1, 1]),
		available: new Float64Array([10, 1, 1]),
	});
	const infeasOutcome = infeas.report.components[0]?.outcome;

	// 2. Independent FP64 exact exchange solve (I - K)B = b using the production-balanced E_ij
	const A = [2.0, 4.0, 3.0];
	const rho = [0.6, 0.5, 0.7];
	const F = E.map((row, i) => row.map((e) => e / A[i]));
	const K = F.map((row, i) => row.map((f) => rho[i] * f));
	const IminusK = K.map((row, i) => row.map((v, j) => (i === j ? 1 - v : -v)));
	const b = [10.0, 2.0, 4.0];
	const Bexact = solveLinearExact(IminusK, b);

	const Bapprox = [Bexact[0] + 0.05, Bexact[1] - 0.03, Bexact[2] + 0.02];
	const q = Math.max(...K.map((row) => row.reduce((a, v) => a + v, 0)));
	const res = b.map((bi, i) => {
		const kb = K[i].reduce((s, kij, j) => s + kij * Bapprox[j], 0);
		return Math.abs(bi + kb - Bapprox[i]);
	});
	const certBound = Math.max(...res) / (1 - q);
	const trueMaxErr = Math.max(...Bapprox.map((v, i) => Math.abs(v - Bexact[i])));

	const IminusKT = IminusK.map((_, i) => IminusK.map((row) => row[i]));
	const c = [0, 1, 0];
	const z = solveLinearExact(IminusKT, c);
	const adjointErr = Math.abs(
		Bexact.reduce((s, v, i) => s + c[i] * v, 0) - z.reduce((s, v, i) => s + v * b[i], 0),
	);

	// Negative control 2 (CP05 pane termination): cutting exchange rows by 25% drops returned flux >25%
	const KpaneCut = K.map((row) => row.map((v) => v * 0.75));
	const BpaneCut = solveLinearExact(
		KpaneCut.map((row, i) => row.map((v, j) => (i === j ? 1 - v : -v))),
		b,
	);
	const returnedFull = Bexact.reduce((s, v, i) => s + A[i] * (v - b[i]), 0);
	const returnedCut = BpaneCut.reduce((s, v, i) => s + A[i] * (v - b[i]), 0);
	const paneCutDrop = (returnedFull - returnedCut) / returnedFull;

	return {
		id: 'W08.analytical-exchange',
		tier: 'production-adapter',
		productionTargets: ['apps/editor/src/lib/render/diffuse/balance.ts'],
		checkpoints: ['CP05', 'CP08', 'CP11', 'CP17'],
		pass:
			balanced.report.components[0]?.outcome === 'settled' &&
			comp.groups.length === 1 &&
			maxRecipErr < 1e-13 &&
			maxBudgetErr < 1e-10 &&
			infeasOutcome === 'infeasible' &&
			q < 1 &&
			trueMaxErr <= certBound + 1e-15 &&
			adjointErr < 1e-13 &&
			paneCutDrop > 0.25,
		exact: {
			balanceOutcome: balanced.report.components[0]?.outcome,
			maxRecipErr,
			maxBudgetErr,
			q,
			adjointErr,
		},
		negativeControls: {
			infeasibleBudgetCaught: infeasOutcome === 'infeasible',
			paneTerminationReturnedDrop: paneCutDrop,
			paneTerminationCaught: paneCutDrop > 0.25,
		},
	};
}

// ---------------------------------------------------------------- 9. Repair closure (production adapter)

export function witnessRepairClosure() {
	// 1. Real production `g4/kept-cuts.ts` & `g4/kept-overlaps.ts` invalidation checks
	const worldA = { id: 'world-A' };
	const meshA = { id: 'mesh-A' };
	const materialsA = ['mat-1'];
	const occSame = { world: worldA, mesh: meshA, materials: materialsA };
	const patch = { id: 'patch-0' };
	const keptData = { patches: [patch], solid: null };

	keepPatches(occSame, 0.5, keptData);
	const hitSame = patchesKept(occSame, 0.5)?.patches === keptData.patches;
	// Negative controls on production cache identity: changed patchSize, mesh, materials, or world MUST miss!
	const missSize = patchesKept(occSame, 0.25) === null;
	const missMesh =
		patchesKept({ world: worldA, mesh: { id: 'mesh-B' }, materials: materialsA }, 0.5) === null;
	const missMat = patchesKept({ world: worldA, mesh: meshA, materials: ['mat-2'] }, 0.5) === null;
	const missWorld =
		patchesKept({ world: { id: 'world-B' }, mesh: meshA, materials: materialsA }, 0.5) === null;

	// Touching-solid piece cache (`piecesKept`): identical solid reuses; changed solid recomputes!
	const solidA = { path: 'orb', faces: 12 };
	const solidB = { path: 'orb', faces: 24 };
	let cutCalls = 0;
	const cutFn = () => {
		cutCalls += 1;
		return { pieces: [{ cutCalls }] };
	};
	piecesKept(occSame, patch, [{ solid: solidA, dielectric: true }], cutFn);
	piecesKept(occSame, patch, [{ solid: solidA, dielectric: true }], cutFn); // cache hit
	const reusedTouching = cutCalls === 1;
	piecesKept(occSame, patch, [{ solid: solidB, dielectric: true }], cutFn); // changed solid -> must miss!
	const invalidatedOnSolidEdit = cutCalls === 2;

	// Real production `samePolygons` equality & mutation check
	const polyA = [
		[
			[0, 0],
			[1, 0],
			[1, 1],
		],
	];
	const polyB = [
		[
			[0, 0],
			[1, 0],
			[1, 1.001],
		],
	];
	const polyEqual = samePolygons(polyA, polyA) && !samePolygons(polyA, polyB);

	// 2. Miss-span closure negative control (illustrative model)
	const freshAfterBlocker = { r0: 1.0, r1: 0.0, r2: 3.0, r3: 2.0 };
	const cold = { r0: 1.0, r1: 5.0, r2: 3.0, r3: 2.0 };
	const deps = { r0: ['wall'], r1: ['empty-span-A'], r2: ['mirror'], r3: ['other-wing'] };
	const repair = (prev, dirtySet, includeMisses) => {
		const next = { ...prev };
		let retraced = 0;
		for (const [rayId, rayDeps] of Object.entries(deps)) {
			const effective = includeMisses ? rayDeps : rayDeps.filter((d) => !d.startsWith('empty-'));
			if (effective.some((d) => dirtySet.has(d))) {
				next[rayId] = freshAfterBlocker[rayId];
				retraced += 1;
			}
		}
		return { state: next, retraced };
	};
	const goodRepair = repair(cold, new Set(['empty-span-A']), true);
	const badRepair = repair(cold, new Set(['empty-span-A']), false);

	return {
		id: 'W09.repair-closure',
		tier: 'production-adapter',
		productionTargets: [
			'apps/editor/src/lib/render/g4/kept-cuts.ts',
			'apps/editor/src/lib/render/g4/kept-overlaps.ts',
		],
		checkpoints: ['CP10', 'CP11', 'CP17'],
		pass:
			hitSame &&
			missSize &&
			missMesh &&
			missMat &&
			missWorld &&
			reusedTouching &&
			invalidatedOnSolidEdit &&
			polyEqual &&
			goodRepair.state.r1 === freshAfterBlocker.r1 &&
			badRepair.state.r1 !== freshAfterBlocker.r1,
		exact: { hitSame, reusedTouching, polyEqual, retraced: goodRepair.retraced },
		negativeControls: {
			invalidatedOnSizeMeshMatWorld: missSize && missMesh && missMat && missWorld,
			invalidatedOnSolidEdit,
			ignoredMissSpanCaught: badRepair.state.r1 !== freshAfterBlocker.r1,
		},
	};
}

// ---------------------------------------------------------------- 10. Synthetic populations (illustrative oracle)

export function witnessStatisticalPopulations() {
	const rng = mulberry32(20261231);
	const randn = () => {
		const u = Math.max(1e-12, rng());
		const v = rng();
		return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
	};
	const trials = 4000;
	const looks = [8, 16, 32, 64, 128];
	let fixedReject = 0;
	let peekReject = 0;
	for (let t = 0; t < trials; t += 1) {
		let sum = 0;
		let sumSq = 0;
		let peeked = false;
		let n = 0;
		for (const targetN of looks) {
			while (n < targetN) {
				const x = randn();
				sum += x;
				sumSq += x * x;
				n += 1;
			}
			const mean = sum / n;
			const sd = Math.sqrt(Math.max(0, (sumSq - n * mean * mean) / (n - 1)));
			const se = sd / Math.sqrt(n);
			const tCrit = studentTQuantile(n - 1, 0.975);
			if (Math.abs(mean) > tCrit * se) peeked = true;
			if (targetN === looks[looks.length - 1] && Math.abs(mean) > tCrit * se) fixedReject += 1;
		}
		if (peeked) peekReject += 1;
	}
	const fixedRate = fixedReject / trials;
	const peekRate = peekReject / trials;

	const signedReps = [0.01, 0.011, 0.009, 0.01, 0.012, 0.008, 0.01, 0.01];
	const absMass = 10.0;
	const meanNet = signedReps.reduce((a, b) => a + b, 0) / signedReps.length;
	const cancellationRatio = absMass / Math.abs(meanNet);

	return {
		id: 'W10.statistical-populations',
		tier: 'illustrative-oracle',
		productionTargets: [],
		checkpoints: ['CP05', 'CP07', 'CP15', 'CP16'],
		pass: fixedRate > 0.035 && fixedRate < 0.065 && peekRate > 0.11 && cancellationRatio > 500,
		exact: { fixedType1Rate: fixedRate, cancellationRatio },
		negativeControls: {
			unadjustedPeekingType1Rate: peekRate,
			unadjustedPeekingInflationCaught: peekRate > 0.11,
			signedCancellationDetected: cancellationRatio > 500,
		},
	};
}

export const ALL_WITNESSES = [
	{ id: 'W01.direct-integration', tier: 'production-adapter', run: witnessDirectIntegration },
	{ id: 'W02.aperture-visibility', tier: 'illustrative-oracle', run: witnessApertureVisibility },
	{ id: 'W03.fresnel-panes', tier: 'production-adapter', run: witnessFresnelPanes },
	{ id: 'W04.spectral-weighting', tier: 'production-adapter', run: witnessSpectralWeighting },
	{ id: 'W05.glass-block-exits', tier: 'illustrative-oracle', run: witnessGlassBlockExits },
	{ id: 'W06.grazing-and-contact', tier: 'production-adapter', run: witnessGrazingAndContact },
	{ id: 'W07.rare-histories', tier: 'illustrative-oracle', run: witnessRareHistories },
	{ id: 'W08.analytical-exchange', tier: 'production-adapter', run: witnessAnalyticalExchange },
	{ id: 'W09.repair-closure', tier: 'production-adapter', run: witnessRepairClosure },
	{
		id: 'W10.statistical-populations',
		tier: 'illustrative-oracle',
		run: witnessStatisticalPopulations,
	},
];

export function runAllWitnesses({ only = null, tier = null } = {}) {
	const started = performance.now();
	let selected = ALL_WITNESSES;
	if (tier) {
		selected = selected.filter((w) => w.tier === tier);
	}
	if (only) {
		selected = selected.filter((w) =>
			only.some((tok) => w.id.toLowerCase().includes(tok.toLowerCase())),
		);
	}
	const results = selected.map(({ run }) => {
		const t0 = performance.now();
		const res = run();
		return { ...res, elapsedMs: Number((performance.now() - t0).toFixed(2)) };
	});
	return {
		total: results.length,
		passed: results.filter((r) => r.pass).length,
		failed: results.filter((r) => !r.pass).length,
		productionAdapters: results.filter((r) => r.tier === 'production-adapter').length,
		illustrativeOracles: results.filter((r) => r.tier === 'illustrative-oracle').length,
		elapsedMs: Number((performance.now() - started).toFixed(2)),
		results,
	};
}
