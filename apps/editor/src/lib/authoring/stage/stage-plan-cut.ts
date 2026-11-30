/**
 * The Plan cut and depth a working horizon implies.
 *
 * Pure, and the one place §6.4's rule is written down. The Plan reading is a
 * horizontal slice through the horizon's storey: the cut sits 1.2 m above the
 * horizon, but never inside the next Level's storey slab. Nothing here reads a
 * viewport, a camera or an authored cut — Plan has no cut control.
 *
 * The depth reaches the highest Level datum at or below the horizon, so the
 * slice shows the storey the horizon works in. Below the lowest datum there is
 * no datum to stop at, and the slice spans 1.2 m under the horizon (a pit or
 * sunken court on its own Level).
 */
import type { StageHorizonLevel } from './stage-height-sheet';

/** The default cut above the horizon when no datum or slab is close. */
export const PLAN_CUT_ABOVE_HORIZON_METERS = 1.2;

/** Clearance kept below a storey slab so the cut cannot pass through it. */
export const PLAN_CUT_SLAB_CLEARANCE_METERS = 0.05;

/** How far below the lowest Level datum a negative horizon reaches. */
export const PLAN_BELOW_LOWEST_DATUM_DEPTH_METERS = 1.2;

export type StagePlanCut = {
	/** Metres above the working Level's datum, for `cutHeightMeters`. */
	readonly cutHeightMeters: number;
	/** Slice depth from the cut down to its bottom, strictly positive. */
	readonly depthMeters: number;
	readonly cutWorldMeters: number;
	readonly bottomWorldMeters: number;
};

export function stagePlanCut(input: {
	readonly levels: readonly StageHorizonLevel[];
	readonly levelId: string;
	readonly heightMeters: number;
	/**
	 * World elevations of the undersides of flat floor carriers owned by the next
	 * Level's storey. Empty until a multi-Level source can supply them.
	 */
	readonly nextStoreySlabUndersidesMeters?: readonly number[];
}): StagePlanCut {
	const levels = [...input.levels].sort((a, b) => a.elevationMeters - b.elevationMeters);
	const level = levels.find((candidate) => candidate.id === input.levelId) ?? levels[0] ?? null;
	const datum = level?.elevationMeters ?? 0;
	const horizon = datum + input.heightMeters;
	const next = levels.find((candidate) => candidate.elevationMeters > horizon + 1e-9) ?? null;
	const undersides = (input.nextStoreySlabUndersidesMeters ?? []).filter(
		(value) => Number.isFinite(value) && value > horizon + 1e-9,
	);
	// The next storey's floor is the hard ceiling; a slab hanging below that datum
	// is the closer one. Anything at or below the horizon cannot clamp the cut.
	const ceiling =
		next === null && undersides.length === 0
			? Number.POSITIVE_INFINITY
			: Math.min(next?.elevationMeters ?? Number.POSITIVE_INFINITY, ...undersides);
	const cutWorld = Math.max(
		horizon,
		horizon +
			Math.min(PLAN_CUT_ABOVE_HORIZON_METERS, ceiling - horizon - PLAN_CUT_SLAB_CLEARANCE_METERS),
	);
	const datumBelow = levels
		.filter((candidate) => candidate.elevationMeters <= horizon + 1e-9)
		.at(-1);
	const bottomWorld =
		datumBelow === undefined
			? horizon - PLAN_BELOW_LOWEST_DATUM_DEPTH_METERS
			: datumBelow.elevationMeters;
	// Plan parameters require a positive depth. A cut exactly on the bottom is
	// only reachable with a ceiling at the horizon; keep a hairline slice rather
	// than refusing the reading.
	const depthMeters = Math.max(cutWorld - bottomWorld, 0.01);
	return {
		cutHeightMeters: cutWorld - datum,
		depthMeters,
		cutWorldMeters: cutWorld,
		bottomWorldMeters: cutWorld - depthMeters,
	};
}
