import { acquireSurfaceVisibility } from './surface-field';
import type { SurfaceSnapshot } from './surface-meshes';

self.addEventListener('message', (event: MessageEvent<SurfaceSnapshot>) => {
	const result = acquireSurfaceVisibility(event.data);
	self.postMessage(result, { transfer: [result.escaped.buffer, result.ranges.buffer] });
});
