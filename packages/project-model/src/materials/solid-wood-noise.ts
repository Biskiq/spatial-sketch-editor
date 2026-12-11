/**
 * C1 · Band-limited 3D quintic value noise, analytic box-filtered ring pulse,
 * and directional micro-slope covariance for solid-wood evaluation.
 */
import type { SolidWoodRecipe, Vec3 } from './solid-wood';
export type { Vec3 };

export function applyBevelHighlight(
	shadedNormal: Vec3,
	normal: Vec3,
	bevel: { readonly edgeDistanceMeters: number; readonly adjacentNormal: Vec3 } | undefined,
	bevelRadiusMeters: number,
): Vec3 {
	if (bevel === undefined || bevelRadiusMeters <= 0) return shadedNormal;
	const dist = Math.max(0, bevel.edgeDistanceMeters);
	if (dist >= bevelRadiusMeters) return shadedNormal;
	const al =
		Math.hypot(bevel.adjacentNormal[0], bevel.adjacentNormal[1], bevel.adjacentNormal[2]) || 1;
	const bx = normal[0] + bevel.adjacentNormal[0] / al;
	const by = normal[1] + bevel.adjacentNormal[1] / al;
	const bz = normal[2] + bevel.adjacentNormal[2] / al;
	const bl = Math.hypot(bx, by, bz) || 1;
	const blend = 0.5 * (1 - smoothstep(0, bevelRadiusMeters, dist));
	const sx = shadedNormal[0] * (1 - blend) + (bx / bl) * blend;
	const sy = shadedNormal[1] * (1 - blend) + (by / bl) * blend;
	const sz = shadedNormal[2] * (1 - blend) + (bz / bl) * blend;
	const sl = Math.hypot(sx, sy, sz) || 1;
	return [sx / sl, sy / sl, sz / sl];
}

function clamp(v: number, lo: number, hi: number): number {
	return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
	const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
	return t * t * (3 - 2 * t);
}

function dot(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Bit-exact FP32 polynomial permutation modulo 256.
 * All intermediates stay strictly below 2^24, giving exact parity in JS, WGSL and GLSL.
 */
function mod256(v: number): number {
	return v - 256 * Math.floor(v * 0.00390625);
}

function perm256(n: number): number {
	const x = mod256(n);
	return mod256((34 * x + 1) * x + 13);
}

function hash3DUnit(ix: number, iy: number, iz: number): number {
	const p = perm256(perm256(perm256(ix) + mod256(iy)) + mod256(iz));
	return p * (1 / 255);
}

/** 3D quintic value noise with analytic partial derivatives in [0, 1]. */
export function valueNoise3DGrad(
	x: number,
	y: number,
	z: number,
): { readonly value: number; readonly dx: number; readonly dy: number; readonly dz: number } {
	const ix = Math.floor(x);
	const iy = Math.floor(y);
	const iz = Math.floor(z);
	const fx = x - ix;
	const fy = y - iy;
	const fz = z - iz;

	const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
	const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
	const sz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);

	const dsx = 30 * fx * fx * (fx - 1) * (fx - 1);
	const dsy = 30 * fy * fy * (fy - 1) * (fy - 1);
	const dsz = 30 * fz * fz * (fz - 1) * (fz - 1);

	const c000 = hash3DUnit(ix, iy, iz);
	const c100 = hash3DUnit(ix + 1, iy, iz);
	const c010 = hash3DUnit(ix, iy + 1, iz);
	const c110 = hash3DUnit(ix + 1, iy + 1, iz);
	const c001 = hash3DUnit(ix, iy, iz + 1);
	const c101 = hash3DUnit(ix + 1, iy, iz + 1);
	const c011 = hash3DUnit(ix, iy + 1, iz + 1);
	const c111 = hash3DUnit(ix + 1, iy + 1, iz + 1);

	const k0 = c000;
	const k1 = c100 - c000;
	const k2 = c010 - c000;
	const k3 = c001 - c000;
	const k4 = c110 - c010 - c100 + c000;
	const k5 = c101 - c001 - c100 + c000;
	const k6 = c011 - c001 - c010 + c000;
	const k7 = c111 - c011 - c101 - c110 + c100 + c010 + c001 - c000;

	const value =
		k0 +
		k1 * sx +
		k2 * sy +
		k3 * sz +
		k4 * sx * sy +
		k5 * sx * sz +
		k6 * sy * sz +
		k7 * sx * sy * sz;
	const dx = dsx * (k1 + k4 * sy + k5 * sz + k7 * sy * sz);
	const dy = dsy * (k2 + k4 * sx + k6 * sz + k7 * sx * sz);
	const dz = dsz * (k3 + k5 * sx + k6 * sy + k7 * sx * sy);
	return { value, dx, dy, dz };
}

/** Exact Fourier attenuation factor `exp(-(π²/6) * (f * w)²)`. */
export function octaveAttenuation(frequency: number, footprintWidth: number): number {
	const fw = frequency * footprintWidth;
	return Math.exp(-1.6449340668 * fw * fw);
}

function ringTrapezoidParams(latewoodFraction: number): {
	readonly f: number;
	readonly tr: number;
	readonly tp: number;
	readonly tf: number;
} {
	const f = clamp(latewoodFraction, 1e-4, 1 - 1e-4);
	const m = Math.min(f, 1 - f);
	const tr = Math.min(0.12, 0.45 * m);
	const tf = Math.min(0.05, 0.45 * m);
	const tp = f - 0.5 * (tr + tf);
	return { f, tr, tp, tf };
}

/** Point-sampled asymmetric trapezoid pulse on [0, 1) with exact mean `f`. */
export function ringPulsePoint(phase: number, latewoodFraction: number): number {
	const { tr, tp, tf } = ringTrapezoidParams(latewoodFraction);
	const u = phase - Math.floor(phase);
	if (u < tr) return u / tr;
	if (u < tr + tp) return 1;
	if (u < tr + tp + tf) return 1 - (u - tr - tp) / tf;
	return 0;
}

function ringPulseAntiderivative(x: number, latewoodFraction: number): number {
	const { f, tr, tp, tf } = ringTrapezoidParams(latewoodFraction);
	const n = Math.floor(x);
	const u = x - n;
	let integral = f;
	if (u < tr) {
		integral = 0.5 * ((u * u) / tr);
	} else if (u < tr + tp) {
		integral = 0.5 * tr + (u - tr);
	} else if (u < tr + tp + tf) {
		const d = u - (tr + tp);
		integral = 0.5 * tr + tp + d - 0.5 * ((d * d) / tf);
	}
	return n * f + integral;
}

/**
 * Analytic box-filtered periodic ring pulse over phase footprint width `width`.
 * Converges smoothly to the exact period mean `latewoodFraction` above Nyquist.
 */
export function filteredRingPulse(phase: number, latewoodFraction: number, width: number): number {
	const w = Math.max(0, width);
	const mean = clamp(latewoodFraction, 1e-4, 1 - 1e-4);
	if (w <= 1e-4) return ringPulsePoint(phase, mean);
	const box =
		(ringPulseAntiderivative(phase + 0.5 * w, mean) -
			ringPulseAntiderivative(phase - 0.5 * w, mean)) /
		w;
	const nyquistBlend = smoothstep(1.0, 2.0, w);
	return box * (1 - nyquistBlend) + mean * nyquistBlend;
}

export function computeSlopeCovariance(
	ringAtten: number,
	poreAtten: number,
	recipe: SolidWoodRecipe,
	gStrength: number,
	m: readonly number[],
	gradPhaseQ: Vec3,
	tangent: Vec3,
	bitangent: Vec3,
): readonly [number, number, number] {
	const ringSlopeVar =
		(1 - ringAtten) *
		gStrength *
		gStrength *
		0.14 *
		recipe.latewoodFraction *
		(1 - recipe.latewoodFraction);
	const poreSlopeVar =
		(1 - poreAtten) * recipe.distortion.poreStrength * gStrength * gStrength * 0.04;
	const gradRingWorld: Vec3 = [
		m[0]! * gradPhaseQ[0] + m[1]! * gradPhaseQ[1] + m[2]! * gradPhaseQ[2],
		m[3]! * gradPhaseQ[0] + m[4]! * gradPhaseQ[1] + m[5]! * gradPhaseQ[2],
		m[6]! * gradPhaseQ[0] + m[7]! * gradPhaseQ[1] + m[8]! * gradPhaseQ[2],
	];
	const rawGT = dot(gradRingWorld, tangent);
	const rawGB = dot(gradRingWorld, bitangent);
	const gNorm = Math.hypot(rawGT, rawGB);
	const gT = gNorm > 1e-8 ? rawGT / gNorm : Math.SQRT1_2;
	const gB = gNorm > 1e-8 ? rawGB / gNorm : Math.SQRT1_2;
	return [
		ringSlopeVar * gT * gT + poreSlopeVar * 0.5,
		ringSlopeVar * gB * gB + poreSlopeVar * 0.5,
		ringSlopeVar * gT * gB,
	];
}
