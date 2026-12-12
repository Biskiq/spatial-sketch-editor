/**
 * Directional atmosphere preparation worker (E1): solves one band block of the
 * recipe-level directional multiple-scattering table off every interactive
 * thread. Stateless between messages apart from one column table; the host
 * terminates idle workers, which releases everything.
 */
import { buildColumnTable, type ColumnTable } from '$lib/render/atmosphere/spectral/columns';
import { createSpectralMedium, type EarthRecipe } from '$lib/render/atmosphere/spectral/medium';
import type { MsBandSolution } from '$lib/render/atmosphere/spectral/ms-chords';
import {
	DIRECTIONAL_SOLVER,
	solveDirectionalBlock,
} from '$lib/render/atmosphere/spectral/ms-recipe';
import { worldBasis } from '$lib/render/atmosphere/spectral/world';

export type AtmospherePreparationRequest = {
	readonly id: number;
	readonly recipe: EarthRecipe;
	readonly bands: readonly number[];
};

export type AtmospherePreparationResponse =
	| {
			readonly id: number;
			readonly ok: true;
			readonly solution: MsBandSolution;
			readonly ms: number;
	  }
	| { readonly id: number; readonly ok: false; readonly error: string }
	/** A step of the block solved: a first-order radius or a later order (liveness and progress). */
	| { readonly id: number; readonly progress: number };

const scope = globalThis as unknown as {
	onmessage: ((event: MessageEvent<AtmospherePreparationRequest>) => void) | null;
	postMessage: (message: AtmospherePreparationResponse, transfer?: Transferable[]) => void;
};

let columns: ColumnTable | null = null;

scope.onmessage = (event) => {
	const { id, recipe, bands } = event.data;
	try {
		const t0 = performance.now();
		const medium = createSpectralMedium(recipe, worldBasis());
		if (columns?.geometryKey !== medium.geometryKey) columns = buildColumnTable(medium);
		const solution = solveDirectionalBlock(medium, columns, bands, {
			...DIRECTIONAL_SOLVER,
			observeFirstOrder: (radius) => {
				if (radius > 0) scope.postMessage({ id, progress: radius });
			},
			observeRadiance: (order) => scope.postMessage({ id, progress: order }),
		});
		scope.postMessage({ id, ok: true, solution, ms: performance.now() - t0 }, [
			solution.rayleigh.buffer,
			solution.aerosol.buffer,
			solution.groundIrradiance.buffer,
		]);
	} catch (error) {
		scope.postMessage({
			id,
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		});
	}
};
