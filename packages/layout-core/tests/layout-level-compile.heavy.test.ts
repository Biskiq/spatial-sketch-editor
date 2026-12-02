/**
 * ML2 — the document compile: per-Level sessions, merged geometry.
 *
 * One suite, one contract: a document's compile is one compile per Level plus
 * one merge, and the evidence is the blueprint's own witnesses on that output.
 *
 * - **E8 (heavy).** Four Levels of 25 closed squares — 400 Walls. A one-Wall
 *   thickness edit on the second Level evaluates 1 Wall, reuses 399, and leaves
 *   the other three Level sessions untouched (their counters object is the very
 *   one their last compile produced).
 * - **E1.** Identical plans at two datums compile apart: both are admitted,
 *   their records stay distinct, and the support query answers one candidate
 *   per storey.
 * - **E1d.** A split-level spine: moving one Level's datum from 1.5 m to
 *   1.8 m leaves the other storeys' compiled Walls the same objects and lifts
 *   the moved storey by exactly 0.3 m.
 * - **E5.** An unscoped support returns one candidate per storey; a scope
 *   selects one.
 * - **E7.** Each storey's compiled Walls lie inside that storey's own vertical
 *   band, so a Section cut meets one storey at its own band.
 *
 * Merge order, bounds union, issue prefixes, generation identity and Level
 * release are their own contracts below. Nothing here mutates a document: every
 * edit builds a new root over the records it does not change.
 */
import { describe, expect, it } from 'vitest';

import {
	compileLayoutDocument,
	compileLayoutDocumentFreshly,
	compileWallFirstLayoutGeometry,
	compileWallFirstLayoutGeometryFresh,
	createLayoutDocumentCompileSession,
	floorDatumOf,
	withLayoutDocumentCompileSession,
	type CompiledLayoutLevel,
} from '@portfolio/layout-core/geometry';
import { projectLevel, validateLayoutDocument } from '@portfolio/layout-core/level';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import { evaluateLayoutSection, type SectionParameters } from '@portfolio/layout-core/world';
import {
	floorSupportSnapshotOf,
	layoutDatumElevation,
	queryFloorSupports,
	type FloorSupportQueryResult,
} from '@portfolio/layout-core/room';
import {
	createEmptyWallFirstLayoutDocument,
	createWallSamplingDerivation,
	type LayoutDocument,
	type LayoutDocumentWallFirst,
	type LayoutLevel,
	type LayoutRegion,
	type LayoutWall,
} from '@portfolio/layout-core/wall';

const WALL_HEIGHT = 3;
const WALL_THICKNESS = 0.2;
const SQUARE_SIDE = 4;
const SQUARE_SPACING = 6;

type LevelSpec = { readonly id: string; readonly name: string; readonly elevation: number };

type RoomRecord = LayoutDocumentWallFirst['rooms'][number];

type Enclosure = {
	readonly junctions: LayoutDocumentWallFirst['junctions'];
	readonly walls: LayoutWall[];
	readonly room: RoomRecord;
};

/** One closed square: four Walls, four Junctions and the Room they bound. */
function enclosure(levelId: string, prefix: string, x: number, z: number): Enclosure {
	const points: Array<[number, number]> = [
		[x, z],
		[x + SQUARE_SIDE, z],
		[x + SQUARE_SIDE, z + SQUARE_SIDE],
		[x, z + SQUARE_SIDE],
	];
	const junctions = points.map((point, index) => ({ id: `${prefix}-j${index}`, point }));
	const walls: LayoutWall[] = points.map((_, index) => ({
		id: `${prefix}-w${index}`,
		levelId,
		startJunctionId: `${prefix}-j${index}`,
		endJunctionId: `${prefix}-j${(index + 1) % points.length}`,
		thickness: WALL_THICKNESS,
		height: WALL_HEIGHT,
		top: { kind: 'level' },
		centerline: { kind: 'line' },
	}));
	return {
		junctions,
		walls,
		room: {
			id: `${prefix}-room`,
			name: `${prefix} room`,
			boundary: walls.map((wall) => ({ wallId: wall.id, direction: 'forward' })),
			virtualEdges: [],
			overhead: 'closed',
		},
	};
}

/** `count` squares per Level, laid out in a grid so no two of them overlap. */
function storeys(specs: readonly LevelSpec[], count: number): LayoutDocument {
	const base = createEmptyWallFirstLayoutDocument();
	const levels: LayoutLevel[] = specs.map((spec) => ({ ...spec }));
	const junctions: LayoutDocumentWallFirst['junctions'] = [];
	const walls: LayoutWall[] = [];
	const rooms: RoomRecord[] = [];
	for (const spec of specs) {
		for (let index = 0; index < count; index += 1) {
			const column = index % 5;
			const row = Math.floor(index / 5);
			const built = enclosure(
				spec.id,
				`${spec.id}-s${index}`,
				column * SQUARE_SPACING,
				row * SQUARE_SPACING,
			);
			junctions.push(...built.junctions);
			walls.push(...built.walls);
			rooms.push(built.room);
		}
	}
	return { ...base, levels, junctions, walls, rooms } as LayoutDocument;
}

const FOUR_LEVELS: readonly LevelSpec[] = [
	{ id: 'level-0', name: 'Ground', elevation: 0 },
	{ id: 'level-1', name: 'Gallery', elevation: 3 },
	{ id: 'level-2', name: 'Mezzanine', elevation: 6 },
	{ id: 'level-3', name: 'Upper', elevation: 9 },
];

const SPINE: readonly LevelSpec[] = [
	{ id: 'level-0', name: 'West', elevation: 0 },
	{ id: 'level-1', name: 'East', elevation: 1.5 },
	{ id: 'level-2', name: 'Roof', elevation: 3 },
];

function fourStoreyDocument(): LayoutDocument {
	return storeys(FOUR_LEVELS, 25);
}

function twoStoreyDocument(): LayoutDocument {
	return storeys(
		[
			{ id: 'ground', name: 'Ground', elevation: 0 },
			{ id: 'upper', name: 'Upper', elevation: 3.5 },
		],
		1,
	);
}

function spineDocument(): LayoutDocument {
	return storeys(SPINE, 1);
}

function withWall(
	document: LayoutDocument,
	wallId: string,
	change: (wall: LayoutWall) => LayoutWall,
): LayoutDocument {
	return { ...document, walls: document.walls.map((wall) => (wall.id === wallId ? change(wall) : wall)) };
}

function withLevel(document: LayoutDocument, levelId: string, change: (level: LayoutLevel) => LayoutLevel): LayoutDocument {
	return { ...document, levels: document.levels.map((level) => (level.id === levelId ? change(level) : level)) };
}

function candidatesOf(result: FloorSupportQueryResult): readonly { elevation: number }[] {
	expect(result.kind, JSON.stringify(result)).toBe('candidates');
	return result.kind === 'candidates' ? result.candidates : [];
}

function levelOf(compiled: { readonly levels: readonly CompiledLayoutLevel[] }, levelId: string) {
	const level = compiled.levels.find((candidate) => candidate.levelId === levelId);
	if (!level) throw new RangeError(`no Level ${levelId}`);
	return level;
}

function cloneDocument(document: LayoutDocument): LayoutDocument {
	return JSON.parse(JSON.stringify(document)) as LayoutDocument;
}

function deepFreeze<T>(value: T): T {
	if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
	}
	return value;
}

/** Run work under the production observer and return the named counts it saw. */
function observe<T>(work: () => T): { readonly result: T; readonly counts: Map<string, number> } {
	const counts = new Map<string, number>();
	const previous = setWorkObserver({
		span: () => {},
		count: (name, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
	});
	try {
		return { result: work(), counts };
	} finally {
		setWorkObserver(previous);
	}
}

describe('ML2 · E8 one-Wall edit on a per-Level session (heavy)', () => {
	it('evaluates 1 Wall, reuses 399 and leaves the other Level sessions untouched', () => {
		const document = fourStoreyDocument();
		const session = createLayoutDocumentCompileSession();
		const cold = session.compile(document);
		expect(cold.stats.cold).toBe(true);
		expect(cold.stats.levels).toBe(4);
		expect(cold.stats.levelsReused).toBe(0);
		expect(cold.stats.wallsEvaluated).toBe(400);
		expect(cold.stats.wallsReused).toBe(0);
		// 400 Walls and still one fixed-size identity for every Level and the document.
		expect(cold.generationId).toMatch(/^lg1-[0-9a-f]{32}$/);
		for (const level of cold.levels) expect(level.generation).toMatch(/^lg1-[0-9a-f]{32}$/);

		const untouched = cold.levels.map((level) => {
			const levelSession = session.sessionForLevel(level.levelId);
			expect(levelSession).toBeDefined();
			return levelSession!.stats();
		});

		const edited = withWall(document, 'level-1-s0-w0', (wall) => ({
			...wall,
			thickness: WALL_THICKNESS * 1.25,
		}));
		const warm = session.compile(edited);

		expect(warm.stats.wallsEvaluated).toBe(1);
		expect(warm.stats.wallsReused).toBe(399);
		expect(warm.stats.levelsReused).toBe(3);
		expect(warm.generationId).toMatch(/^lg1-[0-9a-f]{32}$/);
		for (const level of warm.levels) expect(level.generation).toMatch(/^lg1-[0-9a-f]{32}$/);
		expect(warm.levels.map((level) => level.wholeReused)).toEqual([true, false, true, true]);

		// The edited Level's own session evaluated its one Wall and reused 99.
		expect(levelOf(warm, 'level-1').stats.wallsEvaluated).toBe(1);
		expect(levelOf(warm, 'level-1').stats.wallsReused).toBe(99);
		expect(session.sessionForLevel('level-1')!.stats()).toBe(levelOf(warm, 'level-1').stats);

		// Every other Level's session is untouched: its counters object is the
		// one its last compile returned.
		for (const [index, levelId] of ['level-0', 'level-2', 'level-3'].entries()) {
			expect(session.sessionForLevel(levelId)!.stats()).toBe(untouched[index === 0 ? 0 : index + 1]!);
		}

		// The edit is in the merged output, and only there.
		const wall = warm.geometry.walls.find((candidate) => candidate.wallId === 'level-1-s0-w0');
		expect(wall?.thickness).toBeCloseTo(WALL_THICKNESS * 1.25, 12);
		expect(warm.geometry.walls).toHaveLength(400);
	}, 30_000);

	it('reuses every Level when nothing moved and keeps the document generation', () => {
		const document = fourStoreyDocument();
		const session = createLayoutDocumentCompileSession();
		const first = session.compile(document);
		const second = session.compile(document);

		expect(second.stats.wallsEvaluated).toBe(0);
		expect(second.stats.wallsReused).toBe(400);
		expect(second.stats.levelsReused).toBe(4);
		expect(second.levels.every((level) => level.wholeReused)).toBe(true);
		expect(second.generationId).toBe(first.generationId);
		for (const [index, level] of second.levels.entries()) {
			expect(level.generation).toBe(first.levels[index]!.generation);
		}
	}, 30_000);
});

describe('ML2 · E1 identical plans at two datums', () => {
	it('admits both storeys, compiles them apart and answers one candidate per storey', () => {
		const document = twoStoreyDocument();
		expect(validateLayoutDocument(document).success).toBe(true);
		const compiled = compileLayoutDocument(document);

		expect(compiled.issues).toEqual([]);
		expect(compiled.geometry.floors.map((floor) => floor.floorId)).toEqual(['ground', 'upper']);
		expect(compiled.geometry.floors.map((floor) => floor.elevation)).toEqual([0, 3.5]);
		expect(compiled.geometry.rooms.map((room) => room.floorId)).toEqual(['ground', 'upper']);
		expect(new Set(compiled.geometry.rooms.map((room) => room.roomId)).size).toBe(2);
		expect(new Set(compiled.geometry.walls.map((wall) => wall.wallId)).size).toBe(8);

		const result = queryFloorSupports(floorSupportSnapshotOf(compiled.geometry), {
			generationId: compiled.generationId,
			x: SQUARE_SIDE / 2,
			z: SQUARE_SIDE / 2,
		});
		const elevations = candidatesOf(result)
			.map((candidate) => candidate.elevation)
			.sort((left, right) => left - right);
		expect(elevations).toEqual([0, 3.5]);
	});
});

describe('ML2 · E1d split-level spine', () => {
	it('leaves the other storeys identical and lifts the moved storey by exactly 0.3 m', () => {
		const document = spineDocument();
		const session = createLayoutDocumentCompileSession();
		const before = session.compile(document);
		expect(before.levels.map((level) => level.wholeReused)).toEqual([false, false, false]);

		const moved = withLevel(document, 'level-1', (level) => ({ ...level, elevation: 1.8 }));
		const after = session.compile(moved);

		expect(after.stats.levelsReused).toBe(2);
		expect(after.levels.map((level) => level.wholeReused)).toEqual([true, false, true]);
		for (const levelId of ['level-0', 'level-2']) {
			const beforeWalls = before.geometry.walls.filter((wall) => wall.floorId === levelId);
			const afterWalls = after.geometry.walls.filter((wall) => wall.floorId === levelId);
			expect(afterWalls).toHaveLength(beforeWalls.length);
			for (const [index, wall] of afterWalls.entries()) expect(wall).toBe(beforeWalls[index]!);
		}

		const beforeMoved = before.geometry.walls.filter((wall) => wall.floorId === 'level-1');
		const afterMoved = after.geometry.walls.filter((wall) => wall.floorId === 'level-1');
		expect(afterMoved).toHaveLength(beforeMoved.length);
		for (const [index, wall] of afterMoved.entries()) {
			const previous = beforeMoved[index]!;
			expect(wall).not.toBe(previous);
			expect(wall.bounds3.min[1] - previous.bounds3.min[1]).toBeCloseTo(0.3, 12);
			expect(wall.bounds3.max[1] - previous.bounds3.max[1]).toBeCloseTo(0.3, 12);
			expect(wall.bounds3.min[0]).toBeCloseTo(previous.bounds3.min[0], 12);
			expect(wall.bounds3.max[2]).toBeCloseTo(previous.bounds3.max[2], 12);
		}
	});
});

describe('ML2 · E5 support per storey', () => {
	it('returns one candidate per storey unscoped and selects one when scoped', () => {
		const compiled = compileLayoutDocument(storeys(FOUR_LEVELS, 1));
		const snapshot = floorSupportSnapshotOf(compiled.geometry);
		const point = { x: SQUARE_SIDE / 2, z: SQUARE_SIDE / 2 };

		const unscoped = candidatesOf(
			queryFloorSupports(snapshot, { generationId: compiled.generationId, ...point }),
		);
		expect(unscoped.map((candidate) => candidate.elevation)).toEqual([0, 3, 6, 9]);

		for (const spec of FOUR_LEVELS) {
			const scoped = candidatesOf(
				queryFloorSupports(snapshot, {
					generationId: compiled.generationId,
					...point,
					scope: { floorId: spec.id },
				}),
			);
			expect(scoped.map((candidate) => candidate.elevation)).toEqual([spec.elevation]);
		}
	});

	it('names the working horizon\'s datum, not the lowest storey', () => {
		const compiled = compileLayoutDocument(storeys(FOUR_LEVELS, 1));
		expect(layoutDatumElevation(compiled.geometry)).toBe(0);
		expect(layoutDatumElevation(compiled.geometry, 'level-2')).toBe(6);
		expect(floorDatumOf(compiled.geometry, 'level-3')).toBe(9);
		// An unknown working Level is a contradiction: answer the documented
		// project datum (the first Floor), not the origin.
		expect(layoutDatumElevation(compiled.geometry, 'level-missing')).toBe(0);
		const raised = compileLayoutDocument(
			storeys(
				[
					{ id: 'raised-ground', name: 'Raised ground', elevation: 2 },
					{ id: 'raised-upper', name: 'Raised upper', elevation: 5 },
				],
				1,
			),
		);
		expect(layoutDatumElevation(raised.geometry, 'missing')).toBe(2);
		expect(layoutDatumElevation(raised.geometry)).toBe(2);
	});
});

describe('ML2 · E7 each storey keeps its own band', () => {
	it('keeps every compiled Wall inside its own storey\'s band', () => {
		const compiled = compileLayoutDocument(storeys(FOUR_LEVELS, 1));
		for (const spec of FOUR_LEVELS) {
			const walls = compiled.geometry.walls.filter((wall) => wall.floorId === spec.id);
			expect(walls).toHaveLength(4);
			for (const wall of walls) {
				expect(wall.bounds3.min[1]).toBeGreaterThanOrEqual(spec.elevation - 1e-9);
				expect(wall.bounds3.max[1]).toBeLessThanOrEqual(spec.elevation + WALL_HEIGHT + 1e-9);
			}
		}
		// A world height of 4.5 m meets exactly the Level-1 band [3, 6).
		const atFourAndAHalf = compiled.geometry.walls.filter(
			(wall) => wall.bounds3.min[1] <= 4.5 && 4.5 <= wall.bounds3.max[1],
		);
		expect(new Set(atFourAndAHalf.map((wall) => wall.floorId))).toEqual(new Set(['level-1']));
		expect(atFourAndAHalf).toHaveLength(4);
	});
});

describe('ML2 · the merge contract', () => {
	it('is the Level result itself for one Level, and the Level entry for a multi-Level read', () => {
		const one = storeys([{ id: 'floor', name: 'Floor', elevation: 0 }], 1);
		const compiled = compileLayoutDocument(one);
		expect(compiled.levels).toHaveLength(1);
		expect(compiled.geometry).toEqual(compileWallFirstLayoutGeometry(one).geometry);

		const two = twoStoreyDocument();
		expect(compileLayoutDocument(two).geometry).toEqual(
			compileWallFirstLayoutGeometry(two).geometry,
		);
		expect(compileLayoutDocument(two).issues).toEqual(
			compileWallFirstLayoutGeometryFresh(two).issues,
		);
	});

	it('concatenates families in Level order and unions the Level bounds', () => {
		const compiled = compileLayoutDocument(twoStoreyDocument());
		const levelIds = compiled.geometry.floors.map((floor) => floor.floorId);
		expect(levelIds).toEqual(['ground', 'upper']);

		const groundWalls = compiled.geometry.walls.filter((wall) => wall.floorId === 'ground');
		const upperWalls = compiled.geometry.walls.filter((wall) => wall.floorId === 'upper');
		expect(compiled.geometry.walls).toHaveLength(groundWalls.length + upperWalls.length);
		expect(compiled.geometry.walls.slice(0, groundWalls.length)).toEqual(groundWalls);
		expect(compiled.geometry.walls.slice(groundWalls.length)).toEqual(upperWalls);

		for (const family of ['floors', 'walls', 'objects'] as const) {
			const merged = compiled.geometry[family] as readonly unknown[];
			const levelRecords = compiled.levels.flatMap(
				(level) => level.result.geometry[family] as readonly unknown[],
			);
			expect(merged).toHaveLength(levelRecords.length);
			for (const [index, record] of merged.entries()) expect(record).toBe(levelRecords[index]!);
		}

		// ML4 projects the physical families after merge; their Level-local geometry stays shared.
		const localRooms = compiled.levels.flatMap((level) => level.result.geometry.rooms);
		const localRegions = compiled.levels.flatMap((level) => level.result.geometry.regions);
		expect(compiled.geometry.rooms.map(({ roomId }) => roomId)).toEqual(
			localRooms.map(({ roomId }) => roomId),
		);
		expect(compiled.geometry.regions.map(({ regionId }) => regionId)).toEqual(
			localRegions.map(({ regionId }) => regionId),
		);
		compiled.geometry.rooms.forEach((room, index) =>
			expect(room.floorPolygon).toBe(localRooms[index]!.floorPolygon),
		);
		compiled.geometry.regions.forEach((region, index) =>
			expect(region.footprint).toBe(localRegions[index]!.footprint),
		);

		const bounds = compiled.geometry.bounds;
		expect(bounds).not.toBeNull();
		for (const level of compiled.levels) {
			const own = level.result.geometry.bounds;
			if (own === null) continue;
			for (const axis of [0, 1, 2] as const) {
				expect(bounds!.min[axis]).toBeLessThanOrEqual(own.min[axis]);
				expect(bounds!.max[axis]).toBeGreaterThanOrEqual(own.max[axis]);
			}
		}
	});

	it('prefixes a refusal with its Level only when the document has several', () => {
		// A Room whose single-Wall boundary does not chain is the composer's own
		// `disconnected_boundary` refusal: it belongs to the storey it is drawn on.
		const openRoom = (prefix: string, wallId: string): RoomRecord => ({
			id: `${prefix}-open`,
			name: `${prefix} open`,
			boundary: [{ wallId, direction: 'forward' }],
			virtualEdges: [],
			overhead: 'closed',
		});
		const two = twoStoreyDocument();
		const merged = compileLayoutDocument({
			...two,
			rooms: [...two.rooms, openRoom('upper', 'upper-s0-w0')],
		});
		expect(merged.issues.map((issue) => issue.code)).toContain('disconnected_boundary');
		for (const issue of merged.issues) {
			expect(issue.path.startsWith('levels[1].')).toBe(true);
			// The Level-local `$.` root is not a segment of a merged path.
			expect(issue.path).not.toContain('.$');
		}

		const one = storeys([{ id: 'floor', name: 'Floor', elevation: 0 }], 1);
		const single = compileLayoutDocument({
			...one,
			rooms: [...one.rooms, openRoom('floor', 'floor-s0-w0')],
		});
		expect(single.issues.map((issue) => issue.code)).toContain('disconnected_boundary');
		for (const issue of single.issues) expect(issue.path.startsWith('levels[')).toBe(false);
	});
});

describe('ML2 · generation identity', () => {
	it('changes only when a Level\'s compiled output changes, not when an authored name does', () => {
		const document = twoStoreyDocument();
		const session = createLayoutDocumentCompileSession();
		const first = session.compile(document);

		// A Level rename recompiles that Level (its projection record moved) but
		// its compiled output is the same, so the generation is unchanged.
		const renamed = withLevel(document, 'upper', (level) => ({ ...level, name: 'Gallery' }));
		const afterRename = session.compile(renamed);
		expect(afterRename.levels.map((level) => level.wholeReused)).toEqual([true, false]);
		expect(afterRename.stats.wallsEvaluated).toBe(0);
		expect(afterRename.stats.wallsReused).toBe(8);
		expect(afterRename.generationId).toBe(first.generationId);
		expect(levelOf(afterRename, 'upper').generation).toBe(levelOf(first, 'upper').generation);

		// A thickness edit is a compiled-output change: the generation moves.
		const edited = withWall(renamed, 'upper-s0-w0', (wall) => ({ ...wall, thickness: 0.3 }));
		const afterEdit = session.compile(edited);
		expect(afterEdit.stats.wallsEvaluated).toBe(1);
		expect(afterEdit.generationId).not.toBe(afterRename.generationId);
		expect(levelOf(afterEdit, 'upper').generation).not.toBe(
			levelOf(afterRename, 'upper').generation,
		);
		expect(levelOf(afterEdit, 'ground').generation).toBe(levelOf(afterRename, 'ground').generation);

		expect(first.geometry.surfaceRevision).toBeDefined();
		expect(afterRename.geometry.surfaceRevision).toBe(first.geometry.surfaceRevision);
	});
});

describe('ML2 · Level release and host seeding', () => {
	it('releases the store of a Level that left the document', () => {
		const document = spineDocument();
		const session = createLayoutDocumentCompileSession();
		session.compile(document);
		expect(session.retained().levels).toBe(3);
		expect(session.retained().walls).toBe(12);

		const dropped: LayoutDocument = {
			...document,
			levels: document.levels.filter((level) => level.id !== 'level-2'),
			junctions: document.junctions.filter((junction) => !junction.id.startsWith('level-2-')),
			walls: document.walls.filter((wall) => wall.levelId !== 'level-2'),
			rooms: document.rooms.filter((room) => !room.id.startsWith('level-2-')),
		};
		const after = session.compile(dropped);
		expect(after.releasedLevelIds).toEqual(['level-2']);
		expect(session.retained().levels).toBe(2);
		expect(session.retained().walls).toBe(8);
		expect(session.sessionForLevel('level-2')).toBeUndefined();
		expect(after.levels.map((level) => level.wholeReused)).toEqual([true, true]);
		expect(after.stats.wallsEvaluated).toBe(0);
		expect(after.stats.wallsReused).toBe(8);
	});

	it('seeds the Level of a passive compile record and refuses a multi-Level record', () => {
		const document = storeys([{ id: 'floor', name: 'Floor', elevation: 0 }], 1);
		const recorded = compileWallFirstLayoutGeometry(document);
		const session = createLayoutDocumentCompileSession();
		expect(session.seedFromCompiled(document)).toBe(true);
		const seeded = session.compile(document);
		expect(seeded.stats.wallsEvaluated).toBe(0);
		expect(seeded.stats.wallsReused).toBe(4);
		expect(seeded.geometry).toEqual(recorded.geometry);

		// A passive record names a whole one-Level document, so a multi-Level
		// document has none to seed from: the document compile is cold there.
		const two = twoStoreyDocument();
		compileWallFirstLayoutGeometry(two);
		expect(createLayoutDocumentCompileSession().seedFromCompiled(two)).toBe(false);
	});
});

describe('ML2 · constructors that only a document compile serves', () => {
	it('keeps a region-bearing document\'s Regions and its Level order', () => {
		// A Region names its Level directly, so a multi-Level merge keeps it with
		// that Level's records and never with a neighbour's.
		const base = twoStoreyDocument();
		const region: LayoutRegion = {
			id: 'upper-terrace',
			levelId: 'upper',
			role: 'floor',
			footprint: {
				kind: 'polygon',
				points: [
					[0, 0],
					[4, 0],
					[4, 4],
					[0, 4],
				],
			},
			elevation: 0,
			thickness: 0.2,
			form: { kind: 'flat' },
			intendedGaps: [],
		};
		const compiled = compileLayoutDocument({ ...base, regions: [region] });
		expect(compiled.geometry.regions.map((candidate) => candidate.regionId)).toEqual([
			'upper-terrace',
		]);
		expect(compiled.geometry.regions[0]!.floorId).toBe('upper');
		expect(compiled.geometry.floors.map((floor) => floor.floorId)).toEqual(['ground', 'upper']);
	});
});

describe('ML2 · E7 the Section witness on merged geometry', () => {
	it('places each storey\'s cut Walls in that storey\'s own vertical band', () => {
		const compiled = compileLayoutDocument(storeys(FOUR_LEVELS, 1));
		const parameters: SectionParameters = {
			// One vertical plane at x = 2 through every storey's first square,
			// cutting its north and south Walls.
			origin: [2, 2],
			along: [0, 1],
			normal: [1, 0],
			halfLength: 3,
			depthMeters: 4,
			datumMeters: 0,
			sourceKindFilter: null,
			reveal: [],
		};
		const result = evaluateLayoutSection(compiled.geometry, parameters, {
			generationId: compiled.generationId,
		});
		if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
		const section = result.section;
		const verticalRange = (sourceId: string): readonly [number, number] => {
			const values: number[] = [];
			for (const fragment of section.fragments) {
				if (fragment.ref.sourceKind !== 'wall' || fragment.ref.sourceId !== sourceId) continue;
				const geometry = fragment.geometry;
				const vertices =
					geometry.kind === 'span'
						? [geometry.start, geometry.end]
						: geometry.kind === 'polyline'
							? geometry.polyline
							: geometry.polygon;
				for (const [, v] of vertices) values.push(v);
			}
			expect(values.length, sourceId).toBeGreaterThan(0);
			return [Math.min(...values), Math.max(...values)];
		};
		// Section's own output, not the compiled bounds: each storey's two crossed
		// Walls occupy exactly [elevation, elevation + height] above the datum.
		for (const spec of FOUR_LEVELS) {
			for (const index of [0, 2]) {
				const [bottom, top] = verticalRange(`${spec.id}-s0-w${index}`);
				expect(bottom).toBeCloseTo(spec.elevation, 9);
				expect(top).toBeCloseTo(spec.elevation + WALL_HEIGHT, 9);
			}
		}
		// Exactly the eight crossed Walls are cut, one pair per storey.
		const cutWalls = section.streams.cut.filter(
			(fragment) => fragment.ref.sourceKind === 'wall',
		);
		expect(new Set(cutWalls.map((fragment) => fragment.ref.sourceId))).toEqual(
			new Set(FOUR_LEVELS.flatMap((spec) => [`${spec.id}-s0-w0`, `${spec.id}-s0-w2`])),
		);
	});
});

describe('ML2 · a custom sampling derivation never serves retained Levels', () => {
	const customDerivation = () => {
		const base = createWallSamplingDerivation();
		return {
			...base,
			samples: (...args: Parameters<typeof base.samples>) => base.samples(...args),
		};
	};

	it('recompiles when the derivation changes and when it goes back', () => {
		const document = storeys(SPINE, 1);
		const session = createLayoutDocumentCompileSession();
		expect(session.compile(document).stats.wallsEvaluated).toBe(12);

		const custom = customDerivation();
		const afterCustom = session.compile({ ...document } as LayoutDocument, custom);
		expect(afterCustom.stats.levelsReused).toBe(0);
		expect(afterCustom.stats.wallsEvaluated).toBe(12);

		// The wrapper's result is not a canonical Level's result: a later
		// canonical compile evaluates every Wall again instead of replaying it.
		const afterCanonical = session.compile({ ...document } as LayoutDocument);
		expect(afterCanonical.stats.levelsReused).toBe(0);
		expect(afterCanonical.stats.wallsEvaluated).toBe(12);
	});

	it('recompiles when the same wrapper is supplied twice', () => {
		const document = storeys(SPINE, 1);
		const session = createLayoutDocumentCompileSession();
		const custom = customDerivation();
		const first = session.compile(document, custom);
		expect(first.stats.levelsReused).toBe(0);
		expect(first.stats.wallsEvaluated).toBe(12);

		// Object identity is not proof that an opaque wrapper samples the same
		// way twice: the conservative policy refuses it even here.
		const again = session.compile({ ...document } as LayoutDocument, custom);
		expect(again.stats.levelsReused).toBe(0);
		expect(again.stats.wallsEvaluated).toBe(12);
	});
});

describe('ML2 · the merged document query record', () => {
	it('aggregates one document AABB over the union of the Level bounds', () => {
		const compiled = compileLayoutDocument(twoStoreyDocument());
		const documents = compiled.geometry.queries.aabbs.filter(
			(aabb) => aabb.kind === 'document',
		);
		expect(documents).toHaveLength(1);
		const bounds = compiled.geometry.bounds!;
		expect(documents[0]!.aabb).toEqual({
			min: [bounds.min[0], bounds.min[2]],
			max: [bounds.max[0], bounds.max[2]],
		});
		// Every Level's own document record was replaced by that one union.
		const levelRecords = compiled.levels.reduce(
			(sum, level) =>
				sum +
				level.result.geometry.queries.aabbs.filter((aabb) => aabb.kind === 'document').length,
			0,
		);
		expect(levelRecords).toBe(2);
		expect(compiled.geometry.queries.aabbs).toHaveLength(
			compiled.levels.reduce(
				(sum, level) => sum + level.result.geometry.queries.aabbs.length,
				0,
			) - 1,
		);
	});
});

describe('ML2 · the document generation names the merged output', () => {
	it('stays equal across a rename and names the unioned document record', () => {
		const document = twoStoreyDocument();
		const first = compileLayoutDocument(document);
		// A Level rename compiles that Level again but produces the same output.
		const renamed = withLevel(document, 'upper', (level) => ({ ...level, name: 'Gallery' }));
		const afterRename = compileLayoutDocument(renamed);
		expect(afterRename.levels.map((level) => level.wholeReused)).toEqual([false, false]);
		expect(afterRename.generationId).toBe(first.generationId);

		// A moving Wall moves the union, so the generation moves with it.
		const moved = withWall(document, 'upper-s0-w0', (wall) => ({ ...wall, thickness: 0.3 }));
		expect(compileLayoutDocument(moved).generationId).not.toBe(first.generationId);
	});
});

describe('ML2 · Level release reaches every session', () => {
	it('releases a seeded Level that never compiled a document', () => {
		const seededDocument = storeys([{ id: 'floor', name: 'Floor', elevation: 0 }], 1);
		compileWallFirstLayoutGeometry(seededDocument);
		const session = createLayoutDocumentCompileSession();
		expect(session.seedFromCompiled(seededDocument)).toBe(true);
		expect(session.sessionForLevel('floor')).toBeDefined();

		const after = session.compile(spineDocument());
		expect(after.releasedLevelIds).toEqual(['floor']);
		expect(session.sessionForLevel('floor')).toBeUndefined();
		expect(session.retained().levels).toBe(3);
	});
});

describe('ML2 · Opening counters account for every Opening', () => {
	it('reports the reused Opening of a Level whose own session reused it', () => {
		const base = twoStoreyDocument();
		const opening = (id: string, wallId: string) => ({
			id,
			wallId,
			kind: 'door' as const,
			offset: 1,
			width: 1,
			height: 2.2,
			sillHeight: 0,
			profile: 'rectangular' as const,
		});
		const document = {
			...base,
			openings: [opening('ground-door', 'ground-s0-w0'), opening('upper-door', 'upper-s0-w0')],
		} as LayoutDocument;
		const session = createLayoutDocumentCompileSession();
		const cold = session.compile(document);
		expect(cold.stats.openingsEvaluated).toBe(2);
		expect(cold.stats.openingsReused).toBe(0);

		// A bespoke Wall on Upper moves: its Level reuses the Opening on w0 while
		// Ground is whole-reused, so both Openings must be accounted as reused.
		const edited = withWall(document, 'upper-s0-w1', (wall) => ({
			...wall,
			thickness: WALL_THICKNESS * 1.25,
		}));
		const warm = session.compile(edited);
		expect(warm.stats.levelsReused).toBe(1);
		expect(warm.stats.openingsEvaluated).toBe(0);
		expect(warm.stats.openingsReused).toBe(2);
		expect(warm.stats.openingsEvaluated + warm.stats.openingsReused).toBe(2);
	});
});
