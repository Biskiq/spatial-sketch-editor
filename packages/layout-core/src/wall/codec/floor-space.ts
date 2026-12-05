/**
 * SP3 · codec rules for a floor-backed Space (plan §5).
 *
 * Shape (I1′, FB1, FB4): a Space that follows a floor has one outline source
 * and no Wall-derived facts; mixed records are refused, never read greedily.
 * References (FB2, FB3, FB5): it names one existing floor Region, no other
 * Space follows that Region, and its Level is the Region's Level.
 */
import type { LayoutDocumentIssue } from '../../plan/issue';
import type {
	LayoutRegion,
	LayoutSpaceVirtualEdge,
	LayoutWallFirstRoom,
	OrientedWallRef,
} from '../types';
import { addIssue, readId } from './readers';

/**
 * Step 1 — read a record that carries `floorRegionId`, after its shared fields.
 * Every shape refusal is recorded; the Space parses only when none applies to
 * a field it needs.
 */
export function parseFloorSpace(
	value: unknown,
	parts: {
		readonly id: string | undefined;
		readonly name: string | undefined;
		readonly boundary: OrientedWallRef[] | undefined;
		readonly virtualEdges: LayoutSpaceVirtualEdge[] | undefined;
		readonly overhead: LayoutWallFirstRoom['overhead'] | undefined;
		readonly round: unknown;
	},
	path: string,
	issues: LayoutDocumentIssue[],
): LayoutWallFirstRoom | undefined {
	const floorRegionId = readId(value, `${path}.floorRegionId`, issues);
	const { id, name, boundary, virtualEdges, overhead } = parts;
	if ((boundary?.length ?? 0) > 0 || (virtualEdges?.length ?? 0) > 0) {
		addIssue(
			issues,
			`${path}.floorRegionId`,
			'space_floor_with_walls',
			'A Space that follows a floor has no boundary Walls or virtual edges',
		);
	}
	if (parts.round !== undefined) {
		addIssue(
			issues,
			`${path}.round`,
			'space_floor_round',
			'A Space that follows a floor cannot be Round',
		);
	}
	if (overhead !== undefined && overhead !== 'open-to-sky') {
		addIssue(
			issues,
			`${path}.overhead`,
			'space_floor_overhead',
			'A Space that follows a floor is open to sky',
		);
	}
	if (!id || !name || !boundary || !virtualEdges || !overhead || !floorRegionId) return undefined;
	return { id, name, boundary, virtualEdges, overhead, floorRegionId };
}

/**
 * Steps 4–5 — one floor-backed Space's Region reference. Returns the Space's
 * derived Level, or `undefined` after recording the first refusal.
 * `floorFollower` holds the first Space seen per Region, in document order.
 */
export function floorSpaceLevel(
	room: LayoutWallFirstRoom & { readonly floorRegionId: string },
	path: string,
	regionById: ReadonlyMap<string, LayoutRegion>,
	floorFollower: Map<string, string>,
	issues: LayoutDocumentIssue[],
): string | undefined {
	const region = regionById.get(room.floorRegionId);
	if (!region) {
		addIssue(issues, path, 'missing_reference', `Unknown regionId '${room.floorRegionId}'`);
		return undefined;
	}
	if (region.role !== 'floor') {
		addIssue(
			issues,
			path,
			'space_floor_not_floor',
			`Space '${room.id}' follows Region '${region.id}', which is not a floor`,
		);
		return undefined;
	}
	const follower = floorFollower.get(region.id);
	if (follower !== undefined) {
		addIssue(
			issues,
			path,
			'space_floor_shared',
			`Region '${region.id}' already carries Space '${follower}'`,
		);
		return undefined;
	}
	floorFollower.set(region.id, room.id);
	return region.levelId;
}
