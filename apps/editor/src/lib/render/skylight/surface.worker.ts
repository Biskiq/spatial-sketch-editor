import { acquireSurfaceVisibility, type SurfaceTraceRequest } from './surface-field';

self.addEventListener('message', (event: MessageEvent<SurfaceTraceRequest>) => {
	const { snapshot, ...request } = event.data;
	const result = acquireSurfaceVisibility(snapshot, request);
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
