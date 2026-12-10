import { acquireSurfaceVisibility } from './surface-field';
import type { SurfaceSnapshot } from './surface-meshes';

self.addEventListener('message', (event: MessageEvent<SurfaceSnapshot>) => {
	const result = acquireSurfaceVisibility(event.data);
	self.postMessage(result, {
		transfer: [
			result.escaped.buffer,
			result.ranges.buffer,
			result.hits.buffer,
			result.facings.buffer,
			result.primitives.buffer,
			result.hitOffsets.buffer,
		],
	});
});
