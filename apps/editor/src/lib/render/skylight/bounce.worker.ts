import { integrateBounce, type BounceRequest } from './bounce';

self.addEventListener('message', (event: MessageEvent<BounceRequest>) => {
	const result = integrateBounce(event.data);
	self.postMessage(result, {
		transfer: [result.irradiance.buffer, ...(result.surface ? [result.surface.values.buffer] : [])],
	});
});
