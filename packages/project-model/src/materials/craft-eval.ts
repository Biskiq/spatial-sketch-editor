/**
 * C2 · Point evaluation of a `craft-surface/v1` recipe: the shading frame and
 * the closed lobe description (`CraftBsdf`) at one surface point, shared by
 * the CPU qualification, the raster plan's parity probes and future
 * directional transport.
 *
 * - The fabrication tangent is the C1 tangent field: the frame's fibre axis
 *   (or the ring circumference for `circumferential`) projected onto the
 *   surface, with C1's validity ramp falling to an isotropic limit when the
 *   axis meets the surface head-on. Timber reads its wood's own field.
 * - A negative anisotropy rotates the widened axis by π/2 (`swap`).
 * - Timber scales the wood's own anisotropy weight by `|anisotropy|`; its
 *   colour, roughness and grain normal come from `evaluateSolidWoodPoint`.
 * - Cloth evaluates the filtered weave at stock coordinates: `u` along the
 *   fibre axis and `v` along whichever cross axis lies in the surface (exact
 *   for planar panels, a documented approximation on curved ones).
 */
import { saturation, wetBsdf } from './wet';
import { type CraftBaseComponent, type CraftBsdf, type Rgb } from './craft-bsdf';
import { weaveWeights, type WeaveWeights } from './craft-weave';
import {
	CRAFT_CLOTH_GAP_SHADE,
	CRAFT_CLOTH_IOR,
	type CraftClothSubstrate,
	type CraftSurfaceRecipe,
} from './craft-surface';
import type { ResolvedMaterialFrame } from './material-frame';
import {
	evaluateSolidWoodPoint,
	evaluateSolidWoodTangent,
	type SolidWoodBevelShape,
	type SolidWoodVariationState,
} from './solid-wood-eval';
import type { Vec3 } from './solid-wood';

/** The dielectric index of a timber surface beneath any coat. */
export const CRAFT_TIMBER_IOR = 1.5;

export type CraftEvalInput = {
	readonly precipitation?: number;
	readonly exposure?: number;
	readonly recipe: CraftSurfaceRecipe;
	/** The resolved frame of `recipe.frame` (or of the wood's stock frame for timber). */
	readonly frame: ResolvedMaterialFrame;
	/** Timber only: the C1 per-member variation state. */
	readonly variation?: SolidWoodVariationState;
	readonly position: Vec3;
	readonly normal: Vec3;
	readonly dPdx: Vec3;
	readonly dPdy: Vec3;
	readonly transformParity?: 1 | -1;
	readonly bevelShape?: SolidWoodBevelShape;
};

export type CraftEvalResult = {
	/** The unperturbed surface normal (`unit(input.normal)`): the transport's visibility hemisphere. */
	readonly geometricNormal: Vec3;
	/** The shading normal (timber's grain/bevel perturbation; otherwise the geometric normal). */
	readonly normal: Vec3;
	readonly tangent: Vec3;
	readonly bitangent: Vec3;
	/** The unsigned anisotropy actually applied (after the tangent validity ramp). */
	readonly anisotropy: number;
	readonly bsdf: CraftBsdf;
	/** Cloth only: the filtered weave weights. */
	readonly weave?: WeaveWeights;
};

const ZERO_VARIATION: SolidWoodVariationState = {
	effectiveSeed: 0,
	phaseOffset: 0,
	colorShift: 0,
	roughnessShift: 0,
	noiseOffset: [0, 0, 0],
};

function stock(frame: ResolvedMaterialFrame, v: Vec3): Vec3 {
	const m = frame.invBasis;
	return [
		m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
		m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
		m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
	];
}

function sub(a: Vec3, b: Vec3): Vec3 {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function unit(v: Vec3): Vec3 {
	const len = Math.hypot(v[0], v[1], v[2]);
	return len > 1e-12 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 1];
}

function absDot(a: Vec3, b: Vec3): number {
	return Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
}

/** Which stock axis the weave `v` coordinate follows on a surface with normal `n`. */
export function weaveCrossAxis(frame: ResolvedMaterialFrame, normal: Vec3): 0 | 1 {
	return absDot(normal, unit(frame.radial)) >= absDot(normal, unit(frame.tangential)) ? 1 : 0;
}

/** The mean shaded colour of a weave gap. */
export function clothGapColor(substrate: CraftClothSubstrate): Rgb {
	return [0, 1, 2].map(
		(c) => CRAFT_CLOTH_GAP_SHADE * 0.5 * (substrate.warpColor[c]! + substrate.weftColor[c]!),
	) as unknown as Rgb;
}

function clothWeave(input: CraftEvalInput, substrate: CraftClothSubstrate): WeaveWeights {
	const frame = input.frame;
	const q = stock(frame, sub(input.position, frame.originMeters));
	const qx = stock(frame, input.dPdx);
	const qy = stock(frame, input.dPdy);
	const cross = weaveCrossAxis(frame, unit(input.normal));
	return weaveWeights(
		q[2],
		q[cross],
		Math.abs(qx[2]) + Math.abs(qy[2]),
		Math.abs(qx[cross]) + Math.abs(qy[cross]),
		substrate.pitchMeters,
		substrate.coverage,
	);
}

function coatAndSheen(recipe: CraftSurfaceRecipe): Pick<CraftBsdf, 'coat' | 'sheen'> {
	return {
		...(recipe.coat === undefined ? {} : { coat: recipe.coat }),
		...(recipe.sheen === undefined ? {} : { sheen: recipe.sheen }),
	};
}

/** Evaluate one craft surface point. */
export function evaluateCraftPoint(input: CraftEvalInput): CraftEvalResult {
	const dry = dryPoint(input);
	const w = input.recipe.wettable;
	return w
		? {
				...dry,
				bsdf: wetBsdf(dry.bsdf, w, saturation(w, input.precipitation ?? 0, input.exposure ?? 0)),
			}
		: dry;
}
function dryPoint(input: CraftEvalInput): CraftEvalResult {
	const { recipe, frame } = input;
	const parity = input.transformParity ?? 1;
	const substrate = recipe.substrate;
	const swap = recipe.anisotropy < 0;
	const strength = Math.abs(recipe.anisotropy);

	if (substrate.kind === 'timber') {
		const wood = evaluateSolidWoodPoint({
			recipe: substrate.wood,
			frame,
			variation: input.variation ?? ZERO_VARIATION,
			position: input.position,
			normal: input.normal,
			dPdx: input.dPdx,
			dPdy: input.dPdy,
			transformParity: parity,
			...(input.bevelShape === undefined ? {} : { bevelShape: input.bevelShape }),
		});
		const anisotropy = strength * wood.anisotropyWeight;
		return {
			geometricNormal: unit(input.normal),
			normal: wood.normal,
			tangent: wood.tangent,
			bitangent: wood.bitangent,
			anisotropy,
			bsdf: {
				base: [
					{
						kind: 'dielectric',
						weight: 1,
						diffuse: wood.colorLinear,
						eta: CRAFT_TIMBER_IOR,
						lobe: { roughness: wood.roughness, anisotropy, swap },
					},
				],
				...coatAndSheen(recipe),
			},
		};
	}

	const normal = unit(input.normal);
	const q = stock(frame, sub(input.position, frame.originMeters));
	const tangentField = evaluateSolidWoodTangent(
		recipe.tangent === 'circumferential' ? 'circumferential' : 'wood-fibre',
		1,
		frame.fibreUnit,
		q,
		normal,
		parity,
		frame.radial,
		frame.tangential,
	);
	const anisotropy = strength * tangentField.validity;
	const roughness = recipe.roughness ?? 0.5;
	const lobe = { roughness, anisotropy, swap };
	let base: CraftBaseComponent[];
	let weave: WeaveWeights | undefined;
	switch (substrate.kind) {
		case 'ceramic':
			base = [
				{ kind: 'dielectric', weight: 1, diffuse: substrate.color, eta: substrate.ior, lobe },
			];
			break;
		case 'metal':
			base = [{ kind: 'conductor', weight: 1, f0: substrate.f0, lobe }];
			break;
		case 'cloth': {
			weave = clothWeave(input, substrate);
			base = [
				{
					kind: 'dielectric',
					weight: weave.warp,
					diffuse: substrate.warpColor,
					eta: CRAFT_CLOTH_IOR,
					lobe,
				},
				{
					kind: 'dielectric',
					weight: weave.weft,
					diffuse: substrate.weftColor,
					eta: CRAFT_CLOTH_IOR,
					lobe: { roughness, anisotropy, swap: !swap },
				},
				{ kind: 'lambert', weight: weave.gap, diffuse: clothGapColor(substrate) },
			];
			break;
		}
	}
	return {
		geometricNormal: normal,
		normal,
		tangent: tangentField.tangent,
		bitangent: tangentField.bitangent,
		anisotropy,
		bsdf: { base, ...coatAndSheen(recipe) },
		...(weave === undefined ? {} : { weave }),
	};
}

/**
 * Express a world direction in the local shading frame of an evaluated point.
 * This is the raw shading frame: transport goes through `craft-transport.ts`,
 * which applies the geometric-normal rejection and the grazing rule.
 */
export function toShadingFrame(
	result: CraftEvalResult,
	w: Vec3,
): readonly [number, number, number] {
	const t = result.tangent;
	const n = result.normal;
	// Re-orthonormalise the bitangent against the (possibly perturbed) normal.
	const b = unit([n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]]);
	const tt = unit([
		b[1] * n[2] - b[2] * n[1],
		b[2] * n[0] - b[0] * n[2],
		b[0] * n[1] - b[1] * n[0],
	]);
	return [
		w[0] * tt[0] + w[1] * tt[1] + w[2] * tt[2],
		w[0] * b[0] + w[1] * b[1] + w[2] * b[2],
		w[0] * n[0] + w[1] * n[1] + w[2] * n[2],
	];
}
