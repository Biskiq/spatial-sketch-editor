/** The authored inputs that decide whether a compiled Wall may be reused. */
import type { LayoutWall, LayoutWallOpening } from '../wall/types';
import type { LayoutDerivedWallRole } from '../wall/types';
import type { LayoutVec2 } from './coordinates';

export function physicalWallRetentionKey(
	wall: LayoutWall,
	start: LayoutVec2,
	end: LayoutVec2,
	floorId: string,
	floorElevation: number,
	hostedOpenings: readonly LayoutWallOpening[],
	derivedRole: LayoutDerivedWallRole,
	sampling: boolean,
): readonly unknown[] {
	return [wall, start, end, floorId, floorElevation, hostedOpenings, derivedRole, sampling];
}
