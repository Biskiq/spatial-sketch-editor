/**
 * LF6 capture variants: the radiance a World surface leaves toward every
 * direction after exactly one diffuse reflection of LF5 direct sky and the
 * punctual sources (sun, moon and practicals).
 *
 * A variant is a renderer-owned optical pass, never a World material lease. It
 * shares the display material's albedo graph (colour, maps, vertex and instance
 * colour, metalness) but replaces every lighting term with a view-independent
 * Lambert lobe, so a texel captured from one site is the radiance any other
 * receiver sees at that point. Emission, environment maps, LF3 reflections,
 * fog, clipping and any earlier LF6 publication are excluded by construction.
 *
 * Physical hits keep the display's diffuse energy. three.js scales its diffuse
 * by what the specular interface lets through, which depends on the view; the
 * capture uses that factor averaged over the outgoing flux (cosine-weighted
 * views), so the captured lobe leaves exactly the display's diffuse exitance:
 *   direct    1 − F̄(μ_l),  F̄ = f0 + (f90 − f0)·S(μ_l),
 *             S(μ) = (1/π)∫(1 − v·h)^5 cos θ_v dω_v ≈ 0.028 (1 − μ)^2.5
 *   indirect  1 − ∫ (FssEss + Fms·Ems)(μ_v) 2μ_v dμ_v over three.js's DFG table
 *   clearcoat 1 − c (0.04 + 0.96/21), the flux mean of its Schlick term.
 * Sheen, iridescence, retroreflection and rough-diffuse (EON) change the
 * diffuse lobe itself; those materials are unqualified and capture black.
 */
import { DoubleSide, FrontSide, type Material } from 'three';
import {
	attribute,
	BRDF_Lambert as lambert,
	clearcoat,
	DFGLUT,
	diffuseColor,
	diffuseContribution,
	float,
	normalView,
	roughness,
	specularColor,
	specularF90,
	vec3,
	vec4,
} from 'three/tsl';
import {
	LightingModel,
	MeshBasicNodeMaterial,
	MeshPhysicalNodeMaterial,
	MeshStandardNodeMaterial,
	type LightingNode,
	type MeshLambertNodeMaterial,
	type Node,
} from 'three/webgpu';

import {
	applyExactSurface,
	clearExactSurface,
	exactSurfaceOf,
	type SurfaceProxy,
} from '../resources/exact-surface-material';

type Bindable = MeshStandardNodeMaterial | MeshLambertNodeMaterial;
type Builder = Parameters<LightingNode['setup']>[0];
type Context = {
	irradiance: Node<'vec3'>;
	ambientOcclusion: Node<'float'>;
	reflectedLight: {
		directDiffuse: Node<'vec3'>;
		indirectDiffuse: Node<'vec3'>;
	};
};

/** Four-point Gauss–Legendre on μ ∈ [0, 1] for ∫ f(μ) 2μ dμ: `[μ, weight]`. */
export const FLUX_NODES = [
	[0.0694318442, 0.3478548451],
	[0.3300094782, 0.6521451549],
	[0.6699905218, 0.6521451549],
	[0.9305681558, 0.3478548451],
].map(([mu, weight]) => [mu!, mu! * weight!] as const);
/** Flux mean of the clearcoat's Schlick term: 0.04 + 0.96·∫(1 − μ)^5 2μ dμ. */
export const CLEARCOAT_FLUX_FRESNEL = 0.04 + 0.96 / 21;

/** S(μ) ≈ GRAZING_SCALE (1 − μ)^GRAZING_POWER, within 6e-4 of the integral. */
export const GRAZING_SCALE = 0.028;
export const GRAZING_POWER = 2.5;

/**
 * Hit-point attributes (see bounce-hits): the output texel in clip space, the
 * geometric normal on the side the ray arrived from (a point has no
 * derivatives), and the surface-chart range of the hit's mesh.
 */
export const HIT_CLIP = 'lf6HitClip';
export const HIT_FACING = 'lf6HitFacing';
export const HIT_CHARTS = 'lf6HitCharts';

type Fresnel = { readonly physical: boolean; readonly clearcoat: boolean };

class DiffuseCaptureModel extends LightingModel {
	constructor(private readonly fresnel: Fresnel) {
		super();
	}

	/** Albedo over pi: the Lambert lobe of the display's diffuse response. */
	private lobe(): Node<'vec3'> {
		const albedo = this.fresnel.physical ? diffuseContribution : diffuseColor.rgb;
		const lobe = (lambert as unknown as (input: { diffuseColor: unknown }) => Node<'vec3'>)({
			diffuseColor: albedo,
		});
		if (!this.fresnel.clearcoat) return lobe;
		return lobe.mul((clearcoat as Node<'float'>).mul(CLEARCOAT_FLUX_FRESNEL).oneMinus());
	}

	direct(input: Parameters<LightingModel['direct']>[0]) {
		const { lightDirection, lightColor, reflectedLight } = input as unknown as {
			lightDirection: Node<'vec3'>;
			lightColor: Node<'vec3'>;
			reflectedLight: Context['reflectedLight'];
		};
		const cosine = (normalView as Node<'vec3'>).dot(lightDirection).clamp();
		let lobe = this.lobe();
		if (this.fresnel.physical) {
			const f0 = specularColor as unknown as Node<'vec3'>;
			const f90 = specularF90 as Node<'float'>;
			const grazing = cosine.oneMinus().pow(GRAZING_POWER).mul(GRAZING_SCALE);
			lobe = lobe.mul(f0.add(vec3(f90).sub(f0).mul(grazing)).oneMinus());
		}
		reflectedLight.directDiffuse.addAssign(lightColor.mul(cosine).mul(lobe));
	}

	indirect(builder: Builder) {
		const { irradiance, ambientOcclusion, reflectedLight } = builder.context as unknown as Context;
		let lobe = this.lobe();
		if (this.fresnel.physical) {
			const f0 = specularColor as unknown as Node<'vec3'>;
			const f90 = vec3(specularF90 as Node<'float'>);
			const favg = f0.add(f0.oneMinus().mul(1 / 21));
			let scattered: Node<'vec3'> = vec3(0);
			for (const [mu, weight] of FLUX_NODES) {
				const dfg = (DFGLUT as unknown as (input: unknown) => Node<'vec2'>)({
					roughness,
					dotNV: float(mu),
				});
				const single = f0.mul(dfg.x).add(f90.mul(dfg.y));
				const ems = dfg.x.add(dfg.y).oneMinus();
				const multiple = single.mul(favg).div(favg.mul(ems).oneMinus());
				scattered = scattered.add(single.add(multiple.mul(ems)).mul(weight));
			}
			lobe = lobe.mul(scattered.oneMinus());
		}
		reflectedLight.indirectDiffuse.addAssign(irradiance.mul(lobe).mul(ambientOcclusion));
	}
}

/**
 * Whether a material carries a procedural 3D reflectance field (C1 solid wood;
 * C2 timber and woven cloth) that no LF6 hit or site evaluator reproduces yet.
 * C2 ceramic and metal are uniform: their diffuse is r187's physical lobe,
 * which the capture model already qualifies, so they are not procedural.
 */
export function proceduralReflectance(material: Material): boolean {
	const userData = material.userData as
		| { solidWoodProfile?: unknown; craftSubstrate?: unknown }
		| undefined;
	if (userData?.solidWoodProfile !== undefined) return true;
	return userData?.craftSubstrate === 'timber' || userData?.craftSubstrate === 'cloth';
}

/** Physical extensions and procedural 3D families without LF6 hit/site evaluators capture black. */
export function diffuseQualified(material: Material): boolean {
	if (proceduralReflectance(material)) return false;
	if (!(material instanceof MeshPhysicalNodeMaterial)) return true;
	return !(
		material.useSheen ||
		material.useIridescence ||
		material.useDiffuseRoughness ||
		(material as { useRetroreflection?: boolean }).useRetroreflection
	);
}

/**
 * `hit` builds the same lobe for hit points: one point per output texel, its
 * shading attributes interpolated from the hit primitive and its normal
 * already on the arrival side, so neither face flip nor derivatives apply.
 */
export function createCaptureVariant(
	material: Bindable,
	environment: (prior: null, physical: boolean) => LightingNode,
	hit = false,
): Material | null {
	if (!diffuseQualified(material)) return null;
	const physical = material instanceof MeshStandardNodeMaterial;
	const fresnel = {
		physical,
		clearcoat: material instanceof MeshPhysicalNodeMaterial && material.useClearcoat,
	};
	const variant = material.clone() as Bindable & {
		maskNode?: unknown;
		maskShadowNode?: unknown;
	};
	variant.name = `${material.name}|lf6-capture`;
	// Both faces cast: three.js's default casts only back faces, so a thin
	// wall's Sun-side face is absent and receivers touching the far face read
	// lit through it. CAPTURE_NORMAL_BIAS keeps lit faces from self-shadowing.
	variant.shadowSide = DoubleSide;
	// LF5 coverage is two-sided; every hit it records needs a radiance.
	variant.side = DoubleSide;
	variant.fog = false;
	variant.clippingPlanes = null;
	variant.maskNode = null;
	variant.maskShadowNode = null;
	variant.emissiveNode = vec3(0);
	variant.envNode = null;
	variant.lightsNode = null;
	variant.setupEnvironment = () => environment(null, physical) as never;
	variant.setupLightingModel = () => new DiffuseCaptureModel(fresnel) as never;
	const exact = exactSurfaceOf(material);
	if (hit) {
		if (exact !== null) clearExactSurface(variant);
		variant.name = `${material.name}|lf6-hit`;
		variant.side = FrontSide;
		variant.flatShading = false;
		// Each point writes its own output texel. The clip override replaces
		// only the projection: a `vertexNode` would make three.js rebuild the
		// fragment's view position from that synthetic clip, which breaks every
		// positional light's vector.
		const clip = vec4(attribute(HIT_CLIP, 'vec2'), 0, 1);
		(variant as unknown as { setupModelViewProjection: () => unknown }).setupModelViewProjection =
			() => clip;
		const key = variant.customProgramCacheKey.bind(variant);
		variant.customProgramCacheKey = () => `${key()}|lf6-hit`;
	} else if (exact !== null) applyExactSurface(variant, exact);
	return variant;
}

/** Unqualified participants still occlude; they contribute no reflected light. */
export function createBlackCapture(exact: SurfaceProxy | null = null): MeshBasicNodeMaterial {
	const black = new MeshBasicNodeMaterial({
		side: DoubleSide,
		color: 0x000000,
	});
	black.colorNode = vec3(0);
	black.fog = false;
	if (exact !== null) applyExactSurface(black, exact);
	return black;
}
