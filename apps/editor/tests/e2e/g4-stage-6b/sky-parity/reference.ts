/** Solves one recipe on the CPU: `reference.ts <folder> <recipe>`. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildColumnTable } from '$lib/render/atmosphere/spectral/columns';
import { createSpectralMedium } from '$lib/render/atmosphere/spectral/medium';
import {
	directionalBlocks,
	solveDirectionalBlock,
} from '$lib/render/atmosphere/spectral/ms-recipe';
import { encodeDirectionalTable } from '$lib/render/atmosphere/spectral/ms-table-file';
import { worldBasis } from '$lib/render/atmosphere/spectral/world';
import { RECIPES } from './recipes';

const [folder, name] = process.argv.slice(-2) as [string, string];
const medium = createSpectralMedium(RECIPES[name]!, worldBasis());
const columns = buildColumnTable(medium);
const from = performance.now();
const blocks = directionalBlocks(medium).map((bands) => solveDirectionalBlock(medium, columns, bands));
const table = Buffer.from(encodeDirectionalTable(medium, blocks)).toString('base64');
writeFileSync(
	join(folder, `cpu-${name}.json`),
	JSON.stringify({ table, recipe: RECIPES[name], solveMs: performance.now() - from }),
);
