import type {
	LayoutDocument,
	LayoutDocumentFields,
	LayoutLevel,
	LayoutLevelProjection,
	LayoutWall,
	LayoutWallFirstRoom,
} from '../wall/types';

/**
 * Level projection and splice — the one seam between the stored document and a
 * single-Level working set (F.1 `LAYOUT_WORKING_LEVEL_INPUT`).
 *
 * A projection is a complete format-13 document with exactly one Level. It
 * carries the stored reference ledger **read-only** (the same object, never a
 * copy the caller may mutate), and it never runs identity promotion: the
 * projection type is not assignable to `LayoutDocument`, so passing one to an
 * identity function is a type error (R1).
 *
 * The projection is derived, never stored. `spliceLevel` is the only writer
 * that turns a planned projection back into a document, and it keeps the
 * stored ledger exactly as it was.
 */

/** The index of a Level in a document, or `-1` when it is not there. */
export function levelIndexOf(document: LayoutDocumentFields, levelId: string): number {
	return document.levels.findIndex((level) => level.id === levelId);
}

/**
 * The Level record for `levelId`. Throws on an unknown id: a planner addressed a
 * Level this document does not have, which is a programming error, not a refusal.
 */
export function levelOf(document: LayoutDocumentFields, levelId: string): LayoutLevel {
	const level = document.levels.find((candidate) => candidate.id === levelId);
	if (!level) throw new RangeError(`Layout has no Level '${levelId}'`);
	return level;
}

/** The single-Level read every one-Level product reader uses (ML1). */
export function firstLevel(document: LayoutDocumentFields): LayoutLevel {
	const level = document.levels[0];
	if (!level) throw new RangeError('Layout has no Level');
	return level;
}

/** One Level's records as a complete single-Level document. */
export function projectLevel(document: LayoutDocument, levelId: string): LayoutLevelProjection {
	const level = levelOf(document, levelId);
	const wallById = new Map(document.walls.map((wall) => [wall.id, wall] as const));
	const walls = document.walls.filter((wall) => wall.levelId === levelId);
	const wallIds = new Set(walls.map((wall) => wall.id));
	const rooms = document.rooms.filter((room) =>
		room.boundary.every((ref) => {
			const wall = wallById.get(ref.wallId);
			return wall !== undefined && wallIds.has(wall.id);
		}),
	);
	// A Junction's Level comes from its incident Walls, but a Room's virtual
	// edge may legitimately end at an isolated Junction (the Wall that once
	// hosted it was erased). Keep the projections of both kinds so the
	// per-Level topology pass can resolve every virtual edge.
	const wallJunctionIds = new Set(
		walls.flatMap((wall) => [wall.startJunctionId, wall.endJunctionId]),
	);
	for (const room of rooms) {
		for (const edge of room.virtualEdges) {
			wallJunctionIds.add(edge.startJunctionId);
			wallJunctionIds.add(edge.endJunctionId);
		}
	}
	const junctions = document.junctions.filter((junction) => wallJunctionIds.has(junction.id));
	const openings = document.openings.filter((opening) => wallIds.has(opening.wallId));
	const objects = document.objects.filter((object) => object.levelId === levelId);
	const regions = document.regions.filter((region) => region.levelId === levelId);
	// The projection is a derived value: `projectionOf` exists only in the type
	// system, so the object itself is the exact authored records.
	return {
		units: document.units,
		formatVersion: document.formatVersion,
		levels: [level],
		junctions,
		walls,
		rooms,
		openings,
		objects,
		regions,
		...(document.identity ? { identity: document.identity } : {}),
	} as LayoutLevelProjection;
}

function levelOfRoom(
	room: LayoutWallFirstRoom,
	wallById: ReadonlyMap<string, LayoutWall>,
): string | undefined {
	const levels = new Set<string>();
	for (const ref of room.boundary) {
		const wall = wallById.get(ref.wallId);
		if (wall) levels.add(wall.levelId);
	}
	return levels.size === 1 ? [...levels][0] : undefined;
}

function spliceRecords<T>(
	existing: readonly T[],
	replacement: readonly T[],
	belongs: (record: T) => boolean,
): T[] {
	const result: T[] = [];
	let inserted = false;
	for (const record of existing) {
		if (!belongs(record)) {
			result.push(record);
			continue;
		}
		if (!inserted) {
			result.push(...replacement);
			inserted = true;
		}
	}
	if (!inserted) result.push(...replacement);
	return result;
}

/**
 * Replace one Level's records in a stored document with a planned projection.
 *
 * The splice is copy-on-write and family-stable: records of every other Level
 * keep their order, and the target Level's records take their replacement's
 * order at the first target position. Levels keep their order; a Level planner
 * may rename or re-datum its Level but not replace its id. The stored reference
 * ledger is preserved verbatim — a projection never promotes identity.
 */
export function spliceLevel(
	document: LayoutDocument,
	levelId: string,
	projection: LayoutLevelProjection,
): LayoutDocument {
	levelOf(document, levelId);
	if (projection.levels.length !== 1 || projection.levels[0]!.id !== levelId) {
		throw new RangeError(`A projection for Level '${levelId}' must carry exactly that one Level`);
	}
	for (const wall of projection.walls) {
		if (wall.levelId !== levelId) {
			throw new RangeError(`Projection Wall '${wall.id}' belongs to Level '${wall.levelId}'`);
		}
	}
	for (const region of projection.regions) {
		if (region.levelId !== levelId) {
			throw new RangeError(`Projection Region '${region.id}' belongs to Level '${region.levelId}'`);
		}
	}
	for (const object of projection.objects) {
		if (object.levelId !== levelId) {
			throw new RangeError(`Projection Object '${object.id}' belongs to Level '${object.levelId}'`);
		}
	}

	const documentWallById = new Map(document.walls.map((wall) => [wall.id, wall] as const));
	const targetJunctionIds = new Set(
		document.walls
			.filter((wall) => wall.levelId === levelId)
			.flatMap((wall) => [wall.startJunctionId, wall.endJunctionId]),
	);
	for (const room of document.rooms) {
		if (levelOfRoom(room, documentWallById) !== levelId) continue;
		for (const edge of room.virtualEdges) {
			targetJunctionIds.add(edge.startJunctionId);
			targetJunctionIds.add(edge.endJunctionId);
		}
	}
	// A planned projection can introduce Junctions that the stored document
	// does not have yet (a newly drawn Wall's endpoints, including an isolated
	// Junction a virtual edge will reference). They are target records too, so
	// include them or the splice would install Walls with dangling endpoints.
	const otherLevelJunctionIds = new Set(
		document.walls
			.filter((wall) => wall.levelId !== levelId)
			.flatMap((wall) => [wall.startJunctionId, wall.endJunctionId]),
	);
	// An isolated Junction is owned by the Level whose Room virtual edge names
	// it, even when no Wall on that Level references it.
	for (const room of document.rooms) {
		if (levelOfRoom(room, documentWallById) === levelId) continue;
		for (const edge of room.virtualEdges) {
			otherLevelJunctionIds.add(edge.startJunctionId);
			otherLevelJunctionIds.add(edge.endJunctionId);
		}
	}
	for (const junction of projection.junctions) {
		if (otherLevelJunctionIds.has(junction.id)) {
			throw new RangeError(`Projection Junction '${junction.id}' already belongs to another Level`);
		}
		targetJunctionIds.add(junction.id);
	}

	const levels = document.levels.map((candidate) =>
		candidate.id === levelId ? projection.levels[0]! : candidate,
	);
	return {
		...document,
		levels,
		junctions: spliceRecords(document.junctions, projection.junctions, (junction) =>
			targetJunctionIds.has(junction.id),
		),
		walls: spliceRecords(document.walls, projection.walls, (wall) => wall.levelId === levelId),
		rooms: spliceRecords(
			document.rooms,
			projection.rooms,
			(room) => levelOfRoom(room, documentWallById) === levelId,
		),
		openings: spliceRecords(
			document.openings,
			projection.openings,
			(opening) => documentWallById.get(opening.wallId)?.levelId === levelId,
		),
		objects: spliceRecords(
			document.objects,
			projection.objects,
			(object) => object.levelId === levelId,
		),
		regions: spliceRecords(
			document.regions,
			projection.regions,
			(region) => region.levelId === levelId,
		),
	} as LayoutDocument;
}

/**
 * Project one Level, run a planner on that projection, splice the result back.
 *
 * The document gate runs once on the final candidate by the caller (§4.4); this
 * function intentionally does not validate, so a planner can produce an
 * intermediate candidate and the caller can report the gate's first cause.
 */
export function runLevelPlanner(
	document: LayoutDocument,
	levelId: string,
	planner: (projection: LayoutLevelProjection) => LayoutLevelProjection,
): LayoutDocument {
	return spliceLevel(document, levelId, planner(projectLevel(document, levelId)));
}

/** The set of Wall ids one Level owns. Used by document operations and tests. */
export function levelWallIds(document: LayoutDocumentFields, levelId: string): Set<string> {
	return new Set(document.walls.filter((wall) => wall.levelId === levelId).map((wall) => wall.id));
}
