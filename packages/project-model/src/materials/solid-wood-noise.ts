/**
 * C1 · Band-limited 3D quintic value noise, analytic box-filtered ring pulse,
 * and directional micro-slope covariance for solid-wood evaluation.
 */
import type { LinearRgb, SolidWoodRecipe, Vec3 } from './solid-wood';
export type { Vec3 };

function cleanZero(value: number): number {
	return value === 0 ? 0 : value;
}

function srgbByteToLinear(byte: number): number {
	const s = byte < 0 ? 0 : byte > 255 ? 1 : byte / 255;
	return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** Convert an sRGB `#rrggbb` hex literal to linear-light RGB `[r, g, b]` in `[0, 1]`. */
export function srgbHexToLinearRgb(hex: string): LinearRgb {
	const normalized = hex.startsWith('#') ? hex.slice(1) : hex;
	const r = Number.parseInt(normalized.slice(0, 2), 16);
	const g = Number.parseInt(normalized.slice(2, 4), 16);
	const b = Number.parseInt(normalized.slice(4, 6), 16);
	if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return [1, 1, 1];
	return [
		cleanZero(srgbByteToLinear(r)),
		cleanZero(srgbByteToLinear(g)),
		cleanZero(srgbByteToLinear(b)),
	];
}

/**
 * Apply admitted `solid-wood/v1` Finish overrides (colour stain and roughness
 * finish) so optical evaluation matches the resolved Finish overrides across
 * CPU, raster TSL, baked maps, and Library transfer.
 */
export function applySolidWoodOverrides(
	recipe: SolidWoodRecipe,
	overrides: { readonly colorHex?: string; readonly roughness?: number },
): SolidWoodRecipe {
	const f = recipe.latewoodFraction;
	let earlywoodColor = recipe.earlywoodColor;
	let latewoodColor = recipe.latewoodColor;
	if (overrides.colorHex !== undefined) {
		const target = srgbHexToLinearRgb(overrides.colorHex);
		const nextE: [number, number, number] = [0, 0, 0];
		const nextL: [number, number, number] = [0, 0, 0];
		for (let c = 0; c < 3; c += 1) {
			const t = target[c]!;
			const m = recipe.earlywoodColor[c]! * (1 - f) + recipe.latewoodColor[c]! * f;
			const dE = recipe.earlywoodColor[c]! - m;
			const dL = recipe.latewoodColor[c]! - m;
			let k = m > 1e-4 ? Math.min(2, t / m) : 0;
			for (const d of [dE, dL]) {
				if (d > 1e-12) k = Math.min(k, (1 - t) / d);
				else if (d < -1e-12) k = Math.min(k, (0 - t) / d);
			}
			k = Math.max(0, k);
			nextE[c] = cleanZero(clamp(t + k * dE, 0, 1));
			nextL[c] = cleanZero(clamp(t + k * dL, 0, 1));
		}
		earlywoodColor = nextE;
		latewoodColor = nextL;
	}

	let roughness = recipe.roughness;
	if (overrides.roughness !== undefined) {
		const minR = 0.045;
		const t = clamp(overrides.roughness, minR, 1);
		const m = recipe.roughness[0] * (1 - f) + recipe.roughness[1] * f;
		const d0 = recipe.roughness[0] - m;
		const d1 = recipe.roughness[1] - m;
		let k = 1;
		for (const d of [d0, d1]) {
			if (d > 1e-12) k = Math.min(k, (1 - t) / d);
			else if (d < -1e-12) k = Math.min(k, (minR - t) / d);
		}
		k = Math.max(0, k);
		roughness = [cleanZero(clamp(t + k * d0, minR, 1)), cleanZero(clamp(t + k * d1, minR, 1))];
	}

	if (
		earlywoodColor === recipe.earlywoodColor &&
		latewoodColor === recipe.latewoodColor &&
		roughness === recipe.roughness
	) {
		return recipe;
	}
	return { ...recipe, earlywoodColor, latewoodColor, roughness };
}

export type SolidWoodBevelShape =
	/**
	 * Qualified rectangular cuboid (box primitive, or an axis-aligned rectangular
	 * extrusion with no holes); `center` defaults to the component origin.
	 */
	| { readonly kind: 'box'; readonly halfExtents: Vec3; readonly center?: Vec3 }
	/** Qualified right circular cylinder (isotropic XZ scale only), axis = local +Y. */
	| { readonly kind: 'cylinder'; readonly radiusMeters: number; readonly halfHeightMeters: number };

function axisBevelContribution(
	posCoord: number,
	normalCoord: number,
	halfExtent: number,
	axis: 0 | 1 | 2,
	radius: number,
): Vec3 {
	const dist = Math.max(0, halfExtent - Math.abs(posCoord));
	if (dist >= radius) return [0, 0, 0];
	const perp = 1 - smoothstep(0.75, 0.95, Math.abs(normalCoord));
	if (perp <= 0) return [0, 0, 0];
	const w = perp * (1 - smoothstep(0, radius, dist));
	const s = posCoord >= 0 ? 1 : -1;
	return [axis === 0 ? w * s : 0, axis === 1 ? w * s : 0, axis === 2 ? w * s : 0];
}

export function computeBevelDeltaFromShape(
	shape: SolidWoodBevelShape | undefined,
	positionLocal: Vec3,
	normalLocal: Vec3,
	bevelRadiusMeters: number,
): Vec3 {
	if (shape === undefined || bevelRadiusMeters <= 0) return [0, 0, 0];
	const r = bevelRadiusMeters;
	if (shape.kind === 'box') {
		const c = shape.center ?? [0, 0, 0];
		const cx = axisBevelContribution(
			positionLocal[0] - c[0],
			normalLocal[0],
			shape.halfExtents[0],
			0,
			r,
		);
		const cy = axisBevelContribution(
			positionLocal[1] - c[1],
			normalLocal[1],
			shape.halfExtents[1],
			1,
			r,
		);
		const cz = axisBevelContribution(
			positionLocal[2] - c[2],
			normalLocal[2],
			shape.halfExtents[2],
			2,
			r,
		);
		return [cx[0] + cy[0] + cz[0], cx[1] + cy[1] + cz[1], cx[2] + cy[2] + cz[2]];
	}
	if (shape.kind === 'cylinder') {
		const dy = Math.max(0, shape.halfHeightMeters - Math.abs(positionLocal[1]));
		const perpY = 1 - smoothstep(0.75, 0.95, Math.abs(normalLocal[1]));
		const wCap = dy < r ? perpY * (1 - smoothstep(0, r, dy)) : 0;
		const sy = positionLocal[1] >= 0 ? 1 : -1;
		const rXY = Math.hypot(positionLocal[0], positionLocal[2]);
		const dRad = Math.max(0, shape.radiusMeters - rXY);
		const onCap = smoothstep(0.6, 0.9, Math.abs(normalLocal[1]));
		const wRad = dRad < r && rXY > 1e-5 ? onCap * (1 - smoothstep(0, r, dRad)) : 0;
		const invR = rXY > 1e-5 ? 1 / rXY : 0;
		return [wRad * positionLocal[0] * invR, wCap * sy, wRad * positionLocal[2] * invR];
	}
	return [0, 0, 0];
}

export function applyBevelNormal(
	normal: Vec3,
	bevel: { readonly edgeDistanceMeters: number; readonly adjacentNormal: Vec3 } | undefined,
	bevelShape: SolidWoodBevelShape | undefined,
	positionLocal: Vec3,
	bevelRadiusMeters: number,
): Vec3 {
	if (bevelRadiusMeters <= 0) return normal;
	let dx = 0;
	let dy = 0;
	let dz = 0;
	if (bevel !== undefined) {
		const dist = Math.max(0, bevel.edgeDistanceMeters);
		if (dist < bevelRadiusMeters) {
			const al =
				Math.hypot(bevel.adjacentNormal[0], bevel.adjacentNormal[1], bevel.adjacentNormal[2]) || 1;
			const ax = bevel.adjacentNormal[0] / al;
			const ay = bevel.adjacentNormal[1] / al;
			const az = bevel.adjacentNormal[2] / al;
			const cosTheta = dot(normal, [ax, ay, az]);
			const dihedralWeight = 1 - smoothstep(0.5, 0.98, cosTheta);
			const w = dihedralWeight * (1 - smoothstep(0, bevelRadiusMeters, dist));
			dx += ax * w;
			dy += ay * w;
			dz += az * w;
		}
	}
	if (bevelShape !== undefined) {
		const shapeDelta = computeBevelDeltaFromShape(
			bevelShape,
			positionLocal,
			normal,
			bevelRadiusMeters,
		);
		dx += shapeDelta[0];
		dy += shapeDelta[1];
		dz += shapeDelta[2];
	}
	const nx = normal[0] + dx;
	const ny = normal[1] + dy;
	const nz = normal[2] + dz;
	const len = Math.hypot(nx, ny, nz) || 1;
	return [nx / len, ny / len, nz / len];
}

export function wrapPeriodicCoord(coord: number, freq: number, offset: number): number {
	const period = 256 / freq;
	const wrapped = coord - period * Math.floor(coord / period);
	return wrapped * freq + mod256(offset);
}

export function evaluatePoresAndRays(input: {
	readonly q: Vec3;
	readonly dqdx: Vec3;
	readonly dqdy: Vec3;
	readonly wqA: number;
	readonly wqB: number;
	readonly wqC: number;
	readonly r: number;
	readonly cosT: number;
	readonly sinT: number;
	readonly offset: Vec3;
	readonly poreStrength: number;
	readonly rayStrength: number;
}): {
	readonly poreMask: number;
	readonly rayMask: number;
	readonly poreAtten: number;
	readonly poreNoise: { readonly dx: number; readonly dy: number; readonly dz: number };
} {
	const { q, dqdx, dqdy, wqA, wqB, wqC, r, cosT, sinT, offset, poreStrength, rayStrength } = input;
	const poreFreq = 180;
	const poreFreqC = 18;
	const poreAtten = octaveAttenuation(
		1,
		Math.hypot(wqA * poreFreq, wqB * poreFreq, wqC * poreFreqC),
	);
	const poreNoise = valueNoise3DGrad(
		wrapPeriodicCoord(q[0], poreFreq, offset[0] * 3.1),
		wrapPeriodicCoord(q[1], poreFreq, offset[1] * 3.1),
		wrapPeriodicCoord(q[2], poreFreqC, offset[2] * 3.1),
	);
	const poreMask =
		poreStrength * (poreAtten * smoothstep(0.66, 0.86, poreNoise.value) + (1 - poreAtten) * 0.08);
	const rayFreqTheta = 28;
	const rClamp = Math.max(r, 0.01);
	const rayAtten = octaveAttenuation(
		1,
		Math.hypot(
			(Math.hypot(dqdx[0], dqdx[1]) / rClamp) * rayFreqTheta,
			(Math.hypot(dqdy[0], dqdy[1]) / rClamp) * rayFreqTheta,
		),
	);
	const rayNoise = valueNoise3DGrad(
		cosT * rayFreqTheta + offset[0],
		sinT * rayFreqTheta + offset[1],
		wrapPeriodicCoord(q[2], 35, offset[2]),
	);
	const rayMask =
		rayStrength * (rayAtten * smoothstep(0.6, 0.85, rayNoise.value) + (1 - rayAtten) * 0.12);
	return { poreMask, rayMask, poreAtten, poreNoise };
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
	const phaseFrac = phase - Math.floor(phase);
	if (w <= 1e-4) return ringPulsePoint(phaseFrac, mean);
	const box =
		(ringPulseAntiderivative(phaseFrac + 0.5 * w, mean) -
			ringPulseAntiderivative(phaseFrac - 0.5 * w, mean)) /
		w;
	const nyquistBlend = smoothstep(1.0, 2.0, w);
	return box * (1 - nyquistBlend) + mean * nyquistBlend;
}

/** Ring relief height per unit `grainNormalStrength`, in ring-spacing units. */
export const SOLID_WOOD_RING_RELIEF = 0.02;
/** Pore relief slope per unit `grainNormalStrength · poreStrength` (noise-coordinate units). */
export const SOLID_WOOD_PORE_RELIEF = 0.15;
/** Per-axis variance of the quintic value-noise derivative (measured, 4·10⁵ samples). */
export const SOLID_WOOD_NOISE_DERIVATIVE_VARIANCE = 0.144;
/** Minimum phase width of the ring derivative box: keeps the mean slope Lipschitz in phase. */
export const SOLID_WOOD_RING_DERIVATIVE_MIN_WIDTH = 0.04;
/** Largest admitted micro-slope magnitude (tangent of ~37°). */
export const SOLID_WOOD_SLOPE_MAX = 0.75;

/**
 * Footprint-mean derivative `dP/dφ` of the ring pulse: the derivative of the
 * box-filtered pulse, `(P(φ+h) − P(φ−h)) / 2h`, with `2h = max(w, minWidth)`.
 */
export function filteredRingDerivative(
	phase: number,
	latewoodFraction: number,
	width: number,
): number {
	const w = Math.max(SOLID_WOOD_RING_DERIVATIVE_MIN_WIDTH, width);
	const h = 0.5 * w;
	return (
		(ringPulsePoint(phase + h, latewoodFraction) - ringPulsePoint(phase - h, latewoodFraction)) / w
	);
}

/** Period mean of `(dP/dφ)²` for the trapezoid pulse: `1/t_rise + 1/t_fall`. */
export function ringDerivativeMeanSquare(latewoodFraction: number): number {
	const { tr, tf } = ringTrapezoidParams(latewoodFraction);
	return 1 / tr + 1 / tf;
}

/**
 * Project a metric height gradient into the tangent plane of `normal` and clamp
 * its magnitude. The result is basis-independent: no tangent choice enters.
 */
export function clampedTangentSlope(gradient: Vec3, normal: Vec3): Vec3 {
	const d = dot(gradient, normal);
	const s: Vec3 = [
		gradient[0] - normal[0] * d,
		gradient[1] - normal[1] * d,
		gradient[2] - normal[2] * d,
	];
	const len = Math.hypot(s[0], s[1], s[2]);
	if (!(len > SOLID_WOOD_SLOPE_MAX)) return s;
	const k = SOLID_WOOD_SLOPE_MAX / len;
	return [s[0] * k, s[1] * k, s[2] * k];
}

function projectedRowSq(m: readonly number[], row: 0 | 1 | 2, normal: Vec3): number {
	// Row `row` of invBasis is ∇_p q_row.
	const g: Vec3 = [m[row]!, m[row + 3]!, m[row + 6]!];
	const d = dot(g, normal);
	return g[0] * g[0] + g[1] * g[1] + g[2] * g[2] - d * d;
}

/**
 * Unresolved micro-slope covariance `[σTT, σBB, σTB]` in the local tangent frame.
 * Ring relief: `(1 − ringAtten)·(gK)²·E[P'²]·(P∇ρ)(P∇ρ)ᵀ`. Pore relief:
 * `(1 − poreAtten)·(gKp)²·σ²·Σ_i s_i² (P∇q_i)(P∇q_i)ᵀ` with the noise
 * frequency ratios `s = (1, 1, 0.1)`. The trace is basis-independent and is
 * what the raster path consumes; the full tensor is retained for the baker.
 */
export function computeSlopeCovariance(input: {
	readonly ringAtten: number;
	readonly poreAtten: number;
	readonly latewoodFraction: number;
	readonly ringSlopeScale: number;
	readonly poreSlopeScale: number;
	readonly invBasis: readonly number[];
	readonly gradRhoQ: Vec3;
	readonly normal: Vec3;
	readonly tangent: Vec3;
	readonly bitangent: Vec3;
}): readonly [number, number, number] {
	const m = input.invBasis;
	const ringVar =
		(1 - input.ringAtten) *
		input.ringSlopeScale *
		input.ringSlopeScale *
		ringDerivativeMeanSquare(input.latewoodFraction);
	const g: Vec3 = [
		m[0]! * input.gradRhoQ[0] + m[1]! * input.gradRhoQ[1] + m[2]! * input.gradRhoQ[2],
		m[3]! * input.gradRhoQ[0] + m[4]! * input.gradRhoQ[1] + m[5]! * input.gradRhoQ[2],
		m[6]! * input.gradRhoQ[0] + m[7]! * input.gradRhoQ[1] + m[8]! * input.gradRhoQ[2],
	];
	const gT = dot(g, input.tangent);
	const gB = dot(g, input.bitangent);
	const poreVar =
		(1 - input.poreAtten) *
		input.poreSlopeScale *
		input.poreSlopeScale *
		SOLID_WOOD_NOISE_DERIVATIVE_VARIANCE;
	let pTT = 0;
	let pBB = 0;
	let pTB = 0;
	for (const [i, weight] of [
		[0, 1],
		[1, 1],
		[2, 0.01],
	] as const) {
		const row: Vec3 = [m[i]!, m[i + 3]!, m[i + 6]!];
		const rT = dot(row, input.tangent);
		const rB = dot(row, input.bitangent);
		pTT += weight * rT * rT;
		pBB += weight * rB * rB;
		pTB += weight * rT * rB;
	}
	return [
		ringVar * gT * gT + poreVar * pTT,
		ringVar * gB * gB + poreVar * pBB,
		ringVar * gT * gB + poreVar * pTB,
	];
}

/** Trace of {@link computeSlopeCovariance}, computed without a tangent frame. */
export function slopeCovarianceTrace(input: {
	readonly ringAtten: number;
	readonly poreAtten: number;
	readonly latewoodFraction: number;
	readonly ringSlopeScale: number;
	readonly poreSlopeScale: number;
	readonly invBasis: readonly number[];
	readonly gradRhoQ: Vec3;
	readonly normal: Vec3;
}): number {
	const m = input.invBasis;
	const g: Vec3 = [
		m[0]! * input.gradRhoQ[0] + m[1]! * input.gradRhoQ[1] + m[2]! * input.gradRhoQ[2],
		m[3]! * input.gradRhoQ[0] + m[4]! * input.gradRhoQ[1] + m[5]! * input.gradRhoQ[2],
		m[6]! * input.gradRhoQ[0] + m[7]! * input.gradRhoQ[1] + m[8]! * input.gradRhoQ[2],
	];
	const d = dot(g, input.normal);
	const ringVar =
		(1 - input.ringAtten) *
		input.ringSlopeScale *
		input.ringSlopeScale *
		ringDerivativeMeanSquare(input.latewoodFraction);
	const poreVar =
		(1 - input.poreAtten) *
		input.poreSlopeScale *
		input.poreSlopeScale *
		SOLID_WOOD_NOISE_DERIVATIVE_VARIANCE;
	return (
		ringVar * (g[0] * g[0] + g[1] * g[1] + g[2] * g[2] - d * d) +
		poreVar *
			(projectedRowSq(m, 0, input.normal) +
				projectedRowSq(m, 1, input.normal) +
				0.01 * projectedRowSq(m, 2, input.normal))
	);
}
