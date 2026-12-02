import { polygonContainsPolygon } from '../../room/space-outline';
import { LAYOUT_GEOMETRY_EPSILON as EPSILON } from '../openings';
import { subtractRings } from './clip';
import { planMeets, type RoomPlane } from './inputs';
import type { SurfaceVoid } from './types';

export function coincident(a: number, b: number): boolean {
	return Math.abs(a - b) <= EPSILON;
}

function precedence(a: RoomPlane, b: RoomPlane): number {
	if (a.room.floorId !== b.room.floorId) {
		const delta =
			a.kind === 'lid'
				? a.room.floorElevation - b.room.floorElevation
				: b.room.ceilingElevation - a.room.ceilingElevation;
		return coincident(delta, 0) ? 0 : Math.sign(delta);
	}
	const aContains = polygonContainsPolygon(a.outline, b.outline);
	const bContains = polygonContainsPolygon(b.outline, a.outline);
	return Number(bContains) - Number(aContains);
}

export function voidCutsPlane(opening: SurfaceVoid, y: number): boolean {
	return opening.span[0] < y && y < opening.span[1];
}

/**
 * Same-Level containment and cross-Level vertical order decide ownership. Independent
 * overlaps with neither are admitted; the lower Room id keeps the shared area so
 * physical coverage stays whole and deterministic without refusing the compile.
 */
function ambiguousWinner(a: RoomPlane, b: RoomPlane): number {
	if (a.room.roomId === b.room.roomId) return a.key < b.key ? 1 : -1;
	return a.room.roomId < b.room.roomId ? 1 : -1;
}

export function ownsRoomPlane(
	plane: RoomPlane,
	candidates: readonly RoomPlane[],
): RoomPlane['rings'] {
	let rings = plane.rings;
	for (const other of candidates) {
		if (
			other.key === plane.key ||
			other.kind !== plane.kind ||
			!coincident(other.y, plane.y) ||
			!planMeets(plane, other)
		)
			continue;
		const priority = precedence(plane, other) || ambiguousWinner(plane, other);
		if (priority > 0) continue;
		rings = subtractRings(rings, other.rings);
	}
	return rings;
}
