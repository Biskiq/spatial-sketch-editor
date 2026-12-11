/**
 * C1 · Solid-wood mip derivative baker and cache identity.
 *
 * Produces FP32 mip levels storing linear colour, roughness, normal slope
 * moments (mean + covariance in the local tangent frame), and tangent
 * axis/handedness/validity. The cache key is derived by the baker from every
 * output-affecting input (effective recipe, resolved frame, seed identity,
 * patch geometry, resolution, parity, evaluator/footprint/mip policies).
 */
import type { ResolvedMaterialFrame } from './material-frame';
import type { SolidWoodRecipe, Vec3 } from './solid-wood';
import {
	SOLID_WOOD_EVALUATOR_VERSION,
	SOLID_WOOD_FOOTPRINT_POLICY,
	SOLID_WOOD_ROUGHNESS_MAX,
	SOLID_WOOD_ROUGHNESS_MIN,
	deriveSolidWoodVariation,
	evaluateSolidWoodPoint,
	resolveSolidWoodSeedKey,
} from './solid-wood-eval';

function normZero(v: number): number {
	return v === 0 ? 0 : v;
}

/** How coarser levels are produced: every level re-evaluates the field at its own footprint. */
export const SOLID_WOOD_MIP_POLICY = 'per-level-reevaluation/1' as const;

/**
 * Deterministic canonical JSON: sorted keys, `-0` → `0`, non-finite refused.
 * The bake key is derived from this, never from caller-supplied labels.
 */
function canonicalJson(value: unknown): string {
	if (value === null) return 'null';
	if (typeof value === 'number') {
		if (!Number.isFinite(value))
			throw new Error('Solid-wood bake identity refuses non-finite numbers.');
		return JSON.stringify(normZero(value));
	}
	if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	if (typeof value === 'object') {
		const record = value as Record<string, unknown>;
		return `{${Object.keys(record)
			.filter((k) => record[k] !== undefined)
			.sort()
			.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`)
			.join(',')}}`;
	}
	throw new Error(`Solid-wood bake identity refuses ${typeof value}.`);
}

/**
 * Everything that determines a baked chain's bytes. The effective recipe
 * already carries Finish overrides (colour, palette, roughness); the resolved
 * frame carries cut, origin, axes, status and space; the seed key carries
 * shared-stock versus per-member identity.
 */
export type SolidWoodBakeIdentity = {
	readonly recipe: SolidWoodRecipe;
	readonly frame: ResolvedMaterialFrame;
	readonly seedKey: string | undefined;
	readonly effectiveSeed: number;
	readonly origin: Vec3;
	readonly uAxisMeters: Vec3;
	readonly vAxisMeters: Vec3;
	readonly normal: Vec3;
	readonly resolution: readonly [number, number];
	readonly transformParity: 1 | -1;
};

export function solidWoodBakeKey(identity: SolidWoodBakeIdentity): string {
	const f = identity.frame;
	return [
		SOLID_WOOD_EVALUATOR_VERSION,
		SOLID_WOOD_FOOTPRINT_POLICY,
		SOLID_WOOD_MIP_POLICY,
		canonicalJson({
			recipe: identity.recipe,
			frame: {
				originMeters: f.originMeters,
				radial: f.radial,
				tangential: f.tangential,
				fibre: f.fibre,
				invBasis: f.invBasis,
				space: f.space,
				sharedStockId: f.sharedStockId,
				status: f.status,
				fibreDefined: f.fibreDefined,
				rollDefined: f.rollDefined,
			},
			seedKey: identity.seedKey ?? null,
			effectiveSeed: identity.effectiveSeed >>> 0,
			origin: identity.origin,
			uAxisMeters: identity.uAxisMeters,
			vAxisMeters: identity.vAxisMeters,
			normal: identity.normal,
			resolution: identity.resolution,
			transformParity: identity.transformParity,
		}),
	].join('|');
}

export type SolidWoodMipLevel = {
	readonly level: number;
	readonly width: number;
	readonly height: number;
	readonly normal?: Vec3;
	/** FP32 linear RGBA (RGB + roughness in A). */
	readonly colorRoughness: Float32Array;
	/** FP32 slope moments per texel: [meanT, meanB, covTT, covBB, covTB]. */
	readonly slopeMoments: Float32Array;
	/** FP32 tangent frame per texel: [tx, ty, tz, handedness]. */
	readonly tangentFrame: Float32Array;
	/** FP32 tangent validity in [0, 1]. */
	readonly tangentValidity: Float32Array;
};

export type SolidWoodBakedMipChain = {
	readonly key: string;
	readonly levels: readonly SolidWoodMipLevel[];
};

export type BakeSolidWoodPatchInput = {
	/** The effective recipe (Finish overrides already applied). */
	readonly recipe: SolidWoodRecipe;
	readonly frame: ResolvedMaterialFrame;
	readonly memberKey?: string;
	readonly baseSize: number;
	readonly baseWidth?: number;
	readonly baseHeight?: number;
	readonly origin: Vec3;
	readonly uAxisMeters: Vec3;
	readonly vAxisMeters: Vec3;
	readonly normal: Vec3;
	readonly transformParity?: 1 | -1;
};

function normalizeVec3(v: Vec3): Vec3 {
	const len = Math.hypot(v[0], v[1], v[2]);
	if (!Number.isFinite(len) || len <= 1e-12) return [0, 1, 0];
	return [v[0] / len, v[1] / len, v[2] / len];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot3(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function bitangentFromNormalAndTangent(normal: Vec3, tangent: Vec3, handedness: number): Vec3 {
	const b = normalizeVec3(cross3(normal, tangent));
	return [b[0] * handedness, b[1] * handedness, b[2] * handedness];
}

/** Bake a planar patch of the 3D solid-wood field into a complete FP32 mip chain. */
export function bakeSolidWoodMipChain(input: BakeSolidWoodPatchInput): SolidWoodBakedMipChain {
	const seedKey = resolveSolidWoodSeedKey(input.frame, input.memberKey);
	const variation = deriveSolidWoodVariation(input.recipe, seedKey);
	let width = Math.max(1, input.baseWidth ?? input.baseSize);
	let height = Math.max(1, input.baseHeight ?? input.baseSize);
	const unitNormal = normalizeVec3(input.normal);
	const key = solidWoodBakeKey({
		recipe: input.recipe,
		frame: input.frame,
		seedKey,
		effectiveSeed: variation.effectiveSeed,
		origin: input.origin,
		uAxisMeters: input.uAxisMeters,
		vAxisMeters: input.vAxisMeters,
		normal: unitNormal,
		resolution: [width, height],
		transformParity: input.transformParity ?? 1,
	});

	const levels: SolidWoodMipLevel[] = [];
	let level = 0;
	for (;;) {
		const count = width * height;
		const colorRoughness = new Float32Array(count * 4);
		const slopeMoments = new Float32Array(count * 5);
		const tangentFrame = new Float32Array(count * 4);
		const tangentValidity = new Float32Array(count);

		const dPdx: Vec3 = [
			input.uAxisMeters[0] / width,
			input.uAxisMeters[1] / width,
			input.uAxisMeters[2] / width,
		];
		const dPdy: Vec3 = [
			input.vAxisMeters[0] / height,
			input.vAxisMeters[1] / height,
			input.vAxisMeters[2] / height,
		];

		for (let y = 0; y < height; y += 1) {
			const v = (y + 0.5) / height;
			for (let x = 0; x < width; x += 1) {
				const u = (x + 0.5) / width;
				const idx = y * width + x;
				const pos: Vec3 = [
					input.origin[0] + input.uAxisMeters[0] * u + input.vAxisMeters[0] * v,
					input.origin[1] + input.uAxisMeters[1] * u + input.vAxisMeters[1] * v,
					input.origin[2] + input.uAxisMeters[2] * u + input.vAxisMeters[2] * v,
				];
				const evaluated = evaluateSolidWoodPoint({
					recipe: input.recipe,
					frame: input.frame,
					variation,
					position: pos,
					normal: unitNormal,
					dPdx,
					dPdy,
					transformParity: input.transformParity,
				});
				colorRoughness[idx * 4] = evaluated.colorLinear[0];
				colorRoughness[idx * 4 + 1] = evaluated.colorLinear[1];
				colorRoughness[idx * 4 + 2] = evaluated.colorLinear[2];
				colorRoughness[idx * 4 + 3] = evaluated.roughness;

				slopeMoments[idx * 5] = evaluated.slopeMean[0];
				slopeMoments[idx * 5 + 1] = evaluated.slopeMean[1];
				slopeMoments[idx * 5 + 2] = evaluated.slopeCovariance[0];
				slopeMoments[idx * 5 + 3] = evaluated.slopeCovariance[1];
				slopeMoments[idx * 5 + 4] = evaluated.slopeCovariance[2];

				tangentFrame[idx * 4] = evaluated.tangent[0];
				tangentFrame[idx * 4 + 1] = evaluated.tangent[1];
				tangentFrame[idx * 4 + 2] = evaluated.tangent[2];
				tangentFrame[idx * 4 + 3] = evaluated.handedness;

				tangentValidity[idx] = evaluated.tangentValidity;
			}
		}
		levels.push({
			level,
			width,
			height,
			normal: unitNormal,
			colorRoughness,
			slopeMoments,
			tangentFrame,
			tangentValidity,
		});
		if (width === 1 && height === 1) break;
		width = Math.max(1, Math.floor(width / 2));
		height = Math.max(1, Math.floor(height / 2));
		level += 1;
	}
	return { key, levels };
}

/**
 * Area-weighted downsample using tangent-frame alignment and the parallel-axis
 * theorem for slope covariance (`Cov_parent = mean(J Cov_child J^T) + Cov(mean_child)`),
 * supporting arbitrary even, odd, and rectangular dimensions.
 */
export function downsampleSlopeMomentLevel(
	child: SolidWoodMipLevel,
	normalOverride?: Vec3,
): SolidWoodMipLevel {
	const w = Math.max(1, Math.floor(child.width / 2));
	const h = Math.max(1, Math.floor(child.height / 2));
	const count = w * h;
	const colorRoughness = new Float32Array(count * 4);
	const slopeMoments = new Float32Array(count * 5);
	const tangentFrame = new Float32Array(count * 4);
	const tangentValidity = new Float32Array(count);
	const resolvedNormal = normalOverride
		? normalizeVec3(normalOverride)
		: child.normal
			? normalizeVec3(child.normal)
			: null;

	const scaleX = child.width / w;
	const scaleY = child.height / h;

	for (let y = 0; y < h; y += 1) {
		const fy0 = y * scaleY;
		const fy1 = (y + 1) * scaleY;
		const iyStart = Math.max(0, Math.floor(fy0));
		const iyEnd = Math.min(child.height - 1, Math.ceil(fy1) - 1);

		for (let x = 0; x < w; x += 1) {
			const fx0 = x * scaleX;
			const fx1 = (x + 1) * scaleX;
			const ixStart = Math.max(0, Math.floor(fx0));
			const ixEnd = Math.min(child.width - 1, Math.ceil(fx1) - 1);

			const samples: { readonly idx: number; readonly weight: number }[] = [];
			let totalWeight = 0;
			for (let cy = iyStart; cy <= iyEnd; cy += 1) {
				const wy = Math.min(fy1, cy + 1) - Math.max(fy0, cy);
				if (wy <= 0) continue;
				for (let cx = ixStart; cx <= ixEnd; cx += 1) {
					const wx = Math.min(fx1, cx + 1) - Math.max(fx0, cx);
					if (wx <= 0) continue;
					const weight = wx * wy;
					samples.push({ idx: cy * child.width + cx, weight });
					totalWeight += weight;
				}
			}
			const normFactor = totalWeight > 0 ? 1 / totalWeight : 1;

			let r = 0;
			let g = 0;
			let b = 0;
			let meanR4 = 0;
			let tx = 0;
			let ty = 0;
			let tz = 0;
			let tv = 0;
			let hSum = 0;
			for (const s of samples) {
				const nw = s.weight * normFactor;
				const c = s.idx;
				r += child.colorRoughness[c * 4]! * nw;
				g += child.colorRoughness[c * 4 + 1]! * nw;
				b += child.colorRoughness[c * 4 + 2]! * nw;
				const rc = child.colorRoughness[c * 4 + 3]!;
				meanR4 += rc * rc * rc * rc * nw;
				tx += child.tangentFrame[c * 4]! * nw;
				ty += child.tangentFrame[c * 4 + 1]! * nw;
				tz += child.tangentFrame[c * 4 + 2]! * nw;
				hSum += child.tangentFrame[c * 4 + 3]! * nw;
				tv += child.tangentValidity[c]! * nw;
			}
			const pHandedness: 1 | -1 = hSum < 0 ? -1 : 1;
			const firstIdx = samples[0]?.idx ?? 0;
			const rawTan: Vec3 = [tx, ty, tz];
			const fallbackTan: Vec3 = [
				child.tangentFrame[firstIdx * 4]!,
				child.tangentFrame[firstIdx * 4 + 1]!,
				child.tangentFrame[firstIdx * 4 + 2]!,
			];
			const roughTan = Math.hypot(rawTan[0], rawTan[1], rawTan[2]) > 1e-8 ? rawTan : fallbackTan;
			const sampleNormal: Vec3 =
				resolvedNormal ??
				(() => {
					const seed: Vec3 = Math.abs(roughTan[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
					return normalizeVec3(cross3(roughTan, cross3(seed, roughTan)));
				})();
			// Project parent tangent perpendicular to the resolved surface normal.
			const projCoeff = dot3(roughTan, sampleNormal);
			const parentT = normalizeVec3([
				roughTan[0] - sampleNormal[0] * projCoeff,
				roughTan[1] - sampleNormal[1] * projCoeff,
				roughTan[2] - sampleNormal[2] * projCoeff,
			]);
			const parentB = bitangentFromNormalAndTangent(sampleNormal, parentT, pHandedness);

			const aligned: {
				readonly w: number;
				readonly mT: number;
				readonly mB: number;
				readonly cTT: number;
				readonly cBB: number;
				readonly cTB: number;
			}[] = [];
			let meanT = 0;
			let meanB = 0;
			for (const s of samples) {
				const nw = s.weight * normFactor;
				const c = s.idx;
				const cRawT: Vec3 = [
					child.tangentFrame[c * 4]!,
					child.tangentFrame[c * 4 + 1]!,
					child.tangentFrame[c * 4 + 2]!,
				];
				const cDotN = dot3(cRawT, sampleNormal);
				const cT = normalizeVec3([
					cRawT[0] - sampleNormal[0] * cDotN,
					cRawT[1] - sampleNormal[1] * cDotN,
					cRawT[2] - sampleNormal[2] * cDotN,
				]);
				const cHanded = child.tangentFrame[c * 4 + 3]! < 0 ? -1 : 1;
				const cB = bitangentFromNormalAndTangent(sampleNormal, cT, cHanded);

				const j00 = dot3(cT, parentT);
				const j01 = dot3(cB, parentT);
				const j10 = dot3(cT, parentB);
				const j11 = dot3(cB, parentB);

				const cmT = child.slopeMoments[c * 5]!;
				const cmB = child.slopeMoments[c * 5 + 1]!;
				const ccTT = child.slopeMoments[c * 5 + 2]!;
				const ccBB = child.slopeMoments[c * 5 + 3]!;
				const ccTB = child.slopeMoments[c * 5 + 4]!;

				const mT = j00 * cmT + j01 * cmB;
				const mB = j10 * cmT + j11 * cmB;
				const cTT = j00 * j00 * ccTT + 2 * j00 * j01 * ccTB + j01 * j01 * ccBB;
				const cBB = j10 * j10 * ccTT + 2 * j10 * j11 * ccTB + j11 * j11 * ccBB;
				const cTB = j00 * j10 * ccTT + (j00 * j11 + j01 * j10) * ccTB + j01 * j11 * ccBB;

				meanT += mT * nw;
				meanB += mB * nw;
				aligned.push({ w: nw, mT, mB, cTT, cBB, cTB });
			}

			let covTT = 0;
			let covBB = 0;
			let covTB = 0;
			let betweenVar = 0;
			for (const a of aligned) {
				const dT = a.mT - meanT;
				const dB = a.mB - meanB;
				covTT += (a.cTT + dT * dT) * a.w;
				covBB += (a.cBB + dB * dB) * a.w;
				covTB += (a.cTB + dT * dB) * a.w;
				betweenVar += (dT * dT + dB * dB) * a.w;
			}

			const outIdx = y * w + x;
			const roughEff = Math.max(
				SOLID_WOOD_ROUGHNESS_MIN,
				Math.min(
					SOLID_WOOD_ROUGHNESS_MAX,
					Math.pow(Math.max(0, Math.min(1, meanR4 + betweenVar)), 0.25),
				),
			);
			colorRoughness[outIdx * 4] = r;
			colorRoughness[outIdx * 4 + 1] = g;
			colorRoughness[outIdx * 4 + 2] = b;
			colorRoughness[outIdx * 4 + 3] = roughEff;
			slopeMoments[outIdx * 5] = meanT;
			slopeMoments[outIdx * 5 + 1] = meanB;
			slopeMoments[outIdx * 5 + 2] = covTT;
			slopeMoments[outIdx * 5 + 3] = covBB;
			slopeMoments[outIdx * 5 + 4] = covTB;
			tangentFrame[outIdx * 4] = parentT[0];
			tangentFrame[outIdx * 4 + 1] = parentT[1];
			tangentFrame[outIdx * 4 + 2] = parentT[2];
			tangentFrame[outIdx * 4 + 3] = pHandedness;
			tangentValidity[outIdx] = tv;
		}
	}
	return {
		level: child.level + 1,
		width: w,
		height: h,
		...(resolvedNormal === null ? {} : { normal: resolvedNormal }),
		colorRoughness,
		slopeMoments,
		tangentFrame,
		tangentValidity,
	};
}
