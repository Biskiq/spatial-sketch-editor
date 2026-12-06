import type {
	LayoutDocumentWallFirst,
	LayoutJunction,
	LayoutLevel,
	LayoutObject,
	LayoutRegion,
	LayoutVoid,
	LayoutWall,
	LayoutWallFirstRoom,
	LayoutWallOpening,
} from '../types';
import { LAYOUT_WALL_FIRST_FORMAT_VERSION, isFloorBackedSpace } from '../types';
import { composeSpaceBoundary } from '../../room/reconciliation-boundary';
import { regionGeometryIssues } from '../../room/region-validation';
import { validateRoundRooms } from '../../room/round-room';
import { MAX_LAYOUT_DIMENSION_METERS } from '../../geometry/limits';
import type { LayoutDocumentIssue } from '../../plan/issue';
import { closedBoundaryChains } from './document';
import { floorSpaceLevel } from './floor-space';
import { parseObject, parseOpening } from './parse-contents';
import { parseVoid } from './parse-void';
import { compiledLayoutVoids } from '../../geometry/voids';
import { voidConsumptionIssues } from '../../room/region-validation';
import { junctionOwnershipIssues } from '../junction-ownership';
import {
	parseIdentityLedger,
	parseJunction,
	parseLevel,
	parseRegion,
	parseRoom,
	parseWall,
	readFormatVersion,
} from './parse-structure';
import { addIssue, assertAllowedKeys, parseArray, readRecord, readString } from './readers';
import type { ParsedValue } from './schema';
import { ROOT_KEYS, UNITS } from './schema';

/**
 * Strict read of one current-format Layout document.
 *
 * The steps run in the document gate's order, so a refusal names its first
 * cause:
 *
 * 1. shape (`parseDocument`);
 * 2. levels (`empty_levels`, `level_order`, the ±1000 m envelope);
 * 3. identity (`duplicate_id` across Levels and every family);
 * 4. references (`missing_reference`, `cross_level_reference`);
 * 5. derivation (`junction_spans_levels`, `space_spans_levels`);
 * 6. per-level topology (`validateLayoutDocument`);
 * 7. physical G5 (`region_overlap` over every intersecting world band).
 *
 * This function owns steps 1–5 and, when `physical` is enabled, step 7. The
 * per-Level topology pass lives in `level/document-gate.ts`; that gate reads the
 * structural result with `physical: false`, runs topology, then evaluates G5, so
 * a document invalid in both names its earlier topology cause.
 */
export function parseDocument(
	input: unknown,
	path: string,
	issues: LayoutDocumentIssue[],
	options: { readonly physical?: boolean } = {},
): ParsedValue<LayoutDocumentWallFirst> {
	const record = readRecord(input, path, issues);
	if (!record) return undefined;

	// Version first: a frozen older document must be refused as a format, not
	// diagnosed key-by-key against a schema it never claimed to use.
	const formatVersion = readFormatVersion(record.formatVersion, `${path}.formatVersion`, issues);
	if (formatVersion === undefined) return undefined;

	assertAllowedKeys(record, ROOT_KEYS, path, issues);

	const units = readString(record.units, `${path}.units`, issues);
	if (units !== UNITS) {
		addIssue(issues, `${path}.units`, 'unsupported_units', `Expected units '${UNITS}'`);
	}

	const levels = parseArray(record.levels, `${path}.levels`, issues, parseLevel);
	if (!levels) return undefined;
	// Step 2 — Levels. A Layout with no Level has no datum for anything.
	if (levels.length === 0) {
		addIssue(issues, `${path}.levels`, 'empty_levels', 'A Layout needs at least one Level');
		return undefined;
	}
	for (const [index, level] of levels.entries()) {
		if (Math.abs(level.elevation) > MAX_LAYOUT_DIMENSION_METERS) {
			addIssue(
				issues,
				`${path}.levels[${index}].elevation`,
				'dimension_out_of_range',
				'Levels stay within ±1000 m.',
			);
			return undefined;
		}
		if (index > 0 && level.elevation <= levels[index - 1]!.elevation) {
			const previous = levels[index - 1]!;
			addIssue(
				issues,
				`${path}.levels[${index}].elevation`,
				'level_order',
				`Level '${level.id}' at ${level.elevation} m must be above Level '${previous.id}' at ${previous.elevation} m`,
			);
			return undefined;
		}
	}
	const levelIds = new Set(levels.map((level) => level.id));
	const levelById = new Map(levels.map((level) => [level.id, level] as const));

	const junctions = parseArray(record.junctions, `${path}.junctions`, issues, parseJunction);
	const walls = parseArray(record.walls, `${path}.walls`, issues, parseWall);
	const rooms = parseArray(record.rooms, `${path}.rooms`, issues, parseRoom);
	const openings = parseArray(record.openings, `${path}.openings`, issues, parseOpening);
	const objects = parseArray(record.objects, `${path}.objects`, issues, parseObject);
	const regions = parseArray(record.regions, `${path}.regions`, issues, parseRegion);
	const voids = parseArray(record.voids, `${path}.voids`, issues, parseVoid);
	// The current format permits an omitted reference ledger. A present ledger
	// must contain well-formed, unique tokens.
	const identity = parseIdentityLedger(record.identity, `${path}.identity`, issues);
	if (record.identity !== undefined && !identity) return undefined;
	if (!junctions || !walls || !rooms || !openings || !objects || !regions || !voids) {
		return undefined;
	}

	// Step 3 — document-scoped identity, one ledger for Levels and every family.
	checkDocumentIds(
		{ levels, junctions, walls, rooms, openings, objects, regions, voids },
		path,
		issues,
	);
	if (issues.length > 0) return undefined;

	const junctionIds = new Set(junctions.map((junction) => junction.id));
	const wallIds = new Set(walls.map((wall) => wall.id));
	const roomIds = new Set(rooms.map((room) => room.id));

	// Step 4 — references. A record's Level must exist, and a reference that
	// crosses Levels is refused rather than silently re-scoped.
	const wallLevelById = new Map<string, string>();
	for (const [index, wall] of walls.entries()) {
		if (!levelIds.has(wall.levelId)) {
			addIssue(
				issues,
				`${path}.walls[${index}].levelId`,
				'missing_reference',
				`Unknown levelId '${wall.levelId}'`,
			);
		}
		wallLevelById.set(wall.id, wall.levelId);
		if (!junctionIds.has(wall.startJunctionId)) {
			addIssue(
				issues,
				`${path}.walls[${index}].startJunctionId`,
				'missing_reference',
				`Unknown junctionId '${wall.startJunctionId}'`,
			);
		}
		if (!junctionIds.has(wall.endJunctionId)) {
			addIssue(
				issues,
				`${path}.walls[${index}].endJunctionId`,
				'missing_reference',
				`Unknown junctionId '${wall.endJunctionId}'`,
			);
		}
	}
	for (const [index, region] of regions.entries()) {
		if (!levelIds.has(region.levelId)) {
			addIssue(
				issues,
				`${path}.regions[${index}].levelId`,
				'missing_reference',
				`Unknown levelId '${region.levelId}'`,
			);
		}
		for (const [gapIndex, id] of region.intendedGaps.entries()) {
			if (!wallIds.has(id)) {
				addIssue(
					issues,
					`${path}.regions[${index}].intendedGaps[${gapIndex}]`,
					'missing_reference',
					`Unknown wallId '${id}'`,
				);
			}
		}
	}
	for (const [index, object] of objects.entries()) {
		if (!levelIds.has(object.levelId)) {
			addIssue(
				issues,
				`${path}.objects[${index}].levelId`,
				'missing_reference',
				`Unknown levelId '${object.levelId}'`,
			);
		}
		if (object.roomId && !roomIds.has(object.roomId)) {
			addIssue(
				issues,
				`${path}.objects[${index}].roomId`,
				'missing_reference',
				`Unknown roomId '${object.roomId}'`,
			);
		}
	}
	const regionById = new Map(regions.map((region) => [region.id, region] as const));
	// A projection carries only its own Level's voids, and an explicit cut may
	// name a Region on another Level. The stored document already resolved that
	// reference, so a derived projection never re-reports it; a full document
	// always resolves every cut here (step 4).
	const resolveVoidTargets = !isLevelProjection(input);
	for (const [index, voidRecord] of voids.entries()) {
		if (!levelIds.has(voidRecord.levelId)) {
			addIssue(
				issues,
				`${path}.voids[${index}].levelId`,
				'missing_reference',
				`Unknown levelId '${voidRecord.levelId}'`,
			);
			continue;
		}
		const level = levelById.get(voidRecord.levelId);
		if (
			level !== undefined &&
			(Math.abs(level.elevation + voidRecord.span.bottom) > MAX_LAYOUT_DIMENSION_METERS ||
				Math.abs(level.elevation + voidRecord.span.top) > MAX_LAYOUT_DIMENSION_METERS)
		) {
			addIssue(
				issues,
				`${path}.voids[${index}].span`,
				'dimension_out_of_range',
				'Void span is limited to ±1000 m',
			);
		}
		if (!resolveVoidTargets) continue;
		for (const [cutIndex, regionId] of voidRecord.cuts.entries()) {
			const target = regionById.get(regionId);
			if (target === undefined) {
				addIssue(
					issues,
					`${path}.voids[${index}].cuts[${cutIndex}]`,
					'missing_reference',
					`Unknown regionId '${regionId}'`,
				);
				continue;
			}
			if (target.form !== undefined && target.form.kind !== 'flat') {
				addIssue(
					issues,
					`${path}.voids[${index}].cuts[${cutIndex}]`,
					'void_target_sloped',
					'Skylights through sloped roofs come later',
				);
			}
		}
	}

	// H3 minimum invariant: duplicate Walls between the same two Junctions are
	// invalid — in either direction (a reversed pair is the same physical wall
	// with opposed canonical orientation, not two Walls). The one exception is
	// a two-Wall lens: two distinct Walls between two distinct Junctions enclose
	// a real region when at least one of them is curved. A straight chord plus
	// a bowed Wall is the ordinary D-shaped Room; two cubic Walls are the lens.
	// Topology still has to prove that loop closed, simple and bounded; here the
	// codec only admits the candidate shape.
	const seenWallPairs = new Map<string, { wall: LayoutWall; count: number }>();
	for (const [index, wall] of walls.entries()) {
		const pairKey = [wall.startJunctionId, wall.endJunctionId].sort().join('|');
		const previous = seenWallPairs.get(pairKey);
		const twoWallLens =
			previous?.count === 1 &&
			previous.wall.startJunctionId !== previous.wall.endJunctionId &&
			(previous.wall.centerline.kind === 'cubic-chain' || wall.centerline.kind === 'cubic-chain');
		if (previous !== undefined && !twoWallLens) {
			addIssue(
				issues,
				`${path}.walls[${index}]`,
				'duplicate_wall_pair',
				`Duplicate Wall between junctions '${wall.startJunctionId}' and '${wall.endJunctionId}'`,
			);
		}
		if (previous === undefined) seenWallPairs.set(pairKey, { wall, count: 1 });
		else previous.count += 1;
	}

	const roomLevelById = checkRoomReferences({
		rooms,
		regions,
		wallIds,
		junctionIds,
		wallLevelById,
		junctions,
		walls,
		path,
		issues,
	});

	// Step 5 — every Junction has ONE derived Level. The ownership helper is the
	// same one projection and splice read; validation only attaches paths.
	issues.push(...junctionOwnershipIssues({ levels, junctions, walls, rooms }, path));
	for (const [index, opening] of openings.entries()) {
		if (!wallIds.has(opening.wallId)) {
			addIssue(
				issues,
				`${path}.openings[${index}].wallId`,
				'missing_reference',
				`Unknown wallId '${opening.wallId}'`,
			);
			continue;
		}
		const relation = opening.connectsRoomIds;
		if (!relation) continue;
		if (opening.kind !== 'door') {
			addIssue(
				issues,
				`${path}.openings[${index}].connectsRoomIds`,
				'invalid_value',
				'Only door openings may define portal relations',
			);
		}
		const hostLevel = wallLevelById.get(opening.wallId);
		for (const [endpoint, roomId] of relation.entries()) {
			if (!roomIds.has(roomId)) {
				addIssue(
					issues,
					`${path}.openings[${index}].connectsRoomIds[${endpoint}]`,
					'missing_reference',
					`Unknown roomId '${roomId}'`,
				);
				continue;
			}
			const roomLevel = roomLevelById.get(roomId);
			if (hostLevel !== undefined && roomLevel !== undefined && roomLevel !== hostLevel) {
				addIssue(
					issues,
					`${path}.openings[${index}].connectsRoomIds[${endpoint}]`,
					'cross_level_reference',
					`Opening '${opening.id}' on Level '${hostLevel}' connects Room '${roomId}' on Level '${roomLevel}'`,
				);
			}
		}
	}

	for (const [index, object] of objects.entries()) {
		if (!object.roomId) continue;
		const roomLevel = roomLevelById.get(object.roomId);
		if (roomLevel !== undefined && roomLevel !== object.levelId) {
			addIssue(
				issues,
				`${path}.objects[${index}].roomId`,
				'cross_level_reference',
				`Object '${object.id}' on Level '${object.levelId}' references Room '${object.roomId}' on Level '${roomLevel}'`,
			);
		}
	}

	if (issues.length === 0) {
		// C1 Round certification is structural: it never reads Levels or material
		// bands, so it stays with the shape/reference read.
		issues.push(...validateRoundRooms({ junctions, walls, rooms }, path));
	}
	if (issues.length === 0 && options.physical !== false) {
		// Step 7 — G5 over canonical evaluated material in every intersecting
		// world band. World bands make cross-Level admission equal same-Level
		// admission (R2); a Region's authored elevation is floor-relative. The
		// full gate defers this phase until after per-Level topology.
		const elevationOf = (levelId: string) => levelById.get(levelId)?.elevation ?? 0;
		const compiledVoids = compiledLayoutVoids({
			units: UNITS,
			formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
			levels,
			junctions,
			walls,
			rooms,
			openings,
			objects,
			regions,
			voids,
		});
		issues.push(...regionGeometryIssues(regions, elevationOf, compiledVoids));
		issues.push(...voidConsumptionIssues(voids, regions, elevationOf));
	}

	if (issues.length > 0) return undefined;
	return {
		units: UNITS,
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels,
		junctions,
		walls,
		rooms,
		openings,
		objects,
		regions,
		voids,
		...(identity ? { identity } : {}),
	};
}

/**
 * Step 3 — document-scoped identity. One ledger for Levels and every family:
 * a per-Level projection cannot see a duplicate that lives on another Level,
 * which is exactly why the document gate owns this pass (R1).
 */
function checkDocumentIds(
	families: {
		levels: readonly LayoutLevel[];
		junctions: readonly LayoutJunction[];
		walls: readonly LayoutWall[];
		rooms: readonly LayoutWallFirstRoom[];
		openings: readonly LayoutWallOpening[];
		objects: readonly LayoutObject[];
		regions: readonly LayoutRegion[];
		voids: readonly LayoutVoid[];
	},
	path: string,
	issues: LayoutDocumentIssue[],
): void {
	const seenIds = new Map<string, string>();
	const registerId = (id: string, idPath: string) => {
		const previous = seenIds.get(id);
		if (previous !== undefined) {
			addIssue(issues, idPath, 'duplicate_id', `Duplicate Layout id '${id}'`);
			return;
		}
		seenIds.set(id, idPath);
	};
	for (const [index, level] of families.levels.entries())
		registerId(level.id, `${path}.levels[${index}].id`);
	for (const [index, junction] of families.junctions.entries())
		registerId(junction.id, `${path}.junctions[${index}].id`);
	for (const [index, wall] of families.walls.entries())
		registerId(wall.id, `${path}.walls[${index}].id`);
	for (const [index, room] of families.rooms.entries())
		registerId(room.id, `${path}.rooms[${index}].id`);
	for (const [index, opening] of families.openings.entries())
		registerId(opening.id, `${path}.openings[${index}].id`);
	for (const [index, object] of families.objects.entries())
		registerId(object.id, `${path}.objects[${index}].id`);
	for (const [index, region] of families.regions.entries())
		registerId(region.id, `${path}.regions[${index}].id`);
	for (const [index, voidRecord] of families.voids.entries())
		registerId(voidRecord.id, `${path}.voids[${index}].id`);
}

/**
 * A Level projection is a derived one-Level document. Its brand is the only
 * runtime evidence that a cross-Level reference was already resolved by the
 * stored document, so a projection is never re-diagnosed for one.
 */
function isLevelProjection(input: unknown): boolean {
	return (
		typeof input === 'object' &&
		input !== null &&
		!Array.isArray(input) &&
		typeof (input as { projectionOf?: unknown }).projectionOf === 'string'
	);
}

/** Steps 4–5 — Room boundaries, their derived Level and their closed outline. */
function checkRoomReferences(input: {
	rooms: LayoutWallFirstRoom[];
	regions: readonly LayoutRegion[];
	wallIds: ReadonlySet<string>;
	junctionIds: ReadonlySet<string>;
	wallLevelById: ReadonlyMap<string, string>;
	junctions: LayoutJunction[];
	walls: LayoutWall[];
	path: string;
	issues: LayoutDocumentIssue[];
}): Map<string, string> {
	const { rooms, wallIds, junctionIds, wallLevelById, junctions, walls, path, issues } = input;
	const wallById = new Map(walls.map((wall) => [wall.id, wall] as const));
	const wallSideOwner = new Map<string, string>();
	const roomLevelById = new Map<string, string>();
	const regionById = new Map(input.regions.map((region) => [region.id, region] as const));
	const floorFollower = new Map<string, string>();
	for (const [index, room] of rooms.entries()) {
		if (isFloorBackedSpace(room)) {
			const regionPath = `${path}.rooms[${index}].floorRegionId`;
			const levelId = floorSpaceLevel(room, regionPath, regionById, floorFollower, issues);
			if (levelId !== undefined) roomLevelById.set(room.id, levelId);
			continue;
		}
		let referencesResolve = true;
		const boundaryLevels = new Set<string>();
		for (const [refIndex, ref] of room.boundary.entries()) {
			if (!wallIds.has(ref.wallId)) {
				referencesResolve = false;
				addIssue(
					issues,
					`${path}.rooms[${index}].boundary[${refIndex}].wallId`,
					'missing_reference',
					`Unknown wallId '${ref.wallId}'`,
				);
				continue;
			}
			const levelId = wallLevelById.get(ref.wallId);
			if (levelId !== undefined) boundaryLevels.add(levelId);
		}
		if (referencesResolve && boundaryLevels.size > 1) {
			// Step 5 — a Room is one planar subject; its boundary Walls must share
			// one Level (space_spans_levels).
			const [first, ...rest] = [...boundaryLevels];
			addIssue(
				issues,
				`${path}.rooms[${index}].boundary`,
				'space_spans_levels',
				`Room '${room.id}' spans Levels '${first}' and '${rest.join("', '")}'`,
			);
		} else if (boundaryLevels.size === 1) {
			roomLevelById.set(room.id, [...boundaryLevels][0]!);
		}
		const directedKeys = new Set(room.boundary.map((ref) => `${ref.wallId}:${ref.direction}`));
		if (directedKeys.size !== room.boundary.length) {
			addIssue(
				issues,
				`${path}.rooms[${index}].boundary`,
				'duplicate_boundary_reference',
				'A Room boundary may not reference the same Wall in the same direction twice',
			);
		}
		// I6 — a Wall side belongs to at most one Space. Unlike today's
		// per-Room check this is document-global, so two Rooms can never both
		// claim the same face direction.
		for (const [refIndex, ref] of room.boundary.entries()) {
			const sideKey = `${ref.wallId}:${ref.direction}`;
			const owner = wallSideOwner.get(sideKey);
			if (owner === undefined) {
				wallSideOwner.set(sideKey, room.id);
			} else if (owner !== room.id) {
				addIssue(
					issues,
					`${path}.rooms[${index}].boundary[${refIndex}]`,
					'duplicate_wall_side_reference',
					`Wall side '${sideKey}' is already referenced by Room '${owner}'`,
				);
			}
		}
		// I8 — every virtual end is an existing Junction. The composer
		// below adds I2/I3; endpoint resolution is reported here so the path
		// names the exact field.
		for (const [edgeIndex, edge] of room.virtualEdges.entries()) {
			if (!junctionIds.has(edge.startJunctionId)) {
				referencesResolve = false;
				addIssue(
					issues,
					`${path}.rooms[${index}].virtualEdges[${edgeIndex}].startJunctionId`,
					'missing_reference',
					`Unknown junctionId '${edge.startJunctionId}'`,
				);
			}
			if (!junctionIds.has(edge.endJunctionId)) {
				referencesResolve = false;
				addIssue(
					issues,
					`${path}.rooms[${index}].virtualEdges[${edgeIndex}].endJunctionId`,
					'missing_reference',
					`Unknown junctionId '${edge.endJunctionId}'`,
				);
			}
		}
		if (!referencesResolve) continue;
		// I2/I3 are open-Space rules. A structurally closed Room keeps the
		// compiler/shared-core Wall-chain contract, as it was at format 7, so
		// validation does not re-compose every enclosed Room. A closed boundary
		// that does not chain still enters the composer so its established
		// `space_boundary_open` diagnosis and message are preserved.
		if (room.virtualEdges.length === 0 && closedBoundaryChains(room.boundary, wallById)) continue;
		// I2/I3 — one closed cycle that consumes every virtual edge. The
		// composer is the one parser; the codec never re-implements its order.
		const composed = composeSpaceBoundary({ junctions, walls }, room);
		if (composed.kind === 'failed') {
			const issue = composed.issue;
			const issuePath =
				issue.code === 'space_virtual_edge_unconsumed' ||
				issue.code === 'duplicate_virtual_edge_origin'
					? `${path}.rooms[${index}].virtualEdges`
					: issue.code === 'space_virtual_edge_degenerate'
						? `${path}.rooms[${index}].virtualEdges[${issue.index ?? 0}]`
						: `${path}.rooms[${index}].boundary`;
			addIssue(issues, issuePath, issue.code, issue.message);
		}
	}
	return roomLevelById;
}
