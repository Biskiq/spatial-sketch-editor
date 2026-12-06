/**
 * SP3 · the incremental gate's floor-backed Space rules (plan §5, F5).
 *
 * A floor-backed Space is re-admitted when the Region it follows changes or
 * goes, and so are its relations: the Region's Level is the Space's Level, so
 * an Object `roomId` or a portal may now cross Levels. FB3 is pairwise, so
 * every co-follower of a re-admitted Space is re-admitted too.
 */
import type { LayoutDocumentIssue } from '../plan/issue';
import type { LayoutWallFirstRoom } from '../wall/types';
import type { GateIndex } from './document-gate-index';

export function addFloorSpaceRechecks(input: {
	readonly rooms: readonly LayoutWallFirstRoom[];
	readonly gateIndex: GateIndex;
	readonly previousIndex: GateIndex;
	readonly regionIds: Iterable<string>;
	readonly recheckRoomIds: Set<string>;
	readonly recheckOpeningIds: Set<string>;
	readonly recheckObjectIds: Set<string>;
}): void {
	const { gateIndex, previousIndex, recheckRoomIds } = input;
	for (const regionId of input.regionIds) {
		for (const roomId of [
			...(gateIndex.roomsByRegion.get(regionId) ?? []),
			...(previousIndex.roomsByRegion.get(regionId) ?? []),
		]) {
			recheckRoomIds.add(roomId);
			for (const openingId of gateIndex.openingsByRoom.get(roomId) ?? [])
				input.recheckOpeningIds.add(openingId);
			for (const objectId of gateIndex.objectsByRoom.get(roomId) ?? [])
				input.recheckObjectIds.add(objectId);
		}
	}
	for (const roomId of [...recheckRoomIds]) {
		const room = input.rooms[gateIndex.roomIndexById.get(roomId) ?? -1];
		if (room?.floorRegionId === undefined) continue;
		for (const follower of gateIndex.roomsByRegion.get(room.floorRegionId) ?? [])
			recheckRoomIds.add(follower);
	}
}

/** FB2/FB3 for one floor-backed Space, in the full gate's order and words. */
export function checkFloorBackedRoom(
	roomIndex: number,
	room: LayoutWallFirstRoom,
	regionId: string,
	index: GateIndex,
	issues: LayoutDocumentIssue[],
): void {
	const path = `$.rooms[${roomIndex}].floorRegionId`;
	const region = index.regionById.get(regionId);
	if (!region) {
		issues.push({ path, code: 'missing_reference', message: `Unknown regionId '${regionId}'` });
		return;
	}
	if (region.role !== 'floor') {
		issues.push({
			path,
			code: 'space_floor_not_floor',
			message: `Space '${room.id}' follows Region '${region.id}', which is not a floor`,
		});
		return;
	}
	let first: { readonly id: string; readonly index: number } | undefined;
	for (const follower of index.roomsByRegion.get(regionId) ?? []) {
		const followerIndex = index.roomIndexById.get(follower);
		if (followerIndex === undefined) continue;
		if (first === undefined || followerIndex < first.index)
			first = { id: follower, index: followerIndex };
	}
	if (first !== undefined && first.index < roomIndex) {
		issues.push({
			path,
			code: 'space_floor_shared',
			message: `Region '${region.id}' already carries Space '${first.id}'`,
		});
	}
}
