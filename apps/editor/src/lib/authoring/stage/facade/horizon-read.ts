/**
 * The facade's read of the rail: install the source's Level catalog, merge the
 * declared surfaces and bound the signed range.
 *
 * Pure over the sheet it is given. It lives beside the facade rather than inside
 * it so the coordinator keeps one statement per dependency, and so the catalog
 * rehome (`setLevels`) cannot be separated from the merge that reads the working
 * Level.
 */
import {
	HORIZON_RANGE_MARGIN_METERS,
	mergeHorizonTicks,
	type StageHeightSheet,
	type StageHeightTick,
	type StageHorizonLevel,
	type StageHorizonTick,
} from '../stage-height-sheet';
import type { StageLayoutLevel } from '../accepted-read';

export function horizonLevelsOf(levels: readonly StageLayoutLevel[]): readonly StageHorizonLevel[] {
	return levels.map((level) => ({
		id: level.id,
		name: level.name,
		elevationMeters: level.elevationMeters,
		nextElevationMeters: level.nextElevationMeters,
	}));
}

export function readHeightTicks(
	sheet: StageHeightSheet,
	levels: readonly StageLayoutLevel[],
	declared: readonly StageHeightTick[],
	compiledTopMeters: number | null,
): readonly StageHorizonTick[] {
	return readHorizonTicks({
		sheet,
		levels: horizonLevelsOf(levels),
		declared,
		compiledTopMeters,
	});
}

export function readHorizonTicks(input: {
	readonly sheet: StageHeightSheet;
	readonly levels: readonly StageHorizonLevel[];
	readonly declared: readonly StageHeightTick[];
	readonly compiledTopMeters: number | null;
}): readonly StageHorizonTick[] {
	const { sheet, levels, declared } = input;
	// The catalog is source; ownership is session. Installing the levels first
	// keeps a removal rehome ahead of the merge that reads the working Level.
	sheet.setLevels(levels);
	const merged = mergeHorizonTicks({
		levels,
		workingLevelId: sheet.levelId(),
		declared,
	});
	// The range is the source's own extent: from the lowest Level datum down one
	// margin to the highest compiled top up one margin. A negative horizon is a
	// real working height, so the bound is signed.
	const datum = levels.find((level) => level.id === sheet.levelId())?.elevationMeters ?? 0;
	const lowestDatum =
		levels.length === 0 ? datum : Math.min(...levels.map((level) => level.elevationMeters));
	const compiledTop = input.compiledTopMeters ?? datum + 3;
	const highestKnown = Math.max(
		compiledTop,
		...merged.map((tick) => tick.worldElevationMeters),
		datum + 3,
	);
	sheet.setRange(
		lowestDatum - HORIZON_RANGE_MARGIN_METERS - datum,
		highestKnown + HORIZON_RANGE_MARGIN_METERS - datum,
	);
	return merged;
}
