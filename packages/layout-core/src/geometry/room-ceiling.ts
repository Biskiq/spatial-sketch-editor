/** ML11b Room ceiling derivation from the Room's one class base. */
import type { LayoutDocumentWallFirst, LayoutWall } from '../wall/types';
import { wallBase } from '../wall/base';

/**
 * `datum + class base + max(boundary height)` for every resolvable closed Room.
 * A missing or mixed-base boundary is left absent: the shared core owns the
 * blocking `room_ceiling_undefined` issue, never a manufactured ceiling.
 */
export function deriveRoomCeilingElevations(
	rooms: LayoutDocumentWallFirst['rooms'],
	wallById: ReadonlyMap<string, LayoutWall>,
	datum: number,
): Map<string, number> {
	const ceilings = new Map<string, number>();
	for (const room of rooms) {
		const heights: number[] = [];
		let resolved = room.boundary.length > 0;
		let baseOffset = 0;
		let baseResolved = false;
		for (const ref of room.boundary) {
			const wall = wallById.get(ref.wallId);
			if (!wall || !Number.isFinite(wall.height)) {
				resolved = false;
				break;
			}
			if (!baseResolved) {
				baseOffset = wallBase(wall);
				baseResolved = true;
			} else if (wallBase(wall) !== baseOffset) {
				resolved = false;
				break;
			}
			heights.push(wall.height);
		}
		if (resolved && heights.length > 0) {
			ceilings.set(room.id, datum + baseOffset + Math.max(...heights));
		}
	}
	return ceilings;
}
