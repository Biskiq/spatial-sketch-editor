/**
 * SP3 · the shared reads and edits a floor-backed Space needs in planners.
 *
 * One retirement rule (§8.1) serves Remove space and erasing the floor: the
 * record goes and, in the same candidate, every Object `roomId` and every door
 * relation naming it is cleared. Nothing else is touched: walled Rooms on, in or
 * over the floor keep their records and every reference to them.
 */
import type { LayoutDocumentWallFirst, LayoutRegion, LayoutWallFirstRoom } from '../wall/types';

/** The Space following `regionId`, if any (FB3 admits at most one). */
export function spaceFollowingRegion(
	document: Pick<LayoutDocumentWallFirst, 'rooms'>,
	regionId: string,
): LayoutWallFirstRoom | undefined {
	return document.rooms.find((room) => room.floorRegionId === regionId);
}

/** The creator-facing label of a floor Region: its name, else "*Space* floor". */
export function floorRegionLabel(
	region: Pick<LayoutRegion, 'id' | 'name'>,
	space: Pick<LayoutWallFirstRoom, 'name'> | undefined,
): string {
	return region.name ?? (space ? `${space.name} floor` : `Region '${region.id}'`);
}

export type FloorSpaceRefusal = {
	readonly code: 'space_follows_floor';
	readonly message: string;
	readonly targetIds: readonly string[];
};

/**
 * A Room shape edit (move, rotate, duplicate as a Room, exact dimensions, Add a
 * floor above) addressed to a floor-backed Space is refused: its outline is the
 * floor's, and the floor's own planners edit it.
 */
export function floorSpaceShapeRefusal(
	document: Pick<LayoutDocumentWallFirst, 'rooms'>,
	roomId: string,
	message: (name: string) => string = (name) =>
		`${name} follows its floor. Move or resize the floor instead.`,
): FloorSpaceRefusal | null {
	const room = document.rooms.find((candidate) => candidate.id === roomId);
	if (room?.floorRegionId === undefined) return null;
	return { code: 'space_follows_floor', message: message(room.name), targetIds: [roomId] };
}

/**
 * The document without one Space and with every Layout reference to it
 * cleared. A portal relation is a pair, so clearing one endpoint removes it.
 */
export function withoutSpace(
	document: LayoutDocumentWallFirst,
	roomId: string,
): LayoutDocumentWallFirst {
	return {
		...document,
		rooms: document.rooms.filter((room) => room.id !== roomId),
		objects: document.objects.map((object) => {
			if (object.roomId !== roomId) return object;
			const cleared = { ...object };
			delete cleared.roomId;
			return cleared;
		}),
		openings: document.openings.map((opening) => {
			if (!opening.connectsRoomIds?.includes(roomId)) return opening;
			const cleared = { ...opening };
			delete cleared.connectsRoomIds;
			return cleared;
		}),
	};
}

/**
 * The next unused name with this base: "Terrace", then "Terrace 2" onward. A
 * name only identifies a Space to the creator, so it never refuses.
 */
export function nextSpaceName(document: Pick<LayoutDocumentWallFirst, 'rooms'>, base: string) {
	const taken = new Set(document.rooms.map((room) => room.name));
	if (!taken.has(base)) return base;
	let index = 2;
	while (taken.has(`${base} ${index}`)) index += 1;
	return `${base} ${index}`;
}
