import { integrateAtlas, type AtlasRequest } from './atlas';

self.addEventListener('message', (event: MessageEvent<AtlasRequest>) => {
	const result = integrateAtlas(event.data);
	self.postMessage(result, {
		transfer: [
			result.irradiance.buffer,
			result.moments.buffer,
			result.depth.buffer,
			result.sites.buffer,
		],
	});
});
