/**
 * C1 · Shared pure mathematical evaluator for `solid-wood/v1`.
 *
 * One finite, deterministic, Three-free implementation used by CPU transport,
 * mip baking, and numerical qualification, and lowered identically to TSL in
 * `solid-wood-tsl.ts`.
 */
import type { ResolvedMaterialFrame } from './material-frame';
import type { LinearRgb, SolidWoodRecipe, Vec3 } from './solid-wood';

export const SOLID_WOOD_EVALUATOR_VERSION = 'solid-wood-eval/1' as const;
export const SOLID_WOOD_ROUGHNESS_MIN = 0.045;
export const SOLID_WOOD_ROUGHNESS_MAX = 1.0;
export const SOLID_WOOD_SLOPE_MAX = 0.75;
export const SOLID_WOOD_FOOTPRINT_POLICY = 'aniso-box-nyquist-cov-v1' as const;

export type SolidWoodVariationState = {
	readonly effectiveSeed: number;
	readonly phaseOffset: number;
	readonly colorShift: number;
	readonly roughnessShift: number;
	readonly noiseOffset: Vec3;
};

export type SolidWoodBevelInput = {
	readonly edgeDistanceMeters: number;
	readonly adjacentNormal: Vec3;
};

export type SolidWoodEvalInput = {
	readonly recipe: SolidWoodRecipe;
	readonly frame: ResolvedMaterialFrame;
	readonly variation: SolidWoodVariationState;
	/** Point in local metres (when `frame.space === 'local'`) or world metres (`'world'`). */
	readonly position: Vec3;
	/** Unit geometric surface normal in the same space as `position`. */
	readonly normal: Vec3;
	/** Footprint partial derivative ∂p/∂x in metres/pixel (or texel). Zero for point evaluation. */
	readonly dPdx: Vec3;
	/** Footprint partial derivative ∂p/∂y in metres/pixel (or texel). Zero for point evaluation. */
	readonly dPdy: Vec3;
	/** Transform parity (+1 proper, -1 mirrored) for bitangent handedness. */
	readonly transformParity?: 1 | -1;
	/** Optional metric edge bevel input. */
	readonly bevel?: SolidWoodBevelInput;
};

export type SolidWoodTangentEval = {
	readonly tangent: Vec3;
	readonly bitangent: Vec3;
	readonly handedness: 1 | -1;
	readonly projectionLength: number;
	readonly validity: number;
	readonly valid: boolean;
	readonly isotropicLimit: boolean;
	readonly anisotropyWeight: number;
};

export type SolidWoodEvalResult = {
	readonly stockCoord: Vec3;
	readonly phase: number;
	readonly ringValue: number;
	readonly poreMask: number;
	readonly rayMask: number;
	readonly colorLinear: LinearRgb;
	readonly baseRoughness: number;
	readonly roughness: number;
	readonly slopeMean: readonly [number, number];
	readonly slopeCovariance: readonly [number, number, number];
	readonly normal: Vec3;
	readonly tangent: Vec3;
	readonly bitangent: Vec3;
	readonly handedness: 1 | -1;
	readonly tangentValidity: number;
	readonly tangentValid: boolean;
	readonly isotropicLimit: boolean;
	readonly anisotropyWeight: number;
};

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

function cross(a: Vec3, b: Vec3): Vec3 {
	return [
		a[1] * b[2] - a[2] * b[1],
		a[2] * b[0] - a[0] * b[2],
		a[0] * b[1] - a[1] * b[0],
	];
}

function normalizeVec(v: Vec3): Vec3 {
	const len = Math.hypot(v[0], v[1], v[2]);
	if (!Number.isFinite(len) || len <= 1e-12) return [0, 1, 0];
	return [v[0] / len, v[1] / len, v[2] / len];
}

/** FNV-1a 32-bit string hash. */
export function fnv1a32(text: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i += 1) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

/** Murmur3 fmix32 finalizer. */
export function fmix32(h: number): number {
	let x = h >>> 0;
	x ^= x >>> 16;
	x = Math.imul(x, 0x85ebca6b) >>> 0;
	x ^= x >>> 13;
	x = Math.imul(x, 0xc2b2ae35) >>> 0;
	x ^= x >>> 16;
	return x >>> 0;
}

/**
 * Derive deterministic per-use variation from the definition seed and member key.
 * Mixes `memberKey` ONLY when `recipe.variation.perMember` is true and `memberKey`
 * is non-empty, so unrelated occurrences never share per-member state while
 * disabled per-member variation keeps identical stock across occurrences.
 */
export function deriveSolidWoodVariation(
	recipe: SolidWoodRecipe,
	memberKey?: string,
): SolidWoodVariationState {
	const baseSeed = recipe.seed >>> 0;
	const mixMember = recipe.variation.perMember && memberKey !== undefined && memberKey.length > 0;
	const effectiveSeed = mixMember ? fmix32(baseSeed ^ fnv1a32(memberKey)) : baseSeed;
	if (!mixMember) {
		const s = (effectiveSeed & 0xffff) / 65535;
		return {
			effectiveSeed,
			phaseOffset: 0,
			colorShift: 0,
			roughnessShift: 0,
			noiseOffset: [s * 17.3, ((effectiveSeed >>> 8) & 0xff) * 0.13, ((effectiveSeed >>> 16) & 0xff) * 0.19],
		};
	}
	const u1 = ((fmix32(effectiveSeed ^ 0x9e3779b9) >>> 8) & 0xffffff) / 0x1000000;
	const u2 = ((fmix32(effectiveSeed ^ 0x85ebca6b) >>> 8) & 0xffffff) / 0x1000000;
	const u3 = ((fmix32(effectiveSeed ^ 0xc2b2ae35) >>> 8) & 0xffffff) / 0x1000000;
	const u4 = ((fmix32(effectiveSeed ^ 0x27d4eb2f) >>> 8) & 0xffffff) / 0x1000000;
	return {
		effectiveSeed,
		phaseOffset: (u1 * 2 - 1) * recipe.variation.phaseJitter,
		colorShift: (u2 * 2 - 1) * recipe.variation.colorJitter,
		roughnessShift: (u3 * 2 - 1) * recipe.variation.roughnessJitter,
		noiseOffset: [u4 * 37.1, u1 * 29.3, u2 * 23.7],
	};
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

	const value = k0 + k1 * sx + k2 * sy + k3 * sz + k4 * sx * sy + k5 * sx * sz + k6 * sy * sz + k7 * sx * sy * sz;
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

/** Exact antiderivative of the periodic trapezoid pulse, I(0) = 0, I(1) = f. */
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
export function filteredRingPulse(
	phase: number,
	latewoodFraction: number,
	width: number,
): number {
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

/** Transform a vector by column-major 3x3 matrix `m`. */
function mulMat3(
	m: readonly [number, number, number, number, number, number, number, number, number],
	v: Vec3,
): Vec3 {
	return [
		m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
		m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
		m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
	];
}

/**
 * Evaluate the surface tangent frame in the same coordinate space as `normal`.
 * Handles the smooth isotropic limit when fibre projection onto the surface vanishes.
 */
export function evaluateSolidWoodTangent(
	mode: SolidWoodRecipe['tangentField']['mode'],
	anisotropyStrength: number,
	fibreUnit: Vec3,
	stockCoord: Vec3,
	normal: Vec3,
	transformParity: 1 | -1 = 1,
	radialBasis?: Vec3,
	tangentialBasis?: Vec3,
): SolidWoodTangentEval {
	if (mode === 'isotropic') {
		const fallback = normalizeVec(
			cross(Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], normal),
		);
		const bitangent = normalizeVec(cross(normal, fallback));
		return {
			tangent: fallback,
			bitangent: [bitangent[0] * transformParity, bitangent[1] * transformParity, bitangent[2] * transformParity],
			handedness: transformParity,
			projectionLength: 0,
			validity: 0,
			valid: false,
			isotropicLimit: true,
			anisotropyWeight: 0,
		};
	}

	let rawDir = fibreUnit;
	if (mode === 'circumferential') {
		const rB: Vec3 = radialBasis ?? [1, 0, 0];
		const tB: Vec3 = tangentialBasis ?? [0, 0, -1];
		const radialEval: Vec3 = [
			rB[0] * stockCoord[0] + tB[0] * stockCoord[1],
			rB[1] * stockCoord[0] + tB[1] * stockCoord[1],
			rB[2] * stockCoord[0] + tB[2] * stockCoord[1],
		];
		const circ = cross(fibreUnit, radialEval);
		const clen = Math.hypot(circ[0], circ[1], circ[2]);
		rawDir = clen > 1e-6 ? [circ[0] / clen, circ[1] / clen, circ[2] / clen] : [0, 0, 0];
	}

	const nd = dot(rawDir, normal);
	const proj: Vec3 = [rawDir[0] - normal[0] * nd, rawDir[1] - normal[1] * nd, rawDir[2] - normal[2] * nd];
	const projectionLength = Math.hypot(proj[0], proj[1], proj[2]);
	const validity = smoothstep(0.05, 0.35, projectionLength);
	const valid = projectionLength > 1e-4;
	const tangent: Vec3 = valid
		? [proj[0] / projectionLength, proj[1] / projectionLength, proj[2] / projectionLength]
		: normalizeVec(cross(Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], normal));
	const bitanRaw = normalizeVec(cross(normal, tangent));
	const bitangent: Vec3 = [
		bitanRaw[0] * transformParity,
		bitanRaw[1] * transformParity,
		bitanRaw[2] * transformParity,
	];
	return {
		tangent,
		bitangent,
		handedness: transformParity,
		projectionLength,
		validity,
		valid,
		isotropicLimit: validity < 0.01,
		anisotropyWeight: validity * anisotropyStrength,
	};
}

/**
 * Evaluate the complete solid-wood parameter vector at one surface point and footprint.
 */
function computeSlopeCovariance(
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
		(1 - ringAtten) * gStrength * gStrength * 0.14 * recipe.latewoodFraction * (1 - recipe.latewoodFraction);
	const poreSlopeVar = (1 - poreAtten) * recipe.distortion.poreStrength * gStrength * gStrength * 0.04;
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
	return [ringSlopeVar * gT * gT + poreSlopeVar * 0.5, ringSlopeVar * gB * gB + poreSlopeVar * 0.5, ringSlopeVar * gT * gB];
}

export function evaluateSolidWoodPoint(input: SolidWoodEvalInput): SolidWoodEvalResult {
	const { recipe, frame, variation, position, dPdx, dPdy } = input;
	const normal = normalizeVec(input.normal);
	const parity: 1 | -1 = input.transformParity ?? 1;

	const rel: Vec3 = [
		position[0] - frame.originMeters[0],
		position[1] - frame.originMeters[1],
		position[2] - frame.originMeters[2],
	];
	const q = mulMat3(frame.invBasis, rel);
	const dqdx = mulMat3(frame.invBasis, dPdx);
	const dqdy = mulMat3(frame.invBasis, dPdy);

	const wqA = Math.hypot(dqdx[0], dqdy[0]);
	const wqB = Math.hypot(dqdx[1], dqdy[1]);
	const wqC = Math.hypot(dqdx[2], dqdy[2]);

	// Band-limited 2-octave 3D distortion stretched along the fibre axis.
	const wf = recipe.distortion.wobbleFrequency;
	const stretchInv = 1 / recipe.distortion.fibreStretch;
	const ox = variation.noiseOffset[0];
	const oy = variation.noiseOffset[1];
	const oz = variation.noiseOffset[2];

	const p1: Vec3 = [q[0] * wf + ox, q[1] * wf + oy, q[2] * wf * stretchInv + oz];
	const w1Width = Math.hypot(wqA * wf, wqB * wf, wqC * wf * stretchInv);
	const atten1 = octaveAttenuation(1, w1Width);
	const n1 = valueNoise3DGrad(p1[0], p1[1], p1[2]);

	const p2: Vec3 = [q[0] * wf * 2.13 + ox * 1.7, q[1] * wf * 2.13 + oy * 1.7, q[2] * wf * 2.13 * stretchInv + oz * 1.7];
	const w2Width = w1Width * 2.13;
	const atten2 = octaveAttenuation(1, w2Width);
	const n2 = valueNoise3DGrad(p2[0], p2[1], p2[2]);

	const amp = recipe.distortion.ringWobbleMeters;
	const wobble = amp * (atten1 * (n1.value - 0.5) + 0.45 * atten2 * (n2.value - 0.5));
	const gradWobbleQ: Vec3 = [
		amp * (atten1 * n1.dx * wf + 0.45 * atten2 * n2.dx * wf * 2.13),
		amp * (atten1 * n1.dy * wf + 0.45 * atten2 * n2.dy * wf * 2.13),
		amp * (atten1 * n1.dz * wf * stretchInv + 0.45 * atten2 * n2.dz * wf * 2.13 * stretchInv),
	];

	const r = Math.sqrt(q[0] * q[0] + q[1] * q[1] + 1e-10);
	const gradRQ: Vec3 = [q[0] / r, q[1] / r, 0];

	const invSpacing = 1 / recipe.ringSpacingMeters;
	const phase = (r + wobble) * invSpacing + variation.phaseOffset;
	const gradPhaseQ: Vec3 = [
		(gradRQ[0] + gradWobbleQ[0]) * invSpacing,
		(gradRQ[1] + gradWobbleQ[1]) * invSpacing,
		gradWobbleQ[2] * invSpacing,
	];

	const dPhiDx = dot(gradPhaseQ, dqdx);
	const dPhiDy = dot(gradPhaseQ, dqdy);
	const wPhi = Math.hypot(dPhiDx, dPhiDy);

	const ringValue = filteredRingPulse(phase, recipe.latewoodFraction, wPhi);

	// Coherent 3D vessel pores (elongated along fibre c) and medullary rays (radial).
	const poreFreq = 180;
	const poreFreqC = 18;
	const poreWidth = Math.hypot(wqA * poreFreq, wqB * poreFreq, wqC * poreFreqC);
	const poreAtten = octaveAttenuation(1, poreWidth);
	const poreNoise = valueNoise3DGrad(q[0] * poreFreq + ox * 3.1, q[1] * poreFreq + oy * 3.1, q[2] * poreFreqC + oz * 3.1);
	const poreRaw = smoothstep(0.66, 0.86, poreNoise.value);
	const poreMean = 0.08;
	const poreMask = recipe.distortion.poreStrength * (poreAtten * poreRaw + (1 - poreAtten) * poreMean);

	const theta = Math.atan2(q[1], q[0]);
	const rayFreqTheta = 28;
	const rayWidth = Math.hypot(
		(Math.hypot(dqdx[0], dqdx[1]) / Math.max(r, 0.01)) * rayFreqTheta,
		(Math.hypot(dqdy[0], dqdy[1]) / Math.max(r, 0.01)) * rayFreqTheta,
	);
	const rayAtten = octaveAttenuation(1, rayWidth);
	const rayNoise = valueNoise3DGrad(Math.cos(theta) * rayFreqTheta + ox, Math.sin(theta) * rayFreqTheta + oy, q[2] * 35 + oz);
	const rayRaw = smoothstep(0.6, 0.85, rayNoise.value);
	const rayMask = recipe.distortion.rayStrength * (rayAtten * rayRaw + (1 - rayAtten) * 0.12);

	// Linear colour and base roughness.
	const cShift = 1 + variation.colorShift;
	const ew = recipe.earlywoodColor;
	const lw = recipe.latewoodColor;
	const grainDarken = 1 - 0.35 * poreMask + 0.14 * rayMask;
	const colorLinear: LinearRgb = [
		clamp((ew[0] * (1 - ringValue) + lw[0] * ringValue) * grainDarken * cShift, 0, 1),
		clamp((ew[1] * (1 - ringValue) + lw[1] * ringValue) * grainDarken * cShift, 0, 1),
		clamp((ew[2] * (1 - ringValue) + lw[2] * ringValue) * grainDarken * cShift, 0, 1),
	];

	const baseRoughness = clamp(
		recipe.roughness[0] * (1 - ringValue) +
			recipe.roughness[1] * ringValue +
			0.08 * poreMask +
			variation.roughnessShift,
		SOLID_WOOD_ROUGHNESS_MIN,
		SOLID_WOOD_ROUGHNESS_MAX,
	);

	// Surface tangent frame.
	const tanEval = evaluateSolidWoodTangent(
		recipe.tangentField.mode,
		recipe.tangentField.anisotropyStrength,
		frame.fibreUnit,
		q,
		normal,
		parity,
		frame.radial,
		frame.tangential,
	);

	// Resolved grain height gradient in stock coords -> tangent-frame slopes.
	const ringAtten = 1 - smoothstep(0.6, 1.8, wPhi);
	const gStrength = recipe.distortion.grainNormalStrength;
	// Derivative of ring pulse at transition edges (smoothed by footprint).
	const ringDeriv =
		ringAtten *
		(ringPulsePoint(phase + 0.02, recipe.latewoodFraction) -
			ringPulsePoint(phase - 0.02, recipe.latewoodFraction)) *
		25;
	const gradHeightQ: Vec3 = [
		gStrength * (ringDeriv * gradPhaseQ[0] - 0.15 * poreAtten * poreNoise.dx),
		gStrength * (ringDeriv * gradPhaseQ[1] - 0.15 * poreAtten * poreNoise.dy),
		gStrength * (ringDeriv * gradPhaseQ[2] - 0.15 * poreAtten * poreNoise.dz * 0.1),
	];

	// Transform stock gradient back to evaluation space via invBasis^T.
	const m = frame.invBasis;
	const gradHeightWorld: Vec3 = [
		m[0] * gradHeightQ[0] + m[1] * gradHeightQ[1] + m[2] * gradHeightQ[2],
		m[3] * gradHeightQ[0] + m[4] * gradHeightQ[1] + m[5] * gradHeightQ[2],
		m[6] * gradHeightQ[0] + m[7] * gradHeightQ[1] + m[8] * gradHeightQ[2],
	];

	const slopeT = clamp(dot(gradHeightWorld, tanEval.tangent), -SOLID_WOOD_SLOPE_MAX, SOLID_WOOD_SLOPE_MAX);
	const slopeB = clamp(dot(gradHeightWorld, tanEval.bitangent), -SOLID_WOOD_SLOPE_MAX, SOLID_WOOD_SLOPE_MAX);

	// Perturbed shading normal + optional bounded bevel highlight.
	let shadedNormal = normalizeVec([
		normal[0] - tanEval.tangent[0] * slopeT - tanEval.bitangent[0] * slopeB,
		normal[1] - tanEval.tangent[1] * slopeT - tanEval.bitangent[1] * slopeB,
		normal[2] - tanEval.tangent[2] * slopeT - tanEval.bitangent[2] * slopeB,
	]);

	if (input.bevel !== undefined && recipe.distortion.bevelRadiusMeters > 0) {
		const br = recipe.distortion.bevelRadiusMeters;
		const dist = Math.max(0, input.bevel.edgeDistanceMeters);
		if (dist < br) {
			const adj = normalizeVec(input.bevel.adjacentNormal);
			const bisector = normalizeVec([normal[0] + adj[0], normal[1] + adj[1], normal[2] + adj[2]]);
			const blend = 0.5 * (1 - smoothstep(0, br, dist));
			shadedNormal = normalizeVec([
				shadedNormal[0] * (1 - blend) + bisector[0] * blend,
				shadedNormal[1] * (1 - blend) + bisector[1] * blend,
				shadedNormal[2] * (1 - blend) + bisector[2] * blend,
			]);
		}
	}

	const slopeCov = computeSlopeCovariance(
		ringAtten, poreAtten, recipe, gStrength, m, gradPhaseQ, tanEval.tangent, tanEval.bitangent,
	);
	const alphaBase = baseRoughness * baseRoughness;
	const alphaEff = Math.sqrt(clamp(alphaBase * alphaBase + slopeCov[0] + slopeCov[1], 0, 1));
	const roughness = clamp(Math.sqrt(alphaEff), SOLID_WOOD_ROUGHNESS_MIN, SOLID_WOOD_ROUGHNESS_MAX);

	return {
		stockCoord: q,
		phase,
		ringValue,
		poreMask,
		rayMask,
		colorLinear,
		baseRoughness,
		roughness,
		slopeMean: [slopeT, slopeB],
		slopeCovariance: slopeCov,
		normal: shadedNormal,
		tangent: tanEval.tangent,
		bitangent: tanEval.bitangent,
		handedness: tanEval.handedness,
		tangentValidity: tanEval.validity,
		tangentValid: tanEval.valid,
		isotropicLimit: tanEval.isotropicLimit,
		anisotropyWeight: tanEval.anisotropyWeight,
	};
}
