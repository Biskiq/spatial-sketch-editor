import { polygonContainsPolygon } from '../../room/space-outline';
import { LAYOUT_GEOMETRY_EPSILON as EPSILON } from '../openings';
import { subtractRings } from './clip';
import { planMeets, type RoomPlane } from './inputs';
import type { SurfaceVoid } from './types';

export function coincident(a: number, b: number): boolean {
	return Math.abs(a - b) <= EPSILON;
}

export function voidCutsPlane(opening: SurfaceVoid, y: number): boolean {
	return opening.span[0] < y && y < opening.span[1];
}

/**
 * One total ownership order, so pairwise decisions cannot cycle and drop coverage.
 * A higher Level owns a coincident lid. On one Level the more deeply nested Room
 * owns: containment is transitive, so a contained Room is always deeper than its
 * container. The lower Room id settles the rest. Every container of a plane meets
 * whatever that plane meets, so the rank changes only where retained
 * re-evaluation already looks.
 */
export type PlaneRank = (plane: RoomPlane) => readonly (number | string)[];

export function planeRanker(planes: readonly RoomPlane[]): PlaneRank {
	const ranks = new Map<RoomPlane, readonly (number | string)[]>();
	return (plane) => {
		let rank = ranks.get(plane);
		if (rank) return rank;
		const depth = planes.filter(
			(other) =>
				other !== plane &&
				other.kind === plane.kind &&
				other.room.floorId === plane.room.floorId &&
				coincident(other.y, plane.y) &&
				planMeets(plane, other) &&
				polygonContainsPolygon(other.outline, plane.outline),
		).length;
		rank = [-plane.room.floorElevation, -depth, plane.room.roomId, plane.key];
		ranks.set(plane, rank);
		return rank;
	};
}

function precedes(a: readonly (number | string)[], b: readonly (number | string)[]): boolean {
	for (let i = 0; i < a.length; i += 1) {
		const x = a[i]!;
		const y = b[i]!;
		if (typeof x === 'number' && typeof y === 'number' ? coincident(x, y) : x === y) continue;
		return x < y;
	}
	return false;
}

export function ownsRoomPlane(
	plane: RoomPlane,
	candidates: readonly RoomPlane[],
	rank: PlaneRank,
): RoomPlane['rings'] {
	let rings = plane.rings;
	const own = rank(plane);
	for (const other of candidates) {
		if (
			other.key === plane.key ||
			other.kind !== plane.kind ||
			!coincident(other.y, plane.y) ||
			!planMeets(plane, other) ||
			!precedes(rank(other), own)
		)
			continue;
		rings = subtractRings(rings, other.rings);
	}
	return rings;
}
