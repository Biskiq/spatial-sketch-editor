/**
 * G4 Stage 6b · WS6-measure independent three-tier reference implementations (B2, H8).
 *
 * Strictly independent of production G4 forward transport and PRNG:
 * - Own SplitMix64 / Xoshiro128** PRNG (never uses `forward-rng.ts`)
 * - Own double-precision ray-plane, ray-sphere, Fresnel and Snell physics
 * - Tier 1: exact analytic closed-form irradiance profiles (2D Gaussians,
 *   Cabinet/Hall mirror step-function caustics, paraxial/exact ball-lens profile)
 * - Tier 2: independent unsmoothed fine-cell forward integrator, cross-checked
 *   by an independent reverse (receiver-to-source) estimator
 * - Tier 3: Richardson triplet + GCI (in `stats.ts`)
 */
import {
	jackknifeStatistic,
	summarizeReplicates,
	type JackknifeEstimate,
	type ReplicateSummary,
} from './stats';

export const WS6_REFERENCES_VERSION = 'g4-ws6-references/1' as const;

// ─── Independent PRNG (SplitMix64-seeded Xoshiro128**, zero production code) ─

export type IndependentRng = () => number;

function splitMix32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x9e3779b9) >>> 0;
		let t = a ^ (a >>> 16);
		t = Math.imul(t, 0x21f0aaad);
		t ^= t >>> 15;
		t = Math.imul(t, 0x735a2d97);
		t ^= t >>> 15;
		return t >>> 0;
	};
}

export function createIndependentRng(seed: number): IndependentRng {
	const sm = splitMix32(seed);
	let s0 = sm();
	let s1 = sm();
	let s2 = sm();
	let s3 = sm();
	const rotl = (x: number, k: number) => ((x << k) | (x >>> (32 - k))) >>> 0;
	return () => {
		const result = Math.imul(rotl(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
		const t = (s1 << 9) >>> 0;
		s2 = (s2 ^ s0) >>> 0;
		s3 = (s3 ^ s1) >>> 0;
		s1 = (s1 ^ s2) >>> 0;
		s0 = (s0 ^ s3) >>> 0;
		s2 = (s2 ^ t) >>> 0;
		s3 = rotl(s3, 11);
		return result / 4294967296;
	};
}

// ─── Tier 1: Exact Analytic Continuous Fields ────────────────────────────────

export type ContinuousField2D = (u: number, v: number) => number;

/**
 * Normalized 2D isotropic Gaussian irradiance field (total flux = `totalFlux` W)
 * centered at `(x0, y0)` with standard deviation `sigmaM`.
 */
export function analyticGaussian2D(
	x0: number,
	y0: number,
	sigmaM: number,
	totalFlux = 1,
): ContinuousField2D {
	const inv2s2 = 1 / (2 * sigmaM * sigmaM);
	const norm = totalFlux / (2 * Math.PI * sigmaM * sigmaM);
	return (u: number, v: number) => {
		const dx = u - x0;
		const dy = v - y0;
		return norm * Math.exp(-(dx * dx + dy * dy) * inv2s2);
	};
}

export function analyticGaussianPeak(sigmaM: number, totalFlux = 1): number {
	return totalFlux / (2 * Math.PI * sigmaM * sigmaM);
}

export function analyticGaussianFwhm(sigmaM: number): number {
	return 2 * Math.sqrt(2 * Math.LN2) * sigmaM;
}

/**
 * Exact Cabinet mirror caustic on the 4x4 m floor (y = 0):
 * - Sun direction: [+cos45, +cos45, 0], irradiance E = 10 W/m^2
 * - Vertical mirror at x = -1, y in [0.5, 1.5], z in [-0.5, 0.5], normal +x, f0 = 0.9, rough = 0
 * - Reflected ray from (-1, y, z) travels along (+cos45, -cos45, 0) and hits y = 0 at:
 *     x_hit = -1 + y in [-0.5, +0.5],  z_hit = z in [-0.5, +0.5].
 * - Footprint is the exact 1 m x 1 m square [-0.5, 0.5] x [-0.5, 0.5]
 * - Irradiance inside footprint: E * cos45 * F_Schlick(45 deg) = 6.365221... W/m^2
 * - Total flux: 1 m^2 * irradiance = 6.365221... W
 */
export const CABINET_SUN_E = 10;
export const CABINET_MIRROR_F0 = 0.9;
export const CABINET_COS45 = Math.SQRT1_2;
export const CABINET_MIRROR_F45 =
	CABINET_MIRROR_F0 + (1 - CABINET_MIRROR_F0) * (1 - CABINET_COS45) ** 5;
export const CABINET_ANALYTIC_IRRADIANCE = CABINET_SUN_E * CABINET_COS45 * CABINET_MIRROR_F45;
export const CABINET_ANALYTIC_FLUX = CABINET_ANALYTIC_IRRADIANCE * 1.0;

export function analyticCabinetFloorField(
	shiftX = 0,
	shiftZ = 0,
): ContinuousField2D {
	const xMin = -0.5 + shiftX;
	const xMax = 0.5 + shiftX;
	const zMin = -0.5 + shiftZ;
	const zMax = 0.5 + shiftZ;
	return (x: number, z: number) =>
		x >= xMin && x <= xMax && z >= zMin && z <= zMax ? CABINET_ANALYTIC_IRRADIANCE : 0;
}

/**
 * Exact cell-average integral of a continuous 2D field over [uMin, uMax] x [vMin, vMax]
 * using tensor-product Gauss–Legendre quadrature (order 8 by default, exact for polynomials
 * up to degree 15) or midpoint subdivision for discontinuous step fields.
 */
const GL8_X = [
	-0.9602898564975363, -0.7966664774136267, -0.525532409916329, -0.1834346424956498,
	0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363,
] as const;
const GL8_W = [
	0.10122853629037626, 0.22238103445337447, 0.31370664587788729, 0.36268378337836198,
	0.36268378337836198, 0.31370664587788729, 0.22238103445337447, 0.10122853629037626,
] as const;

export function exactCellAverageSmooth(
	field: ContinuousField2D,
	uMin: number,
	uMax: number,
	vMin: number,
	vMax: number,
): number {
	const uMid = 0.5 * (uMin + uMax);
	const uHalf = 0.5 * (uMax - uMin);
	const vMid = 0.5 * (vMin + vMax);
	const vHalf = 0.5 * (vMax - vMin);
	let sum = 0;
	for (let i = 0; i < 8; i++) {
		const u = uMid + uHalf * GL8_X[i]!;
		const wi = GL8_W[i]!;
		for (let j = 0; j < 8; j++) {
			const v = vMid + vHalf * GL8_X[j]!;
			sum += wi * GL8_W[j]! * field(u, v);
		}
	}
	return 0.25 * sum;
}

/** Exact overlap-area cell average for an axis-aligned rectangle step field. */
export function exactCellAverageRect(
	uMin: number,
	uMax: number,
	vMin: number,
	vMax: number,
	rectUMin: number,
	rectUMax: number,
	rectVMin: number,
	rectVMax: number,
	value: number,
): number {
	const ou = Math.max(0, Math.min(uMax, rectUMax) - Math.max(uMin, rectUMin));
	const ov = Math.max(0, Math.min(vMax, rectVMax) - Math.max(vMin, rectVMin));
	const area = (uMax - uMin) * (vMax - vMin);
	return area > 0 ? (ou * ov * value) / area : 0;
}

// ─── Tier 2: Independent Physical Ball-Lens Optics (Forward + Reverse) ───────

export type BallLensSpec = {
	/** Sphere center [x, y, z] in meters. */
	readonly center: readonly [number, number, number];
	/** Sphere radius in meters (e.g. 0.10 m = 10 cm glass sphere). */
	readonly radiusM: number;
	/** Dielectric index of refraction (e.g. 1.50). */
	readonly ior: number;
	/** Distant collimated sun irradiance E (W/m^2) incident along -y (vertical). */
	readonly sunIrradiance: number;
	/** Receiver plane y = planeY (meters). */
	readonly planeY: number;
	/**
	 * Optional finite sun angular half-angle (radians).
	 * A realistic sun (0.265 deg) or soft spotlight (e.g. 1.5 deg) produces a smooth,
	 * finite-peak caustic focus (~1.5-3 cm sigma) without an integrable delta singularity.
	 */
	readonly sunHalfAngleRad: number;
};

/**
 * Default physical lens witness: a 10 cm radius crown-glass sphere (n = 1.50) centered at
 * y = 0.165 m above the floor (y = 0). Paraxial focal length of a ball lens is
 * f = n R / (2(n - 1)) = 1.5 * 0.10 / (2 * 0.5) = 0.15 m from sphere center, so
 * y = 0 sits 1.5 cm beyond paraxial focus (circle of least confusion / realistic focal spot
 * with sigma ~ 1.8-2.5 cm under a small finite sun cone of 2.5 deg).
 */
export const DEFAULT_BALL_LENS_SPEC: BallLensSpec = Object.freeze({
	center: [0, 0.165, 0] as const,
	radiusM: 0.1,
	ior: 1.5,
	sunIrradiance: 10,
	planeY: 0,
	sunHalfAngleRad: (2.5 * Math.PI) / 180,
});

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function norm3(v: readonly [number, number, number]): [number, number, number] {
	const l = Math.hypot(v[0], v[1], v[2]);
	return [v[0] / l, v[1] / l, v[2] / l];
}

/** Exact unpolarized dielectric Fresnel reflectance R(cosThetaI, etaI, etaT). */
export function fresnelDielectric(cosThetaI: number, etaI: number, etaT: number): number {
	const ci = Math.max(0, Math.min(1, Math.abs(cosThetaI)));
	const sinThetaI2 = Math.max(0, 1 - ci * ci);
	const eta = etaI / etaT;
	const sinThetaT2 = eta * eta * sinThetaI2;
	if (sinThetaT2 >= 1) return 1; // Total internal reflection
	const ct = Math.sqrt(Math.max(0, 1 - sinThetaT2));
	const rs = (etaI * ci - etaT * ct) / (etaI * ci + etaT * ct);
	const rp = (etaT * ci - etaI * ct) / (etaT * ci + etaI * ct);
	return 0.5 * (rs * rs + rp * rp);
}

/** Refract unit incident direction `d` (pointing into surface) across unit outward normal `n`. */
function refract3(
	d: readonly [number, number, number],
	n: readonly [number, number, number],
	etaI: number,
	etaT: number,
): [number, number, number] | null {
	const cosI = -dot3(d, n);
	const eta = etaI / etaT;
	const k = 1 - eta * eta * (1 - cosI * cosI);
	if (k < 0) return null;
	const cosT = Math.sqrt(k);
	return norm3([
		eta * d[0] + (eta * cosI - cosT) * n[0],
		eta * d[1] + (eta * cosI - cosT) * n[1],
		eta * d[2] + (eta * cosI - cosT) * n[2],
	]);
}

function intersectSphere(
	o: readonly [number, number, number],
	d: readonly [number, number, number],
	c: readonly [number, number, number],
	r: number,
): { readonly tNear: number; readonly tFar: number } | null {
	const ocx = o[0] - c[0];
	const ocy = o[1] - c[1];
	const ocz = o[2] - c[2];
	const b = ocx * d[0] + ocy * d[1] + ocz * d[2];
	const cTerm = ocx * ocx + ocy * ocy + ocz * ocz - r * r;
	const disc = b * b - cTerm;
	if (disc <= 0) return null;
	const s = Math.sqrt(disc);
	return { tNear: -b - s, tFar: -b + s };
}

export type LensRayHit = {
	readonly hit: boolean;
	readonly x: number;
	readonly z: number;
	/** Transmitted power weight T_entry * T_exit (deterministic Fresnel transmission). */
	readonly throughput: number;
};

/**
 * Independent FP64 deterministic Snell+Fresnel refraction through the mathematical ball lens
 * (entry air->glass + exit glass->air) onto the floor plane y = spec.planeY.
 */
export function traceIndependentBallLensRay(
	spec: BallLensSpec,
	origin: readonly [number, number, number],
	dir: readonly [number, number, number],
): LensRayHit {
	const hit1 = intersectSphere(origin, dir, spec.center, spec.radiusM);
	if (!hit1 || hit1.tNear <= 0) return { hit: false, x: 0, z: 0, throughput: 0 };
	const p1: [number, number, number] = [
		origin[0] + hit1.tNear * dir[0],
		origin[1] + hit1.tNear * dir[1],
		origin[2] + hit1.tNear * dir[2],
	];
	const n1 = norm3([
		p1[0] - spec.center[0],
		p1[1] - spec.center[1],
		p1[2] - spec.center[2],
	]);
	const cos1 = -dot3(dir, n1);
	if (cos1 <= 0) return { hit: false, x: 0, z: 0, throughput: 0 };
	const R1 = fresnelDielectric(cos1, 1.0, spec.ior);
	const d1 = refract3(dir, n1, 1.0, spec.ior);
	if (!d1) return { hit: false, x: 0, z: 0, throughput: 0 };

	// Exit intersection from inside the sphere
	const eps = 1e-9;
	const p1In: [number, number, number] = [p1[0] + eps * d1[0], p1[1] + eps * d1[1], p1[2] + eps * d1[2]];
	const hit2 = intersectSphere(p1In, d1, spec.center, spec.radiusM);
	if (!hit2 || hit2.tFar <= 0) return { hit: false, x: 0, z: 0, throughput: 0 };
	const p2: [number, number, number] = [
		p1In[0] + hit2.tFar * d1[0],
		p1In[1] + hit2.tFar * d1[1],
		p1In[2] + hit2.tFar * d1[2],
	];
	// Outward normal from glass into air points INWARD for exit refraction (normal opposes d1)
	const n2Inward = norm3([
		spec.center[0] - p2[0],
		spec.center[1] - p2[1],
		spec.center[2] - p2[2],
	]);
	const cos2 = -dot3(d1, n2Inward);
	if (cos2 <= 0) return { hit: false, x: 0, z: 0, throughput: 0 };
	const R2 = fresnelDielectric(cos2, spec.ior, 1.0);
	if (R2 >= 1) return { hit: false, x: 0, z: 0, throughput: 0 };
	const d2 = refract3(d1, n2Inward, spec.ior, 1.0);
	if (!d2 || d2[1] >= -1e-9) return { hit: false, x: 0, z: 0, throughput: 0 };

	const tPlane = (spec.planeY - p2[1]) / d2[1];
	if (tPlane <= 0) return { hit: false, x: 0, z: 0, throughput: 0 };
	const x = p2[0] + tPlane * d2[0];
	const z = p2[2] + tPlane * d2[2];
	return { hit: true, x, z, throughput: (1 - R1) * (1 - R2) };
}

/** Sample a direction uniformly inside the downward cone around (0, -1, 0) with half-angle alpha. */
function sampleConeDown(rng: IndependentRng, halfAngleRad: number): [number, number, number] {
	if (halfAngleRad <= 0) return [0, -1, 0];
	const cosMax = Math.cos(halfAngleRad);
	const cosTheta = 1 - rng() * (1 - cosMax);
	const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
	const phi = 2 * Math.PI * rng();
	return [sinTheta * Math.cos(phi), -cosTheta, sinTheta * Math.sin(phi)];
}

export type FineCellReferenceGrid = {
	readonly domainHalfM: number;
	readonly nx: number;
	readonly hM: number;
	readonly replicates: number;
	readonly samplesPerReplicate: number;
	readonly cellMeans: Float64Array;
	readonly cellSes: Float64Array;
	readonly totalFlux: ReplicateSummary;
	/**
	 * Unbiased peak reference: mean irradiance of the fine cells touching the optical axis
	 * (the 2x2 block for even nx), whose expectations are equal by symmetry. Linear in the
	 * replicate grids, so its Student-t interval is exact under replicate independence.
	 */
	readonly centerIrradiance: ReplicateSummary;
	/** Cross-check: max_i of the pooled (replicate-mean) fine grid, jackknife SE. */
	readonly pooledPeakIrradiance: JackknifeEstimate;
	/**
	 * Diagnostic only, never a reference: mean over replicates of each replicate's grid
	 * maximum. Biased upward by the order statistic of per-replicate noise.
	 */
	readonly replicateMaxMeanDiagnostic: ReplicateSummary;
	/** Axis-aligned half-maximum width of the pooled grid through its peak, jackknife SE. */
	readonly fwhmM: JackknifeEstimate;
	readonly centroidRadiusM: ReplicateSummary;
	/** Launched aperture rays per replicate that reached the floor plane inside the ROI. */
	readonly floorHitFraction: ReplicateSummary;
};

/** Indices of the fine cells touching the grid center (2x2 for even nx, 1 for odd). */
export function centerCellIndices(nx: number): readonly number[] {
	const ids = nx % 2 === 0 ? [nx / 2 - 1, nx / 2] : [(nx - 1) / 2];
	const out: number[] = [];
	for (const iz of ids) for (const ix of ids) out.push(iz * nx + ix);
	return out;
}

/**
 * Tier 2 independent unsmoothed fine-cell forward reference for the ball lens
 * over [-domainHalfM, +domainHalfM]^2 on an `nx x nx` fine grid.
 *
 * Uses caster-tight aperture sampling of radius `R` (area `pi * R^2`) with exact
 * deterministic Fresnel transmission weights and independent Xoshiro128** replicates.
 */
export function runIndependentLensForwardReference(options: {
	readonly spec?: BallLensSpec;
	readonly domainHalfM: number;
	readonly nx: number;
	readonly replicates: number;
	readonly samplesPerReplicate: number;
	readonly seed: number;
}): FineCellReferenceGrid {
	const spec = options.spec ?? DEFAULT_BALL_LENS_SPEC;
	const { domainHalfM, nx, replicates, samplesPerReplicate, seed } = options;
	const hM = (2 * domainHalfM) / nx;
	const cellArea = hM * hM;
	const nCells = nx * nx;
	const apertureRadius = spec.radiusM * 1.001;
	const apertureArea = Math.PI * apertureRadius * apertureRadius;
	// Exact uniform-radiance sun cone calibration:
	// L_sun = E / (pi * sin^2(alpha)), Omega = 2*pi*(1 - cos(alpha)),
	// so L_sun * Omega * A_disk = (2 / (1 + cos(alpha))) * E * A_disk.
	const omegaFactor =
		spec.sunHalfAngleRad > 0 ? 2 / (1 + Math.cos(spec.sunHalfAngleRad)) : 1;
	const perRootPower = spec.sunIrradiance * apertureArea * omegaFactor;

	const repGrids: Float64Array[] = [];
	const repFluxes: number[] = [];
	const repPeaks: number[] = [];
	const repCentroidR: number[] = [];
	const repHitFractions: number[] = [];

	const launchY = spec.center[1] + spec.radiusM + 0.5;

	for (let r = 0; r < replicates; r++) {
		const rng = createIndependentRng(seed + r * 0x9e3779b1);
		const grid = new Float64Array(nCells);
		let fluxSum = 0;
		let cxSum = 0;
		let czSum = 0;
		let floorHits = 0;
		for (let s = 0; s < samplesPerReplicate; s++) {
			const dir = sampleConeDown(rng, spec.sunHalfAngleRad);
			// Build orthonormal basis around dir for perpendicular disk sampling
			const up: [number, number, number] = Math.abs(dir[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
			const bx = norm3([
				up[1] * dir[2] - up[2] * dir[1],
				up[2] * dir[0] - up[0] * dir[2],
				up[0] * dir[1] - up[1] * dir[0],
			]);
			const bz = norm3([
				dir[1] * bx[2] - dir[2] * bx[1],
				dir[2] * bx[0] - dir[0] * bx[2],
				dir[0] * bx[1] - dir[1] * bx[0],
			]);
			const rad = apertureRadius * Math.sqrt(rng());
			const ang = 2 * Math.PI * rng();
			const dx = rad * Math.cos(ang);
			const dz = rad * Math.sin(ang);
			// Launch point upstream from sphere center along -dir
			const dist = launchY - spec.center[1];
			const origin: [number, number, number] = [
				spec.center[0] - dist * dir[0] + dx * bx[0] + dz * bz[0],
				spec.center[1] - dist * dir[1] + dx * bx[1] + dz * bz[1],
				spec.center[2] - dist * dir[2] + dx * bx[2] + dz * bz[2],
			];
			const hit = traceIndependentBallLensRay(spec, origin, dir);
			if (!hit.hit) continue;
			const power = (perRootPower * hit.throughput) / samplesPerReplicate;
			const ix = Math.floor((hit.x + domainHalfM) / hM);
			const iz = Math.floor((hit.z + domainHalfM) / hM);
			if (ix >= 0 && ix < nx && iz >= 0 && iz < nx) {
				grid[iz * nx + ix] += power / cellArea;
				floorHits++;
				fluxSum += power;
				cxSum += power * hit.x;
				czSum += power * hit.z;
			}
		}
		repGrids.push(grid);
		repFluxes.push(fluxSum);
		repHitFractions.push(floorHits / samplesPerReplicate);
		let peak = 0;
		for (let i = 0; i < nCells; i++) if (grid[i]! > peak) peak = grid[i]!;
		repPeaks.push(peak);
		const cx = fluxSum > 0 ? cxSum / fluxSum : 0;
		const cz = fluxSum > 0 ? czSum / fluxSum : 0;
		repCentroidR.push(Math.hypot(cx, cz));
	}

	const pooledGrid = (indices: readonly number[]): Float64Array => {
		const g = new Float64Array(nCells);
		for (const r of indices) {
			const rg = repGrids[r]!;
			for (let i = 0; i < nCells; i++) g[i] = g[i]! + rg[i]!;
		}
		for (let i = 0; i < nCells; i++) g[i] = g[i]! / indices.length;
		return g;
	};
	const gridMax = (g: Float64Array): number => {
		let m = 0;
		for (let i = 0; i < g.length; i++) if (g[i]! > m) m = g[i]!;
		return m;
	};
	const centerIdx = centerCellIndices(nx);
	const repCenter = repGrids.map(
		(g) => centerIdx.reduce((acc, i) => acc + g[i]!, 0) / centerIdx.length,
	);
	const pooledPeakIrradiance = jackknifeStatistic(replicates, (ids) => gridMax(pooledGrid(ids)));
	const fwhmM = jackknifeStatistic(replicates, (ids) => {
		const g = pooledGrid(ids);
		return estimateGridRadialFwhm(g, nx, domainHalfM);
	});

	const cellMeans = new Float64Array(nCells);
	const cellSes = new Float64Array(nCells);
	for (let i = 0; i < nCells; i++) {
		let m = 0;
		for (let r = 0; r < replicates; r++) m += repGrids[r]![i]!;
		m /= replicates;
		cellMeans[i] = m;
		let v = 0;
		for (let r = 0; r < replicates; r++) {
			const d = repGrids[r]![i]! - m;
			v += d * d;
		}
		cellSes[i] = replicates >= 2 ? Math.sqrt(v / ((replicates - 1) * replicates)) : 0;
	}

	return {
		domainHalfM,
		nx,
		hM,
		replicates,
		samplesPerReplicate,
		cellMeans,
		cellSes,
		totalFlux: summarizeReplicates(repFluxes),
		centerIrradiance: summarizeReplicates(repCenter),
		pooledPeakIrradiance,
		replicateMaxMeanDiagnostic: summarizeReplicates(repPeaks),
		fwhmM,
		centroidRadiusM: summarizeReplicates(repCentroidR),
		floorHitFraction: summarizeReplicates(repHitFractions),
	};
}

/**
 * Tier 2 reverse (receiver-to-source) cross-check estimator for the ball lens:
 * At a given receiver point `(x, planeY, z)`, samples outgoing hemisphere rays
 * toward the sphere's subtended cone (solid angle Omega_sphere), refracts them
 * backwards through the glass sphere into air, and scores `L_sun * cos(theta_floor)`
 * whenever the exiting direction falls inside the sun cone!
 *
 * Completely independent inverse-transport formulation (no forward ray binning),
 * directly validating the Tier 2 forward reference against code-path bias (B2).
 */
export function evaluateIndependentLensReversePoint(options: {
	readonly spec?: BallLensSpec;
	readonly x: number;
	readonly z: number;
	/** Optional cell half-width to integrate exact cell average [x-half, x+half] x [z-half, z+half]. */
	readonly cellHalfM?: number;
	readonly replicates: number;
	readonly samplesPerReplicate: number;
	readonly seed: number;
}): ReplicateSummary {
	const spec = options.spec ?? DEFAULT_BALL_LENS_SPEC;
	const { x, z, cellHalfM = 0, replicates, samplesPerReplicate, seed } = options;

	// Sun radiance L_sun such that integral over sun cone of L_sun cos(theta) dOmega = E_sun
	// Exact: integral_{0}^{alpha} 2pi sin(t) cos(t) dt = pi sin^2(alpha)
	const sunRadiance = spec.sunIrradiance / (Math.PI * Math.sin(spec.sunHalfAngleRad) ** 2);
	const cosSunMax = Math.cos(spec.sunHalfAngleRad);

	const repEstimates: number[] = [];
	for (let r = 0; r < replicates; r++) {
		const rng = createIndependentRng(seed + r * 0x85ebca6b);
		let sum = 0;
		for (let s = 0; s < samplesPerReplicate; s++) {
			const px = cellHalfM > 0 ? x + (2 * rng() - 1) * cellHalfM : x;
			const pz = cellHalfM > 0 ? z + (2 * rng() - 1) * cellHalfM : z;
			const p: [number, number, number] = [px, spec.planeY, pz];
			const toCenter: [number, number, number] = [
				spec.center[0] - p[0],
				spec.center[1] - p[1],
				spec.center[2] - p[2],
			];
			const dist = Math.hypot(toCenter[0], toCenter[1], toCenter[2]);
			const axis = norm3(toCenter);
			const sinAlphaMax = Math.min(0.999999, (spec.radiusM * 1.001) / dist);
			const cosAlphaMax = Math.sqrt(Math.max(0, 1 - sinAlphaMax * sinAlphaMax));
			const omegaCone = 2 * Math.PI * (1 - cosAlphaMax);
			const up: [number, number, number] = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
			const bx = norm3([
				up[1] * axis[2] - up[2] * axis[1],
				up[2] * axis[0] - up[0] * axis[2],
				up[0] * axis[1] - up[1] * axis[0],
			]);
			const bz = norm3([
				axis[1] * bx[2] - axis[2] * bx[1],
				axis[2] * bx[0] - axis[0] * bx[2],
				axis[0] * bx[1] - axis[1] * bx[0],
			]);
			const cosA = 1 - rng() * (1 - cosAlphaMax);
			const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
			const phi = 2 * Math.PI * rng();
			const dir: [number, number, number] = norm3([
				axis[0] * cosA + (bx[0] * Math.cos(phi) + bz[0] * Math.sin(phi)) * sinA,
				axis[1] * cosA + (bx[1] * Math.cos(phi) + bz[1] * Math.sin(phi)) * sinA,
				axis[2] * cosA + (bx[2] * Math.cos(phi) + bz[2] * Math.sin(phi)) * sinA,
			]);
			if (dir[1] <= 0) continue; // below floor horizon
			const hit1 = intersectSphere(p, dir, spec.center, spec.radiusM);
			if (!hit1 || hit1.tNear <= 0) continue;
			const q1: [number, number, number] = [
				p[0] + hit1.tNear * dir[0],
				p[1] + hit1.tNear * dir[1],
				p[2] + hit1.tNear * dir[2],
			];
			const n1 = norm3([q1[0] - spec.center[0], q1[1] - spec.center[1], q1[2] - spec.center[2]]);
			const cos1 = -dot3(dir, n1);
			if (cos1 <= 0) continue;
			const R1 = fresnelDielectric(cos1, 1.0, spec.ior);
			const d1 = refract3(dir, n1, 1.0, spec.ior);
			if (!d1) continue;

			const eps = 1e-9;
			const q1In: [number, number, number] = [q1[0] + eps * d1[0], q1[1] + eps * d1[1], q1[2] + eps * d1[2]];
			const hit2 = intersectSphere(q1In, d1, spec.center, spec.radiusM);
			if (!hit2 || hit2.tFar <= 0) continue;
			const q2: [number, number, number] = [
				q1In[0] + hit2.tFar * d1[0],
				q1In[1] + hit2.tFar * d1[1],
				q1In[2] + hit2.tFar * d1[2],
			];
			const n2In = norm3([spec.center[0] - q2[0], spec.center[1] - q2[1], spec.center[2] - q2[2]]);
			const cos2 = -dot3(d1, n2In);
			if (cos2 <= 0) continue;
			const R2 = fresnelDielectric(cos2, spec.ior, 1.0);
			if (R2 >= 1) continue;
			const d2 = refract3(d1, n2In, spec.ior, 1.0);
			if (!d2) continue;

			// Exiting upward direction `d2` hits the sun cone around (0, +1, 0) if d2[1] >= cosSunMax
			if (d2[1] >= cosSunMax) {
				// Radiance invariance: L_out = (1-R1)(1-R2) L_sun; irradiance contribution = L_out * cos(theta_floor) * omegaCone
				sum += sunRadiance * (1 - R1) * (1 - R2) * dir[1] * omegaCone;
			}
		}
		repEstimates.push(sum / samplesPerReplicate);
	}
	return summarizeReplicates(repEstimates);
}

/** Estimate isotropic FWHM (diameter at half peak) from a centered 2D grid. */
export function estimateGridRadialFwhm(
	grid: Float64Array | readonly number[],
	nx: number,
	domainHalfM: number,
	peakValue?: number,
): number {
	const h = (2 * domainHalfM) / nx;
	let peak = peakValue ?? 0;
	let peakIdx = 0;
	if (peakValue === undefined) {
		for (let i = 0; i < grid.length; i++) {
			if (grid[i]! > peak) {
				peak = grid[i]!;
				peakIdx = i;
			}
		}
	} else {
		for (let i = 0; i < grid.length; i++) {
			if (grid[i]! >= peak * 0.999999) {
				peakIdx = i;
				break;
			}
		}
	}
	if (!(peak > 0)) return 0;
	const half = 0.5 * peak;
	const row = Math.floor(peakIdx / nx);
	const col = peakIdx % nx;
	const xPeak = -domainHalfM + (col + 0.5) * h;
	const yPeak = -domainHalfM + (row + 0.5) * h;

	// Compute half-max crossing along the row through the peak
	let left = -domainHalfM + 0.5 * h;
	for (let c = col; c > 0; c--) {
		const cur = grid[row * nx + c]!;
		const prev = grid[row * nx + (c - 1)]!;
		if (prev <= half) {
			const t = cur > prev ? (cur - half) / (cur - prev) : 0;
			left = -domainHalfM + (c + 0.5 - t) * h;
			break;
		}
	}
	let right = domainHalfM - 0.5 * h;
	for (let c = col; c < nx - 1; c++) {
		const cur = grid[row * nx + c]!;
		const next = grid[row * nx + (c + 1)]!;
		if (next <= half) {
			const t = cur > next ? (cur - half) / (cur - next) : 0;
			right = -domainHalfM + (c + 0.5 + t) * h;
			break;
		}
	}
	const rowWidth = Math.max(0, right - left);

	// Also compute half-max crossing along the column through the peak and average
	let down = -domainHalfM + 0.5 * h;
	for (let r = row; r > 0; r--) {
		const cur = grid[r * nx + col]!;
		const prev = grid[(r - 1) * nx + col]!;
		if (prev <= half) {
			const t = cur > prev ? (cur - half) / (cur - prev) : 0;
			down = -domainHalfM + (r + 0.5 - t) * h;
			break;
		}
	}
	let up = domainHalfM - 0.5 * h;
	for (let r = row; r < nx - 1; r++) {
		const cur = grid[r * nx + col]!;
		const next = grid[(r + 1) * nx + col]!;
		if (next <= half) {
			const t = cur > next ? (cur - half) / (cur - next) : 0;
			up = -domainHalfM + (r + 0.5 + t) * h;
			break;
		}
	}
	const colWidth = Math.max(0, up - down);
	// Guard unused xPeak/yPeak
	void xPeak;
	void yPeak;
	return 0.5 * (rowWidth + colWidth);
}
