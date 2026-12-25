/** WS9 A1 · every band of the shipped directional table has the bits the solver gives today. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildColumnTable } from '$lib/render/atmosphere/spectral/columns';
import { createSpectralMedium } from '$lib/render/atmosphere/spectral/medium';
import {
	directionalBlocks,
	solveDirectionalBlock,
} from '$lib/render/atmosphere/spectral/ms-recipe';
import { encodeDirectionalTable } from '$lib/render/atmosphere/spectral/ms-table-file';
import { worldBasis } from '$lib/render/atmosphere/spectral/world';
import { defaultSkyRecipe } from '$lib/render/geographic-environment';

describe('the shipped directional table', () => {
	it('is exactly what the solver writes', { timeout: 120_000 }, () => {
		const medium = createSpectralMedium(defaultSkyRecipe(), worldBasis());
		const columns = buildColumnTable(medium);
		const blocks = directionalBlocks(medium).map((bands) =>
			solveDirectionalBlock(medium, columns, bands),
		);
		const shipped = readFileSync('src/lib/render/atmosphere/spectral/default-directional.bin');
		expect(Buffer.compare(encodeDirectionalTable(medium, blocks), new Uint8Array(shipped))).toBe(0);
	});
});
