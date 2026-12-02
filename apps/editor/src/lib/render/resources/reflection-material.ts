import type { Material } from 'three';
import { pmremTexture } from 'three/tsl';
import {
	MeshStandardNodeMaterial,
	MeshPhysicalNodeMaterial,
	StandardNodeLibrary,
} from 'three/webgpu';
import type { ReflectionBinding } from './reflection-store';

export const WORLD_METAL_REFLECTION_INTENSITY = 0.45;
const nodeLibrary = new StandardNodeLibrary();

export function reflectiveMetal(
	material: Material,
): material is MeshStandardNodeMaterial | MeshPhysicalNodeMaterial {
	return (
		(material.type === 'MeshStandardMaterial' ||
			material.type === 'MeshPhysicalMaterial' ||
			material instanceof MeshStandardNodeMaterial) &&
		'metalness' in material &&
		typeof material.metalness === 'number' &&
		material.metalness >= 0.5
	);
}

export function prepareReflectionMaterial(material: Material) {
	if (material instanceof MeshStandardNodeMaterial) return material;
	const nodeMaterial = nodeLibrary.fromMaterial(material);
	if (!(nodeMaterial instanceof MeshStandardNodeMaterial)) return null;
	return nodeMaterial;
}

/** r187's local environment node applies both radiance and irradiance at this intensity. */
export function bindReflectionMaterial(
	material: MeshStandardNodeMaterial,
	binding: ReflectionBinding,
) {
	const previous = material.envNode;
	const previousIntensity = material.envMapIntensity;
	let node: ReturnType<typeof pmremTexture> | null = null;
	return binding.subscribe((texture) => {
		if (texture === null) {
			if (node === null) return;
			material.envNode = previous;
			material.envMapIntensity = previousIntensity;
			material.needsUpdate = true;
			node = null;
		} else if (node === null) {
			node = pmremTexture(texture);
			material.envNode = node;
			material.envMapIntensity = WORLD_METAL_REFLECTION_INTENSITY;
			material.needsUpdate = true;
		} else {
			node.value = texture;
		}
	});
}
