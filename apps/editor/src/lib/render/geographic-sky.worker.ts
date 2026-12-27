/**
 * Dedicated Web Worker for geographic sky evaluation (LF4 bodies, E1 atmosphere).
 *
 * Runs `resolveGeographicOpticalProduct` off the main interaction thread so
 * continuous dial scrubbing (`quality: 'coarse'`) and full accepted builds
 * (`quality: 'full'`: 128 × 64 field and the full aerial table) never block UI frames.
 */
import type { SceneGeographicSky } from '@portfolio/project-model/units';
import { createDirectionalTables } from './directional-tables';
import { createAerialBuilder } from './geographic-aerial';
import {
	earthRecipeOf,
	geographicOpticalSteps,
	resolveGeographicOpticalProduct,
	type GeographicOpticalProduct,
	type GeographicSkyQuality,
} from './geographic-environment';
import { openRelayedDevice, type RelayPort } from './gpu-view/device-relay';
import { installWorldDirectional, type SkyRadianceMapData } from './atmosphere';
import { createDirectionalSolver, NO_DEVICE_NOW } from './atmosphere/gpu/session';
import { openDirectionalGpu } from './atmosphere/gpu/solve';
import { buildAerialTable } from './atmosphere/spectral/aerial';
import {
	createSpectralMedium,
	type EarthRecipe,
	type SpectralMedium,
} from './atmosphere/spectral/medium';
import type { MsBandSolution } from './atmosphere/spectral/ms-chords';
import { assembleDirectionalTable } from './atmosphere/spectral/ms-recipe';
import {
	heldDirectionalKeys,
	worldBasis,
	worldColumnOptics,
	worldDirectional,
} from './atmosphere/spectral/world';

export type GeographicSkyWorkerRequest =
	| {
			readonly kind?: 'evaluate';
			readonly id: number;
			readonly sky: SceneGeographicSky;
			readonly quality: GeographicSkyQuality;
			/** The page has set memory aside for a solve on the GPU. */
			readonly gpu?: boolean;
	  }
	| {
			/**
			 * Install a prepared directional table (`atmosphere-preparation.ts`);
			 * every later evaluation of the recipe uses it. Acknowledged with an
			 * `installed` response once the table is assembled and held (or refused).
			 */
			readonly kind: 'directional';
			readonly id: number;
			readonly recipe: EarthRecipe;
			readonly blocks: MsBandSolution[];
	  }
	/** The device of a Canvas, asked for by `gpu-wanted`; without a port there is none now. */
	| { readonly kind: 'gpu-device'; readonly port: MessagePort | null };

export type GeographicSkyWorkerResponse =
	/** This realm needs the device of a Canvas for a while, or does no longer. */
	| { readonly kind: 'gpu-wanted' }
	| { readonly kind: 'gpu-returned' }
	| {
			/** This realm found a table by itself; these are the recipes it holds now, oldest first. */
			readonly kind: 'held';
			readonly recipeKeys: readonly string[];
	  }
	| {
			readonly kind: 'installed';
			readonly id: number;
			/** The table was assembled and is held by this realm. */
			readonly ok: boolean;
			readonly error?: string;
	  }
	| {
			readonly kind?: 'evaluated';
			readonly id: number;
			readonly ok: true;
			readonly product: Omit<GeographicOpticalProduct, 'field'> & {
				readonly field: SkyRadianceMapData;
			};
	  }
	| {
			readonly kind?: 'evaluated';
			readonly id: number;
			readonly ok: false;
			readonly error: string;
	  };

const workerScope = globalThis as unknown as {
	onmessage: ((event: MessageEvent<GeographicSkyWorkerRequest>) => void) | null;
	postMessage: (message: GeographicSkyWorkerResponse, transfer?: Transferable[]) => void;
};

const tables = createDirectionalTables();
let lent: ((port: MessagePort | null) => void) | null = null;
/** The page has no device but those of its Canvases, so this realm works on one of them. */
async function canvasDevice() {
	const port = await new Promise<MessagePort | null>((resolve) => {
		lent?.(null);
		lent = resolve;
		workerScope.postMessage({ kind: 'gpu-wanted' });
	});
	if (!port) throw new Error(NO_DEVICE_NOW);
	return openRelayedDevice(port as unknown as RelayPort);
}
const solveOnGpu = createDirectionalSolver({
	async open() {
		const gpu = await openDirectionalGpu(canvasDevice);
		return gpu && { ...gpu, close: () => workerScope.postMessage({ kind: 'gpu-returned' }) };
	},
});
/** The last table solved here, until its recipe is accepted: a drag passes through many. */
let unkept: { readonly medium: SpectralMedium; readonly blocks: MsBandSolution[] } | null = null;

/**
 * Has the recipe's table ready before its picture: one at hand, or one the GPU solves in less time
 * than a preview takes. Without either, the recipe is shown as the labelled preview.
 */
async function readyDirectional(recipe: EarthRecipe, gpu: boolean): Promise<void> {
	if (worldDirectional(recipe) !== null) return;
	const { medium, columns } = worldColumnOptics(recipe);
	const found = await tables.find(medium);
	const blocks = found ? [found] : gpu ? await solveOnGpu(medium, columns) : null;
	if (blocks === null) return;
	installWorldDirectional(assembleDirectionalTable(medium, blocks));
	if (!found) unkept = { medium, blocks };
	workerScope.postMessage({ kind: 'held', recipeKeys: heldDirectionalKeys() });
}

/** Only accepted recipes go to disk, where they would otherwise push each other out. */
function keepAccepted(recipe: EarthRecipe): void {
	if (unkept?.medium.recipeKey !== createSpectralMedium(recipe, worldBasis()).recipeKey) return;
	void tables.keep(unkept.medium, unkept.blocks);
	unkept = null;
}

const aerials = createAerialBuilder();

/** The field is built here, and the aerial table by a second worker, if it can. */
async function resolveWithAerial(
	sky: SceneGeographicSky,
	quality: GeographicSkyQuality,
): Promise<GeographicOpticalProduct> {
	const steps = geographicOpticalSteps(sky, quality);
	const first = steps.next();
	if (first.done) return first.value;
	const work = first.value!;
	const building = aerials.build(work);
	steps.next();
	const aerial =
		(await building) ?? buildAerialTable(work.tables, work.sun, work.moon, work.options);
	return steps.next(aerial).value as GeographicOpticalProduct;
}

/** Messages are answered one after the other, in the order they came. */
let turn: Promise<void> = Promise.resolve();
workerScope.onmessage = ({ data }) => {
	// Whoever has the turn may be waiting for this one.
	if (data.kind === 'gpu-device') {
		lent?.(data.port);
		lent = null;
	} else turn = turn.then(() => answer(data));
};

async function answer(
	message: Exclude<GeographicSkyWorkerRequest, { kind: 'gpu-device' }>,
): Promise<void> {
	if (message.kind === 'directional') {
		try {
			const medium = createSpectralMedium(message.recipe, worldBasis());
			installWorldDirectional(assembleDirectionalTable(medium, message.blocks));
			workerScope.postMessage({ kind: 'installed', id: message.id, ok: true });
			void tables.keep(medium, message.blocks);
		} catch (error) {
			// An unusable table leaves the recipe on its labelled preview transport.
			workerScope.postMessage({
				kind: 'installed',
				id: message.id,
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			});
		}
		return;
	}
	const { id, sky, quality, gpu = false } = message;
	try {
		const recipe = earthRecipeOf(sky);
		if (quality === 'full') aerials.warm();
		await readyDirectional(recipe, gpu);
		if (quality === 'full') keepAccepted(recipe);
		const product =
			quality === 'full'
				? await resolveWithAerial(sky, quality)
				: resolveGeographicOpticalProduct(sky, quality);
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
}
