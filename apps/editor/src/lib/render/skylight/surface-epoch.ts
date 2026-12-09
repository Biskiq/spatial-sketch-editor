import type { Object3D } from 'three';
import { runOpticalWorker } from './optical-worker';
import type { SurfaceLight, SurfaceVisibility } from './surface-field';
import { snapshotSurfaces } from './surface-meshes';
import { SURFACE_GPU_BYTES, type SurfacePublication } from './surface-receiver';

export function createSurfaceEpoch() {
	let epoch: Omit<SurfacePublication, 'light'> | null = null;
	let prepared = false;
	let captures = 0;
	let captureMs = 0;

	return {
		async prepare(roots: readonly Object3D[], signal: AbortSignal) {
			if (prepared) return;
			const start = performance.now();
			const geometry = await snapshotSurfaces(roots, signal);
			if (geometry !== null) {
				const { objects, ...snapshot } = geometry;
				const visibility = await runOpticalWorker<typeof snapshot, SurfaceVisibility>(
					new Worker(new URL('./surface.worker.ts', import.meta.url), { type: 'module' }),
					snapshot,
					signal,
				);
				signal.throwIfAborted();
				epoch = { visibility, objects };
			}
			captures++;
			captureMs = performance.now() - start;
			prepared = true;
		},
		visibility: () => epoch?.visibility,
		isProvisional: () =>
			prepared &&
			(epoch === null || epoch.visibility.omitted > 0 || epoch.visibility.provisional > 0),
		publication(light?: SurfaceLight): SurfacePublication | undefined {
			if (epoch && light) return { ...epoch, light };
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
