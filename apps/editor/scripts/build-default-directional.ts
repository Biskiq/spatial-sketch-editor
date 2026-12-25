/**
 * Solves the directional table of the default Sky and writes the file the app ships.
 * Run after any change of the solver, its data or the default recipe:
 *   npx vite-node scripts/build-default-directional.ts
 */
import { writeFileSync } from 'node:fs';

import { buildColumnTable } from '../src/lib/render/atmosphere/spectral/columns';
import { createSpectralMedium } from '../src/lib/render/atmosphere/spectral/medium';
import {
	directionalBlocks,
	solveDirectionalBlock,
} from '../src/lib/render/atmosphere/spectral/ms-recipe';
import { encodeDirectionalTable } from '../src/lib/render/atmosphere/spectral/ms-table-file';
import { worldBasis } from '../src/lib/render/atmosphere/spectral/world';
import { defaultSkyRecipe } from '../src/lib/render/geographic-environment';

const medium = createSpectralMedium(defaultSkyRecipe(), worldBasis());
const columns = buildColumnTable(medium);
const blocks = directionalBlocks(medium).map((bands) => solveDirectionalBlock(medium, columns, bands));
const file = new URL('../src/lib/render/atmosphere/spectral/default-directional.bin', import.meta.url);
writeFileSync(file, encodeDirectionalTable(medium, blocks));
