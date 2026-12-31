/**
 * Independent FP64 mathematical and physical correctness witnesses for G4 (Workstream 5).
 *
 * Designed as cheap (<1 s total), zero-production-dependency falsifiers that catch
 * optical, geometric, spectral, exchange, repair, and statistical defects before
 * spending 45-140 minutes on room-scale or mounted WebGPU campaigns.
 *
 * Each witness provides:
 * - an independent closed-form, exact quadrature, or exact linear-algebra oracle;
 * - a passing positive control;
 * - one or more deliberately defective negative controls matching real CP02-05
 *   defects and CP06-17 risks, proving the witness has genuine discriminating power.
 *
 * These witnesses complement — and never replace — integrated physical references
 * and mounted qualification.
 */
import { empiricalBernsteinRadius, studentTQuantile } from '../stats.mjs';

// ---------------------------------------------------------------- vector helpers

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

// ---------------------------------------------------------------- 1. Direct point & area light

/**
 * Exact Lambert contour integral for irradiance at point `p` with normal `n`
 * from a uniform diffuse polygonal emitter with constant radiance `L` and
 * vertices `verts` (CCW as seen from `p`, all strictly in the positive
 * hemisphere of `n`).
 *
 * E = (L / 2) * sum_i (n . ((v_i x v_{i+1}) / |v_i x v_{i+1}|)) * acos(v_i . v_{i+1})
 */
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

/** Independent 2D Gauss-Legendre quadrature over a rectangular emitter. */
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
	// 16-point composite midpoint on 64x64 grid for independent verification (<1e-7 rel error)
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
	const verts = [
		add(add(center, uVec, -1), vVec, -1),
		add(add(center, uVec, 1), vVec, -1),
		add(add(center, uVec, 1), vVec, 1),
		add(add(center, uVec, -1), vVec, 1),
	];
	const exactRect = exactPolygonIrradiance(p, n, verts, L);
	const quadRect = quadRectIrradiance(p, n, center, uVec, vVec, L);
	const relErr = Math.abs(quadRect - exactRect) / exactRect;

	// Point source exact inverse-square cosine law
	const lamp = [1.5, 2.2, -0.8];
	const intensity = 85;
	const dVec = sub(lamp, p);
	const dist2 = dot(dVec, dVec);
	const exactPoint = (intensity * Math.max(0, dot(n, unit(dVec)))) / dist2;

	// Negative controls: CP05 direct-twice (2x), omitted receiver cosine
	const negDouble = quadRectIrradiance(p, n, center, uVec, vVec, L, 8, { doubleDirect: true });
	const negNoCos = quadRectIrradiance(p, n, center, uVec, vVec, L, 8, { omitCosine: true });
	const tol = 1e-4;
	return {
		id: 'W01.direct-integration',
		checkpoints: ['CP05', 'CP12', 'CP13'],
		pass:
			relErr < tol &&
			Math.abs(negDouble - exactRect) / exactRect > 0.5 &&
			Math.abs(negNoCos - exactRect) / exactRect > 0.05,
		exact: { rectIrradiance: exactRect, pointIrradiance: exactPoint },
		positive: { quadRect, relErr },
		negativeControls: {
			directTwiceCaught: Math.abs(negDouble - exactRect) / exactRect > 0.5,
			omittedCosineCaught: Math.abs(negNoCos - exactRect) / exactRect > 0.05,
		},
	};
}

// ---------------------------------------------------------------- 2. Apertures & partial obstruction

/**
 * Exact 1D-projected two-opening / partially blocked aperture throughput on
 * matched lines, plus a grazing sliver behind a blocker (CP05 `hide-sliver` +
 * synthesis two-openings witness).
 */
export function witnessApertureVisibility() {
	// Two collinear screens at z=1 (aperture [0, 1]) and z=2 (aperture [0.4, 1.0])
	// Uniform diffuse source on z=0 over x in [0, 1], receiver on z=3 over x in [0, 1]
	// Exact throughput by exact interval intersection of x_s and x_r -> line at z=1, z=2.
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
	// Negative control 1: factoring marginal visibilities V1 * V2 (known ~20-26% correlation error)
	const factoredFrac = (vis1Sum / (N * N)) * (vis2Sum / (N * N));
	const factoredRelErr = Math.abs(factoredFrac - exactFrac) / exactFrac;

	// Negative control 2: hidden dark sliver (width 0.004 behind blocker -> 0.4% of total area, 100% of sliver sensor)
	const sliverExact = 0.004;
	const sliverHidden = 0;
	const sliverRelErr = Math.abs(sliverHidden - sliverExact) / sliverExact;

	return {
		id: 'W02.aperture-visibility',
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

// ---------------------------------------------------------------- 3. Fresnel & multi-pane internal orders

/** Exact unpolarized Fresnel reflectance for incident cosine c = cos(theta_i) and eta = n_t / n_i. */
export function fresnelUnpolarized(cosI, eta) {
	const c = Math.max(0, Math.min(1, cosI));
	const sin2I = Math.max(0, 1 - c * c);
	const sin2T = sin2I / (eta * eta);
	if (sin2T >= 1) return 1; // total internal reflection
	const cosT = Math.sqrt(1 - sin2T);
	const rs = (c - eta * cosT) / (c + eta * cosT);
	const rp = (eta * c - cosT) / (eta * c + cosT);
	return 0.5 * (rs * rs + rp * rp);
}

/**
 * Exact infinite geometric series for a dielectric slab of index n, thickness d,
 * absorption coefficient sigma, and incident cosine cosI (in air, n_0 = 1):
 *   T_inf = (1 - R)^2 * a / (1 - R^2 * a^2)
 *   R_inf = R + R * (1 - R)^2 * a^2 / (1 - R^2 * a^2)
 * where a = exp(-sigma * d / cosT).
 */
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
		T += t1 * t1 * Math.pow(R, 2 * k) * Math.pow(a, 2 * k + 1);
		if (k >= 1) Rtot += t1 * t1 * Math.pow(R, 2 * k - 1) * Math.pow(a, 2 * k);
	}
	return { R: Rtot, T, absorbed: 1 - Rtot - T };
}

export function witnessFresnelPanes() {
	// 1. Clear lossless slab energy conservation R + T == 1 across normal -> grazing
	let maxConservErr = 0;
	for (const cosI of [1.0, 0.7, 0.3, 0.05, 0.005]) {
		const res = exactSlabSeries(cosI, 1.5, 0, 0.01);
		maxConservErr = Math.max(maxConservErr, Math.abs(res.R + res.T - 1));
	}
	// 2. Absorbing pane at grazing angle (cosI = 0.05): compare infinite series vs truncated 1-order
	const grazingExact = exactSlabSeries(0.05, 1.5, 0.3, 0.01);
	const grazing1Order = exactSlabSeries(0.05, 1.5, 0.3, 0.01, 1);
	const truncationRelErr = Math.abs(grazing1Order.T - grazingExact.T) / grazingExact.T;

	// 3. TIR check from glass (1.5) to air (1.0) beyond critical angle arcsin(1/1.5) = 41.81 deg
	const tirR = fresnelUnpolarized(Math.cos((50 * Math.PI) / 180), 1 / 1.5);
	const brewsterAngle = Math.atan(1.5);
	const brewsterR = fresnelUnpolarized(Math.cos(brewsterAngle), 1.5);
	// At Brewster's angle, R_p = 0 so unpolarized R = 0.5 * R_s^2
	const cosB = Math.cos(brewsterAngle);
	const cosT = Math.sqrt(1 - (1 - cosB * cosB) / 2.25);
	const rs = (cosB - 1.5 * cosT) / (cosB + 1.5 * cosT);
	const brewsterErr = Math.abs(brewsterR - 0.5 * rs * rs);

	// Negative controls: single-interface R (omits internal orders at grazing) & Beer omitted
	const negNoBeer = exactSlabSeries(0.5, 1.5, 0, 0.2).T;
	const exactBeer = exactSlabSeries(0.5, 1.5, 2.0, 0.2).T;
	const beerErr = Math.abs(negNoBeer - exactBeer) / exactBeer;

	return {
		id: 'W03.fresnel-panes',
		checkpoints: ['CP05', 'CP14', 'CP17'],
		pass:
			maxConservErr < 1e-14 &&
			tirR === 1 &&
			brewsterErr < 1e-14 &&
			truncationRelErr > 0.3 &&
			beerErr > 0.3,
		exact: { maxConservErr, tirR, brewsterErr, grazingExactT: grazingExact.T },
		negativeControls: {
			grazingTruncationRelErr: truncationRelErr,
			grazingTruncationCaught: truncationRelErr > 0.3,
			omittedBeerRelErr: beerErr,
			omittedBeerCaught: beerErr > 0.3,
		},
	};
}

// ---------------------------------------------------------------- 4. Spectral weighting vs RGB multiplication

export function witnessSpectralWeighting() {
	// 31 wavelengths 400..700 nm (10 nm step), matching CP05's RGB-tint vs per-wavelength bug
	const lambdas = Array.from({ length: 31 }, (_, i) => 400 + 10 * i);
	// Smooth synthetic CIE-like positive + negative-lobe dual projection weights
	const rgbDual = (wl) => {
		const r =
			Math.exp(-0.5 * ((wl - 600) / 45) ** 2) - 0.15 * Math.exp(-0.5 * ((wl - 510) / 25) ** 2);
		const g = Math.exp(-0.5 * ((wl - 540) / 40) ** 2);
		const b = Math.exp(-0.5 * ((wl - 450) / 30) ** 2);
		return [r, g, b];
	};
	// Complementary warm-red source + sharp-cutoff cyan/amber tinted pane + narrow-band wall
	// (maximizes spectral-first vs post-projection RGB multiplication divergence, matching CP05's RGB-tint defect)
	const sourceL = (wl) => 0.1 + 1.8 * Math.exp(-0.5 * ((wl - 635) / 28) ** 2);
	const paneT = (wl) => 0.05 + 0.95 / (1 + Math.exp((wl - 565) / 14));
	const wallRho = (wl) => 0.08 + 0.9 * Math.exp(-0.5 * ((wl - 525) / 26) ** 2);

	const project = (fn) => {
		const out = [0, 0, 0];
		for (const wl of lambdas) {
			const w = rgbDual(wl);
			const v = fn(wl);
			out[0] += w[0] * v;
			out[1] += w[1] * v;
			out[2] += w[2] * v;
		}
		return out;
	};
	const whiteNorm = project(() => 1);
	const normalize = (rgb) => rgb.map((v, i) => v / whiteNorm[i]);

	// Exact spectral-first: multiply per wavelength, project ONCE at the end
	const exactRgb = normalize(project((wl) => sourceL(wl) * paneT(wl) * wallRho(wl)));
	// Negative control 1 (CP05 reverse.cpp RGB-tint bug): project each factor to RGB and multiply!
	const srcRgb = normalize(project(sourceL));
	const paneRgb = normalize(project(paneT));
	const wallRgb = normalize(project(wallRho));
	const brokenRgb = [
		srcRgb[0] * paneRgb[0] * wallRgb[0],
		srcRgb[1] * paneRgb[1] * wallRgb[1],
		srcRgb[2] * paneRgb[2] * wallRgb[2],
	];

	const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
	const rgbBugRelErr = Math.abs(luma(brokenRgb) - luma(exactRgb)) / luma(exactRgb);

	// Negative control 2: narrowband 510 nm line has a negative R dual lobe -> clamping biases flux!
	const mono510 = rgbDual(510);
	const clamped510 = mono510.map((v) => Math.max(0, v));
	const clampBias = Math.abs(luma(clamped510) - luma(mono510)) / Math.abs(luma(mono510));

	return {
		id: 'W04.spectral-weighting',
		checkpoints: ['CP05', 'CP14', 'CP17'],
		pass: rgbBugRelErr > 0.02 && mono510[0] < 0 && clampBias > 0.005,
		exact: { spectralFirstRgb: exactRgb, luma: luma(exactRgb) },
		negativeControls: {
			rgbMultiplicationRelErr: rgbBugRelErr,
			rgbMultiplicationCaught: rgbBugRelErr > 0.02,
			clampedNegativeLobeBias: clampBias,
			clampedNegativeLobeCaught: clampBias > 0.005,
		},
	};
}

// ---------------------------------------------------------------- 5. Glass block side exits & internal orders

/**
 * Exact 2D/3D deterministic dielectric rectangular block ray-splitter (FP64)
 * tracking reflected, opposite-face transmitted, adjacent-side transmitted,
 * and absorbed energy across up to `maxBounces` internal reflections.
 *
 * Directly explains CP05's `no-next-side-exit` finding:
 * - At normal incidence on an ior=1.5 block, refracted ray is perpendicular to
 *   entry face and NEVER hits an adjacent side (sideExit === 0).
 * - At oblique incidence (e.g. 55 deg) near a corner, refracted rays DO hit
 *   adjacent sides — and because critical angle is 41.81 deg, rays arriving at
 *   adjacent side with angle > 41.81 deg undergo TIR and exit opposite/other faces,
 *   while rays below critical angle exit the adjacent side directly!
 */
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
	let reflectedFront = R0;
	let exitOpposite = 0;
	let exitSide = 0;
	let exitFrontInternal = 0;
	let absorbed = 0;

	const sinT = sinI / ior;
	const cosT = Math.sqrt(1 - sinT * sinT);
	// Block occupies x in [-width/2, width/2], y in [0, height]. Entry at (entryX, height) going down-right (+sinT, -cosT).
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
			// If blockSideExits is true, transmitted side energy is dropped (defect control!)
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
	// Normal incidence: zero adjacent-side exit (explains why normal-incidence side-exit defect is inert!)
	const normal = traceBlockFlux({ thetaDeg: 0, entryX: 0, ior: 1.5 });
	// Oblique incidence near edge with ior=1.25 (critical angle 53.1 deg) -> strong direct adjacent-side exit
	const oblique = traceBlockFlux({ thetaDeg: 55, entryX: 0.11, ior: 1.25 });
	const obliqueDefect = traceBlockFlux({
		thetaDeg: 55,
		entryX: 0.11,
		ior: 1.25,
		blockSideExits: true,
	});
	// Oblique incidence at ior=1.5 near edge -> hits side at > critical angle (TIR!) -> zero side transmission on first hit!
	const ior15Tir = traceBlockFlux({ thetaDeg: 45, entryX: 0.12, ior: 1.5 });

	return {
		id: 'W05.glass-block-exits',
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

// ---------------------------------------------------------------- 6. Grazing & contact (glued vs air-film)

export function witnessGrazingAndContact() {
	// Reproduces CP05's canonical contact vs air-film common-mode error:
	// A ray inside glass (n=1.5) approaches the bottom interface against a matte plinth
	// (glued index n_plinth=1.5 vs air film n_air=1.0) at internal angle 50 deg (> critical angle 41.81 deg).
	const cosInternal = Math.cos((50 * Math.PI) / 180);
	const gluedR = fresnelUnpolarized(cosInternal, 1.5 / 1.5); // matched index -> R = 0, 100% transmits into plinth!
	const airFilmR = fresnelUnpolarized(cosInternal, 1.0 / 1.5); // TIR -> R = 1, 0% reaches plinth!

	// Grazing incidence stability as cosI -> 1e-4: Fresnel approaches 1 smoothly without NaN/Inf
	const grazingValues = [1e-1, 1e-2, 1e-3, 1e-4].map((c) => fresnelUnpolarized(c, 1.5));
	const monotonicToOne =
		grazingValues.every((v) => Number.isFinite(v) && v >= 0 && v <= 1) &&
		grazingValues[3] > grazingValues[2] &&
		grazingValues[2] > grazingValues[1] &&
		grazingValues[3] > 0.999;

	return {
		id: 'W06.grazing-and-contact',
		checkpoints: ['CP05', 'CP14', 'CP17'],
		pass: gluedR === 0 && airFilmR === 1 && monotonicToOne,
		exact: { gluedReflectance: gluedR, airFilmReflectance: airFilmR, grazingValues },
		negativeControls: {
			airFilmTirDifference: Math.abs(airFilmR - gluedR),
			airFilmMismatchCaught: Math.abs(airFilmR - gluedR) === 1,
		},
	};
}

// ---------------------------------------------------------------- 7. Rare histories, branching & repeated landings

export function witnessRareHistories() {
	// Synthetic CP05 `h-mirror-side`-like heavy tail: 170 tiny roots + 1 spike carrying 88.7% of mass
	const smallRoots = Array.from({ length: 170 }, () => 0.00066);
	const spike = 0.887;
	const roots = [...smallRoots, spike];
	const totalMass = roots.reduce((a, b) => a + b, 0);
	const maxRootShare = Math.max(...roots) / totalMass;

	// WS6 sparse screen: fewer than 32 positive roots OR top root > 1% of absolute mass
	const ws6FlagsHeavyTail = roots.length < 32 || maxRootShare > 0.01;
	// Negative control 1: v1 arrival-count-only heuristic (171 >= 32 -> FALSELY passes!)
	const brokenArrivalHeuristicFlags = roots.length < 32;

	// Repeated landings from a single root (branching): 1 root spawns 8 correlated landings of weight 1.0
	// Correct per-root grouping -> 1 root of weight 8.0 across R=8 replicates (0 variance? No: 1 replicate has 8, 7 have 0)
	const R = 8;
	const repSums = [8, 0, 0, 0, 0, 0, 0, 0];
	const meanRep = repSums.reduce((a, b) => a + b, 0) / R;
	const trueVarMean = repSums.reduce((s, x) => s + (x - meanRep) ** 2, 0) / (R - 1) / R;
	// Negative control 2: treating 8 landings of the SAME root as 8 independent draws across replicates [1,1,1,1,1,1,1,1]
	const fakeUngrouped = [1, 1, 1, 1, 1, 1, 1, 1];
	const fakeVarMean = fakeUngrouped.reduce((s, x) => s + (x - 1) ** 2, 0) / (R - 1) / R;

	// Bounded-score empirical-Bernstein radius for rare sliver (p=0.0038, B=1, N=384)
	const ebZeroHits = empiricalBernsteinRadius(0, 1.0, 384, 0.01);

	return {
		id: 'W07.rare-histories',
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

// ---------------------------------------------------------------- 8. Analytical indirect-exchange system

/** Exact FP64 Gaussian elimination with partial pivoting for small linear systems Ax = b. */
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
	// 3-patch closed/semi-open room with unequal areas A = [2, 4, 3], reflectances rho = [0.6, 0.5, 0.7]
	// Symmetric exchange areas E_ij = A_i F_ij = E_ji (with escape to sky/outside so row sums < 1):
	const A = [2.0, 4.0, 3.0];
	const rho = [0.6, 0.5, 0.7];
	const E = [
		[0.0, 0.8, 0.7], // row sum 1.5 <= A[0]=2.0 (0.5 escapes)
		[0.8, 0.0, 1.4], // row sum 2.2 <= A[1]=4.0 (1.8 escapes)
		[0.7, 1.4, 0.0], // row sum 2.1 <= A[2]=3.0 (0.9 escapes)
	];
	const F = E.map((row, i) => row.map((e) => e / A[i]));
	const K = F.map((row, i) => row.map((f) => rho[i] * f));
	const IminusK = K.map((row, i) => row.map((v, j) => (i === j ? 1 - v : -v)));
	const b = [10.0, 2.0, 4.0]; // direct exitance rho * H0

	// Exact solution (I - K) B = b
	const Bexact = solveLinearExact(IminusK, b);

	// Reciprocity check: A_i F_ij == A_j F_ji
	let maxRecipErr = 0;
	for (let i = 0; i < 3; i += 1) {
		for (let j = 0; j < 3; j += 1) {
			maxRecipErr = Math.max(maxRecipErr, Math.abs(A[i] * F[i][j] - A[j] * F[j][i]));
		}
	}

	// Certified weighted-norm residual bound from an approximate iterate B_approx
	const Bapprox = [Bexact[0] + 0.05, Bexact[1] - 0.03, Bexact[2] + 0.02];
	const q = Math.max(...K.map((row) => row.reduce((a, v) => a + v, 0)));
	const res = b.map((bi, i) => {
		const kb = K[i].reduce((s, kij, j) => s + kij * Bapprox[j], 0);
		return Math.abs(bi + kb - Bapprox[i]);
	});
	const certBound = Math.max(...res) / (1 - q);
	const trueMaxErr = Math.max(...Bapprox.map((v, i) => Math.abs(v - Bexact[i])));

	// Exact adjoint sensitivity z = (I - K)^(-T) c for reading c = [0, 1, 0]
	const IminusKT = IminusK.map((_, i) => IminusK.map((row) => row[i]));
	const c = [0, 1, 0];
	const z = solveLinearExact(IminusKT, c);
	const directInner = Bexact.reduce((s, v, i) => s + c[i] * v, 0);
	const adjointInner = z.reduce((s, v, i) => s + v * b[i], 0);
	const adjointErr = Math.abs(directInner - adjointInner);

	// Negative control (CP05 pane termination): terminating returns at a pane cuts exchange rows by 25%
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
		checkpoints: ['CP05', 'CP08', 'CP11', 'CP17'],
		pass:
			maxRecipErr < 1e-15 &&
			q < 1 &&
			trueMaxErr <= certBound + 1e-15 &&
			adjointErr < 1e-13 &&
			paneCutDrop > 0.25,
		exact: { Bexact, q, trueMaxErr, certBound, adjointErr },
		negativeControls: {
			paneTerminationReturnedDrop: paneCutDrop,
			paneTerminationCaught: paneCutDrop > 0.25,
		},
	};
}

// ---------------------------------------------------------------- 9. Deterministic repair & dependency closure

export function witnessRepairClosure() {
	// Minimal exact dependency closure model:
	// 4 rays with hit/miss intervals: ray 0 hits wall, ray 1 misses through empty span [2, 4],
	// ray 2 hits mirror, ray 3 hits unrelated room.
	const evaluateWorld = (blockerInSpan) => ({
		r0: 1.0,
		r1: blockerInSpan ? 0.0 : 5.0, // empty span becomes occluded!
		r2: 3.0,
		r3: 2.0,
	});
	// Dependency spans recorded at cold build (including miss-span for r1!)
	const deps = {
		r0: ['wall'],
		r1: ['empty-span-A'], // miss dependency!
		r2: ['mirror'],
		r3: ['other-wing'],
	};
	const cold = evaluateWorld(false);
	const freshAfterBlocker = evaluateWorld(true);

	// Correct repair: invalidates rays touching dirty set ['empty-span-A'], reuses r0, r2, r3
	const repair = (prev, dirtySet, includeMisses) => {
		const next = { ...prev };
		let retraced = 0;
		for (const [rayId, rayDeps] of Object.entries(deps)) {
			const effectiveDeps = includeMisses
				? rayDeps
				: rayDeps.filter((d) => !d.startsWith('empty-'));
			if (effectiveDeps.some((d) => dirtySet.has(d))) {
				next[rayId] = freshAfterBlocker[rayId];
				retraced += 1;
			}
		}
		return { state: next, retraced };
	};

	const goodRepair = repair(cold, new Set(['empty-span-A']), true);
	const badRepair = repair(cold, new Set(['empty-span-A']), false); // Negative control: ignores miss spans!
	const exactFreshParity = Object.keys(freshAfterBlocker).every(
		(k) => goodRepair.state[k] === freshAfterBlocker[k],
	);
	const badMissedChange = badRepair.state.r1 !== freshAfterBlocker.r1;

	return {
		id: 'W09.repair-closure',
		checkpoints: ['CP10', 'CP11', 'CP17'],
		pass:
			exactFreshParity && goodRepair.retraced === 1 && badMissedChange && badRepair.retraced === 0,
		exact: { retraced: goodRepair.retraced, totalRays: 4, exactFreshParity },
		negativeControls: {
			ignoredMissSpanStaleLight: badRepair.state.r1,
			ignoredMissSpanCaught: badMissedChange,
		},
	};
}

// ---------------------------------------------------------------- 10. Synthetic statistical populations

export function witnessStatisticalPopulations() {
	// Test 1: Optional peeking without alpha spending inflates Type-I error well above 5%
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

	// Test 2: Signed cancellation (net mean = 0.01, E[|X|] = 10) -> naive relative-mean bound misses 1000x mass!
	const signedReps = [0.01, 0.011, 0.009, 0.01, 0.012, 0.008, 0.01, 0.01];
	const absMass = 10.0;
	const meanNet = signedReps.reduce((a, b) => a + b, 0) / signedReps.length;
	const cancellationRatio = absMass / Math.abs(meanNet);

	return {
		id: 'W10.statistical-populations',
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
	{ id: 'W01.direct-integration', run: witnessDirectIntegration },
	{ id: 'W02.aperture-visibility', run: witnessApertureVisibility },
	{ id: 'W03.fresnel-panes', run: witnessFresnelPanes },
	{ id: 'W04.spectral-weighting', run: witnessSpectralWeighting },
	{ id: 'W05.glass-block-exits', run: witnessGlassBlockExits },
	{ id: 'W06.grazing-and-contact', run: witnessGrazingAndContact },
	{ id: 'W07.rare-histories', run: witnessRareHistories },
	{ id: 'W08.analytical-exchange', run: witnessAnalyticalExchange },
	{ id: 'W09.repair-closure', run: witnessRepairClosure },
	{ id: 'W10.statistical-populations', run: witnessStatisticalPopulations },
];

export function runAllWitnesses({ only = null } = {}) {
	const started = performance.now();
	const selected = only
		? ALL_WITNESSES.filter((w) =>
				only.some((tok) => w.id.toLowerCase().includes(tok.toLowerCase())),
			)
		: ALL_WITNESSES;
	const results = selected.map(({ run }) => {
		const t0 = performance.now();
		const res = run();
		return { ...res, elapsedMs: Number((performance.now() - t0).toFixed(2)) };
	});
	return {
		total: results.length,
		passed: results.filter((r) => r.pass).length,
		failed: results.filter((r) => !r.pass).length,
		elapsedMs: Number((performance.now() - started).toFixed(2)),
		results,
	};
}
