/**
 * C1 · Solid-wood mip derivative baker and cache identity.
 *
 * Produces FP32 mip levels storing linear colour, roughness, normal slope
 * moments (mean + covariance in the local tangent frame), and tangent
 * axis/handedness/validity, keyed by source, assigned frame, scale, seed,
 * evaluator and footprint policy.
 */
import type { ResolvedMaterialFrame } from './material-frame';
import type { SolidWoodRecipe, Vec3 } from './solid-wood';
import {
	SOLID_WOOD_EVALUATOR_VERSION,
	SOLID_WOOD_FOOTPRINT_POLICY,
	deriveSolidWoodVariation,
	evaluateSolidWoodPoint,
} from './solid-wood-eval';

export type SolidWoodBakeKeyInput = {
	readonly sourceHash: string;
	readonly assignedFrameKey: string;
	readonly scale: Vec3;
	readonly effectiveSeed: number;
	readonly evaluator?: string;
	readonly footprintPolicy?: string;
};

export function solidWoodBakeKey(input: SolidWoodBakeKeyInput): string {
	return [
		input.sourceHash,
		input.assignedFrameKey,
		input.scale.join(','),
		input.effectiveSeed >>> 0,
		input.evaluator ?? SOLID_WOOD_EVALUATOR_VERSION,
		input.footprintPolicy ?? SOLID_WOOD_FOOTPRINT_POLICY,
	].join('|');
}

export type SolidWoodMipLevel = {
	readonly level: number;
	readonly width: number;
	readonly height: number;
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
	readonly sourceHash: string;
	readonly assignedFrameKey: string;
	readonly recipe: SolidWoodRecipe;
	readonly frame: ResolvedMaterialFrame;
	readonly memberKey?: string;
	readonly baseSize: number;
	readonly origin: Vec3;
	readonly uAxisMeters: Vec3;
	readonly vAxisMeters: Vec3;
	readonly normal: Vec3;
	readonly transformParity?: 1 | -1;
};

/** Bake a planar patch of the 3D solid-wood field into a complete FP32 mip chain. */
export function bakeSolidWoodMipChain(input: BakeSolidWoodPatchInput): SolidWoodBakedMipChain {
	const variation = deriveSolidWoodVariation(input.recipe, input.memberKey);
	const uLen = Math.hypot(input.uAxisMeters[0], input.uAxisMeters[1], input.uAxisMeters[2]);
	const vLen = Math.hypot(input.vAxisMeters[0], input.vAxisMeters[1], input.vAxisMeters[2]);
	const key = solidWoodBakeKey({
		sourceHash: input.sourceHash,
		assignedFrameKey: input.assignedFrameKey,
		scale: [uLen, vLen, 1],
		effectiveSeed: variation.effectiveSeed,
	});

	const levels: SolidWoodMipLevel[] = [];
	let size = Math.max(1, input.baseSize);
	let level = 0;
	while (size >= 1) {
		const count = size * size;
		const colorRoughness = new Float32Array(count * 4);
		const slopeMoments = new Float32Array(count * 5);
		const tangentFrame = new Float32Array(count * 4);
		const tangentValidity = new Float32Array(count);

		const dPdx: Vec3 = [
			input.uAxisMeters[0] / size,
			input.uAxisMeters[1] / size,
			input.uAxisMeters[2] / size,
		];
		const dPdy: Vec3 = [
			input.vAxisMeters[0] / size,
			input.vAxisMeters[1] / size,
			input.vAxisMeters[2] / size,
		];

		for (let y = 0; y < size; y += 1) {
			const v = (y + 0.5) / size;
			for (let x = 0; x < size; x += 1) {
				const u = (x + 0.5) / size;
				const idx = y * size + x;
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
					normal: input.normal,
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
			width: size,
			height: size,
			colorRoughness,
			slopeMoments,
			tangentFrame,
			tangentValidity,
		});
		if (size === 1) break;
		size = Math.max(1, Math.floor(size / 2));
		level += 1;
	}
	return { key, levels };
}

/**
 * Box-downsample a 2x2 texel block using the parallel-axis theorem for slope
 * covariance (`Cov_parent = mean(Cov_child) + Cov(mean_child)`), used to
 * validate analytic mip levels against supersampled references.
 */
export function downsampleSlopeMomentLevel(child: SolidWoodMipLevel): SolidWoodMipLevel {
	const w = Math.max(1, Math.floor(child.width / 2));
	const h = Math.max(1, Math.floor(child.height / 2));
	const count = w * h;
	const colorRoughness = new Float32Array(count * 4);
	const slopeMoments = new Float32Array(count * 5);
	const tangentFrame = new Float32Array(count * 4);
	const tangentValidity = new Float32Array(count);

	for (let y = 0; y < h; y += 1) {
		for (let x = 0; x < w; x += 1) {
			const idx = y * w + x;
			let r = 0;
			let g = 0;
			let b = 0;
			let rough = 0;
			let mT = 0;
			let mB = 0;
			let cTT = 0;
			let cBB = 0;
			let cTB = 0;
			let tx = 0;
			let ty = 0;
			let tz = 0;
			let tv = 0;
			const children = [
				y * 2 * child.width + x * 2,
				y * 2 * child.width + x * 2 + 1,
				(y * 2 + 1) * child.width + x * 2,
				(y * 2 + 1) * child.width + x * 2 + 1,
			];
			for (const c of children) {
				r += child.colorRoughness[c * 4]!;
				g += child.colorRoughness[c * 4 + 1]!;
				b += child.colorRoughness[c * 4 + 2]!;
				rough += child.colorRoughness[c * 4 + 3]!;
				mT += child.slopeMoments[c * 5]!;
				mB += child.slopeMoments[c * 5 + 1]!;
				cTT += child.slopeMoments[c * 5 + 2]!;
				cBB += child.slopeMoments[c * 5 + 3]!;
				cTB += child.slopeMoments[c * 5 + 4]!;
				tx += child.tangentFrame[c * 4]!;
				ty += child.tangentFrame[c * 4 + 1]!;
				tz += child.tangentFrame[c * 4 + 2]!;
				tv += child.tangentValidity[c]!;
			}
			r *= 0.25;
			g *= 0.25;
			b *= 0.25;
			rough *= 0.25;
			mT *= 0.25;
			mB *= 0.25;
			cTT *= 0.25;
			cBB *= 0.25;
			cTB *= 0.25;
			let varT = 0;
			let varB = 0;
			let covTB = 0;
			for (const c of children) {
				const dT = child.slopeMoments[c * 5]! - mT;
				const dB = child.slopeMoments[c * 5 + 1]! - mB;
				varT += dT * dT;
				varB += dB * dB;
				covTB += dT * dB;
			}
			colorRoughness[idx * 4] = r;
			colorRoughness[idx * 4 + 1] = g;
			colorRoughness[idx * 4 + 2] = b;
			colorRoughness[idx * 4 + 3] = rough;
			slopeMoments[idx * 5] = mT;
			slopeMoments[idx * 5 + 1] = mB;
			slopeMoments[idx * 5 + 2] = cTT + varT * 0.25;
			slopeMoments[idx * 5 + 3] = cBB + varB * 0.25;
			slopeMoments[idx * 5 + 4] = cTB + covTB * 0.25;
			const tLen = Math.hypot(tx, ty, tz) || 1;
			tangentFrame[idx * 4] = tx / tLen;
			tangentFrame[idx * 4 + 1] = ty / tLen;
			tangentFrame[idx * 4 + 2] = tz / tLen;
			tangentFrame[idx * 4 + 3] = child.tangentFrame[children[0]! * 4 + 3]!;
			tangentValidity[idx] = tv * 0.25;
		}
	}
	return {
		level: child.level + 1,
		width: w,
		height: h,
		colorRoughness,
		slopeMoments,
		tangentFrame,
		tangentValidity,
	};
}
