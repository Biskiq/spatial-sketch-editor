/**
 * Material binding for the spatial skylight receiver.
 *
 * `SpatialEnvironmentNode` is the one lighting node every bound surface, ground
 * and capture variant uses. It writes the LF6 display bank into the environment
 * term (Lambert `irradiance`, physical `iblIrradiance`) and the signed G1
 * settled direct correction into `reflectedLight.directDiffuse` with the
 * material's own diffuse BRDF. Capture and hit variants never read the
 * correction, or their own bounce would count D1's direct light twice.
 *
 * This module is separate from `receiver.ts` so the material-side bookkeeping
 * (content keys, the capture twins, the binder) stays beside the node it builds,
 * not inside the receiver's texture and uniform state.
 */
import type { Node as Tsl } from 'three/webgpu';
import type { SkylightRole } from '../resources/material-descriptor';
import { MeshLambertMaterial, MeshStandardMaterial, type Material } from 'three';
import { diffuseColor, diffuseContribution, float, metalness, step, uniform } from 'three/tsl';
import {
	LightingNode,
	MeshLambertNodeMaterial,
	MeshStandardNodeMaterial,
	StandardNodeLibrary,
} from 'three/webgpu';
import { createCaptureVariant } from './bounce-material';

type Node = Tsl<'vec3'>;
type ScalarUniform = ReturnType<typeof uniform<'float'>>;

/**
 * Keep a receiving material's draws refreshed. three r187 refreshes a render
 * object's per-object uniforms and texture bindings only when its material
 * carries a node-valued property (or its lights or own properties change). The
 * receiver's read enters through `setupEnvironment`, which that check cannot
 * see, so a publication (`enabled`, decodes, lattice extent, banks) otherwise
 * reached a draw only when the Sun happened to move: with a still Sun (civil
 * dusk, a held instant) the lattice read stayed at its detached zero. Any
 * enumerable node property marks the material; this one is never read.
 */
function refreshEveryDraw(material: Material, node: Tsl): void {
	(material as unknown as { skylightReceiver?: Tsl }).skylightReceiver = node;
}

class SpatialEnvironmentNode extends LightingNode {
	constructor(
		private readonly prior: LightingNode | null | undefined,
		private readonly physical: boolean,
		private readonly irradiance: Node,
		/** The signed settled direct correction, or null for a capture or ground. */
		private readonly correction: Node | null,
		private readonly geographic: ScalarUniform,
		private readonly capture = false,
		/** WS2 navigation term: raw local incident Q irradiance (direct response once). */
		private readonly caustic: Node | null = null,
		/** WS2 navigation term: irradiance that comes back from surfaces caustics lit. */
		private readonly causticReturn: Node | null = null,
		/** Whether it is a surface of the World, and not the open ground around it. */
		private readonly interior = false,
	) {
		super();
	}

	setup(builder: Parameters<LightingNode['setup']>[0]) {
		const context = builder.context as {
			iblIrradiance: Node;
			irradiance: Node;
			radiance: Node;
			/** How much of its reflection a surface has from a picture of its Room, if it reads one. */
			localReflectionShare?: Tsl<'float'>;
			reflectedLight: { directDiffuse: Node; indirectDiffuse: Node };
		};
		if (this.capture) {
			// The capture lighting model reads only `irradiance`: LF5 direct sky, with
			// no analytic environment, LF3 reflection or prior LF6 publication. A
			// capture never reads the settled correction, or its own bounce would
			// count D1's direct light a second time.
			context.irradiance.addAssign(this.irradiance.mul(this.geographic));
			return null;
		}
		if (this.prior?.isLightingNode === true) this.prior.setup(builder);
		// What comes back from surfaces that caustics lit is bounced light like any other.
		const irradiance =
			this.causticReturn === null ? this.irradiance : this.irradiance.add(this.causticReturn);
		if (this.physical) {
			const target = context.iblIrradiance;
			target.assign(target.mul(this.geographic.oneMinus()).add(irradiance));
			if (this.interior) {
				// Three takes from the diffuse light what the surface reflects, also where it is given
				// nothing to reflect: rough paint, wood and plaster, which read no picture of the Room.
				// Such a lobe is so wide that it reflects about the mean of all that arrives. Under any
				// other sky than the geographic one the environment map is what they reflect.
				const rest = float(1).sub(context.localReflectionShare ?? 0);
				const dielectric = step(metalness, 0.5);
				context.radiance.addAssign(
					irradiance.mul(
						rest
							.mul(dielectric)
							.mul(this.geographic)
							.mul(1 / Math.PI),
					),
				);
			}
		} else {
			context.irradiance.addAssign(irradiance);
		}
		if (this.correction !== null || this.caustic !== null) {
			// Direct-response channel: `ρ_d/π`, the same Lambert diffuse response as
			// the raster Area's LTC open term (`directRectArea` applies no Fresnel to
			// its diffuse). The environment bank would instead apply three's indirect
			// `(1 − ss − ms)` and add the correction to specular multiscattering, so
			// preview + correction would not be one direct term. The WS2 raw local
			// caustic irradiance takes the same direct response exactly once.
			const brdf = (this.physical ? diffuseContribution : diffuseColor.rgb).mul(1 / Math.PI);
			if (this.correction !== null)
				context.reflectedLight.directDiffuse.addAssign(this.correction.mul(brdf));
			if (this.caustic !== null)
				context.reflectedLight.directDiffuse.addAssign(this.caustic.mul(brdf));
		}
		return null;
	}
}

/** What a material binder must provide (`createSkylightReceiver` satisfies it). */
export type SkylightMaterialBinding = {
	bind(material: MeshStandardNodeMaterial | MeshLambertNodeMaterial, content: string): void;
	bindExteriorGround(material: MeshStandardNodeMaterial | MeshLambertNodeMaterial): void;
};

/**
 * Per-receiver material bookkeeping: content identity, the view-independent
 * capture twin and the LF6 hit twin. Both twins bind at `direct` (LF5 sky) and
 * pass no correction; that is the whole point of the split.
 */
export function createMaterialBinding(input: {
	readonly enabled: ScalarUniform;
	readonly geographic: ScalarUniform;
	readonly display: () => Node;
	readonly direct: () => Node;
	readonly correction: () => Node;
	readonly caustic?: () => Node;
	readonly causticReturn?: () => Node;
	readonly ground: () => Node;
}) {
	const contentKeys = new WeakMap<Material, string>();
	const variants = new WeakMap<Material, Material | null>();
	const hitVariants = new WeakMap<Material, Material | null>();

	const bind = (material: MeshStandardNodeMaterial | MeshLambertNodeMaterial, content: string) => {
		contentKeys.set(material, content);
		refreshEveryDraw(material, input.enabled);
		const setup = material.setupEnvironment;
		material.setupEnvironment = (builder) =>
			new SpatialEnvironmentNode(
				setup.call(material, builder),
				material instanceof MeshStandardNodeMaterial,
				input.display(),
				input.correction(),
				input.geographic,
				false,
				input.caustic?.() ?? null,
				input.causticReturn?.() ?? null,
				true,
			) as never;
		material.addEventListener('dispose', () => {
			variants.get(material)?.dispose();
			variants.delete(material);
			hitVariants.get(material)?.dispose();
			hitVariants.delete(material);
		});
	};

	/**
	 * Bind the World environment's lit ground as eligible exterior ground. It is
	 * never an LF5/LF6 participant (LF6 already reads the open ground as the
	 * product's analytic ground radiance), so it has no capture or hit variant
	 * and no content key: nothing it shows is captured back into the bounce.
	 */
	const bindExteriorGround = (material: MeshStandardNodeMaterial | MeshLambertNodeMaterial) => {
		refreshEveryDraw(material, input.enabled);
		const setup = material.setupEnvironment;
		material.setupEnvironment = (builder) =>
			new SpatialEnvironmentNode(
				setup.call(material, builder),
				material instanceof MeshStandardNodeMaterial,
				input.ground(),
				null,
				input.geographic,
			) as never;
	};

	/** A view-independent diffuse twin that reads only LF5 direct sky. */
	const captureVariant = (material: Material): Material | null => {
		if (!contentKeys.has(material)) return null;
		let variant = variants.get(material);
		if (variant === undefined) {
			variant = createCaptureVariant(
				material as MeshStandardNodeMaterial | MeshLambertNodeMaterial,
				(prior, physical) =>
					new SpatialEnvironmentNode(prior, physical, input.direct(), null, input.geographic, true),
			);
			if (variant !== null) refreshEveryDraw(variant, input.enabled);
			variants.set(material, variant);
		}
		return variant;
	};

	/** The capture lobe drawn at LF6 hit points. */
	const hitVariant = (material: Material): Material | null => {
		if (!contentKeys.has(material)) return null;
		let variant = hitVariants.get(material);
		if (variant === undefined) {
			variant = createCaptureVariant(
				material as MeshStandardNodeMaterial | MeshLambertNodeMaterial,
				(prior, physical) =>
					new SpatialEnvironmentNode(prior, physical, input.direct(), null, input.geographic, true),
				true,
			);
			if (variant !== null) refreshEveryDraw(variant, input.enabled);
			hitVariants.set(material, variant);
		}
		return variant;
	};

	return {
		bind,
		bindExteriorGround,
		captureVariant,
		hitVariant,
		/** The descriptor identity of a bound material, or `undefined`. */
		contentKey: (material: Material) => contentKeys.get(material),
	};
}

const skylightLibrary = new StandardNodeLibrary();

/** How a surface receives the spatial skylight. */
export function bindSkylightMaterial(
	material: Material,
	binding?: SkylightMaterialBinding,
	content = '',
	role: SkylightRole = 'surface',
): Material {
	if (
		!binding ||
		!(
			material instanceof MeshStandardMaterial ||
			material instanceof MeshLambertMaterial ||
			material instanceof MeshStandardNodeMaterial ||
			material instanceof MeshLambertNodeMaterial
		)
	)
		return material;
	const receiver = skylightLibrary.fromMaterial(material);
	if (
		!(receiver instanceof MeshStandardNodeMaterial || receiver instanceof MeshLambertNodeMaterial)
	)
		return material;
	if (receiver !== material) material.dispose();
	if (role === 'exterior-ground') binding.bindExteriorGround(receiver);
	else binding.bind(receiver, content);
	return receiver;
}
