/**
 * S1 · physical invariance of a surviving correspondence.
 *
 * A metric-preserving map says which points survived; it does not say the
 * surface stayed where it was. A rigid displacement, a moved extrusion cap or
 * an equal-area change of covered domain is still an isometry. These measures
 * compare the evaluated positions of corresponding points and the covered
 * areas, so a consumer can tell surviving correspondence from physically
 * unchanged coverage and placement. Positions are the owner's local evaluation;
 * occurrence placement is applied by the occurrence-aware caller.
 */
import { chartBarycentric, type Chart2 } from './chart-geometry';

/** Corresponding points closer than this (relative to max(1, coordinate magnitude)) did not move. */
export const PLACEMENT_TOLERANCE = 1e-9;
/** Covered areas within this fraction of the larger area are unchanged coverage. */
export const COVERAGE_TOLERANCE = 1e-9;

type Triangle2 = readonly [Chart2, Chart2, Chart2];
type World = readonly (readonly number[])[];

function affineAt(chart: Triangle2, world: World, point: Chart2): number[] | null {
	const weights = chartBarycentric(point, chart[0], chart[1], chart[2]);
	if (weights === null) return null;
	return [0, 1, 2].map(
		(axis) =>
			weights[0] * world[0]![axis]! + weights[1] * world[1]![axis]! + weights[2] * world[2]![axis]!,
	);
}

/**
 * Worst relative distance between two affine evaluations over their common
 * chart piece. The difference of two affine maps is affine, so its maximum on
 * the convex piece sits at a piece vertex: the measure is exact, not sampled.
 * NaN when either evaluation is undefined.
 */
export function pairDisplacement(
	next: Triangle2,
	nextWorld: World,
	previous: Triangle2,
	previousWorld: World,
	piece: readonly Chart2[],
): number {
	let worst = 0;
	for (const point of piece) {
		const now = affineAt(next, nextWorld, point);
		const was = affineAt(previous, previousWorld, point);
		if (now === null || was === null) return Number.NaN;
		let squared = 0;
		let scale = 1;
		for (let axis = 0; axis < 3; axis += 1) {
			const delta = now[axis]! - was[axis]!;
			squared += delta * delta;
			scale = Math.max(scale, Math.abs(now[axis]!), Math.abs(was[axis]!));
		}
		worst = Math.max(worst, Math.sqrt(squared) / scale);
	}
	return worst;
}

/**
 * A surviving piece is physically unchanged only when it is an isometry with
 * no displacement and the same covered area on both sides as their overlap.
 */
export function placementUnchanged(piece: {
	readonly class: string;
	readonly mapEligible: boolean;
	readonly oldArea: number;
	readonly newArea: number;
	readonly overlapArea: number;
	readonly worstDisplacement: number;
}): boolean {
	if (piece.oldArea === 0 && piece.newArea === 0) return piece.class === 'isometry';
	if (!piece.mapEligible || piece.class !== 'isometry') return false;
	if (!(piece.worstDisplacement <= PLACEMENT_TOLERANCE)) return false;
	const scale = COVERAGE_TOLERANCE * Math.max(piece.oldArea, piece.newArea);
	return (
		Math.abs(piece.oldArea - piece.overlapArea) <= scale &&
		Math.abs(piece.newArea - piece.overlapArea) <= scale
	);
}
