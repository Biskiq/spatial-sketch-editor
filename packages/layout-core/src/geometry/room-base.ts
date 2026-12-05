/** ML11b Room base, floor and ceiling frame. */
import type { LayoutDocumentWallFirst, LayoutWall } from '../wall/types';
import { wallBase } from '../wall/base';
import type { CompilerFloorSource, CompilerRoomSource } from './types';

/** The first resolvable boundary Wall names a Room's one class base. */
export function roomClassBaseOffset(
	boundary: LayoutDocumentWallFirst['rooms'][number]['boundary'],
	wallById: ReadonlyMap<string, LayoutWall>,
): number {
	for (const ref of boundary) {
		const wall = wallById.get(ref.wallId);
		if (wall) return wallBase(wall);
	}
	return 0;
}

/** Datum + base + the Room's derived ceiling height, when it has one. */
export function derivedRoomCeiling(
	datum: number,
	baseOffset: number,
	ceilingHeight: number | undefined,
): number | undefined {
	return ceilingHeight === undefined ? undefined : datum + baseOffset + ceilingHeight;
}

export type RoomVerticalFrame = {
	baseOffset: number;
	floorElevation: number;
	ceilingElevation: number;
	roomVerticalExtent: number;
};

/** World floor/ceiling plus the local extent the Opening splitter reads. */
export function roomVerticalFrame(
	roomSource: CompilerRoomSource,
	floor: CompilerFloorSource,
): RoomVerticalFrame {
	const baseOffset = roomSource.baseOffset ?? 0;
	const floorElevation = floor.elevation + baseOffset;
	const ceilingElevation = roomSource.ceilingElevation ?? floorElevation + (floor.height ?? 0);
	return {
		baseOffset,
		floorElevation,
		ceilingElevation,
		roomVerticalExtent: ceilingElevation - floorElevation,
	};
}
