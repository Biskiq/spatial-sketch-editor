// BV1 · isolated adapter for the pinned optical BVH dependency.
//
// All references to the separately resolved `biskiq-optics-bvh` (three-mesh-bvh
// 0.10.1) live here. Library objects never cross worker, Canvas or domain
// boundaries: callers exchange plain query records. The WebGPU subpath is loaded
// lazily so the GPU adapter stays out of WebGL2 and ordinary startup. Worker
// BVH instances are always built with `indirect: true` so original triangle
// identity is preserved through `resolveTriangleIndex`.

import { MeshBVH as UpstreamMeshBVH } from 'biskiq-optics-bvh';
import type { BufferGeometry } from 'three';

export const OPTICS_BVH_REVISION = '0.10.1' as const;
export const OPTICAL_BVH_REVISION = OPTICS_BVH_REVISION;

// Re-export the upstream classes behind the boundary so callers cannot import
// the alias directly. These are the only sanctioned surfaces.
export { MeshBVH, BVHHelper } from 'biskiq-optics-bvh';
export type { BVHOptions } from 'biskiq-optics-bvh';
export type OpticalMeshBVHOptions = { indirect?: boolean; targetLeafSize?: number };

export interface OpticalMeshBVHBuildOptions {
	indirect?: boolean;
	targetLeafSize?: number;
}

const DEFAULT_TARGET_LEAF_SIZE = 8;

/**
 * Build a worker-local indirect `MeshBVH` for an optical snapshot geometry.
 * `indirect` defaults to true so the BVH keeps original triangle indices; a
 * non-identity index permutation is preserved and must not be re-resolved.
 */
export function buildOpticalMeshBVH(
	geometry: BufferGeometry,
	options: OpticalMeshBVHBuildOptions = {},
): InstanceType<any> {
	return new UpstreamMeshBVH(geometry, {
		indirect: options.indirect ?? true,
		targetLeafSize: options.targetLeafSize ?? DEFAULT_TARGET_LEAF_SIZE,
	});
}

/** Alias kept for callers that prefer a "create" verb. */
export const createOpticalMeshBVH = buildOpticalMeshBVH;
export const createMeshBVH = buildOpticalMeshBVH;
export const buildOpticsBvh = buildOpticalMeshBVH;
export const createOpticsBvh = buildOpticalMeshBVH;

/** Lazily load the WebGPU compute-data factory. */
export async function loadOpticsBvhWebgpu() {
	return await import('biskiq-optics-bvh/webgpu');
}

export const loadOpticalBvhWebgpu = loadOpticsBvhWebgpu;

/** Construct `BVHComputeData` over disposable snapshot meshes. */
export async function createOpticalBvhComputeData(
	meshes: any,
	options?: { attributes?: Record<string, string>; autogenerateBvh?: boolean },
) {
	const mod = await loadOpticsBvhWebgpu();
	return new (mod as any).BVHComputeData(meshes, options);
}

export const createBvhComputeData = createOpticalBvhComputeData;
export const buildBvhComputeData = createOpticalBvhComputeData;

/** Indirect BVH records already carry original triangle indices; do not re-resolve. */
export function resolveOpticalTriangleIndex(_bvh: any, index: number): number {
	return index;
}

export { OPTICS_BVH_REVISION as BVH_REVISION };
