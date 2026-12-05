import type { LayoutDocumentIssue } from '../plan/issue';
import type {
	LayoutDocument,
	LayoutJunction,
	LayoutLevel,
	LayoutObject,
	LayoutRegion,
	LayoutVoid,
	LayoutWall,
	LayoutWallFirstRoom,
	LayoutWallOpening,
} from '../wall/types';
import { composeSpaceBoundary } from '../room/reconciliation-boundary';
import { validateRoundRooms } from '../room/round-room';
import { junctionOwnershipIssues } from '../wall/junction-ownership';
import { closedBoundaryChains } from '../wall/codec/document';
import type { Family, FamilyChange, GateIndex, GateStructureCounters } from './document-gate-index';
import { checkChangedVoids } from './document-gate-voids';
import { addFloorSpaceRechecks, checkFloorBackedRoom } from './document-gate-floor-space';

export type ChangedCheckContext = {
	readonly document: LayoutDocument;
	readonly levels: LayoutLevel[];
	readonly walls: LayoutWall[];
	readonly rooms: LayoutWallFirstRoom[];
	readonly openings: LayoutWallOpening[];
	readonly objects: LayoutObject[];
	readonly regions: LayoutRegion[];
	readonly voids: LayoutVoid[];
	readonly changes: Record<Family, FamilyChange>;
	readonly gateIndex: GateIndex;
	readonly previousIndex: GateIndex;
	readonly counters: GateStructureCounters;
	readonly issues: LayoutDocumentIssue[];
};

export type ChangedScopes = {
	readonly recheckRoomIds: Set<string>;
	readonly recheckOpeningIds: Set<string>;
	readonly recheckObjectIds: Set<string>;
	readonly recheckVoidIds: Set<string>;
};

function preface(context: ChangedCheckContext) {
	const {
		changes,
		walls,
		rooms,
		openings,
		objects,
		regions,
		voids,
		gateIndex,
		previousIndex,
		counters,
		issues,
	} = context;
	const changedWalls = changes.walls.changed;
	const removedWalls = changes.walls.removed;
	const changedRooms = changes.rooms.changed;
	const removedRooms = changes.rooms.removed;
	const changedJunctions = changes.junctions.changed;
	const removedJunctions = changes.junctions.removed;
	const changedOpenings = changes.openings.changed;
	const changedObjects = changes.objects.changed;
	const changedRegions = changes.regions.changed;
	const removedRegions = changes.regions.removed;
	const changedVoids = changes.voids.changed;
	const changedLevels = changes.levels.changed;
	const removedLevels = changes.levels.removed;
	return {
		changedWalls,
		removedWalls,
		changedRooms,
		removedRooms,
		changedJunctions,
		removedJunctions,
		changedOpenings,
		changedObjects,
		changedRegions,
		removedRegions,
		changedVoids,
		changedLevels,
		removedLevels,
		walls,
		rooms,
		openings,
		objects,
		regions,
		voids,
		gateIndex,
		previousIndex,
		counters,
		issues,
	};
}

export function checkChangedReferences(context: ChangedCheckContext): ChangedScopes {
	const p = preface(context);
	const { walls, gateIndex, previousIndex, counters, issues } = p;
	const levelIds = new Set(context.levels.map((level) => level.id));
	const {
		changedWalls,
		removedWalls,
		changedRooms,
		removedRooms,
		changedJunctions,
		removedJunctions,
		changedOpenings,
		changedRegions,
		removedRegions,
		changedVoids,
		changedLevels,
		removedLevels,
	} = p;
	const recheckRoomIds = new Set<string>(changedRooms);
	const recheckOpeningIds = new Set<string>(changedOpenings);
	const recheckObjectIds = new Set<string>();
	const recheckVoidIds = new Set<string>(changedVoids);
	// A void's explicit cut is a reference into the Region family. A changed or
	// removed Region makes every opening that named it re-check its cuts.
	for (const regionId of changedRegions) {
		for (const voidId of gateIndex.voidsByRegion.get(regionId) ?? []) recheckVoidIds.add(voidId);
	}
	for (const regionId of removedRegions) {
		for (const voidId of previousIndex.voidsByRegion.get(regionId) ?? [])
			recheckVoidIds.add(voidId);
	}
	// A void's span check is world-valued. A datum edit changes the world band
	// without changing the authored void record, so re-check every opening on a
	// changed Level as well as those on a removed one.
	for (const voidRecord of context.voids) {
		if (removedLevels.has(voidRecord.levelId) || changedLevels.has(voidRecord.levelId))
			recheckVoidIds.add(voidRecord.id);
	}
	// Step 4 — references and document-global Room side ownership.

	for (const [index, wall] of walls.entries()) {
		if (!changedWalls.has(wall.id)) continue;
		counters.referencesChecked += 3;
		if (!levelIds.has(wall.levelId)) {
			issues.push({
				path: `$.walls[${index}].levelId`,
				code: 'missing_reference',
				message: `Unknown levelId '${wall.levelId}'`,
			});
		}
		if (!gateIndex.junctionIds.has(wall.startJunctionId)) {
			issues.push({
				path: `$.walls[${index}].startJunctionId`,
				code: 'missing_reference',
				message: `Unknown junctionId '${wall.startJunctionId}'`,
			});
		}
		if (!gateIndex.junctionIds.has(wall.endJunctionId)) {
			issues.push({
				path: `$.walls[${index}].endJunctionId`,
				code: 'missing_reference',
				message: `Unknown junctionId '${wall.endJunctionId}'`,
			});
		}
	}
	for (const levelId of removedLevels) {
		for (const [index, wall] of walls.entries()) {
			if (wall.levelId !== levelId) continue;
			counters.referencesChecked += 1;
			issues.push({
				path: `$.walls[${index}].levelId`,
				code: 'missing_reference',
				message: `Unknown levelId '${wall.levelId}'`,
			});
		}
	}
	for (const junctionId of removedJunctions) {
		for (const [index, wall] of walls.entries()) {
			for (const endpoint of ['start', 'end'] as const) {
				if (wall[`${endpoint}JunctionId`] !== junctionId) continue;
				counters.referencesChecked += 1;
				issues.push({
					path: `$.walls[${index}].${endpoint}JunctionId`,
					code: 'missing_reference',
					message: `Unknown junctionId '${junctionId}'`,
				});
			}
		}
	}

	// Rooms touched by a changed Wall, removed Wall, changed Junction or removed
	// Room are re-admitted with their own and the global Wall-side rules.
	for (const wallId of changedWalls) {
		for (const roomId of gateIndex.roomsByWall.get(wallId) ?? []) recheckRoomIds.add(roomId);
	}
	for (const wallId of removedWalls) {
		for (const roomId of previousIndex.roomsByWall.get(wallId) ?? []) recheckRoomIds.add(roomId);
	}
	for (const junctionId of changedJunctions) {
		for (const roomId of gateIndex.roomsByJunction.get(junctionId) ?? [])
			recheckRoomIds.add(roomId);
	}
	for (const junctionId of removedJunctions) {
		for (const roomId of previousIndex.roomsByJunction.get(junctionId) ?? [])
			recheckRoomIds.add(roomId);
	}
	addFloorSpaceRechecks({
		rooms: p.rooms,
		gateIndex,
		previousIndex,
		regionIds: [...changedRegions, ...removedRegions],
		recheckRoomIds,
		recheckOpeningIds,
		recheckObjectIds,
	});
	for (const roomId of removedRooms) {
		recheckRoomIds.delete(roomId);
		for (const openingId of previousIndex.openingsByRoom.get(roomId) ?? [])
			recheckOpeningIds.add(openingId);
		for (const objectId of previousIndex.objectsByRoom.get(roomId) ?? [])
			recheckObjectIds.add(objectId);
	}

	return { recheckRoomIds, recheckOpeningIds, recheckObjectIds, recheckVoidIds };
}

export function checkChangedRoomsAndPairs(
	context: ChangedCheckContext,
	scopes: ChangedScopes,
): void {
	const p = preface(context);
	const { walls, rooms, gateIndex, counters, issues } = p;
	const { changedWalls } = p;
	const { recheckRoomIds } = scopes;
	const junctions = context.document.junctions;
	// Wall pairs: a changed Wall can collide with an unchanged one, including
	// when the changed Wall is earlier in authored order. Two changed Walls in
	// one pair group must not report the same group twice.
	const checkedPairKeys = new Set<string>();
	for (const wall of walls) {
		if (!changedWalls.has(wall.id)) continue;
		const pairKey = [wall.startJunctionId, wall.endJunctionId].sort().join('|');
		if (checkedPairKeys.has(pairKey)) continue;
		checkedPairKeys.add(pairKey);
		const group = gateIndex.wallPairWalls.get(pairKey) ?? [];
		if (group.length < 2) continue;
		counters.wallPairsChecked += group.length;
		let previous: LayoutWall | undefined;
		let count = 0;
		for (const memberIndex of group) {
			const member = walls[memberIndex]!;
			const twoWallLens =
				count === 1 &&
				previous !== undefined &&
				previous.startJunctionId !== previous.endJunctionId &&
				(previous.centerline.kind === 'cubic-chain' || member.centerline.kind === 'cubic-chain');
			if (count > 0 && !twoWallLens) {
				issues.push({
					path: `$.walls[${memberIndex}]`,
					code: 'duplicate_wall_pair',
					message: `Duplicate Wall between junctions '${member.startJunctionId}' and '${member.endJunctionId}'`,
				});
			}
			previous = member;
			count += 1;
		}
	}

	for (const [roomIndex, room] of rooms.entries()) {
		if (!recheckRoomIds.has(room.id)) continue;
		checkRoom(roomIndex, room, walls, junctions, gateIndex, issues, counters);
	}
	for (const [sideKey, owners] of gateIndex.sideOwners) {
		if (owners.length < 2) continue;
		if (!owners.some((owner) => recheckRoomIds.has(rooms[owner]!.id))) continue;
		const first = rooms[owners[0]!]!;
		for (const owner of owners.slice(1)) {
			const room = rooms[owner]!;
			if (room.id === first.id) continue;
			counters.referencesChecked += 1;
			issues.push({
				path: `$.rooms[${owner}].boundary[${room.boundary.findIndex((ref) => `${ref.wallId}:${ref.direction}` === sideKey)}]`,
				code: 'duplicate_wall_side_reference',
				message: `Wall side '${sideKey}' is already referenced by Room '${first.id}'`,
			});
		}
	}
}

export function checkChangedRest(context: ChangedCheckContext, scopes: ChangedScopes): void {
	checkChangedRegionsAndObjects(context, scopes);
	checkChangedVoids({
		voids: context.voids,
		levels: context.levels,
		gateIndex: context.gateIndex,
		counters: context.counters,
		issues: context.issues,
		recheckVoidIds: scopes.recheckVoidIds,
	});
	checkChangedRoomsAndPairs(context, scopes);
	checkChangedOwnership(context, scopes);
	checkChangedOpenings(context, scopes);
	checkChangedObjectCrossLevels(context, scopes);
	checkChangedRound(context, scopes);
}

function checkChangedRegionsAndObjects(context: ChangedCheckContext, scopes: ChangedScopes): void {
	const p = preface(context);
	const { objects, regions, gateIndex, counters, issues } = p;
	const { removedWalls, changedObjects, changedRegions, removedLevels } = p;
	const levelIds = new Set(context.levels.map((level) => level.id));
	const { recheckRoomIds, recheckObjectIds } = scopes;
	for (const [index, region] of regions.entries()) {
		if (
			!changedRegions.has(region.id) &&
			!removedLevels.has(region.levelId) &&
			!region.intendedGaps.some((id) => removedWalls.has(id))
		) {
			continue;
		}
		counters.regionsChecked += 1;
		if (changedRegions.has(region.id)) counters.referencesChecked += 1;
		if (!levelIds.has(region.levelId)) {
			issues.push({
				path: `$.regions[${index}].levelId`,
				code: 'missing_reference',
				message: `Unknown levelId '${region.levelId}'`,
			});
		}
		for (const [gapIndex, wallId] of region.intendedGaps.entries()) {
			counters.referencesChecked += 1;
			if (!gateIndex.wallById.has(wallId)) {
				issues.push({
					path: `$.regions[${index}].intendedGaps[${gapIndex}]`,
					code: 'missing_reference',
					message: `Unknown wallId '${wallId}'`,
				});
			}
		}
	}
	for (const roomId of recheckRoomIds) {
		for (const objectId of gateIndex.objectsByRoom.get(roomId) ?? [])
			recheckObjectIds.add(objectId);
	}
	for (const [index, object] of objects.entries()) {
		if (
			!changedObjects.has(object.id) &&
			!removedLevels.has(object.levelId) &&
			!recheckObjectIds.has(object.id)
		)
			continue;
		counters.objectsChecked += 1;
		if (!levelIds.has(object.levelId)) {
			issues.push({
				path: `$.objects[${index}].levelId`,
				code: 'missing_reference',
				message: `Unknown levelId '${object.levelId}'`,
			});
		}
		if (object.roomId && !gateIndex.roomIndexById.has(object.roomId)) {
			issues.push({
				path: `$.objects[${index}].roomId`,
				code: 'missing_reference',
				message: `Unknown roomId '${object.roomId}'`,
			});
		}
	}
}

function checkChangedOwnership(context: ChangedCheckContext, scopes: ChangedScopes): void {
	const p = preface(context);
	const { walls, rooms, counters, issues } = p;
	const { changedWalls, changedJunctions } = p;
	const { recheckRoomIds } = scopes;
	const affectedJunctions = new Set<string>();
	for (const wall of walls) {
		if (!changedWalls.has(wall.id)) continue;
		affectedJunctions.add(wall.startJunctionId);
		affectedJunctions.add(wall.endJunctionId);
	}
	for (const junctionId of changedJunctions) affectedJunctions.add(junctionId);
	for (const room of rooms) {
		if (!recheckRoomIds.has(room.id)) continue;
		for (const edge of room.virtualEdges) {
			affectedJunctions.add(edge.startJunctionId);
			affectedJunctions.add(edge.endJunctionId);
		}
	}
	counters.ownershipJunctionsChecked = affectedJunctions.size;
	issues.push(...junctionOwnershipIssues(context.document, '$', affectedJunctions));
}

function checkChangedOpenings(context: ChangedCheckContext, scopes: ChangedScopes): void {
	const p = preface(context);
	const { openings, gateIndex, previousIndex, counters, issues } = p;
	const { changedWalls, removedWalls } = p;
	const { recheckRoomIds, recheckOpeningIds } = scopes;
	for (const wallId of changedWalls) {
		for (const openingId of gateIndex.openingsByWall.get(wallId) ?? [])
			recheckOpeningIds.add(openingId);
	}
	for (const wallId of removedWalls) {
		for (const openingId of previousIndex.openingsByWall.get(wallId) ?? [])
			recheckOpeningIds.add(openingId);
	}
	for (const roomId of recheckRoomIds) {
		for (const openingId of gateIndex.openingsByRoom.get(roomId) ?? [])
			recheckOpeningIds.add(openingId);
	}
	for (const [openingIndex, opening] of openings.entries()) {
		if (!recheckOpeningIds.has(opening.id)) continue;
		counters.openingsChecked += 1;
		if (!gateIndex.wallById.has(opening.wallId)) {
			issues.push({
				path: `$.openings[${openingIndex}].wallId`,
				code: 'missing_reference',
				message: `Unknown wallId '${opening.wallId}'`,
			});
			continue;
		}
		const relation = opening.connectsRoomIds;
		if (!relation) continue;
		if (opening.kind !== 'door') {
			issues.push({
				path: `$.openings[${openingIndex}].connectsRoomIds`,
				code: 'invalid_value',
				message: 'Only door openings may define portal relations',
			});
		}
		const hostLevel = gateIndex.wallLevelById.get(opening.wallId);
		for (const [endpoint, roomId] of relation.entries()) {
			if (!gateIndex.roomIndexById.has(roomId)) {
				issues.push({
					path: `$.openings[${openingIndex}].connectsRoomIds[${endpoint}]`,
					code: 'missing_reference',
					message: `Unknown roomId '${roomId}'`,
				});
				continue;
			}
			const roomLevel = gateIndex.roomLevelById.get(roomId);
			if (hostLevel !== undefined && roomLevel !== undefined && roomLevel !== hostLevel) {
				issues.push({
					path: `$.openings[${openingIndex}].connectsRoomIds[${endpoint}]`,
					code: 'cross_level_reference',
					message: `Opening '${opening.id}' on Level '${hostLevel}' connects Room '${roomId}' on Level '${roomLevel}'`,
				});
			}
		}
	}
}

function checkChangedObjectCrossLevels(context: ChangedCheckContext, scopes: ChangedScopes): void {
	const p = preface(context);
	const { objects, gateIndex, issues } = p;
	const { changedObjects, removedLevels } = p;
	const { recheckObjectIds } = scopes;
	for (const [index, object] of objects.entries()) {
		if (
			!object.roomId ||
			(!changedObjects.has(object.id) &&
				!removedLevels.has(object.levelId) &&
				!recheckObjectIds.has(object.id))
		)
			continue;
		const roomLevel = gateIndex.roomLevelById.get(object.roomId);
		if (roomLevel !== undefined && roomLevel !== object.levelId) {
			issues.push({
				path: `$.objects[${index}].roomId`,
				code: 'cross_level_reference',
				message: `Object '${object.id}' on Level '${object.levelId}' references Room '${object.roomId}' on Level '${roomLevel}'`,
			});
		}
	}
}

function checkChangedRound(context: ChangedCheckContext, scopes: ChangedScopes): void {
	const p = preface(context);
	const { walls, rooms, gateIndex, previousIndex, counters, issues } = p;
	const { changedWalls, removedWalls, changedJunctions, removedJunctions } = p;
	const { recheckRoomIds } = scopes;
	if (issues.length > 0) return;
	const junctions = context.document.junctions;
	const roundRooms = new Set<string>(recheckRoomIds);
	for (const wallId of changedWalls) {
		for (const roomId of gateIndex.roomsByWall.get(wallId) ?? []) roundRooms.add(roomId);
	}
	for (const wallId of removedWalls) {
		for (const roomId of previousIndex.roomsByWall.get(wallId) ?? []) roundRooms.add(roomId);
	}
	for (const junctionId of changedJunctions) {
		for (const roomId of gateIndex.roomsByJunction.get(junctionId) ?? []) roundRooms.add(roomId);
	}
	for (const junctionId of removedJunctions) {
		for (const roomId of previousIndex.roomsByJunction.get(junctionId) ?? [])
			roundRooms.add(roomId);
	}
	if (roundRooms.size === 0) return;
	const subset = rooms.filter((room) => roundRooms.has(room.id));
	const roundIssues = validateRoundRooms(
		{ junctions: [...junctions], walls: [...walls], rooms: subset },
		'$',
	);
	counters.roundRoomsChecked = subset.length;
	for (const issue of roundIssues) {
		const match = /^\$\.rooms\[(\d+)\](.*)$/.exec(issue.path);
		const subsetIndex = match ? Number(match[1]) : -1;
		const actual = subset[subsetIndex]
			? rooms.findIndex((room) => room.id === subset[subsetIndex]!.id)
			: -1;
		issues.push(actual >= 0 ? { ...issue, path: `$.rooms[${actual}]${match![2]}` } : issue);
	}
}

export function checkRoom(
	roomIndex: number,
	room: LayoutWallFirstRoom,
	walls: readonly LayoutWall[],
	junctions: readonly LayoutJunction[],
	index: GateIndex,
	issues: LayoutDocumentIssue[],
	counters: GateStructureCounters,
): void {
	counters.roomsChecked += 1;
	if (room.floorRegionId !== undefined) {
		checkFloorBackedRoom(roomIndex, room, room.floorRegionId, index, issues);
		return;
	}
	const wallById = index.wallById;
	let referencesResolve = true;
	const boundaryLevels = new Set<string>();
	const directedKeys = new Set<string>();
	for (const [refIndex, ref] of room.boundary.entries()) {
		directedKeys.add(`${ref.wallId}:${ref.direction}`);
		if (!wallById.has(ref.wallId)) {
			referencesResolve = false;
			issues.push({
				path: `$.rooms[${roomIndex}].boundary[${refIndex}].wallId`,
				code: 'missing_reference',
				message: `Unknown wallId '${ref.wallId}'`,
			});
			continue;
		}
		const levelId = index.wallLevelById.get(ref.wallId);
		if (levelId !== undefined) boundaryLevels.add(levelId);
	}
	if (referencesResolve && boundaryLevels.size > 1) {
		const [first, ...rest] = [...boundaryLevels];
		issues.push({
			path: `$.rooms[${roomIndex}].boundary`,
			code: 'space_spans_levels',
			message: `Room '${room.id}' spans Levels '${first}' and '${rest.join("', '")}'`,
		});
	}
	if (directedKeys.size !== room.boundary.length) {
		issues.push({
			path: `$.rooms[${roomIndex}].boundary`,
			code: 'duplicate_boundary_reference',
			message: 'A Room boundary may not reference the same Wall in the same direction twice',
		});
	}
	for (const [edgeIndex, edge] of room.virtualEdges.entries()) {
		for (const [endpoint, junctionId] of [
			['start', edge.startJunctionId],
			['end', edge.endJunctionId],
		] as const) {
			if (!index.junctionIds.has(junctionId)) {
				referencesResolve = false;
				issues.push({
					path: `$.rooms[${roomIndex}].virtualEdges[${edgeIndex}].${endpoint}JunctionId`,
					code: 'missing_reference',
					message: `Unknown junctionId '${junctionId}'`,
				});
			}
		}
	}
	if (!referencesResolve) return;
	if (room.virtualEdges.length === 0 && closedBoundaryChains(room.boundary, wallById)) return;
	const composed = composeSpaceBoundary({ junctions: [...junctions], walls: [...walls] }, room);
	if (composed.kind === 'failed') {
		const issue = composed.issue;
		const issuePath =
			issue.code === 'space_virtual_edge_unconsumed' ||
			issue.code === 'duplicate_virtual_edge_origin'
				? `$.rooms[${roomIndex}].virtualEdges`
				: issue.code === 'space_virtual_edge_degenerate'
					? `$.rooms[${roomIndex}].virtualEdges[${issue.index ?? 0}]`
					: `$.rooms[${roomIndex}].boundary`;
		issues.push({ path: issuePath, code: issue.code, message: issue.message });
	}
}
