import { polygonContainsPolygon } from '../../room/space-outline';
import { geometryId, type LayoutGeometryIssue } from '../types';
import { LAYOUT_GEOMETRY_EPSILON as EPSILON } from '../openings';
import { intersectRings, subtractRings } from './clip';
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

export function ownsRoomPlane(
	plane: RoomPlane,
	candidates: readonly RoomPlane[],
): { rings: RoomPlane['rings']; issues: LayoutGeometryIssue[] } {
	let rings = plane.rings;
	const issues: LayoutGeometryIssue[] = [];
	for (const other of candidates) {
		if (
			other.key === plane.key ||
			other.kind !== plane.kind ||
			!coincident(other.y, plane.y) ||
			!planMeets(plane, other)
		)
			continue;
		const priority = precedence(plane, other);
		if (priority > 0) continue;
		if (priority === 0 && intersectRings(plane.rings, other.rings).length) {
			// No arbitrary winner. Remove the ambiguous area from both sides and
			// refuse publication of this compile until the authored conflict is resolved.
			const ids = [plane.room.roomId, other.room.roomId].sort();
			issues.push({
				path: '$.rooms',
				code: 'ambiguous_surface_ownership',
				message: `Coincident Room ${plane.kind} surfaces '${ids[0]}' and '${ids[1]}' have no ownership precedence.`,
				targetId: geometryId([...ids, plane.kind]),
			});
		}
		rings = subtractRings(rings, other.rings);
	}
	return { rings, issues };
}
