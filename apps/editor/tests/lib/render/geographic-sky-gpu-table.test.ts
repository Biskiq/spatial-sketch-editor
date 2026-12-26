/**
 * WS9 A2 · with a GPU a recipe nobody solved yet has no preview: its table is solved before the
 * picture, once, and goes to disk only when the recipe is accepted.
 */
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { geographicSkyFrom, type SceneGeographicSky } from '@portfolio/project-model/units';
import { decodeDirectionalTable } from '$lib/render/atmosphere/spectral/ms-table-file';
import { createSpectralMedium } from '$lib/render/atmosphere/spectral/medium';
import { worldBasis, worldRecipeBuilds } from '$lib/render/atmosphere/spectral/world';
import { DEFAULT_SKY_SITE, defaultSkyRecipe } from '$lib/render/geographic-environment';
import type { GeographicSkyWorkerResponse } from '$lib/render/geographic-sky.worker';

const solve = vi.fn();
vi.mock('$lib/render/atmosphere/gpu/session', () => ({ createDirectionalSolver: () => solve }));
const keep = vi.fn(async () => {});
vi.mock('$lib/render/directional-tables', () => ({
	createDirectionalTables: () => ({ find: async () => null, keep }),
}));

it('solves the table of a new recipe before its first picture', { timeout: 60_000 }, async () => {
	const bytes = readFileSync('src/lib/render/atmosphere/spectral/default-directional.bin');
	// Which table it is does not matter here: the default one stands in for each.
	const table = decodeDirectionalTable(
		createSpectralMedium(defaultSkyRecipe(), worldBasis()),
		new Uint8Array(bytes).buffer,
	)!;
	solve.mockImplementation(async () => [table]);
	const scope = globalThis as unknown as {
		onmessage: ((event: { data: unknown }) => void) | null;
		postMessage: unknown;
	};
	const replies: GeographicSkyWorkerResponse[] = [];
	const before = scope.postMessage;
	scope.postMessage = (message: GeographicSkyWorkerResponse) => replies.push(message);
	try {
		await import('$lib/render/geographic-sky.worker');
		let id = 0;
		const transport = async (sky: SceneGeographicSky, quality: 'coarse' | 'full', gpu = true) => {
			id += 1;
			scope.onmessage!({ data: { id, sky, quality, gpu } });
			await vi.waitFor(() => expect(replies.some((r) => 'id' in r && r.id === id)).toBe(true), {
				timeout: 30_000,
			});
			const reply = replies.find((r) => 'id' in r && r.id === id)!;
			if (!('product' in reply)) throw new Error(JSON.stringify(reply));
			return reply.product.validity.transport;
		};
		const sky = geographicSkyFrom({
			site: { ...DEFAULT_SKY_SITE },
			instant: { utcSeconds: 1_750_514_400, offsetMinutes: -240 },
		});
		const haze = (aerosolOpticalDepth: number) => ({
			...sky,
			atmosphere: { ...sky.atmosphere, aerosolOpticalDepth },
		});
		for (const depth of [0.2, 0.3, 0.4])
			expect(await transport(haze(depth), 'coarse')).toBe('directional');
		expect(solve).toHaveBeenCalledTimes(3);
		expect(keep).not.toHaveBeenCalled();
		expect(await transport(haze(0.4), 'full')).toBe('directional');
		expect(solve).toHaveBeenCalledTimes(3);
		expect(keep).toHaveBeenCalledTimes(1);
		expect(worldRecipeBuilds()).toBe(0);

		// Without room for it on the GPU, the solver is not even asked.
		expect(await transport(haze(0.45), 'coarse', false)).toBe('preview');
		expect(solve).toHaveBeenCalledTimes(3);

		solve.mockImplementation(async () => null);
		expect(await transport(haze(0.5), 'coarse')).toBe('preview');
		expect(worldRecipeBuilds()).toBe(2);
	} finally {
		scope.postMessage = before;
		scope.onmessage = null;
	}
});
