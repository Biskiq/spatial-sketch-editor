import type { LayoutDocumentIssue } from '../plan/issue';
import type { LayoutJunction, LayoutLevel, LayoutWall, LayoutWallFirstRoom } from './types';

type WallAndRooms = {
	readonly walls: readonly LayoutWall[];
	readonly rooms: readonly LayoutWallFirstRoom[];
};

type OwnershipInput = WallAndRooms & {
	readonly levels: readonly LayoutLevel[];
	readonly junctions: readonly LayoutJunction[];
};

export type LayoutJunctionWallReference = {
	readonly junctionId: string;
	readonly wallId: string;
	readonly levelId: string;
	readonly wallIndex: number;
};

export type LayoutJunctionSpaceReference = {
	readonly junctionId: string;
	readonly roomId: string;
	readonly levelId: string;
	readonly roomIndex: number;
	readonly edgeIndex: number;
	readonly endpoint: 'start' | 'end';
};

/**
 * One Junction's derived Level ownership.
 *
 * A Junction belongs to the Level of its incident Walls. A Junction referenced
 * only by a Space's virtual edges belongs to that Space's Level. In a one-Level
 * document an otherwise unreferenced Junction belongs to that sole Level: there
 * is no second plan on which it could sit, and the one-Level projection is the
 * document itself. Both routes are recorded, so a document that mixes them can
 * be refused by the one reader, projected by `projectLevel` and spliced by
 * `spliceLevel` without each caller inventing a different precedence.
 */
export type LayoutJunctionOwnership = {
	/** Distinct Levels named by incident Walls, in authored order. */
	readonly wallLevelIds: readonly string[];
	/** Distinct Levels named by the virtual edges of Rooms that reference it. */
	readonly spaceLevelIds: readonly string[];
	/** Every incident Wall, in authored order. */
	readonly wallReferences: readonly LayoutJunctionWallReference[];
	/** Every virtual-edge endpoint, in documented Room/edge order. */
	readonly spaceReferences: readonly LayoutJunctionSpaceReference[];
	/** The one derived owner, or `undefined` when the routes disagree. */
	readonly levelId: string | undefined;
	/** True when the routes name more than one Level. */
	readonly conflict: boolean;
};

/**
 * The canonical Level of each Room ({@link roomLevelOf}): its boundary Walls'
 * Level when they agree, or for a floor-backed Space its floor Region's Level.
 *
 * A Room with no boundary or a boundary crossing Levels has no derived Level;
 * those conditions are refused by the structural reader, not redefined here.
 */
export function roomLevels(
	document: WallAndRooms & {
		readonly regions?: readonly { readonly id: string; readonly levelId: string }[];
	},
): Map<string, string> {
	const wallLevelById = new Map(document.walls.map((wall) => [wall.id, wall.levelId] as const));
	const regionLevelById = new Map(
		(document.regions ?? []).map((region) => [region.id, region.levelId] as const),
	);
	const result = new Map<string, string>();
	for (const room of document.rooms) {
		const levelId = roomLevelOf(room, wallLevelById, regionLevelById);
		if (levelId !== undefined) result.set(room.id, levelId);
	}
	return result;
}

/** Every virtual-edge reference, in documented Room/edge order. */
export function junctionSpaceReferences(
	document: WallAndRooms,
): readonly LayoutJunctionSpaceReference[] {
	const levels = roomLevels(document);
	const references: LayoutJunctionSpaceReference[] = [];
	for (const [roomIndex, room] of document.rooms.entries()) {
		const levelId = levels.get(room.id);
		if (levelId === undefined) continue;
		for (const [edgeIndex, edge] of room.virtualEdges.entries()) {
			references.push({
				junctionId: edge.startJunctionId,
				roomId: room.id,
				levelId,
				roomIndex,
				edgeIndex,
				endpoint: 'start',
			});
			references.push({
				junctionId: edge.endJunctionId,
				roomId: room.id,
				levelId,
				roomIndex,
				edgeIndex,
				endpoint: 'end',
			});
		}
	}
	return references;
}

/** Derive every Junction's owner once. */
export function layoutJunctionOwnership(
	document: OwnershipInput,
): Map<string, LayoutJunctionOwnership> {
	const wallReferences = new Map<string, LayoutJunctionWallReference[]>();
	for (const [wallIndex, wall] of document.walls.entries()) {
		for (const junctionId of [wall.startJunctionId, wall.endJunctionId]) {
			const refs = wallReferences.get(junctionId);
			const reference = { junctionId, wallId: wall.id, levelId: wall.levelId, wallIndex };
			if (refs) refs.push(reference);
			else wallReferences.set(junctionId, [reference]);
		}
	}
	const spaceReferences = new Map<string, LayoutJunctionSpaceReference[]>();
	for (const reference of junctionSpaceReferences(document)) {
		const refs = spaceReferences.get(reference.junctionId);
		if (refs) refs.push(reference);
		else spaceReferences.set(reference.junctionId, [reference]);
	}

	const result = new Map<string, LayoutJunctionOwnership>();
	for (const junction of document.junctions) result.set(junction.id, ownershipOf(junction.id));
	return result;

	function ownershipOf(junctionId: string): LayoutJunctionOwnership {
		const wallRefs = wallReferences.get(junctionId) ?? [];
		const spaceRefs = spaceReferences.get(junctionId) ?? [];
		const wallLevelIds = [...new Set(wallRefs.map((ref) => ref.levelId))];
		const spaceLevelIds = [...new Set(spaceRefs.map((ref) => ref.levelId))];
		const wallConflict = wallLevelIds.length > 1;
		const spaceConflict =
			wallLevelIds.length === 0
				? spaceLevelIds.length > 1
				: wallLevelIds.length === 1 && spaceLevelIds.some((level) => level !== wallLevelIds[0]);
		const conflict = wallConflict || spaceConflict;
		const soleLevel = document.levels.length === 1 ? document.levels[0]!.id : undefined;
		const levelId = conflict
			? undefined
			: wallLevelIds.length === 1
				? wallLevelIds[0]
				: spaceLevelIds.length === 1
					? spaceLevelIds[0]
					: soleLevel;
		return {
			wallLevelIds,
			spaceLevelIds,
			wallReferences: wallRefs,
			spaceReferences: spaceRefs,
			levelId,
			conflict,
		};
	}
}

/** The Junction's one derived Level, or `undefined` when unowned or conflicted. */
export function junctionLevel(
	ownership: ReadonlyMap<string, LayoutJunctionOwnership>,
	junctionId: string,
): string | undefined {
	return ownership.get(junctionId)?.levelId;
}

/**
 * Step 5's one ownership refusal, with the authored path of the second route.
 *
 * This is the only place validation turns ownership into issues, so projection,
 * splice and the codec cannot drift into different precedence rules.
 */
export function junctionOwnershipIssues(
	document: OwnershipInput,
	path = '$',
	junctionIds?: ReadonlySet<string>,
): LayoutDocumentIssue[] {
	const issues: LayoutDocumentIssue[] = [];
	const ownershipByJunction = layoutJunctionOwnership(document);
	for (const junction of document.junctions) {
		if (junctionIds !== undefined && !junctionIds.has(junction.id)) continue;
		const ownership = ownershipByJunction.get(junction.id);
		if (!ownership) continue;
		if (ownership.wallLevelIds.length > 1) {
			const first = ownership.wallReferences[0]!;
			const conflicting = ownership.wallReferences.find((ref) => ref.levelId !== first.levelId)!;
			issues.push({
				path: `${path}.walls[${conflicting.wallIndex}].levelId`,
				code: 'junction_spans_levels',
				message: `Junction '${junction.id}' is shared by Walls on Levels '${first.levelId}' and '${conflicting.levelId}'`,
			});
		}
		if (ownership.wallLevelIds.length > 0) {
			const wallLevel = ownership.wallLevelIds[0]!;
			for (const reference of ownership.spaceReferences) {
				if (ownership.wallLevelIds.includes(reference.levelId)) continue;
				issues.push({
					path: `${path}.rooms[${reference.roomIndex}].virtualEdges[${reference.edgeIndex}].${reference.endpoint}JunctionId`,
					code: 'junction_spans_levels',
					message: `Junction '${junction.id}' belongs to Level '${wallLevel}' from its Walls, but Room '${reference.roomId}' on Level '${reference.levelId}' references it from a virtual edge`,
				});
			}
		} else if (ownership.wallLevelIds.length === 0 && ownership.spaceLevelIds.length > 1) {
			const first = ownership.spaceReferences[0]!;
			for (const reference of ownership.spaceReferences) {
				if (reference.levelId === first.levelId) continue;
				issues.push({
					path: `${path}.rooms[${reference.roomIndex}].virtualEdges[${reference.edgeIndex}].${reference.endpoint}JunctionId`,
					code: 'junction_spans_levels',
					message: `Junction '${junction.id}' is shared by virtual edges on Levels '${first.levelId}' and '${reference.levelId}'`,
				});
			}
		}
	}
	return issues;
}

/**
 * The canonical Level of one Room: its boundary Walls' Level, or for a
 * floor-backed Space (SP3) its floor Region's Level. `undefined` when the
 * boundary spans Levels or a reference does not resolve.
 */
export function roomLevelOf(
	room: LayoutWallFirstRoom,
	wallLevelById: ReadonlyMap<string, string>,
	regionLevelById: ReadonlyMap<string, string>,
): string | undefined {
	if (room.floorRegionId !== undefined) return regionLevelById.get(room.floorRegionId);
	let levelId: string | undefined;
	for (const ref of room.boundary) {
		const candidate = wallLevelById.get(ref.wallId);
		if (candidate === undefined) continue;
		if (levelId === undefined) levelId = candidate;
		else if (candidate !== levelId) return undefined;
	}
	return levelId;
}
