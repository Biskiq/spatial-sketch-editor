// BV1 · isolated adapter for the pinned optical BVH dependency.
//
// This is the only module allowed to import `biskiq-optics-bvh`. Callers receive
// plain records or the narrow factory functions below; library objects never
// cross worker, Canvas or domain boundaries. The WebGPU subpath is loaded
// lazily so the GPU adapter stays out of WebGL2 and ordinary startup.

import { MeshBVH, REVISION } from 'biskiq-optics-bvh';
import type { BufferGeometry } from 'three';

/** The revision reported by the installed optics package, not a copied literal. */
export const OPTICS_BVH_REVISION = REVISION;

export { MeshBVH, BVHHelper, REVISION } from 'biskiq-optics-bvh';
export { NOT_INTERSECTED, INTERSECTED, STOP_TRAVERSAL } from 'biskiq-optics-bvh';
export type { BVHOptions } from 'biskiq-optics-bvh';

export interface OpticalMeshBVHOptions {
	targetLeafSize?: number;
}

const DEFAULT_TARGET_LEAF_SIZE = 8;

/**
 * Build a worker-local optical `MeshBVH`. The tree is always indirect so it
 * keeps original triangle indices; a non-identity index permutation must not
 * be re-resolved.
 */
export function buildOpticalMeshBVH(
	geometry: BufferGeometry,
	options: OpticalMeshBVHOptions = {},
): MeshBVH {
	return new MeshBVH(geometry, {
		indirect: true,
		targetLeafSize: options.targetLeafSize ?? DEFAULT_TARGET_LEAF_SIZE,
	});
}

type OpticsWebgpu = typeof import('biskiq-optics-bvh/webgpu');
type ComputeData = InstanceType<OpticsWebgpu['BVHComputeData']>;
type ComputeDataObjects = ConstructorParameters<OpticsWebgpu['BVHComputeData']>[0];
type ComputeDataOptions = ConstructorParameters<OpticsWebgpu['BVHComputeData']>[1];

let webgpu: Promise<OpticsWebgpu> | null = null;

/** Load the generation-local WebGPU module once. */
export function loadOpticsBvhWebgpu(): Promise<OpticsWebgpu> {
	webgpu ??= import('biskiq-optics-bvh/webgpu');
	return webgpu;
}

/** Construct `BVHComputeData` over disposable snapshot meshes. */
export async function createOpticalBvhComputeData(
	meshes: ComputeDataObjects,
	options?: ComputeDataOptions,
): Promise<ComputeData> {
	const { BVHComputeData } = await loadOpticsBvhWebgpu();
	return new BVHComputeData(meshes, options);
}
