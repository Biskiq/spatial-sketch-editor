/**
 * G2 · the dominant mirror's reflected radiance.
 *
 * The authored metal recipe stays untouched; the mirror occurrence draws a node
 * clone whose environment term is replaced by the resolved reflected view. The
 * lookup is the physical mirror image with screen x negated, because the
 * reflected camera is built right-handed from the reflected pose.
 *
 * **One tint authority.** The clone adds the plain reflected radiance. The
 * material's own physical model then applies its F0 (the authored metal colour at
 * its metalness) exactly once. Multiplying the colour here as well would square
 * it: a gold mirror would read `colour²`, not `colour`.
 */
import { DataTexture, type Texture } from 'three';
import { float, screenUV, texture, vec2 } from 'three/tsl';
import { LightingNode, type MeshStandardNodeMaterial } from 'three/webgpu';

type TslNode = any;

/** The mirror's reflected radiance replaces the material's environment term. */
class MirrorRadiance extends LightingNode {
	constructor(private readonly radiance: TslNode) {
		super();
	}
	setup(builder: any) {
		builder.context.radiance.addAssign(this.radiance);
		return null;
	}
}

/** The clone's initial texel: white until the first resolved view arrives. */
export function placeholderTexture(): Texture {
	const data = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
	data.needsUpdate = true;
	return data;
}

/**
 * Attach the reflected view to an occurrence clone of an authored metal
 * material. The authored material is never touched: direct light, roughness and
 * every other user of the recipe stay as authored.
 */
export function attachMirrorRadiance(material: MeshStandardNodeMaterial): {
	setSource(texture: Texture | null): void;
	dispose(): void;
} {
	const node = texture(placeholderTexture(), vec2(float(1).sub(screenUV.x), screenUV.y)) as TslNode;
	const environment = new MirrorRadiance(node.rgb as TslNode);
	const previousSetup = material.setupEnvironment;
	material.envNode = null;
	material.setupEnvironment = () => environment as never;
	material.needsUpdate = true;
	let disposed = false;
	return {
		setSource(next) {
			node.value = (next ?? placeholderTexture()) as never;
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			material.setupEnvironment = previousSetup;
			environment.dispose();
			material.needsUpdate = true;
		},
	};
}
