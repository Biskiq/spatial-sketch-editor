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
	type LayoutDocumentWallFirst,
	type LayoutJunction,
	type LayoutRegion,
} from '@portfolio/layout-core/wall';

export type MlLevel = { id: string; name: string; elevation: number };
export type MlJunction = LayoutJunction & { levelId: string };
export type MlRegion = LayoutRegion & { levelId: string };

/** Proposed format-13 shape (simulated): `levels[]`, level on Junctions and Regions. */
export type MlDocument = Omit<LayoutDocumentWallFirst, 'floor' | 'junctions' | 'regions' | 'formatVersion'> & {
	formatVersion: 13;
	levels: MlLevel[];
	junctions: MlJunction[];
	regions: MlRegion[];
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
		objects: doc.levels[0]!.id === levelId ? doc.objects : [],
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
		objects: doc.levels[0]!.id === levelId ? view.objects : doc.objects,
		...(view.identity ? { identity: view.identity } : {}),
	};
}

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
		objects: document.objects,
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
