/**
 * Room reconciliation per **base class** (ML11a).
 *
 * Every planner reconciles through `reconcileRooms`. A one-class Level, which is
 * every admitted document until ML11b, takes the unchanged single-class pass, so
 * its output is the pre-ML11a output byte for byte (G0). With several classes each
 * class is reconciled alone, against its own faces, predecessors and Spaces:
 *
 * - another class's Walls never bound, split or hole a class's faces, and its
 *   Rooms never enter a class's correspondence or Space outline gate;
 * - a component or Room that spans two classes is refused: closing a Room against
 *   another class's Wall is borrowed-boundary work (§12.1);
 * - **locality**: a class whose Walls, Junctions and Rooms the edit did not touch,
 *   and whose lineage is each Room claiming its own cycle, is carried verbatim. Its
 *   Rooms stay the same objects and it costs no reconciliation work, which the
 *   `reconcile:base-class` and `reconcile:base-class-carried` counters report.
 *
 * Classes run in ascending base order. Objects and Openings thread through them,
 * since a class remaps only references to its own retired or split Rooms.
 */
import { canonicalBoundaryCycleKey } from '../geometry/face-extraction';
import type { DerivedCandidateFace } from '../geometry/face-extraction';
import { countWork } from '../kernel/work-observer';
import { roomBaseClass, wallBase, wallsByBaseClass } from '../topology/base-class';
import type { LayoutDocumentWallFirst, LayoutWall, LayoutWallFirstRoom } from '../wall/types';
import { reconcileRoomsInBaseClass } from './reconciliation';
import { failure } from './reconciliation-survivors';
import type {
	ComponentLineage,
	ReconciliationResult,
	RoomIdAllocator,
	RoomLineageRecord,
	SpaceRetirement,
} from './reconciliation-types';

export type ReconcileRoomsOptions = Parameters<typeof reconcileRoomsInBaseClass>[0];

export function reconcileRooms(options: ReconcileRoomsOptions): ReconciliationResult {
	const { baseline, candidateDocument, extraction } = options;
	const classes = [
		...wallsByBaseClass([...baseline.walls, ...candidateDocument.walls]).keys(),
	];
	if (classes.length <= 1) return reconcileRoomsInBaseClass(options);

	const baselineWallById = new Map(baseline.walls.map((wall) => [wall.id, wall] as const));
	const candidateWallById = new Map(candidateDocument.walls.map((wall) => [wall.id, wall] as const));
	const roomClass = (room: LayoutWallFirstRoom) => {
		const own = roomBaseClass(room, baselineWallById);
		return own === undefined ? roomBaseClass(room, candidateWallById) : own;
	};
	const faceClass = (face: DerivedCandidateFace) => {
		const wall = candidateWallById.get(face.boundary[0]?.wallId ?? '');
		return wall ? wallBase(wall) : undefined;
	};
	const baselineRoomById = new Map(baseline.rooms.map((room) => [room.id, room] as const));
	for (const room of [...baseline.rooms, ...(options.candidateRooms ?? [])]) {
		if (roomClass(room) !== 'mixed') continue;
		return failure({
			code: 'unsupported_component',
			message: `Room '${room.id}' is bounded by Walls on different bases`,
			roomIds: [room.id],
		});
	}
	const componentClass = new Map<ComponentLineage, number>();
	const faceByKey = new Map(extraction.faces.map((face) => [face.key, face] as const));
	for (const component of options.components) {
		const bases = new Set<number | undefined>();
		for (const key of component.candidateFaceKeys) {
			const face = faceByKey.get(key);
			if (face) bases.add(faceClass(face));
		}
		for (const roomId of component.predecessorRoomIds) {
			const room = baselineRoomById.get(roomId);
			if (room) bases.add(roomClass(room) as number | undefined);
		}
		bases.delete(undefined);
		if (bases.size > 1) {
			return failure({
				code: 'unsupported_component',
				message: `A lineage component spans base classes (Rooms ${component.predecessorRoomIds.join(', ') || 'none'})`,
				roomIds: [...component.predecessorRoomIds],
			});
		}
		const [base] = bases;
		if (base !== undefined) componentClass.set(component, base);
	}

	const born: LayoutWallFirstRoom[] = [];
	const allocator = classScopedAllocator(options.allocator, baseline, born);
	let threaded: ReconcileRoomsOptions['candidateDocument'] = candidateDocument;
	const rooms: LayoutWallFirstRoom[] = [];
	const lineage: RoomLineageRecord[] = [];
	const retiredRoomIds: string[] = [];
	const carriedRoomIds: string[] = [];
	const spaceRetirements: SpaceRetirement[] = [];
	const removedWalls = new Set(options.spacePolicy?.removedWalls ?? []);
	const retireRoomIds = new Set(options.spacePolicy?.retireRoomIds ?? []);
	for (const base of classes) {
		const inClass = (room: LayoutWallFirstRoom) => roomClass(room) === base;
		const classBaselineRooms = baseline.rooms.filter(inClass);
		const classCandidateRooms = options.candidateRooms?.filter(inClass);
		const classFaces = extraction.faces.filter((face) => faceClass(face) === base);
		const classComponents = options.components.filter(
			(component) => componentClass.get(component) === base,
		);
		const classRemovedWalls = [...removedWalls].filter((id) => {
			const wall = baselineWallById.get(id);
			return wall !== undefined && wallBase(wall) === base;
		});
		const classRetired = classBaselineRooms.filter((room) => retireRoomIds.has(room.id));
		if (
			classRemovedWalls.length === 0 &&
			classRetired.length === 0 &&
			classUntouched(base, baseline, candidateDocument, classBaselineRooms, classCandidateRooms) &&
			lineageIsIdentity(classComponents, classFaces, classBaselineRooms, baselineRoomById)
		) {
			countWork('reconcile:base-class-carried');
			rooms.push(...classBaselineRooms);
			continue;
		}
		countWork('reconcile:base-class');
		const result = reconcileRoomsInBaseClass({
			...options,
			baseline: { ...baseline, rooms: classBaselineRooms },
			candidateDocument: threaded,
			extraction: { ...extraction, faces: classFaces },
			components: classComponents,
			...(classCandidateRooms ? { candidateRooms: classCandidateRooms } : {}),
			...(options.spacePolicy
				? {
						spacePolicy: {
							...options.spacePolicy,
							removedWalls: classRemovedWalls,
							retireRoomIds: classRetired.map((room) => room.id),
						},
					}
				: {}),
			allocator,
		});
		if ('rejection' in result) return result;
		const { rooms: classRooms, ...rest } = result.document;
		threaded = rest;
		for (const room of classRooms) {
			if (!baselineRoomById.has(room.id)) born.push(room);
		}
		rooms.push(...classRooms);
		lineage.push(...result.lineage);
		retiredRoomIds.push(...result.retiredRoomIds);
		carriedRoomIds.push(...result.carriedRoomIds);
		spaceRetirements.push(...result.spaceRetirements);
	}
	const baselineIndex = new Map(baseline.rooms.map((room, index) => [room.id, index] as const));
	const order = (id: string) => baselineIndex.get(id) ?? Infinity;
	return {
		document: { ...threaded, rooms: stableSortBy(rooms, (room) => order(room.id)) },
		lineage,
		retiredRoomIds,
		carriedRoomIds: stableSortBy(carriedRoomIds, order),
		spaceRetirements,
	};
}

/**
 * Reconciliation with explicit baseline room polygons (temporary overlap evidence
 * derived from pre-edit compiled geometry; never persisted), kept for call-site
 * readability.
 */
export const reconcileRoomsWithGeometry = reconcileRooms;

/** Births stay unique across classes: every class sees every Room and earlier birth. */
function classScopedAllocator(
	allocator: RoomIdAllocator,
	baseline: LayoutDocumentWallFirst,
	born: LayoutWallFirstRoom[],
): RoomIdAllocator {
	return {
		nextRoomId(baseDocument, faceKey) {
			const rooms = [...baseDocument.rooms, ...baseline.rooms, ...born];
			return allocator.nextRoomId({ ...baseDocument, rooms }, faceKey);
		},
		nextRoomName(existingNames) {
			const names = [...baseline.rooms, ...born].map((room) => room.name);
			return allocator.nextRoomName([...existingNames, ...names]);
		},
	};
}

/** The class's Walls, their Junctions and its Rooms are the same records on both sides. */
function classUntouched(
	base: number,
	baseline: LayoutDocumentWallFirst,
	candidate: ReconcileRoomsOptions['candidateDocument'],
	baselineRooms: readonly LayoutWallFirstRoom[],
	candidateRooms: readonly LayoutWallFirstRoom[] | undefined,
): boolean {
	const before = baseline.walls.filter((wall) => wallBase(wall) === base);
	const after = candidate.walls.filter((wall) => wallBase(wall) === base);
	if (before.length !== after.length || before.some((wall, index) => wall !== after[index])) {
		return false;
	}
	const beforeJunctions = new Map(baseline.junctions.map((junction) => [junction.id, junction]));
	const afterJunctions = new Map(candidate.junctions.map((junction) => [junction.id, junction]));
	const sameJunction = (id: string) => {
		const junction = beforeJunctions.get(id);
		return junction !== undefined && junction === afterJunctions.get(id);
	};
	if (!before.every((wall: LayoutWall) => sameJunction(wall.startJunctionId) && sameJunction(wall.endJunctionId))) {
		return false;
	}
	if (baselineRooms.some((room) => room.virtualEdges.length > 0)) return false;
	if (candidateRooms === undefined) return true;
	return (
		candidateRooms.length === baselineRooms.length &&
		candidateRooms.every((room, index) => room === baselineRooms[index])
	);
}

/** Every face of the class is claimed by exactly its own predecessor's cycle. */
function lineageIsIdentity(
	components: readonly ComponentLineage[],
	faces: readonly DerivedCandidateFace[],
	baselineRooms: readonly LayoutWallFirstRoom[],
	baselineRoomById: ReadonlyMap<string, LayoutWallFirstRoom>,
): boolean {
	if (components.length !== faces.length || components.length !== baselineRooms.length) {
		return false;
	}
	const faceKeys = new Set(faces.map((face) => face.key));
	return components.every((component) => {
		if (component.candidateFaceKeys.length !== 1 || component.predecessorRoomIds.length !== 1) {
			return false;
		}
		const room = baselineRoomById.get(component.predecessorRoomIds[0]!);
		const key = component.candidateFaceKeys[0]!;
		return room !== undefined && faceKeys.has(key) && canonicalBoundaryCycleKey(room.boundary) === key;
	});
}

function stableSortBy<T>(items: readonly T[], rank: (item: T) => number): T[] {
	return items
		.map((item, index) => ({ item, index, key: rank(item) }))
		.sort((a, b) => a.key - b.key || a.index - b.index)
		.map((entry) => entry.item);
}
