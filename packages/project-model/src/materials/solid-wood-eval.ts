/**
 * C1 · Shared pure mathematical evaluator for `solid-wood/v1`.
 *
 * One finite, deterministic, Three-free implementation used by CPU transport,
 * mip baking, and numerical qualification, and lowered identically to TSL in
 * `solid-wood-tsl.ts`.
 */
import type { ResolvedMaterialFrame } from './material-frame';
import type { LinearRgb, SolidWoodRecipe, Vec3 } from './solid-wood';
import {
	SOLID_WOOD_PORE_RELIEF,
	SOLID_WOOD_RING_RELIEF,
	type SolidWoodBevelShape,
	applyBevelNormal,
	computeSlopeCovariance,
	clampedTangentSlope,
	evaluatePoresAndRays,
	filteredRingDerivative,
	filteredRingPulse,
	octaveAttenuation,
	valueNoise3DGrad,
	wrapPeriodicCoord,
} from './solid-wood-noise';
export type { SolidWoodBevelShape } from './solid-wood-noise';

export const SOLID_WOOD_EVALUATOR_VERSION = 'solid-wood-eval/2' as const;
export const SOLID_WOOD_ROUGHNESS_MIN = 0.045;
export const SOLID_WOOD_ROUGHNESS_MAX = 1.0;
export {
	SOLID_WOOD_PORE_RELIEF,
	SOLID_WOOD_RING_RELIEF,
	SOLID_WOOD_SLOPE_MAX,
} from './solid-wood-noise';
export const SOLID_WOOD_FOOTPRINT_POLICY = 'aniso-box-nyquist-cov-v2' as const;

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
	/**
	 * Component-local metric placement for shape bevels when `frame.space === 'world'`
	 * (shared stock): the local metric position and unit normal, and the proper
	 * rotation (column-major) taking local metric directions into world.
	 */
	readonly bevelLocal?: {
		readonly position: Vec3;
		readonly normal: Vec3;
		readonly rotationToEval: readonly [
			number,
			number,
			number,
			number,
			number,
			number,
			number,
			number,
			number,
		];
	};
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
	/** Optional component-local shape bounds for automatic metric bevel highlights. */
	readonly bevelShape?: SolidWoodBevelShape;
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
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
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

/** Resolve the canonical seed key shared across raster planning and mip baking. */
export function resolveSolidWoodSeedKey(
	frame: Pick<ResolvedMaterialFrame, 'sharedStockId'>,
	memberKey?: string,
): string | undefined {
	return frame.sharedStockId ?? memberKey;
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
			noiseOffset: [
				s * 17.3,
				((effectiveSeed >>> 8) & 0xff) * 0.13,
				((effectiveSeed >>> 16) & 0xff) * 0.19,
			],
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
		const fallback = normalizeVec(cross(Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], normal));
		const bitangent = normalizeVec(cross(normal, fallback));
		return {
			tangent: fallback,
			bitangent: [
				bitangent[0] * transformParity,
				bitangent[1] * transformParity,
				bitangent[2] * transformParity,
			],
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
		// Ring curve tangent in stock space is dq/dtheta = (-q_b, q_a, 0); push forward by [radial, tangential, fibre].
		const circ: Vec3 = [
			-stockCoord[1] * rB[0] + stockCoord[0] * tB[0],
			-stockCoord[1] * rB[1] + stockCoord[0] * tB[1],
			-stockCoord[1] * rB[2] + stockCoord[0] * tB[2],
		];
		const clen = Math.hypot(circ[0], circ[1], circ[2]);
		rawDir = clen > 1e-6 ? [circ[0] / clen, circ[1] / clen, circ[2] / clen] : [0, 0, 0];
	}

	const nd = dot(rawDir, normal);
	const proj: Vec3 = [
		rawDir[0] - normal[0] * nd,
		rawDir[1] - normal[1] * nd,
		rawDir[2] - normal[2] * nd,
	];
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

function mulMat3T(
	m: readonly [number, number, number, number, number, number, number, number, number],
	v: Vec3,
): Vec3 {
	return [
		m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
		m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
		m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
	];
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

	const p1: Vec3 = [
		wrapPeriodicCoord(q[0], wf, ox),
		wrapPeriodicCoord(q[1], wf, oy),
		wrapPeriodicCoord(q[2], wf * stretchInv, oz),
	];
	const w1Width = Math.hypot(wqA * wf, wqB * wf, wqC * wf * stretchInv);
	const atten1 = octaveAttenuation(1, w1Width);
	const n1 = valueNoise3DGrad(p1[0], p1[1], p1[2]);

	const wf2 = wf * 2.13;
	const p2: Vec3 = [
		wrapPeriodicCoord(q[0], wf2, ox * 1.7),
		wrapPeriodicCoord(q[1], wf2, oy * 1.7),
		wrapPeriodicCoord(q[2], wf2 * stretchInv, oz * 1.7),
	];
	const w2Width = w1Width * 2.13;
	const atten2 = octaveAttenuation(1, w2Width);
	const n2 = valueNoise3DGrad(p2[0], p2[1], p2[2]);

	const amp = recipe.distortion.ringWobbleMeters;
	const wobble = amp * (atten1 * (n1.value - 0.5) + 0.45 * atten2 * (n2.value - 0.5));
	const gradWobbleQ: Vec3 = [
		amp * (atten1 * n1.dx * wf + 0.45 * atten2 * n2.dx * wf2),
		amp * (atten1 * n1.dy * wf + 0.45 * atten2 * n2.dy * wf2),
		amp * (atten1 * n1.dz * wf * stretchInv + 0.45 * atten2 * n2.dz * wf2 * stretchInv),
	];

	const r = Math.sqrt(q[0] * q[0] + q[1] * q[1] + 1e-10);
	const cosT = q[0] / r;
	const sinT = q[1] / r;
	const gradRQ: Vec3 = [cosT, sinT, 0];

	const invSpacing = 1 / recipe.ringSpacingMeters;
	const phase = (r + wobble) * invSpacing + variation.phaseOffset;
	const phaseFrac = phase - Math.floor(phase);
	const gradPhaseQ: Vec3 = [
		(gradRQ[0] + gradWobbleQ[0]) * invSpacing,
		(gradRQ[1] + gradWobbleQ[1]) * invSpacing,
		gradWobbleQ[2] * invSpacing,
	];

	const dPhiDx = dot(gradPhaseQ, dqdx);
	const dPhiDy = dot(gradPhaseQ, dqdy);
	const wPhi = Math.hypot(dPhiDx, dPhiDy);

	const ringValue = filteredRingPulse(phaseFrac, recipe.latewoodFraction, wPhi);

	const { poreMask, rayMask, poreAtten, poreNoise } = evaluatePoresAndRays({
		q,
		dqdx,
		dqdy,
		wqA,
		wqB,
		wqC,
		r,
		cosT,
		sinT,
		offset: variation.noiseOffset,
		poreStrength: recipe.distortion.poreStrength,
		rayStrength: recipe.distortion.rayStrength,
	});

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

	// Metric grain relief. Ring relief height is `g·K·spacing·P(φ)`, so its
	// metric gradient is `g·K·P'(φ)·∇ρ` with ρ = r + wobble (dimensionless slope).
	// The footprint-mean of `P'` is the box-filtered derivative over the phase
	// footprint, widened to a minimum so the slope stays Lipschitz in phase.
	// Pore relief is `g·pore·Kp/180·n(180a, 180b, 18c)`.
	const ringAtten = 1 - smoothstep(0.6, 1.8, wPhi);
	const gStrength = recipe.distortion.grainNormalStrength;
	const ringSlopeScale = gStrength * SOLID_WOOD_RING_RELIEF;
	const poreSlopeScale = gStrength * recipe.distortion.poreStrength * SOLID_WOOD_PORE_RELIEF;
	const ringDeriv = ringAtten * filteredRingDerivative(phaseFrac, recipe.latewoodFraction, wPhi);
	const gradRhoQ: Vec3 = [gradRQ[0] + gradWobbleQ[0], gradRQ[1] + gradWobbleQ[1], gradWobbleQ[2]];
	const gradHeightQ: Vec3 = [
		ringSlopeScale * ringDeriv * gradRhoQ[0] - poreSlopeScale * poreAtten * poreNoise.dx,
		ringSlopeScale * ringDeriv * gradRhoQ[1] - poreSlopeScale * poreAtten * poreNoise.dy,
		ringSlopeScale * ringDeriv * gradRhoQ[2] - poreSlopeScale * poreAtten * poreNoise.dz * 0.1,
	];

	const m = frame.invBasis;
	// ∇_p h = (∂q/∂p)ᵀ ∇_q h, with ∂q/∂p = invBasis.
	const gradHeightWorld = mulMat3T(m, gradHeightQ);
	const slope = clampedTangentSlope(gradHeightWorld, normal);
	const slopeT = dot(slope, tanEval.tangent);
	const slopeB = dot(slope, tanEval.bitangent);

	const nBeveled = bevelledNormal(input, normal, position, recipe.distortion.bevelRadiusMeters);
	const shadedNormal = normalizeVec([
		nBeveled[0] - slope[0],
		nBeveled[1] - slope[1],
		nBeveled[2] - slope[2],
	]);
	const slopeCov = computeSlopeCovariance({
		ringAtten,
		poreAtten,
		latewoodFraction: recipe.latewoodFraction,
		ringSlopeScale,
		poreSlopeScale,
		invBasis: m,
		gradRhoQ,
		normal,
		tangent: tanEval.tangent,
		bitangent: tanEval.bitangent,
	});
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

function bevelledNormal(
	input: SolidWoodEvalInput,
	normal: Vec3,
	position: Vec3,
	radius: number,
): Vec3 {
	const local = input.bevelLocal;
	if (local === undefined || input.bevelShape === undefined) {
		return applyBevelNormal(normal, input.bevel, input.bevelShape, position, radius);
	}
	// Shape bevels are evaluated in component-local metric space, then rotated into eval space.
	const nl = applyBevelNormal(local.normal, undefined, input.bevelShape, local.position, radius);
	const r = local.rotationToEval;
	const nShape: Vec3 = [
		r[0] * nl[0] + r[3] * nl[1] + r[6] * nl[2],
		r[1] * nl[0] + r[4] * nl[1] + r[7] * nl[2],
		r[2] * nl[0] + r[5] * nl[1] + r[8] * nl[2],
	];
	return input.bevel === undefined
		? normalizeVec(nShape)
		: applyBevelNormal(normalizeVec(nShape), input.bevel, undefined, position, radius);
}
