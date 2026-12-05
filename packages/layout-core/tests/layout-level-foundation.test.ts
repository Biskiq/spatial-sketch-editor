import { describe, expect, it } from 'vitest';

import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { promoteLayoutIdentity } from '@portfolio/layout-core/plan';
import {
	levelIndexOf,
	projectLevel,
	runLevelPlanner,
	spliceLevel,
	validateLayoutDocument,
} from '@portfolio/layout-core/level';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	createEmptyWallFirstLayoutDocument,
	parseWallFirstLayoutDocumentJson,
	serializeWallFirstLayoutDocument,
	validateWallFirstLayoutDocument,
	type LayoutDocumentWallFirst,
	type LayoutLevel,
	type LayoutObject,
	type LayoutRegion,
	type LayoutWall,
} from '@portfolio/layout-core/wall';

type RoomRecord = LayoutDocumentWallFirst['rooms'][number];

const GROUND: LayoutLevel = { id: 'ground', name: 'Ground', elevation: 0 };
const UPPER: LayoutLevel = { id: 'upper', name: 'Upper', elevation: 3 };

function rectangle(
	levelId: string,
	prefix: string,
	x: number,
	z: number,
): { junctions: LayoutDocumentWallFirst['junctions']; walls: LayoutWall[]; room: RoomRecord } {
	const points: Array<[number, number]> = [
		[x, z],
		[x + 4, z],
		[x + 4, z + 4],
		[x, z + 4],
	];
	const junctions = points.map((point, index) => ({ id: `${prefix}-j${index}`, point }));
	const walls: LayoutWall[] = points.map((_, index) => ({
		id: `${prefix}-w${index}`,
		levelId,
		startJunctionId: `${prefix}-j${index}`,
		endJunctionId: `${prefix}-j${(index + 1) % points.length}`,
		thickness: 0.2,
		height: 3,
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

function oneLevelDocument(): LayoutDocumentWallFirst {
	const base = createEmptyWallFirstLayoutDocument();
	const rectangleA = rectangle('floor', 'room-a', 0, 0);
	return {
		...base,
		junctions: rectangleA.junctions,
		walls: rectangleA.walls,
		rooms: [rectangleA.room],
	};
}

function twoLevelDocument(): LayoutDocumentWallFirst {
	const base = createEmptyWallFirstLayoutDocument();
	const ground = rectangle(GROUND.id, 'ground', 0, 0);
	const upper = rectangle(UPPER.id, 'upper', 10, 0);
	return {
		...base,
		levels: [GROUND, UPPER],
		junctions: [...ground.junctions, ...upper.junctions],
		walls: [...ground.walls, ...upper.walls],
		rooms: [ground.room, upper.room],
	};
}

function objectOn(levelId: string, id: string, roomId?: string): LayoutObject {
	return {
		id,
		levelId,
		kind: 'box',
		position: [1, 0.5, 1],
		rotation: [0, 0, 0],
		dimensions: [1, 1, 1],
		...(roomId === undefined ? {} : { roomId }),
	};
}

function region(
	id: string,
	levelId: string,
	role: LayoutRegion['role'],
	elevation: number,
	points: Array<[number, number]>,
	thickness = 0.2,
): LayoutRegion {
	return {
		id,
		levelId,
		role,
		footprint: { kind: 'polygon', points },
		elevation,
		thickness,
		form: { kind: 'flat' },
		intendedGaps: [],
	};
}

function wallBetween(id: string, levelId: string, startJunctionId: string, endJunctionId: string): LayoutWall {
	return {
		id,
		levelId,
		startJunctionId,
		endJunctionId,
		thickness: 0.2,
		height: 3,
		top: { kind: 'level' },
		centerline: { kind: 'line' },
	};
}

function codes(result: ReturnType<typeof validateLayoutDocument>): string[] {
	return result.success ? [] : result.issues.map((issue) => issue.code);
}

function codecCodes(result: ReturnType<typeof validateWallFirstLayoutDocument>): string[] {
	return result.success ? [] : result.issues.map((issue) => issue.code);
}

describe('ML1 · format 14 document gate', () => {
	it('refuses format 12, 13 and 15 outright', () => {
		const document = oneLevelDocument();
		const v12 = parseWallFirstLayoutDocumentJson(
			JSON.stringify({
				...document,
				formatVersion: 12,
				floor: { id: 'floor', name: 'Floor', elevation: 0 },
			}),
		);
		expect(v12.success).toBe(false);
		if (!v12.success) {
			expect(v12.issues[0]!.code).toBe('unsupported_format_version');
			expect(v12.issues[0]!.path).toBe('$.formatVersion');
		}
		// The previous format is a former format, not a readable one, and the
		// next is unknown: both are refused rather than silently read.
		for (const version of [
			LAYOUT_WALL_FIRST_FORMAT_VERSION - 1,
			LAYOUT_WALL_FIRST_FORMAT_VERSION + 1,
		]) {
			const refused = parseWallFirstLayoutDocumentJson(
				JSON.stringify({ ...document, formatVersion: version }),
			);
			expect(refused.success).toBe(false);
			if (!refused.success) {
				expect(refused.issues[0]!.code).toBe('unsupported_format_version');
				expect(refused.issues[0]!.path).toBe('$.formatVersion');
			}
		}
	});

	it('admits a valid two-Level document', () => {
		expect(validateLayoutDocument(twoLevelDocument()).success).toBe(true);
	});

	it('runs the full gate through the public JSON reader', () => {
		const document = twoLevelDocument();
		document.junctions.push(
			{ id: 'upper-long-a', point: [20, 0] },
			{ id: 'upper-long-b', point: [26, 0] },
			{ id: 'upper-short-a', point: [23, 0] },
		);
		document.walls.push(
			wallBetween('upper-long', UPPER.id, 'upper-long-a', 'upper-long-b'),
			wallBetween('upper-short', UPPER.id, 'upper-short-a', 'upper-long-b'),
		);
		const result = parseWallFirstLayoutDocumentJson(JSON.stringify(document));
		expect(codes(result)).toContain('unsupported_wall_topology');
	});

	it('refuses empty Levels (empty_levels)', () => {
		const result = validateLayoutDocument({ ...oneLevelDocument(), levels: [] });
		expect(codes(result)).toContain('empty_levels');
	});

	it('refuses equal and descending Level elevations (level_order)', () => {
		const base = oneLevelDocument();
		expect(
			codes(
				validateLayoutDocument({
					...base,
					levels: [GROUND, { ...UPPER, elevation: GROUND.elevation }],
				}),
			),
		).toContain('level_order');
		expect(
			codes(
				validateLayoutDocument({
					...base,
					levels: [UPPER, GROUND],
				}),
			),
		).toContain('level_order');
	});

	it('refuses a Level datum outside the ±1000 m envelope (dimension_out_of_range)', () => {
		const result = validateLayoutDocument({
			...oneLevelDocument(),
			levels: [{ ...GROUND, elevation: 1000.01 }],
		});
		expect(codes(result)).toContain('dimension_out_of_range');
	});

	it('refuses a duplicate id across Levels and families (duplicate_id)', () => {
		const base = oneLevelDocument();
		const result = validateLayoutDocument({
			...base,
			objects: [objectOn('floor', 'floor')],
		});
		expect(codes(result)).toContain('duplicate_id');
	});

	it('refuses an unknown Level reference (missing_reference)', () => {
		const base = oneLevelDocument();
		const result = validateLayoutDocument({
			...base,
			regions: [region('terrace', 'missing', 'floor', 0, [[0, 0], [4, 0], [4, 4], [0, 4]])],
		});
		expect(codes(result)).toContain('missing_reference');
	});

	it('refuses an Object whose Room is on another Level (cross_level_reference)', () => {
		const document = twoLevelDocument();
		document.objects = [objectOn(GROUND.id, 'object-a', 'upper-room')];
		expect(codes(validateLayoutDocument(document))).toContain('cross_level_reference');
	});

	it('refuses an Opening that connects a Room on another Level (cross_level_reference)', () => {
		const document = twoLevelDocument();
		document.openings = [
			{
				id: 'door-a',
				wallId: 'ground-w0',
				kind: 'door',
				offset: 1,
				width: 0.9,
				height: 2.1,
				sillHeight: 0,
				profile: 'rectangular',
				connectsRoomIds: ['ground-room', 'upper-room'],
			},
		];
		expect(codes(validateLayoutDocument(document))).toContain('cross_level_reference');
	});

	it('refuses a Junction shared by Walls on different Levels (junction_spans_levels)', () => {
		const document = twoLevelDocument();
		document.walls = document.walls.map((wall) =>
			wall.id === 'upper-w0'
				? { ...wall, startJunctionId: 'ground-j0' }
				: wall,
		);
		expect(codes(validateLayoutDocument(document))).toContain('junction_spans_levels');
	});

	it('validates every Level topology and reports it before G5 (upper Level)', () => {
		const document = twoLevelDocument();
		document.junctions.push(
			{ id: 'upper-long-a', point: [20, 0] },
			{ id: 'upper-long-b', point: [26, 0] },
			{ id: 'upper-short-a', point: [23, 0] },
		);
		document.walls.push(
			wallBetween('upper-long', UPPER.id, 'upper-long-a', 'upper-long-b'),
			wallBetween('upper-short', UPPER.id, 'upper-short-a', 'upper-long-b'),
		);
		document.regions = [
			region('ground-a', GROUND.id, 'floor', 0, [[0, 0], [4, 0], [4, 4], [0, 4]]),
			region('ground-b', GROUND.id, 'floor', 0, [[2, 2], [6, 2], [6, 6], [2, 6]]),
		];
		const result = validateLayoutDocument(document);
		expect(codes(result)[0]).toBe('unsupported_wall_topology');
		if (result.success) return;
		expect(result.issues[0]?.path).toContain('$.levels[1]');
	});

	it('validates every Level topology and reports it before G5 (lower Level)', () => {
		const document = twoLevelDocument();
		document.junctions.push(
			{ id: 'ground-long-a', point: [20, 0] },
			{ id: 'ground-long-b', point: [26, 0] },
			{ id: 'ground-short-a', point: [23, 0] },
		);
		document.walls.push(
			wallBetween('ground-long', GROUND.id, 'ground-long-a', 'ground-long-b'),
			wallBetween('ground-short', GROUND.id, 'ground-short-a', 'ground-long-b'),
		);
		document.regions = [
			region('ground-a', GROUND.id, 'floor', 0, [[0, 0], [4, 0], [4, 4], [0, 4]]),
			region('ground-b', GROUND.id, 'floor', 0, [[2, 2], [6, 2], [6, 6], [2, 6]]),
		];
		const result = validateLayoutDocument(document);
		expect(codes(result)[0]).toBe('unsupported_wall_topology');
		if (result.success) return;
		expect(result.issues[0]?.path).toContain('$.levels[0]');
	});

	it('refuses a Room whose boundary spans Levels (space_spans_levels)', () => {
		const document = twoLevelDocument();
		document.rooms = [
			...document.rooms,
			{
				id: 'spanning-room',
				name: 'Spanning room',
				boundary: [
					{ wallId: 'ground-w0', direction: 'forward' },
					{ wallId: 'upper-w0', direction: 'forward' },
				],
				virtualEdges: [],
				overhead: 'closed',
			},
		];
		expect(codes(validateLayoutDocument(document))).toContain('space_spans_levels');
	});

	it('refuses overlapping Region volume (region_overlap)', () => {
		const base = createEmptyWallFirstLayoutDocument();
		const result = validateLayoutDocument({
			...base,
			regions: [
				region('a', 'floor', 'floor', 0, [[0, 0], [4, 0], [4, 4], [0, 4]]),
				region('b', 'floor', 'floor', 0, [[2, 2], [6, 2], [6, 6], [2, 6]]),
			],
		});
		expect(codes(result)).toContain('region_overlap');
	});
});

describe('ML1 · document-scoped identity (R1)', () => {
	function duplicateAcrossLevels(): LayoutDocumentWallFirst {
		const document = twoLevelDocument();
		document.walls = document.walls.map((wall) =>
			wall.id === 'upper-w0' ? { ...wall, id: 'ground-w0' } : wall,
		);
		document.rooms = document.rooms.map((room) =>
			room.id === 'upper-room'
				? {
						...room,
						boundary: room.boundary.map((ref) =>
							ref.wallId === 'upper-w0' ? { ...ref, wallId: 'ground-w0' } : ref,
						),
					}
				: room,
		);
		return document;
	}

	it('passes every per-Level projection but fails the document gate', () => {
		const document = duplicateAcrossLevels();
		for (const level of document.levels) {
			const projection = projectLevel(document, level.id);
			expect(validateWallFirstLayoutDocument(projection).success, level.id).toBe(true);
		}
		expect(codes(validateLayoutDocument(document))).toContain('duplicate_id');
		expect(() => serializeWallFirstLayoutDocument(document)).toThrow(/duplicate_id/);
	});

	it('refuses a projection Junction owned by another Level virtual edge', () => {
		const document = twoLevelDocument();
		document.junctions.push({ id: 'upper-isolated', point: [12, 2] });
		document.rooms = document.rooms.map((room) =>
			room.id === 'upper-room'
				? {
						...room,
						virtualEdges: [
							{ startJunctionId: 'upper-j1', endJunctionId: 'upper-isolated' },
						],
					}
				: room,
		);
		const projection = projectLevel(document, GROUND.id);
		const collision = {
			...projection,
			junctions: [
				...projection.junctions,
				{ id: 'upper-isolated', point: [12, 2] as [number, number] },
			],
		};
		expect(() => spliceLevel(document, GROUND.id, collision)).toThrow(/another Level/);
	});

	it('keeps a projection out of identity promotion at the type boundary (R1)', () => {
		const projection = projectLevel(oneLevelDocument(), 'floor');
		// @ts-expect-error a projection carries projectionOf, never the stored-document brand
		const promote = () => promoteLayoutIdentity(projection);
		expect(promote).toBeTypeOf('function');
	});

	it('projects and splices without running or mutating the stored ledger', () => {
		const document = oneLevelDocument();
		document.identity = {
			cursor: 4,
			rooms: { 'room-a-room': 'R-2345' },
			junctions: {},
			walls: {},
			openings: {},
			voids: {},
			regions: {},
		};
		const projection = projectLevel(document, 'floor');
		expect(projection.identity).toBe(document.identity);
		const spliced = spliceLevel(document, 'floor', projection);
		expect(spliced.identity).toBe(document.identity);
		expect(spliced.identity).toEqual(document.identity);
	});

	it('splices newly captured Junctions a planner adds to the projection', () => {
		const document = oneLevelDocument();
		const projection = projectLevel(document, 'floor');
		const added = rectangle('floor', 'room-b', 10, 0);
		const planned = {
			...projection,
			junctions: [...projection.junctions, ...added.junctions],
			walls: [...projection.walls, ...added.walls],
			rooms: [...projection.rooms, added.room],
		};
		const spliced = spliceLevel(document, 'floor', planned);
		expect(spliced.junctions.map((junction) => junction.id)).toEqual([
			...document.junctions.map((junction) => junction.id),
			...added.junctions.map((junction) => junction.id),
		]);
		expect(validateLayoutDocument(spliced).success).toBe(true);
	});

	it('finds a Level by id and reports a missing Level', () => {
		const document = twoLevelDocument();
		expect(levelIndexOf(document, GROUND.id)).toBe(0);
		expect(levelIndexOf(document, UPPER.id)).toBe(1);
		expect(levelIndexOf(document, 'missing')).toBe(-1);
	});
});

describe('ML1 · physical G5 across Levels (R2)', () => {
	it('catches a level-0 roof over a level-2 platform that adjacent-only bands miss', () => {
		const base = createEmptyWallFirstLayoutDocument();
		const result = validateLayoutDocument({
			...base,
			levels: [
				{ id: 'ground', name: 'Ground', elevation: 0 },
				{ id: 'gallery', name: 'Gallery', elevation: 1 },
				{ id: 'upper', name: 'Upper', elevation: 2 },
			],
			regions: [
				region('ground-roof', 'ground', 'overhead', 1.9, [[0, 0], [4, 0], [4, 4], [0, 4]]),
				region('upper-platform', 'upper', 'floor', 0.05, [[0, 0], [4, 0], [4, 4], [0, 4]]),
			],
		});
		expect(codes(result)).toContain('region_overlap');
	});
});

describe('ML1 · floor-local Objects (R3)', () => {
	it('lifts position[1] by the Object Level datum at compile', () => {
		const base = createEmptyWallFirstLayoutDocument();
		const document: LayoutDocumentWallFirst = {
			...base,
			levels: [{ id: 'floor', name: 'Raised', elevation: 3.5 }],
			objects: [objectOn('floor', 'object-a')],
		};
		const compiled = compileWallFirstLayoutGeometry(document).geometry;
		expect(compiled.objects).toHaveLength(1);
		expect(compiled.objects[0]!.position[1]).toBeCloseTo(4, 12);
	});
});

describe('ML1 · E1f encoding', () => {
	it('refuses a Wall that reuses another Level’s Junction (junction_spans_levels)', () => {
		const document = twoLevelDocument();
		document.walls = document.walls.map((wall) =>
			wall.id === 'upper-w1'
				? { ...wall, endJunctionId: 'ground-j1' }
				: wall,
		);
		expect(codes(validateLayoutDocument(document))).toContain('junction_spans_levels');
	});

	it('projects a one-Level document by identity and compiles it identically', () => {
		const document = oneLevelDocument();
		const projection = projectLevel(document, 'floor');
		expect(projection.walls).toEqual(document.walls);
		expect(projection.rooms).toEqual(document.rooms);
		expect(compileWallFirstLayoutGeometry(projection).geometry).toEqual(
			compileWallFirstLayoutGeometry(document).geometry,
		);
	});
});

describe('ML1 · incremental splice equals the full gate', () => {
	it('keeps the other Level untouched and gates the spliced document', () => {
		const base = twoLevelDocument();
		const upperBefore = {
			junctions: base.junctions.filter((junction) => junction.id.startsWith('upper-')),
			walls: base.walls.filter((wall) => wall.levelId === UPPER.id),
			rooms: base.rooms.filter((room) => room.id === 'upper-room'),
		};
		const added = runLevelPlanner(base, GROUND.id, (projection) => ({
			...projection,
			objects: [...projection.objects, objectOn(GROUND.id, 'object-a')],
		}));
		expect(added.junctions.filter((junction) => junction.id.startsWith('upper-'))).toEqual(
			upperBefore.junctions,
		);
		expect(added.walls.filter((wall) => wall.levelId === UPPER.id)).toEqual(upperBefore.walls);
		expect(added.rooms.filter((room) => room.id === 'upper-room')).toEqual(upperBefore.rooms);
		expect(validateLayoutDocument(added).success).toBe(true);

		const direct: LayoutDocumentWallFirst = {
			...base,
			objects: [...base.objects, objectOn(GROUND.id, 'object-a')],
		};
		expect(codes(validateLayoutDocument(added))).toEqual(codes(validateLayoutDocument(direct)));

		const movedDatum = runLevelPlanner(added, GROUND.id, (projection) => ({
			...projection,
			levels: [{ ...projection.levels[0]!, elevation: 2.5 }],
		}));
		expect(codes(validateLayoutDocument(movedDatum))).toEqual(
			codes(validateLayoutDocument({ ...direct, levels: [{ ...GROUND, elevation: 2.5 }, UPPER] })),
		);
	});
});
