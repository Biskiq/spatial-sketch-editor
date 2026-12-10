/**
 * Dedicated Web Worker for LF4 geographic sky evaluation.
 *
 * Runs `resolveGeographicOpticalProduct` off the main interaction thread so
 * continuous dial scrubbing (`quality: 'coarse'`) and full accepted builds
 * (`quality: 'full'`, 128 × 64 × 16) never block UI frames.
 */
import type { SceneGeographicSky } from '@portfolio/project-model/units';
import {
	resolveGeographicOpticalProduct,
	type GeographicOpticalProduct,
	type GeographicSkyQuality,
} from './geographic-environment';

export type GeographicSkyWorkerRequest = {
	readonly id: number;
	readonly sky: SceneGeographicSky;
	readonly quality: GeographicSkyQuality;
};

export type GeographicSkyWorkerResponse =
	| {
			readonly id: number;
			readonly ok: true;
			readonly product: Omit<GeographicOpticalProduct, 'field'> & {
				readonly field: {
					readonly width: number;
					readonly height: number;
					readonly profileKey: string;
					readonly observerHeightMeters: number;
					readonly frame: GeographicOpticalProduct['frame'];
					readonly data: Float32Array;
					readonly recipeKey: string;
					readonly sourcesKey: string;
				};
			};
	  }
	| {
			readonly id: number;
			readonly ok: false;
			readonly error: string;
	  };

const workerScope = globalThis as unknown as {
	onmessage: ((event: MessageEvent<GeographicSkyWorkerRequest>) => void) | null;
	postMessage: (message: GeographicSkyWorkerResponse, transfer?: Transferable[]) => void;
};

workerScope.onmessage = (event) => {
	const { id, sky, quality } = event.data;
	try {
		const product = resolveGeographicOpticalProduct(sky, quality);
		// Clone the Float32Array so the worker's own cache retains its buffer
		// while the transferred buffer crosses to the main thread zero-copy.
		const data = new Float32Array(product.field.data);
		const { field, ...rest } = product;
		const response: GeographicSkyWorkerResponse = {
			id,
			ok: true,
			product: {
				...rest,
				field: {
					width: field.width,
					height: field.height,
					profileKey: field.profileKey,
					observerHeightMeters: field.observerHeightMeters,
					frame: field.frame,
					data,
					recipeKey: field.recipeKey,
					sourcesKey: field.sourcesKey,
				},
			},
		};
		workerScope.postMessage(response, [data.buffer]);
	} catch (error) {
		workerScope.postMessage({
			id,
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		});
	}
};
