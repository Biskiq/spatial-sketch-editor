/**
 * Recipe-level preparation of the directional multiple-scattering table.
 *
 * The table depends only on the Earth recipe (never on the instant, bodies,
 * observer or camera): it is per unit top-of-atmosphere body irradiance over
 * every body cosine. Preparation is expensive and runs asynchronously in band
 * blocks (`solveDirectionalBlock`, one worker each); the World meanwhile renders
 * its labelled isotropic preview (Ψ). `assembleDirectionalTable` joins the
 * blocks into the delivered `MsTable`.
 */

import type { ColumnTable } from './columns';
import type { SpectralMedium } from './medium';
import type { MsBandSolution, MsSolverOptions } from './ms-chords';
import { assembleMsTable, type MsTable } from './ms-field';
import { MS_PATH_DEFAULTS } from './ms-first';
import { buildMsGrid, MS_GRID_DEFAULTS, type MsGridOptions } from './ms-grid';
import { solveMsBands } from './ms-orders';

/** Data version of the directional table; part of every key. */
export const DIRECTIONAL_TABLE_VERSION = 'e1-ms/2';

/**
 * The qualified solver configuration (QA record: staged and full reference
 * comparison, resolution ladder). Coarse delivery reads the same table.
 */
export const DIRECTIONAL_GRID: Required<MsGridOptions> = { ...MS_GRID_DEFAULTS };

export const DIRECTIONAL_SOLVER: MsSolverOptions = { ...DIRECTIONAL_GRID, ...MS_PATH_DEFAULTS };

/** Bands per preparation block (one worker each). */
export const DIRECTIONAL_BLOCK_BANDS = 3;

export function directionalTableKey(
	medium: SpectralMedium,
	options: MsSolverOptions = DIRECTIONAL_SOLVER,
): string {
	const grid = { ...DIRECTIONAL_GRID, ...options };
	return [
		DIRECTIONAL_TABLE_VERSION,
		medium.recipeKey,
		grid.radiusCount,
		grid.cosineCount,
		grid.upIntervals,
		grid.downIntervals,
		grid.groundIntervals,
		grid.azimuthIntervals,
		grid.degree,
	].join('|');
}

/** Band blocks of a basis, in order. */
export function directionalBlocks(
	medium: SpectralMedium,
	size = DIRECTIONAL_BLOCK_BANDS,
): number[][] {
	const n = medium.rayleigh.length;
	const blocks: number[][] = [];
	for (let b = 0; b < n; b += size)
		blocks.push(Array.from({ length: Math.min(size, n - b) }, (_, k) => b + k));
	return blocks;
}

/** Solve one band block (worker entry). */
export function solveDirectionalBlock(
	medium: SpectralMedium,
	columns: ColumnTable,
	bands: readonly number[],
	options: MsSolverOptions = DIRECTIONAL_SOLVER,
): MsBandSolution {
	const { grid: _grid, ...solution } = solveMsBands(medium, columns, { ...options, bands });
	return solution;
}

export function assembleDirectionalTable(
	medium: SpectralMedium,
	blocks: readonly MsBandSolution[],
	options: MsSolverOptions = DIRECTIONAL_SOLVER,
): MsTable {
	const solved = new Set(blocks.flatMap((b) => b.bands));
	for (let b = 0; b < medium.rayleigh.length; b += 1)
		if (!solved.has(b)) throw new Error(`directional table: band ${b} missing`);
	return assembleMsTable(
		medium,
		buildMsGrid(medium, options),
		blocks,
		directionalTableKey(medium, options),
	);
}

/** Whole table on the calling thread (tests, qualification and no-worker fallback). */
export function buildDirectionalTable(
	medium: SpectralMedium,
	columns: ColumnTable,
	options: MsSolverOptions = DIRECTIONAL_SOLVER,
): MsTable {
	const grid = buildMsGrid(medium, options);
	const blocks = directionalBlocks(medium).map((bands) => {
		const { grid: _grid, ...solution } = solveMsBands(
			medium,
			columns,
			{ ...options, bands },
			undefined,
		);
		return solution;
	});
	return assembleMsTable(medium, grid, blocks, directionalTableKey(medium, options));
}

/** Bytes a table keeps resident (delivered arrays; the grid is small and rebuilt per table). */
export function directionalTableBytes(table: MsTable): number {
	return table.rayleigh.byteLength + table.aerosol.byteLength + table.groundDiffuse.data.byteLength;
}
