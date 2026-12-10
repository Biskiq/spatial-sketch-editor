import type { Object3D } from 'three';
import { runOpticalWorker } from './optical-worker';
import type { SurfaceLight, SurfaceVisibility } from './surface-field';
import { snapshotSurfaces, type SurfaceSources, type SurfaceTriangle } from './surface-meshes';
import { SURFACE_GPU_BYTES, type SurfacePublication } from './surface-receiver';

export function createSurfaceEpoch() {
	let epoch:
		| (Omit<SurfacePublication, 'light'> & {
				readonly sources: SurfaceSources;
				readonly triangles: readonly SurfaceTriangle[];
		  })
		| null = null;
	let prepared = false;
	let captures = 0;
	let captureMs = 0;

	return {
		async prepare(roots: readonly Object3D[], signal: AbortSignal) {
			if (prepared) return;
			const start = performance.now();
			const geometry = await snapshotSurfaces(roots, signal);
			if (geometry !== null) {
				const { objects, sources, ...snapshot } = geometry;
				const visibility = await runOpticalWorker<typeof snapshot, SurfaceVisibility>(
					new Worker(new URL('./surface.worker.ts', import.meta.url), { type: 'module' }),
					snapshot,
					signal,
				);
				signal.throwIfAborted();
				epoch = { visibility, objects, sources, triangles: geometry.triangles };
			}
			captures++;
			captureMs = performance.now() - start;
			prepared = true;
		},
		visibility: () => epoch?.visibility,
		/** The traced triangles and what each one is, for LF6 hit shading. */
		primitives: () => epoch && { sources: epoch.sources, triangles: epoch.triangles },
		isProvisional: () =>
			prepared &&
			(epoch === null || epoch.visibility.omitted > 0 || epoch.visibility.provisional > 0),
		publication(light?: SurfaceLight): SurfacePublication | undefined {
			if (epoch && light) return { visibility: epoch.visibility, objects: epoch.objects, light };
		},
		reset() {
			epoch = null;
			prepared = false;
		},
		stats() {
			const visibility = epoch?.visibility;
			return {
				captures,
				captureMs,
				charts: visibility?.charts.length ?? 0,
				samples: visibility?.samples ?? 0,
				retainedBytes: visibility?.escaped.byteLength ?? 0,
				gpuBytes: visibility?.samples ? SURFACE_GPU_BYTES : 0,
				omitted: visibility?.omitted ?? 0,
				provisional: visibility?.provisional ?? 0,
				overBudget: prepared && epoch === null,
			};
		},
	};
}
