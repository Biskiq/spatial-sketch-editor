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
 */
import { DoubleSide, FrontSide, BackSide, type Material, type Side } from 'three';
import {
	BRDF_Lambert as lambert,
	diffuseColor,
	diffuseContribution,
	normalView,
	vec3,
} from 'three/tsl';
import {
	LightingModel,
	MeshBasicNodeMaterial,
	MeshStandardNodeMaterial,
	type LightingNode,
	type MeshLambertNodeMaterial,
	type Node,
} from 'three/webgpu';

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

class DiffuseCaptureModel extends LightingModel {
	constructor(private readonly physical: boolean) {
		super();
	}

	/** Albedo over pi: the Lambert lobe of the display's diffuse response. */
	private lobe(): Node<'vec3'> {
		const albedo = this.physical ? diffuseContribution : diffuseColor.rgb;
		return (lambert as unknown as (input: { diffuseColor: unknown }) => Node<'vec3'>)({
			diffuseColor: albedo,
		});
	}

	direct(input: Parameters<LightingModel['direct']>[0]) {
		const { lightDirection, lightColor, reflectedLight } = input as unknown as {
			lightDirection: Node<'vec3'>;
			lightColor: Node<'vec3'>;
			reflectedLight: Context['reflectedLight'];
		};
		const cosine = (normalView as Node<'vec3'>).dot(lightDirection).clamp();
		reflectedLight.directDiffuse.addAssign(lightColor.mul(cosine).mul(this.lobe()));
	}

	indirect(builder: Builder) {
		const { irradiance, ambientOcclusion, reflectedLight } = builder.context as unknown as Context;
		reflectedLight.indirectDiffuse.addAssign(irradiance.mul(this.lobe()).mul(ambientOcclusion));
	}
}

/** The shadow side three.js derives for a display material, so the variant
 * casts exactly the display World's shadows while drawing both faces. */
function displayShadowSide(material: Material): Side {
	if (material.shadowSide !== null && material.shadowSide !== undefined) return material.shadowSide;
	return material.side === FrontSide
		? BackSide
		: material.side === BackSide
			? FrontSide
			: DoubleSide;
}

export function createCaptureVariant(
	material: Bindable,
	environment: (prior: null, physical: boolean) => LightingNode,
): Material {
	const physical = material instanceof MeshStandardNodeMaterial;
	const variant = material.clone() as Bindable & {
		maskNode?: unknown;
		maskShadowNode?: unknown;
	};
	variant.name = `${material.name}|lf6-capture`;
	variant.shadowSide = displayShadowSide(material);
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
	variant.setupLightingModel = () => new DiffuseCaptureModel(physical) as never;
	return variant;
}

/** Unqualified participants still occlude; they contribute no reflected light. */
export function createBlackCapture(): MeshBasicNodeMaterial {
	const black = new MeshBasicNodeMaterial({
		side: DoubleSide,
		color: 0x000000,
	});
	black.colorNode = vec3(0);
	black.fog = false;
	return black;
}
