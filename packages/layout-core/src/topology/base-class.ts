/**
 * Base classes (ML11a): which Walls of one Level projection share a planar graph.
 *
 * A Wall's **base** is its floor-local bottom, the Level datum plus `baseOffset`
 * (format 15, ML11b). Until then every admitted Wall reads base 0, so every Level
 * has exactly one class and each rule below is the identity on it (G0).
 *
 * ```text
 * band(wall)        [base, base + height + max top rise], floor-local
 * base class        the Walls of one Level with one exact base
 * junction          every incident Wall shares one base     junction_mixed_base
 * distinct bases    differ by at least 1 mm                 near_coincident_bases
 * ```
 *
 * The band reaches the Wall's highest top, not its eave: a gable apex that rises
 * into a railing above the eave is a physical clash, and the band test must see it.
 *
 * Bases compare by exact stored value. The 1 mm refusal is what keeps classes from
 * chaining by tolerance: two bases are either the same class or at least 1 mm apart.
 */
import type { LayoutGeometryIssue } from '../geometry/types';
import { JUNCTION_BAND_EPSILON } from '../wall/junction/geometry';
import type { LayoutDocumentWallFirst, LayoutWall, LayoutWallFirstRoom } from '../wall/types';
import { wallTopMaxRise } from '../wall/wall-top';

/** Two distinct bases on one Level must be at least this far apart. */
export const NEAR_COINCIDENT_BASE_METERS = 0.001;

/** Rounding slack on the 1 mm rule: 1.001 − 1 evaluates to 0.000999…, still 1 mm. */
const NEAR_COINCIDENT_SLACK = 1e-9;

/** Two bands must overlap by more than this for planarity to relate their Walls. */
export const BASE_BAND_OVERLAP_EPSILON = JUNCTION_BAND_EPSILON;

/** The one base reader: floor-local metres above the Wall's Level datum. */
export function wallBase(wall: Pick<LayoutWall, 'baseOffset'>): number {
	return wall.baseOffset ?? 0;
}

export type WallBand = { readonly bottom: number; readonly top: number };

/** The Wall's floor-local vertical band, from its base to its highest top. */
export function wallBand(wall: Pick<LayoutWall, 'baseOffset' | 'height' | 'top'>): WallBand {
	const bottom = wallBase(wall);
	return { bottom, top: bottom + wall.height + wallTopMaxRise(wall.top) };
}

/** True when two bands share more than {@link BASE_BAND_OVERLAP_EPSILON} of height. */
export function bandsOverlap(first: WallBand, second: WallBand): boolean {
	return (
		Math.min(first.top, second.top) - Math.max(first.bottom, second.bottom) >
		BASE_BAND_OVERLAP_EPSILON
	);
}

/** True when every Wall reads one base: the G0 case, where each rule is the identity. */
export function hasSingleBaseClass(walls: readonly Pick<LayoutWall, 'baseOffset'>[]): boolean {
	if (walls.length === 0) return true;
	const first = wallBase(walls[0]!);
	for (const wall of walls) if (wallBase(wall) !== first) return false;
	return true;
}

/** Walls per base, in ascending base order; each list keeps document order. */
export function wallsByBaseClass<W extends Pick<LayoutWall, 'baseOffset'>>(
	walls: readonly W[],
): Map<number, W[]> {
	const byBase = new Map<number, W[]>();
	for (const wall of walls) {
		const base = wallBase(wall);
		const members = byBase.get(base);
		if (members) members.push(wall);
		else byBase.set(base, [wall]);
	}
	return new Map([...byBase].sort(([a], [b]) => a - b));
}

/**
 * The class of a Room or Space: the one base its boundary Walls share.
 * `undefined` when it names no Wall present in `wallById`; `'mixed'` when its Walls
 * stand on two bases, which is borrowed-boundary closure (§12.1), not a class.
 */
export function roomBaseClass(
	room: Pick<LayoutWallFirstRoom, 'boundary'>,
	wallById: ReadonlyMap<string, Pick<LayoutWall, 'baseOffset'>>,
): number | 'mixed' | undefined {
	let base: number | undefined;
	for (const ref of room.boundary) {
		const wall = wallById.get(ref.wallId);
		if (!wall) continue;
		const next = wallBase(wall);
		if (base === undefined) base = next;
		else if (next !== base) return 'mixed';
	}
	return base;
}

/**
 * The class rules every later stage relies on: finite bases, distinct bases at
 * least 1 mm apart, and one base per Junction. Silent on a one-class Level.
 */
export function validateBaseClasses(
	document: Pick<LayoutDocumentWallFirst, 'walls' | 'junctions'>,
): LayoutGeometryIssue | undefined {
	if (hasSingleBaseClass(document.walls)) {
		const wall = document.walls[0];
		if (!wall || Number.isFinite(wallBase(wall))) return undefined;
	}
	for (const wall of document.walls) {
		if (Number.isFinite(wallBase(wall))) continue;
		return {
			path: `walls.${wall.id}.baseOffset`,
			code: 'invalid_value',
			message: `Wall '${wall.id}' needs a finite base`,
			targetId: wall.id,
		};
	}
	const classes = [...wallsByBaseClass(document.walls)];
	for (let index = 1; index < classes.length; index += 1) {
		const [lowerBase, [lower]] = classes[index - 1]!;
		const [upperBase, [upper]] = classes[index]!;
		if (upperBase - lowerBase >= NEAR_COINCIDENT_BASE_METERS - NEAR_COINCIDENT_SLACK) continue;
		return {
			path: `walls.${upper!.id}.baseOffset`,
			code: 'near_coincident_bases',
			message: `Walls '${lower!.id}' and '${upper!.id}' stand on bases ${lowerBase} m and ${upperBase} m: distinct bases on one Level must be at least 1 mm apart`,
			targetId: upper!.id,
		};
	}
	const firstByJunction = new Map<string, LayoutWall>();
	const indexByJunction = new Map(
		document.junctions.map((junction, index) => [junction.id, index]),
	);
	for (const wall of document.walls) {
		for (const junctionId of [wall.startJunctionId, wall.endJunctionId]) {
			const first = firstByJunction.get(junctionId);
			if (!first) {
				firstByJunction.set(junctionId, wall);
				continue;
			}
			if (wallBase(first) === wallBase(wall)) continue;
			return {
				path: `junctions[${indexByJunction.get(junctionId) ?? -1}]`,
				code: 'junction_mixed_base',
				message: `Junction '${junctionId}' joins Walls on different bases: '${first.id}' at ${wallBase(first)} m and '${wall.id}' at ${wallBase(wall)} m`,
				targetId: junctionId,
			};
		}
	}
	return undefined;
}
