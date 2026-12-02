import type { WebGPURenderer } from 'three/webgpu';
import { createReflectionStore } from '../resources/reflection-store';
import type { InspectionRenderer } from './inspection';
import type { WorldLightSample } from './inspection-world';
import { worldReflectionRequest } from './world-reflection-pmrem';

export function createInspectionReflections(renderer: InspectionRenderer) {
	const store = createReflectionStore();
	const handles = { interior: store.createHandle(), exterior: store.createHandle() };
	return {
		async bindingFor({
			selection,
			source,
			acceptedSkyKey,
		}: NonNullable<WorldLightSample['reflection']>) {
			if (selection === null || source === null || !('isWebGPURenderer' in renderer)) return null;
			const handle = handles[selection];
			const release = handle.binding.subscribe(() => {});
			handle.request(
				worldReflectionRequest(renderer as WebGPURenderer, source, acceptedSkyKey ?? undefined),
			);
			try {
				await store.settled();
			} finally {
				release();
			}
			return handle.binding;
		},
		dispose: store.dispose,
	};
}
