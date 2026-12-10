// BV1 · isolated adapter for the pinned optical BVH dependency.
//
// All references to the separately resolved `biskiq-optics-bvh` (three-mesh-bvh
// 0.10.1) live here. Library objects never cross worker, Canvas or domain
// boundaries: callers exchange plain query records. The WebGPU subpath is loaded
// lazily so the GPU adapter stays out of WebGL2 and ordinary startup.

export const OPTICS_BVH_REVISION = '0.10.1' as const;

export { MeshBVH, BVHHelper } from 'biskiq-optics-bvh';

export type MeshBVHOptions = { indirect?: boolean; targetLeafSize?: number };

/** Lazily load the WebGPU compute-data factory. */
export async function loadOpticsBvhWebgpu() {
	return await import('biskiq-optics-bvh/webgpu');
}
