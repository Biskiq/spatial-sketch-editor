/**
 * Dedicated Web Worker for geographic sky evaluation (LF4 bodies, E1 atmosphere).
 *
 * Runs `resolveGeographicOpticalProduct` off the main interaction thread so
 * continuous dial scrubbing (`quality: 'coarse'`) and full accepted builds
 * (`quality: 'full'`: 128 × 64 field and the full aerial table) never block UI frames.
 */
import type { SceneGeographicSky } from '@portfolio/project-model/units';
import {
	resolveGeographicOpticalProduct,
	type GeographicOpticalProduct,
	type GeographicSkyQuality,
} from './geographic-environment';
import { installWorldDirectional, type SkyRadianceMapData } from './atmosphere';
import { createSpectralMedium, type EarthRecipe } from './atmosphere/spectral/medium';
import type { MsBandSolution } from './atmosphere/spectral/ms-chords';
import { assembleDirectionalTable } from './atmosphere/spectral/ms-recipe';
import { worldBasis } from './atmosphere/spectral/world';

export type GeographicSkyWorkerRequest =
	| {
			readonly kind?: 'evaluate';
			readonly id: number;
			readonly sky: SceneGeographicSky;
			readonly quality: GeographicSkyQuality;
	  }
	| {
			/**
			 * Install a prepared directional table (`atmosphere-preparation.ts`);
			 * every later evaluation of the recipe uses it. No response.
			 */
			readonly kind: 'directional';
			readonly recipe: EarthRecipe;
			readonly blocks: MsBandSolution[];
	  };

export type GeographicSkyWorkerResponse =
	| {
			readonly id: number;
			readonly ok: true;
			readonly product: Omit<GeographicOpticalProduct, 'field'> & {
				readonly field: SkyRadianceMapData;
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
	const message = event.data;
	if (message.kind === 'directional') {
		try {
			const medium = createSpectralMedium(message.recipe, worldBasis());
			installWorldDirectional(assembleDirectionalTable(medium, message.blocks));
		} catch {
			// An unusable table leaves the recipe on its labelled preview transport.
		}
		return;
	}
	const { id, sky, quality } = message;
	try {
		const product = resolveGeographicOpticalProduct(sky, quality);
		// Clone the Float32Arrays so the worker's own cache retains its buffers
		// while the transferred buffers cross to the main thread zero-copy.
		const { sample: _sample, ...field } = product.field;
		const fieldData = new Float32Array(field.data);
		const aerialData = new Float32Array(product.aerial.data);
		const response: GeographicSkyWorkerResponse = {
			id,
			ok: true,
			product: {
				...product,
				field: { ...field, data: fieldData },
				aerial: { ...product.aerial, data: aerialData },
			},
		};
		workerScope.postMessage(response, [fieldData.buffer, aerialData.buffer]);
	} catch (error) {
		workerScope.postMessage({
			id,
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		});
	}
};
