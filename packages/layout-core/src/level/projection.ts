import type {
	LayoutDocument,
	LayoutDocumentFields,
	LayoutLevel,
	LayoutLevelProjection,
} from '../wall/types';
import { junctionLevel, layoutJunctionOwnership, roomLevelOf } from '../wall/junction-ownership';

/**
 * Level projection and splice — the one seam between the stored document and a
 * single-Level working set (F.1 `LAYOUT_WORKING_LEVEL_INPUT`).
 *
 * A projection is a complete current-format document with exactly one Level. It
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
	// The one-Level projection is the document: every record is already on the
	// one Level, and returning the same roots preserves projection identity for
	// the incremental gate and the compiler. This is also the common case.
	if (document.levels.length === 1) {
		return document as unknown as LayoutLevelProjection;
	}
	const ownership = layoutJunctionOwnership(document);
	const wallById = new Map(document.walls.map((wall) => [wall.id, wall] as const));
	const walls = document.walls.filter((wall) => wall.levelId === levelId);
	const wallIds = new Set(walls.map((wall) => wall.id));
	const regionLevelById = new Map(
		document.regions.map((region) => [region.id, region.levelId] as const),
	);
	// A floor-backed Space (SP3) has no boundary Walls: `every` would admit it
	// into every Level. It belongs to its floor Region's Level only.
	const rooms = document.rooms.filter((room) =>
		room.floorRegionId !== undefined
			? regionLevelById.get(room.floorRegionId) === levelId
			: room.boundary.every((ref) => {
					const wall = wallById.get(ref.wallId);
					return wall !== undefined && wallIds.has(wall.id);
				}),
	);
	// One ownership rule: incident Walls, else the virtual edges of a Room's
	// own Level. A conflicting Junction has no owner and is projected into no
	// Level, so two projections can never claim the same virtual edge.
	const junctions = document.junctions.filter(
		(junction) => junctionLevel(ownership, junction.id) === levelId,
	);
	const openings = document.openings.filter((opening) => wallIds.has(opening.wallId));
	const objects = document.objects.filter((object) => object.levelId === levelId);
	const regions = document.regions.filter((region) => region.levelId === levelId);
	// A void belongs to its Level like a Region. Its explicit `cuts` may name a
	// Region on another Level, which the stored document (not a projection) is
	// the authority for.
	const voids = document.voids.filter((voidRecord) => voidRecord.levelId === levelId);
	// The projection is a derived value: its `projectionOf` brand is
	// **non-enumerable**, so canonical JSON and every shallow copy carry only the
	// authored records while the runtime can still tell a projection from a
	// stored document (a projection never re-resolves a cross-Level reference).
	const projection = {
		units: document.units,
		formatVersion: document.formatVersion,
		levels: [level],
		junctions,
		walls,
		rooms,
		openings,
		objects,
		regions,
		voids,
		...(document.identity ? { identity: document.identity } : {}),
	} as LayoutLevelProjection;
	Object.defineProperty(projection, 'projectionOf', {
		value: levelId,
		enumerable: false,
		writable: false,
		configurable: false,
	});
	return projection;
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
	const regionLevelById = new Map(
		document.regions.map((region) => [region.id, region.levelId] as const),
	);
	const wallLevelById = new Map(document.walls.map((wall) => [wall.id, wall.levelId] as const));
	const ownership = layoutJunctionOwnership(document);
	const claimedElsewhere = (junctionId: string): boolean => {
		const entry = ownership.get(junctionId);
		return (
			entry !== undefined &&
			(entry.wallLevelIds.some((owner) => owner !== levelId) ||
				entry.spaceLevelIds.some((owner) => owner !== levelId))
		);
	};
	// Start from the stored Junctions the one ownership rule assigns to this
	// Level, including a Junction held only by a virtual edge. Then add every
	// Junction the planned projection introduces; a new Wall's endpoints and a
	// new virtual-edge endpoint are target records too.
	const targetJunctionIds = new Set(
		document.junctions
			.filter((junction) => junctionLevel(ownership, junction.id) === levelId)
			.map((junction) => junction.id),
	);
	for (const junction of projection.junctions) {
		if (claimedElsewhere(junction.id)) {
			throw new RangeError(`Projection Junction '${junction.id}' already belongs to another Level`);
		}
		targetJunctionIds.add(junction.id);
	}
	// A Room boundary is a Wall reference too. A projection for one Level must
	// not install a Room whose side is a Wall on another Level.
	const projectionWallLevel = new Map(
		projection.walls.map((wall) => [wall.id, wall.levelId] as const),
	);
	for (const room of projection.rooms) {
		for (const ref of room.boundary) {
			const wallLevel = projectionWallLevel.get(ref.wallId) ?? wallLevelById.get(ref.wallId);
			if (wallLevel !== undefined && wallLevel !== levelId) {
				throw new RangeError(
					`Projection Room '${room.id}' boundary references Wall '${ref.wallId}' on Level '${wallLevel}'`,
				);
			}
		}
	}
	// A floor-backed Space follows a Region; the projection's own Regions are
	// on this Level by the guard above, so only a stored Region elsewhere can
	// make the install cross Levels.
	const projectionRegionIds = new Set(projection.regions.map((region) => region.id));
	for (const room of projection.rooms) {
		if (room.floorRegionId === undefined || projectionRegionIds.has(room.floorRegionId)) continue;
		const regionLevel = regionLevelById.get(room.floorRegionId);
		if (regionLevel !== undefined && regionLevel !== levelId) {
			throw new RangeError(
				`Projection Room '${room.id}' follows Region '${room.floorRegionId}' on Level '${regionLevel}'`,
			);
		}
	}
	// A Wall can also name a Junction without carrying its record. Its endpoints
	// are target records for the same reason as a new Junction, and a cross-Level
	// endpoint must not survive the splice just because the Junction record is
	// unchanged.
	for (const wall of projection.walls) {
		for (const junctionId of [wall.startJunctionId, wall.endJunctionId]) {
			if (claimedElsewhere(junctionId)) {
				throw new RangeError(
					`Projection Wall '${wall.id}' endpoint references Junction '${junctionId}' owned by another Level`,
				);
			}
			targetJunctionIds.add(junctionId);
		}
	}
	// A Room's virtual edge can name a Junction without adding its record.
	// Guard the edge itself, or splice would install a cross-Level reference
	// that only the later document gate notices.
	for (const room of projection.rooms) {
		for (const edge of room.virtualEdges) {
			for (const junctionId of [edge.startJunctionId, edge.endJunctionId]) {
				if (claimedElsewhere(junctionId)) {
					throw new RangeError(
						`Projection Room '${room.id}' virtual edge references Junction '${junctionId}' owned by another Level`,
					);
				}
			}
		}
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
			(room) => roomLevelOf(room, wallLevelById, regionLevelById) === levelId,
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
		voids: spliceRecords(
			document.voids,
			projection.voids,
			(voidRecord) => voidRecord.levelId === levelId,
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
