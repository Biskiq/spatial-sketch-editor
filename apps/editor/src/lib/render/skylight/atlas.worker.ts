import { integrateAtlas, prepareSkyQuadrature, type AtlasRequest } from './atlas';

import { integrateSurfaceField, type SurfaceVisibility } from './surface-field';

export type OpticalAtlasRequest = AtlasRequest & { surface?: SurfaceVisibility };

self.addEventListener('message', (event: MessageEvent<OpticalAtlasRequest>) => {
	const { data } = event;
	const sky = prepareSkyQuadrature(data.sky);
	const result = integrateAtlas(data, sky);
	const surface = data.surface && integrateSurfaceField(data.surface, sky);
	self.postMessage(
		{ ...result, surface },
		{
			transfer: [
				result.irradiance.buffer,
				result.moments.buffer,
				result.depth.buffer,
				result.sites.buffer,
				...(surface ? [surface.values.buffer] : []),
			],
		},
	);
});
