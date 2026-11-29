/**
 * T1 multilevel planning harness — DISPOSABLE, never production.
 *
 * Simulates the proposed level encoding (one Layout document, `levels[]` in
 * place of the singular `floor`, `levelId` stored on Junctions and Regions only)
 * and the proposed processing rule: every authored-topology pass runs on a
 * single-level projection that is a valid format-12 document, and cross-level
 * consumers read the merge of per-level compiled results.
 */
import { createHash } from 'node:crypto';
import {
	compileWallFirstLayoutGeometryFresh,
	type CompiledLayoutGeometry,
	type CompiledLayoutGeometryResult,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	validateWallFirstLayoutDocument,
	type LayoutDocumentWallFirst,
	type LayoutJunction,
	type LayoutObject,
	type LayoutRegion,
} from '@portfolio/layout-core/wall';
import { LAYOUT_GEOMETRY_EPSILON, polygonsShareInteriorArea } from '@portfolio/layout-core/geometry';
import {
	FLOOR_SUPPORT_TOLERANCES,
	floorSupportSnapshotOf,
	overheadSupportSnapshotOf,
	queryFloorSupports,
	queryOverheadSupports,
	regionVerticalBand,
} from '@portfolio/layout-core/room';

export type MlLevel = { id: string; name: string; elevation: number };
export type MlJunction = LayoutJunction & { levelId: string };
export type MlRegion = LayoutRegion & { levelId: string };
/** Proposed: a Layout Object names its owning level; its position Y is level-relative. */
export type MlObject = LayoutObject & { levelId: string };

/** Proposed format-13 shape (simulated): `levels[]`, level on Junctions and Regions. */
export type MlDocument = Omit<LayoutDocumentWallFirst, 'floor' | 'junctions' | 'regions' | 'objects' | 'formatVersion'> & {
	formatVersion: 13;
	levels: MlLevel[];
	junctions: MlJunction[];
	regions: MlRegion[];
	objects: MlObject[];
};

export type LevelIssue = { code: string; id: string; message: string };

/** Derived level of each Wall, Room and Opening, plus cross-level refusals. */
export function levelIndex(doc: MlDocument): {
	wallLevel: Map<string, string>;
	roomLevel: Map<string, string>;
	openingLevel: Map<string, string>;
	issues: LevelIssue[];
} {
	const issues: LevelIssue[] = [];
	const levels = new Set(doc.levels.map((level) => level.id));
	const junctionLevel = new Map(doc.junctions.map((junction) => [junction.id, junction.levelId]));
	for (const junction of doc.junctions)
		if (!levels.has(junction.levelId))
			issues.push({ code: 'missing_reference', id: junction.id, message: 'unknown level' });
	for (const region of doc.regions)
		if (!levels.has(region.levelId))
			issues.push({ code: 'missing_reference', id: region.id, message: 'unknown level' });
	const wallLevel = new Map<string, string>();
	for (const wall of doc.walls) {
		const a = junctionLevel.get(wall.startJunctionId);
		const b = junctionLevel.get(wall.endJunctionId);
		if (a === undefined || b === undefined) continue;
		if (a !== b) {
			issues.push({ code: 'wall_spans_levels', id: wall.id, message: `${a} -> ${b}` });
			continue;
		}
		wallLevel.set(wall.id, a);
	}
	const roomLevel = new Map<string, string>();
	for (const room of doc.rooms) {
		const found = new Set(room.boundary.map((ref) => wallLevel.get(ref.wallId)));
		for (const edge of room.virtualEdges) {
			found.add(junctionLevel.get(edge.startJunctionId));
			found.add(junctionLevel.get(edge.endJunctionId));
		}
		if (found.size !== 1 || found.has(undefined)) {
			issues.push({ code: 'space_spans_levels', id: room.id, message: [...found].join(',') });
			continue;
		}
		roomLevel.set(room.id, [...found][0]!);
	}
	const openingLevel = new Map<string, string>();
	for (const opening of doc.openings) {
		const level = wallLevel.get(opening.wallId);
		if (level !== undefined) openingLevel.set(opening.id, level);
	}
	return { wallLevel, roomLevel, openingLevel, issues };
}

const stripLevel = <T extends { levelId: string }>(value: T): Omit<T, 'levelId'> => {
	const { levelId: _levelId, ...rest } = value;
	return rest;
};

/** The format-12 compiler reads world Y; the proposed object Y is level-relative. */
const liftObject = (object: LayoutObject, datum: number): LayoutObject => ({
	...object,
	position: [object.position[0], object.position[1] + datum, object.position[2]],
});

/**
 * One level's projection: an ordinary format-12 document whose `floor` is the
 * level. Layout objects are world-local and stay on the first level's view only
 * (the compiler joins them by `roomId`, not by floor).
 */
export function projectLevel(doc: MlDocument, levelId: string): LayoutDocumentWallFirst {
	const level = doc.levels.find((entry) => entry.id === levelId);
	if (!level) throw new Error(`unknown level ${levelId}`);
	const index = levelIndex(doc);
	if (index.issues.length) throw new Error(JSON.stringify(index.issues));
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		floor: { id: level.id, name: level.name, elevation: level.elevation },
		junctions: doc.junctions.filter((junction) => junction.levelId === levelId).map(stripLevel),
		walls: doc.walls.filter((wall) => index.wallLevel.get(wall.id) === levelId),
		rooms: doc.rooms.filter((room) => index.roomLevel.get(room.id) === levelId),
		openings: doc.openings.filter((opening) => index.openingLevel.get(opening.id) === levelId),
		objects: doc.objects
			.filter((object) => object.levelId === levelId)
			.map((object) => liftObject(stripLevel(object), level.elevation)),
		regions: doc.regions.filter((region) => region.levelId === levelId).map(stripLevel),
		...(doc.identity ? { identity: doc.identity } : {}),
	};
}

/**
 * Write one level's edited projection back. Other levels' records keep their
 * object identity and relative order; the edited level's records replace the old
 * ones at the position of its first old record (appended when it had none).
 */
export function spliceLevel(doc: MlDocument, levelId: string, view: LayoutDocumentWallFirst): MlDocument {
	const index = levelIndex(doc);
	const isLevel = {
		junctions: (junction: MlJunction) => junction.levelId === levelId,
		walls: (wall: { id: string }) => index.wallLevel.get(wall.id) === levelId,
		rooms: (room: { id: string }) => index.roomLevel.get(room.id) === levelId,
		openings: (opening: { id: string }) => index.openingLevel.get(opening.id) === levelId,
		regions: (region: MlRegion) => region.levelId === levelId,
	};
	const splice = <T>(old: readonly T[], belongs: (value: T) => boolean, next: readonly T[]): T[] => {
		const out: T[] = [];
		let inserted = false;
		for (const value of old) {
			if (belongs(value)) {
				if (!inserted) {
					out.push(...next);
					inserted = true;
				}
				continue;
			}
			out.push(value);
		}
		if (!inserted) out.push(...next);
		return out;
	};
	// Records the planner kept unchanged keep their object identity.
	const oldById = <T extends { id: string }>(values: readonly T[]) => new Map(values.map((v) => [v.id, v]));
	const oldJunctions = oldById(doc.junctions);
	const oldRegions = oldById(doc.regions);
	const tagJunction = (junction: LayoutJunction): MlJunction => {
		const old = oldJunctions.get(junction.id);
		return old && old.levelId === levelId && old.point === junction.point ? old : { ...junction, levelId };
	};
	const tagRegion = (region: LayoutRegion): MlRegion => {
		const old = oldRegions.get(region.id);
		if (old && old.levelId === levelId && JSON.stringify(stripLevel(old)) === JSON.stringify(region)) return old;
		return { ...region, levelId };
	};
	return {
		...doc,
		levels: doc.levels.map((level) =>
			level.id === levelId && (level.elevation !== view.floor.elevation || level.name !== view.floor.name)
				? { id: level.id, name: view.floor.name, elevation: view.floor.elevation }
				: level,
		),
		junctions: splice(doc.junctions, isLevel.junctions, view.junctions.map(tagJunction)),
		walls: splice(doc.walls, isLevel.walls, view.walls),
		rooms: splice(doc.rooms, isLevel.rooms, view.rooms),
		openings: splice(doc.openings, isLevel.openings, view.openings),
		regions: splice(doc.regions, isLevel.regions, view.regions.map(tagRegion)),
		objects: splice(
			doc.objects,
			(object: MlObject) => object.levelId === levelId,
			view.objects.map((object) => ({ ...liftObject(object, -datumOf(doc, levelId)), levelId })),
		),
		// The identity ledger is document-scoped: a projection never writes it.
	};
}

const datumOf = (doc: MlDocument, levelId: string) => doc.levels.find((level) => level.id === levelId)!.elevation;

/** Lift a format-12 document into a one-level simulated format-13 document. */
export function liftSingleLevel(document: LayoutDocumentWallFirst): MlDocument {
	const levelId = document.floor.id;
	return {
		units: document.units,
		formatVersion: 13,
		levels: [{ id: levelId, name: document.floor.name, elevation: document.floor.elevation }],
		junctions: document.junctions.map((junction) => ({ ...junction, levelId })),
		walls: document.walls,
		rooms: document.rooms,
		openings: document.openings,
		objects: document.objects.map((object) => ({ ...liftObject(object, -document.floor.elevation), levelId })),
		regions: document.regions.map((region) => ({ ...region, levelId })),
		...(document.identity ? { identity: document.identity } : {}),
	};
}

/** Concatenate per-level compiled results in level order. */
export function mergeCompiled(parts: readonly CompiledLayoutGeometryResult[]): CompiledLayoutGeometryResult {
	const geometry: CompiledLayoutGeometry = {
		regions: parts.flatMap((part) => part.geometry.regions),
		floors: parts.flatMap((part) => part.geometry.floors),
		rooms: parts.flatMap((part) => part.geometry.rooms),
		walls: parts.flatMap((part) => part.geometry.walls),
		junctions: parts.flatMap((part) => part.geometry.junctions ?? []),
		objects: parts.flatMap((part) => part.geometry.objects),
		queries: {
			...parts[0]!.geometry.queries,
			...Object.fromEntries(
				Object.keys(parts[0]!.geometry.queries).map((key) => [
					key,
					parts.flatMap(
						(part) => (part.geometry.queries as unknown as Record<string, unknown[]>)[key] ?? [],
					),
				]),
			),
		} as CompiledLayoutGeometry['queries'],
		bounds: parts.reduce<CompiledLayoutGeometry['bounds']>((acc, part) => {
			const b = part.geometry.bounds;
			if (!b) return acc;
			if (!acc) return b;
			return {
				min: [Math.min(acc.min[0], b.min[0]), Math.min(acc.min[1], b.min[1]), Math.min(acc.min[2], b.min[2])],
				max: [Math.max(acc.max[0], b.max[0]), Math.max(acc.max[1], b.max[1]), Math.max(acc.max[2], b.max[2])],
			};
		}, null),
	};
	return { geometry, issues: parts.flatMap((part) => part.issues) };
}

export function compileLevels(doc: MlDocument): CompiledLayoutGeometryResult {
	return mergeCompiled(doc.levels.map((level) => compileWallFirstLayoutGeometryFresh(projectLevel(doc, level.id))));
}

export const sha = (value: unknown): string =>
	createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

export const blocking = (issues: readonly { severity?: string }[]) =>
	issues.filter((issue) => issue.severity !== 'warning');

/** A closed rectangle as Junctions/Walls/one Room, with prefixed ids. */
export function rectangleParts(
	prefix: string,
	corners: readonly LayoutVec2[],
	options: { height?: number; thickness?: number } = {},
) {
	const junctions = corners.map((point, index) => ({ id: `${prefix}-j${index}`, point: [...point] as LayoutVec2 }));
	const walls = corners.map((_, index) => ({
		id: `${prefix}-w${index}`,
		startJunctionId: `${prefix}-j${index}`,
		endJunctionId: `${prefix}-j${(index + 1) % corners.length}`,
		thickness: options.thickness ?? 0.2,
		height: options.height ?? 3,
		top: { kind: 'level' } as const,
		centerline: { kind: 'line' } as const,
	}));
	const room = {
		id: `${prefix}-room`,
		name: `${prefix} room`,
		boundary: walls.map((wall) => ({ wallId: wall.id, direction: 'forward' as const })),
		virtualEdges: [],
		overhead: 'closed' as const,
	};
	return { junctions, walls, room };
}

export const RECT: LayoutVec2[] = [
	[0, 0],
	[4, 0],
	[4, 3],
	[0, 3],
];

/** Two storeys with identical plan geometry at elevations 0 and `upper`. */
export function stackedDocument(upper = 3.5): MlDocument {
	const lower = rectangleParts('L0', RECT);
	const top = rectangleParts('L1', RECT);
	return {
		units: 'meters',
		formatVersion: 13,
		levels: [
			{ id: 'level-0', name: 'Ground', elevation: 0 },
			{ id: 'level-1', name: 'First', elevation: upper },
		],
		junctions: [
			...lower.junctions.map((junction) => ({ ...junction, levelId: 'level-0' })),
			...top.junctions.map((junction) => ({ ...junction, levelId: 'level-1' })),
		],
		walls: [...lower.walls, ...top.walls],
		rooms: [lower.room, top.room],
		openings: [],
		objects: [],
		regions: [],
	};
}

/** Today's encoding of the same two rectangles: one floor, both at datum 0. */
export function flatTwinDocument(): LayoutDocumentWallFirst {
	const lower = rectangleParts('L0', RECT);
	const top = rectangleParts('L1', RECT);
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		floor: { id: 'floor-0', name: 'Ground', elevation: 0 },
		junctions: [...lower.junctions, ...top.junctions],
		walls: [...lower.walls, ...top.walls],
		rooms: [lower.room, top.room],
		openings: [],
		objects: [],
		regions: [],
	};
}

export function singleRectangle(elevation: number): LayoutDocumentWallFirst {
	const parts = rectangleParts('R', RECT);
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		floor: { id: 'floor-0', name: 'Ground', elevation },
		junctions: parts.junctions,
		walls: parts.walls,
		rooms: [parts.room],
		openings: [
			{ id: 'door', wallId: 'R-w0', kind: 'door', offset: 1, width: 0.9, height: 2.1, sillHeight: 0, profile: 'rectangular' },
		],
		objects: [],
		regions: [],
	};
}


// ---------------------------------------------------------------------------
// Review additions: global validation, world-band G5, overhead undersides, carry.
// ---------------------------------------------------------------------------

/** Proposed: `levels[]` is stored in strictly increasing elevation order. */
export function levelOrderIssues(doc: MlDocument): LevelIssue[] {
	const issues: LevelIssue[] = [];
	doc.levels.forEach((level, index) => {
		const below = doc.levels[index - 1];
		if (below && !(level.elevation > below.elevation))
			issues.push({ code: 'level_order', id: level.id, message: `${level.elevation} <= ${below.elevation}` });
	});
	return issues;
}

/** Document-wide duplicate ids across levels and every record family. */
export function documentIdIssues(doc: MlDocument): LevelIssue[] {
	const issues: LevelIssue[] = [];
	const seen = new Map<string, string>();
	const claim = (family: string, id: string) => {
		const previous = seen.get(id);
		if (previous !== undefined) issues.push({ code: 'duplicate_id', id, message: `${previous} / ${family}` });
		else seen.set(id, family);
	};
	for (const level of doc.levels) claim('level', level.id);
	for (const junction of doc.junctions) claim('junction', junction.id);
	for (const wall of doc.walls) claim('wall', wall.id);
	for (const room of doc.rooms) claim('room', room.id);
	for (const opening of doc.openings) claim('opening', opening.id);
	for (const region of doc.regions) claim('region', region.id);
	for (const object of doc.objects) claim('object', object.id);
	return issues;
}

/** An object's Room must be on the object's own level. */
export function objectReferenceIssues(doc: MlDocument): LevelIssue[] {
	const issues: LevelIssue[] = [];
	const levels = new Set(doc.levels.map((level) => level.id));
	const index = levelIndex(doc);
	for (const object of doc.objects) {
		if (!levels.has(object.levelId))
			issues.push({ code: 'missing_reference', id: object.id, message: 'unknown level' });
		if (!object.roomId) continue;
		const roomLevel = index.roomLevel.get(object.roomId);
		if (roomLevel === undefined) issues.push({ code: 'missing_reference', id: object.id, message: object.roomId });
		else if (roomLevel !== object.levelId)
			issues.push({ code: 'cross_level_reference', id: object.id, message: `${object.levelId} -> ${roomLevel}` });
	}
	return issues;
}

export type RegionPair = { a: string; b: string; levels: [string, string] };

/**
 * G5 on world bands: every Region pair whose world vertical bands overlap and whose
 * footprints share interior area, found by a sweep over band minima. `adjacentOnly`
 * reproduces the insufficient neighbour-level check for comparison.
 */
export function worldRegionOverlaps(doc: MlDocument, options: { adjacentOnly?: boolean } = {}): RegionPair[] {
	const levelPosition = new Map(doc.levels.map((level, index) => [level.id, { datum: level.elevation, index }]));
	const items = doc.regions
		.map((region) => {
			const level = levelPosition.get(region.levelId)!;
			const xs = region.footprint.points.map(([x]) => x);
			const zs = region.footprint.points.map(([, z]) => z);
			return {
				region,
				level,
				band: regionVerticalBand(region, level.datum),
				box: [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)] as const,
			};
		})
		.sort((left, right) => left.band[0] - right.band[0]);
	const pairs: RegionPair[] = [];
	const active: typeof items = [];
	for (const item of items) {
		for (let index = active.length - 1; index >= 0; index -= 1)
			if (active[index]!.band[1] - item.band[0] <= LAYOUT_GEOMETRY_EPSILON) active.splice(index, 1);
		for (const other of active) {
			if (options.adjacentOnly && Math.abs(other.level.index - item.level.index) > 1) continue;
			const overlap = Math.min(other.band[1], item.band[1]) - Math.max(other.band[0], item.band[0]);
			if (overlap <= LAYOUT_GEOMETRY_EPSILON) continue;
			if (other.box[1] <= item.box[0] || item.box[1] <= other.box[0]) continue;
			if (other.box[3] <= item.box[2] || item.box[3] <= other.box[2]) continue;
			if (!polygonsShareInteriorArea(other.region.footprint.points, item.region.footprint.points)) continue;
			const [a, b] = [other.region, item.region].sort((l, r) => (l.id < r.id ? -1 : 1));
			pairs.push({ a: a!.id, b: b!.id, levels: [a!.levelId, b!.levelId] });
		}
		active.push(item);
	}
	return pairs.sort((l, r) => (l.a + l.b < r.a + r.b ? -1 : 1));
}

/**
 * The proposed global gate, in order: level order, level derivation, document-wide
 * ids, object ownership, each projection's ordinary codec, then world-band G5.
 */
export function globalIssues(doc: MlDocument): LevelIssue[] {
	const structural = [
		...levelOrderIssues(doc),
		...levelIndex(doc).issues,
		...documentIdIssues(doc),
		...objectReferenceIssues(doc),
	];
	if (structural.length) return structural;
	const issues: LevelIssue[] = [];
	for (const level of doc.levels) {
		const result = validateWallFirstLayoutDocument(projectLevel(doc, level.id));
		if (!result.success)
			for (const issue of result.issues) issues.push({ code: issue.code, id: level.id, message: issue.message });
	}
	for (const pair of worldRegionOverlaps(doc))
		if (pair.levels[0] !== pair.levels[1])
			issues.push({ code: 'region_overlap', id: `${pair.a}|${pair.b}`, message: pair.levels.join(' / ') });
	return issues;
}

const contains = (polygon: readonly LayoutVec2[], [x, z]: LayoutVec2): boolean => {
	let inside = false;
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
		const [xi, zi] = polygon[i]!;
		const [xj, zj] = polygon[j]!;
		if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
	}
	return inside;
};

/** Today's overhead read: nearest Room lid or overhead-Region underside above the point. */
export function overheadToday(merged: CompiledLayoutGeometry, x: number, z: number, above: number): number | null {
	const result = queryOverheadSupports(overheadSupportSnapshotOf(merged), {
		generationId: 'g',
		x,
		z,
		aboveElevation: above,
	});
	if (result.kind !== 'candidates') return null;
	return result.candidates[0]?.elevation ?? null;
}

/**
 * Proposed overhead read: today's candidates plus the undersides of every level's
 * Room floors (zero thickness) and floor-role Regions (top minus thickness).
 */
export function overheadProposed(
	doc: MlDocument,
	merged: CompiledLayoutGeometry,
	x: number,
	z: number,
	above: number,
): { elevation: number; source: string } | null {
	const candidates: { elevation: number; source: string }[] = [];
	const today = overheadToday(merged, x, z, above);
	if (today !== null) candidates.push({ elevation: today, source: 'lid-or-overhead-region' });
	const margin = FLOOR_SUPPORT_TOLERANCES.coplanarElevationMeters;
	for (const room of merged.rooms)
		if (room.floorElevation > above + margin && contains(room.floorPolygon, [x, z]))
			candidates.push({ elevation: room.floorElevation, source: `room-floor:${room.roomId}` });
	for (const region of doc.regions) {
		if (region.role !== 'floor') continue;
		const underside = datumOf(doc, region.levelId) + region.elevation - region.thickness;
		if (underside > above + margin && contains(region.footprint.points, [x, z]))
			candidates.push({ elevation: underside, source: `region-underside:${region.id}` });
	}
	candidates.sort((l, r) => l.elevation - r.elevation);
	return candidates[0] ?? null;
}

export type CarryRoot = { id: string; x: number; z: number; baseY: number; topY: number; halfWidth: number };
export type CarryResult = { carry: string[]; stay: { id: string; reason: string }[] };

/**
 * Proposed one-shot carry partition for a datum edit of `levelId`. A root is carried
 * when every support touching its base belongs to the edited level (a level floor,
 * Region top or another carried root); one touching support on another level keeps
 * it in place; no touching support means it is not resting and stays.
 */
export function carryPartition(
	merged: CompiledLayoutGeometry,
	levelId: string,
	roots: readonly CarryRoot[],
): CarryResult {
	const snapshot = floorSupportSnapshotOf(merged);
	const tolerance = FLOOR_SUPPORT_TOLERANCES.coplanarElevationMeters;
	const layoutLevels = new Map<string, Set<string>>();
	for (const root of roots) {
		const result = queryFloorSupports(snapshot, { generationId: 'g', x: root.x, z: root.z });
		const candidates =
			result.kind === 'candidates'
				? result.candidates
				: [];
		const touching = candidates.filter((candidate) => Math.abs(candidate.elevation - root.baseY) <= tolerance);
		layoutLevels.set(root.id, new Set(touching.flatMap((candidate) => candidate.witnesses.map((w) => w.floorId))));
	}
	const restsOn = (upper: CarryRoot, lower: CarryRoot) =>
		upper !== lower &&
		Math.abs(upper.baseY - lower.topY) <= tolerance &&
		Math.abs(upper.x - lower.x) < upper.halfWidth + lower.halfWidth &&
		Math.abs(upper.z - lower.z) < upper.halfWidth + lower.halfWidth;
	const carried = new Set<string>();
	const decided = new Map<string, string>();
	let changed = true;
	while (changed) {
		changed = false;
		for (const root of roots) {
			if (carried.has(root.id) || decided.has(root.id)) continue;
			const levels = layoutLevels.get(root.id)!;
			const sceneSupports = roots.filter((lower) => restsOn(root, lower));
			const foreignLayout = [...levels].some((level) => level !== levelId);
			if (foreignLayout) {
				decided.set(root.id, levels.has(levelId) ? 'also-rests-on-another-level' : 'rests-on-another-level');
				changed = true;
				continue;
			}
			if (sceneSupports.some((lower) => decided.has(lower.id))) {
				decided.set(root.id, 'rests-on-content-that-stays');
				changed = true;
				continue;
			}
			const pending = sceneSupports.filter((lower) => !carried.has(lower.id));
			if (levels.has(levelId) && pending.length === 0) {
				carried.add(root.id);
				changed = true;
				continue;
			}
			if (!levels.size && sceneSupports.length && pending.length === 0) {
				carried.add(root.id);
				changed = true;
			}
		}
	}
	const stay = roots
		.filter((root) => !carried.has(root.id))
		.map((root) => ({ id: root.id, reason: decided.get(root.id) ?? 'not-resting' }));
	return { carry: roots.filter((root) => carried.has(root.id)).map((root) => root.id), stay };
}

/** A projection that reuses stripped records for unchanged stored records. */
export function stableProjector() {
	const stripped = new WeakMap<object, object>();
	const memo = <T extends { levelId: string }>(value: T): Omit<T, 'levelId'> => {
		const hit = stripped.get(value);
		if (hit) return hit as Omit<T, 'levelId'>;
		const next = stripLevel(value);
		stripped.set(value, next);
		return next;
	};
	return (doc: MlDocument, levelId: string): LayoutDocumentWallFirst => {
		const view = projectLevel(doc, levelId);
		return {
			...view,
			junctions: doc.junctions.filter((junction) => junction.levelId === levelId).map(memo),
			regions: doc.regions.filter((region) => region.levelId === levelId).map(memo),
		};
	};
}
