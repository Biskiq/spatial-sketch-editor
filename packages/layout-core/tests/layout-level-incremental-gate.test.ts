import { describe, expect, it } from 'vitest';

import {
	createLayoutDocumentGateSession,
	projectLevel,
	runLevelPlanner,
	spliceLevel,
	validateLayoutDocument,
	type LayoutDocumentGateSession,
} from '@portfolio/layout-core/level';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import {
	createEmptyWallFirstLayoutDocument,
	layoutJunctionOwnership,
	type LayoutDocument,
	type LayoutDocumentWallFirst,
	type LayoutLevel,
	type LayoutObject,
	type LayoutRegion,
	type LayoutVoid,
	type LayoutWall,
} from '@portfolio/layout-core/wall';

const GROUND: LayoutLevel = { id: 'ground', name: 'Ground', elevation: 0 };
const UPPER: LayoutLevel = { id: 'upper', name: 'Upper', elevation: 3 };

/** Freeze a candidate's records without freezing the document root, so a test
 * can still replace a family array while exercising the gate's proof path. */
function freezeRecords<T>(value: T): T {
	if (typeof value === 'object' && value !== null) {
		for (const child of Object.values(value as Record<string, unknown>)) freezeNested(child);
	}
	return value;
}

function freezeNested(value: unknown): void {
	if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return;
	for (const child of Object.values(value as Record<string, unknown>)) freezeNested(child);
	Object.freeze(value);
}

type RoomRecord = LayoutDocumentWallFirst['rooms'][number];

function openRectangle(levelId: string, prefix: string, x: number, z: number): {
	junctions: LayoutDocumentWallFirst['junctions'];
	walls: LayoutWall[];
	room: RoomRecord;
} {
	const ids = ['0', '1', '2', '3'].map((suffix) => `${prefix}-j${suffix}`);
	const points: Array<[number, number]> = [
		[x, z],
		[x + 4, z],
		[x + 4, z + 4],
		[x, z + 4],
	];
	return {
		junctions: ids.map((id, index) => ({ id, point: points[index]! })),
		walls: [
			{
				id: `${prefix}-w0`,
				levelId,
				startJunctionId: ids[0]!,
				endJunctionId: ids[1]!,
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' },
				centerline: { kind: 'line' },
			},
		],
		room: {
			id: `${prefix}-room`,
			name: `${prefix} room`,
			boundary: [{ wallId: `${prefix}-w0`, direction: 'forward' }],
			virtualEdges: [
				{ startJunctionId: ids[1]!, endJunctionId: ids[2]! },
				{ startJunctionId: ids[2]!, endJunctionId: ids[3]! },
				{ startJunctionId: ids[3]!, endJunctionId: ids[0]! },
			],
			overhead: 'closed',
		},
	};
}

function twoLevelOpenDocument(): LayoutDocument {
	const base = createEmptyWallFirstLayoutDocument();
	const ground = openRectangle(GROUND.id, 'ground', 0, 0);
	const upper = openRectangle(UPPER.id, 'upper', 10, 0);
	return freezeRecords({
		...base,
		levels: [GROUND, UPPER],
		junctions: [...ground.junctions, ...upper.junctions],
		walls: [...ground.walls, ...upper.walls],
		rooms: [ground.room, upper.room],
	});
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
	x: number,
	z: number,
	role: LayoutRegion['role'] = 'floor',
	elevation = 0,
): LayoutRegion {
	return {
		id,
		levelId,
		role,
		footprint: {
			kind: 'polygon',
			points: [
				[x, z],
				[x + 4, z],
				[x + 4, z + 4],
				[x, z + 4],
			],
		},
		elevation,
		thickness: 0.2,
		form: { kind: 'flat' },
		intendedGaps: [],
	};
}

function voidRecord(
	id: string,
	levelId: string,
	center: readonly [number, number],
	size: readonly [number, number],
	cuts: readonly string[],
	top = 0.1,
): LayoutVoid {
	return {
		id,
		levelId,
		contour: { kind: 'rectangle', center: [center[0], center[1]], width: size[0], depth: size[1], rotation: 0 },
		cuts: [...cuts],
		span: { bottom: -0.1, top },
	};
}

function withRegions(document: LayoutDocument): LayoutDocument {
	return freezeRecords({
		...document,
		regions: [region('ground-region', GROUND.id, 0, 0), region('upper-region', UPPER.id, 0, 0)],
	});
}

function codes(result: ReturnType<typeof validateLayoutDocument>): string[] {
	return result.success ? [] : result.issues.map((issue) => issue.code);
}

function sameGateResult(
	incremental: ReturnType<typeof validateLayoutDocument>,
	full: ReturnType<typeof validateLayoutDocument>,
): void {
	expect(incremental.success).toBe(full.success);
	if (incremental.success && full.success) {
		expect(incremental.document).toEqual(full.document);
		expect(incremental.canonicalJson).toEqual(full.canonicalJson);
		return;
	}
	if (!incremental.success && !full.success) {
		expect(incremental.issues).toEqual(full.issues);
	}
}

function observe<T>(work: () => T): { result: T; counts: Map<string, number> } {
	const counts = new Map<string, number>();
	const previous = setWorkObserver({
		span() {},
		count(name, amount) {
			counts.set(name, (counts.get(name) ?? 0) + amount);
		},
	});
	try {
		return { result: work(), counts };
	} finally {
		setWorkObserver(previous);
	}
}

describe('ML1 · one Junction ownership rule', () => {
	it('projects a one-Level document by identity', () => {
		const document = createEmptyWallFirstLayoutDocument();
		expect(projectLevel(document, 'floor')).toBe(document);
		document.junctions.push({ id: 'orphan', point: [1, 1] });
		// A one-Level document has one plan: an otherwise unreferenced Junction is
		// owned by that Level, and the projection is still the document itself.
		expect(layoutJunctionOwnership(document).get('orphan')).toMatchObject({
			levelId: 'floor',
			conflict: false,
		});
		expect(projectLevel(document, 'floor')).toBe(document);
	});

	it('derives virtual-only Junctions from their Space Level and keeps projections disjoint', () => {
		const document = twoLevelOpenDocument();
		const ownership = layoutJunctionOwnership(document);
		expect(ownership.get('upper-j2')).toMatchObject({
			wallLevelIds: [],
			spaceLevelIds: [UPPER.id],
			levelId: UPPER.id,
			conflict: false,
		});
		expect(projectLevel(document, GROUND.id).junctions.map((junction) => junction.id)).not.toContain(
			'upper-j2',
		);
		expect(projectLevel(document, UPPER.id).junctions.map((junction) => junction.id)).toContain(
			'upper-j2',
		);
	});

	it('refuses a virtual edge that borrows another Level’s Junction', () => {
		const document = twoLevelOpenDocument();
		document.rooms = document.rooms.map((room) =>
			room.id === 'ground-room'
				? {
						...room,
						virtualEdges: [
							...room.virtualEdges.slice(0, 2),
							{ startJunctionId: 'upper-j3', endJunctionId: 'ground-j0' },
						],
					}
				: room,
		);
		expect(codes(validateLayoutDocument(document))).toContain('junction_spans_levels');
		expect(projectLevel(document, GROUND.id).junctions.map((junction) => junction.id)).not.toContain(
			'upper-j3',
		);
		// The borrowed Junction has two Space Levels, so it has no owner and is
		// projected into neither Level; the refusal is the one authority.
		expect(projectLevel(document, UPPER.id).junctions.map((junction) => junction.id)).not.toContain(
			'upper-j3',
		);
	});

	it('does not let a splice install a Junction owned by another Level’s virtual edge', () => {
		const document = twoLevelOpenDocument();
		const projection = projectLevel(document, GROUND.id);
		const collision = {
			...projection,
			junctions: [
				...projection.junctions,
				{ id: 'upper-j2', point: [12, 2] as [number, number] },
			],
		};
		expect(() => spliceLevel(document, GROUND.id, collision)).toThrow(/another Level/);

		const edgeCollision = {
			...projection,
			rooms: projection.rooms.map((room) =>
				room.id === 'ground-room'
					? {
							...room,
							virtualEdges: [
								...room.virtualEdges,
								{ startJunctionId: 'ground-j0', endJunctionId: 'upper-j3' },
							],
						}
					: room,
			),
		};
		expect(() => spliceLevel(document, GROUND.id, edgeCollision)).toThrow(/virtual edge/);

		const wallCollision = {
			...projection,
			walls: [
				...projection.walls,
				{
					...projection.walls[0]!,
					id: 'ground-new-wall',
					startJunctionId: 'upper-j0',
					endJunctionId: 'ground-j1',
				},
			],
		};
		expect(() => spliceLevel(document, GROUND.id, wallCollision)).toThrow(/endpoint/);

		const roomCollision = {
			...projection,
			rooms: projection.rooms.map((room) =>
				room.id === 'ground-room'
					? { ...room, boundary: [{ wallId: 'upper-w0', direction: 'forward' as const }] }
					: room,
			),
		};
		expect(() => spliceLevel(document, GROUND.id, roomCollision)).toThrow(/boundary references Wall/);

	});
});

describe('ML1 · incremental document gate', () => {
	it('equals the full gate and reuses the unchanged Level’s step 6 result', () => {
		const base = twoLevelOpenDocument();
		const gate = createLayoutDocumentGateSession();
		const initial = gate.validate(base);
		sameGateResult(initial, validateLayoutDocument(base));
		const before = gate.stats();

		const added = runLevelPlanner(base, GROUND.id, (projection) => ({
			...projection,
			objects: [...projection.objects, objectOn(GROUND.id, 'object-a')],
		}));
		const observed = observe(() => gate.validate(added));
		sameGateResult(observed.result, validateLayoutDocument(added));
		const after = gate.stats();
		expect(after).toMatchObject({
			fullCalls: 1,
			incrementalCalls: 1,
			levelsReused: 1,
		});
		expect(after.levelsEvaluated - before.levelsEvaluated).toBe(1);
		expect(observed.counts.get('validation:gate:level-topology-reused')).toBe(1);
		expect(observed.counts.get('validation:gate:level-topology-evaluated')).toBe(1);
	});

	it('holds incremental equal to full over the §4.2 edit list, including voids', () => {
		const base = withRegions(twoLevelOpenDocument());
		const gate = createLayoutDocumentGateSession();
		sameGateResult(gate.validate(base), validateLayoutDocument(base));

		const addedObject = runLevelPlanner(base, GROUND.id, (projection) => ({
			...projection,
			objects: [...projection.objects, objectOn(GROUND.id, 'object-a')],
		}));
		sameGateResult(gate.validate(addedObject), validateLayoutDocument(addedObject));

		const removedObject = runLevelPlanner(addedObject, GROUND.id, (projection) => ({
			...projection,
			objects: [],
		}));
		sameGateResult(gate.validate(removedObject), validateLayoutDocument(removedObject));

		// A re-level is an owned record edit: the Object moves to Upper while every
		// Wall, Room and Region keeps its authored identity.
		const reLevelled = {
			...addedObject,
			objects: addedObject.objects.map((object) => ({ ...object, levelId: UPPER.id })),
		};
		sameGateResult(gate.validate(reLevelled), validateLayoutDocument(reLevelled));

		// A rejected candidate must not replace the retained last-good state.
		const duplicate = {
			...reLevelled,
			objects: [...reLevelled.objects, { ...reLevelled.objects[0]! }],
		};
		const duplicateResult = gate.validate(duplicate);
		sameGateResult(duplicateResult, validateLayoutDocument(duplicate));
		expect(codes(duplicateResult)).toContain('duplicate_id');

		const crossLevel = {
			...reLevelled,
			objects: [objectOn(GROUND.id, 'object-b', 'upper-room')],
		};
		const crossLevelResult = gate.validate(crossLevel);
		sameGateResult(crossLevelResult, validateLayoutDocument(crossLevel));
		expect(codes(crossLevelResult)).toContain('cross_level_reference');

		// The rejected candidates did not advance the session: this valid edit is
		// still compared against the last accepted document.
		const removedAgain = runLevelPlanner(reLevelled, UPPER.id, (projection) => ({
			...projection,
			objects: [],
		}));
		sameGateResult(gate.validate(removedAgain), validateLayoutDocument(removedAgain));

		const addedRegion = {
			...removedAgain,
			regions: [...removedAgain.regions, region('ground-region-b', GROUND.id, 10, 10)],
		};
		sameGateResult(gate.validate(addedRegion), validateLayoutDocument(addedRegion));

		// ML10: an accepted opening and its material pass stay equal. A consumed
		// carrier is refused by both readers with the identical issue list.
		const addedVoid = {
			...removedAgain,
			voids: [voidRecord('V-2345', GROUND.id, [2, 2], [1, 1], ['ground-region'])],
		};
		sameGateResult(gate.validate(addedVoid), validateLayoutDocument(addedVoid));
		const consumed = {
			...addedVoid,
			voids: [voidRecord('V-2345', GROUND.id, [2, 2], [4, 4], ['ground-region'])],
		};
		const consumedResult = gate.validate(consumed);
		sameGateResult(consumedResult, validateLayoutDocument(consumed));
		expect(codes(consumedResult)).toContain('void_consumes_region');

		// A datum edit changes the world span without editing the void record;
		// the incremental reader must still refuse the out-of-range world band.
		const lifted = {
			...addedVoid,
			levels: addedVoid.levels.map((level) =>
				level.id === UPPER.id ? { ...level, elevation: 999 } : level,
			),
			voids: [voidRecord('V-2345', UPPER.id, [2, 2], [1, 1], ['upper-region'], 2)],
		};
		const liftedResult = gate.validate(lifted);
		sameGateResult(liftedResult, validateLayoutDocument(lifted));
		expect(codes(liftedResult)).toContain('dimension_out_of_range');

		const movedRegion = {
			...addedRegion,
			regions: addedRegion.regions.map((candidate) =>
				candidate.id === 'ground-region-b'
					? {
							...candidate,
							footprint: {
								kind: 'polygon' as const,
								points: [
									[20, 20],
									[24, 20],
									[24, 24],
									[20, 24],
								] as Array<[number, number]>,
							},
						}
					: candidate,
			),
		};
		sameGateResult(gate.validate(movedRegion), validateLayoutDocument(movedRegion));

		const removedRegion = {
			...movedRegion,
			regions: movedRegion.regions.filter((candidate) => candidate.id !== 'ground-region-b'),
		};
		sameGateResult(gate.validate(removedRegion), validateLayoutDocument(removedRegion));

		// The datum edit moves Ground's Region into Upper's band: step 2 runs,
		// step 6 is reused for both Levels, and step 7 re-tests only the changed
		// Region and its new band neighbour.
		const beforeDatum = gate.stats();
		const datumOverlap = {
			...removedRegion,
			levels: [{ ...GROUND, elevation: 2.9 }, UPPER],
		};
		const datumResult = gate.validate(datumOverlap);
		sameGateResult(datumResult, validateLayoutDocument(datumOverlap));
		expect(codes(datumResult)).toEqual(['region_overlap']);
		const after = gate.stats();
		expect(after.levelsReused - beforeDatum.levelsReused).toBe(2);
		expect(after.regionsEvaluated - beforeDatum.regionsEvaluated).toBe(1);
		expect(after.regionsReused - beforeDatum.regionsReused).toBe(1);
	});

	it('re-admits only changed Regions and pair-tests only their bands', () => {
		const document = withRegions(twoLevelOpenDocument());
		const gate = createLayoutDocumentGateSession();
		gate.validate(document);
		const before = gate.stats();

		const extra = {
			...document,
			regions: [
				...document.regions,
				region('ground-region-b', GROUND.id, 10, 10),
				region('ground-region-c', GROUND.id, 20, 20),
			],
		};
		const observed = observe(() => gate.validate(extra));
		sameGateResult(observed.result, validateLayoutDocument(extra));
		const after = gate.stats();
		expect(after.regionsEvaluated - before.regionsEvaluated).toBe(2);
		expect(after.regionsReused - before.regionsReused).toBe(2);
		// Each new Region is compared with every other safe candidate, never the
		// unchanged ground/upper pair.
		expect(after.regionPairsCompared - before.regionPairsCompared).toBeLessThan(10);
		expect(observed.counts.get('validation:gate:region-pairs')).toBe(
			after.regionPairsCompared - before.regionPairsCompared,
		);
	});

	it('keeps pair issues when another changed Region has its own shape refusal', () => {
		const base = withRegions(twoLevelOpenDocument());
		const gate = createLayoutDocumentGateSession();
		gate.validate(base);
		const invalidAndOverlapping = {
			...base,
			regions: [
				{
					...base.regions[0]!,
					footprint: {
						kind: 'polygon' as const,
						points: [
							[0, 0],
							[4, 4],
							[4, 0],
							[0, 4],
						] as Array<[number, number]>,
					},
				},
				base.regions[1]!,
				region('upper-region-b', UPPER.id, 0, 0),
			],
		};
		const result = gate.validate(invalidAndOverlapping);
		sameGateResult(result, validateLayoutDocument(invalidAndOverlapping));
		expect(codes(result)).toEqual(['region_self_intersection', 'region_overlap']);
	});

	it('matches the full gate on every per-Level topology refusal', () => {
		const base = twoLevelOpenDocument();
		const gate: LayoutDocumentGateSession = createLayoutDocumentGateSession();
		gate.validate(base);
		const invalidUpper = {
			...base,
			walls: base.walls.map((wall) =>
				wall.id === 'upper-w0' ? { ...wall, endJunctionId: 'upper-j2' } : wall,
			),
		};
		const result = gate.validate(invalidUpper);
		sameGateResult(result, validateLayoutDocument(invalidUpper));
		expect(result.success).toBe(false);
	});

	it('matches the full gate across every structural family and level edit', () => {
		const base = withRegions(twoLevelOpenDocument());
		const opening = {
			id: 'ground-opening',
			wallId: 'ground-w0',
			kind: 'window' as const,
			offset: 1,
			width: 0.8,
			height: 1,
			sillHeight: 1,
			profile: 'rectangular' as const,
		};
		const openingDocument = { ...base, openings: [opening] };
		const candidates: Array<[string, LayoutDocument]> = [
			['add an Opening', openingDocument],
			['remove an Opening', { ...openingDocument, openings: [] }],
			[
				'add a Level',
				{ ...base, levels: [GROUND, { ...UPPER, id: 'mezz', name: 'Mezz', elevation: 1.5 }, UPPER] },
			],
			[
				'remove a Level with every record on it',
				{
					...base,
					levels: [GROUND],
					junctions: base.junctions.filter((junction) => !junction.id.startsWith('upper-')),
					walls: base.walls.filter((wall) => wall.levelId === GROUND.id),
					rooms: base.rooms.filter((room) => room.id === 'ground-room'),
					regions: base.regions.filter((region) => region.levelId === GROUND.id),
				},
			],
			[
				're-level a Wall and its Room',
				{
					...base,
					walls: base.walls.map((wall) =>
						wall.id === 'ground-w0' ? { ...wall, levelId: UPPER.id } : wall,
					),
				},
			],
			[
				'add a duplicate Wall pair',
				{
					...base,
					walls: [
						...base.walls,
						{ ...base.walls[0]!, id: 'ground-w0-b' },
					],
				},
			],
			[
				'cross-Level Opening relation',
				{
					...base,
					openings: [{ ...opening, kind: 'door', connectsRoomIds: ['ground-room', 'upper-room'] }],
				},
			],
			[
				'spanning Room boundary',
				{
					...base,
					rooms: base.rooms.map((room) =>
						room.id === 'ground-room'
							? {
									...room,
									boundary: [...room.boundary, { wallId: 'upper-w0', direction: 'forward' as const }],
								}
							: room,
					),
				},
			],
			[
				'datum edit into overlap',
				{
					...base,
					levels: [GROUND, { ...UPPER, elevation: 0.1 }],
				},
			],
			[
				'missing Region gap',
				{
					...base,
					regions: base.regions.map((candidate) =>
						candidate.id === 'ground-region'
							? { ...candidate, intendedGaps: ['missing-wall'] }
							: candidate,
					),
				},
			],
			[
				'duplicate id across families',
				{ ...base, objects: [objectOn(GROUND.id, 'ground-w0')] },
			],
			[
				'remove a Wall and its Room',
				{
					...base,
					walls: base.walls.filter((wall) => wall.id !== 'ground-w0'),
					rooms: base.rooms.filter((room) => room.id !== 'ground-room'),
				},
			],
			[
				'remove a virtual-only Room',
				{ ...base, rooms: base.rooms.filter((room) => room.id !== 'upper-room') },
			],
			[
				'remove a Junction with no remaining references',
				{
					...base,
					walls: base.walls.filter((wall) => wall.id !== 'ground-w0'),
					rooms: base.rooms.filter((room) => room.id !== 'ground-room'),
					junctions: base.junctions.filter((junction) => junction.id !== 'ground-j3'),
				},
			],
		];
		for (const [label, candidate] of candidates) {
			const gate = createLayoutDocumentGateSession();
			gate.validate(base);
			const incremental = gate.validate(candidate);
			const full = validateLayoutDocument(candidate);
			try {
				sameGateResult(incremental, full);
			} catch (error) {
				throw new Error(`${label}: ${(error as Error).message}`, { cause: error });
			}
		}
	});

	it('matches the full gate when several errors are present together', () => {
		const base = twoLevelOpenDocument();
		const gate = createLayoutDocumentGateSession();
		gate.validate(base);
		const template = base.walls[0]!;
		const candidates: LayoutDocument[] = [
			{ ...base, walls: base.walls.filter((wall) => wall.id !== 'ground-w0') },
			{
				...base,
				walls: base.walls.map((wall) =>
					wall.id === 'ground-w0' ? { ...wall, height: 2.5 } : wall,
				),
				rooms: base.rooms.map((room) => ({
					...room,
					boundary: [
						{
							wallId: room.id === 'ground-room' ? 'missing-ground' : 'missing-upper',
							direction: 'forward' as const,
						},
					],
				})),
			},
			{
				...base,
				walls: [...base.walls, { ...template, id: 'duplicate-multi' }],
				rooms: base.rooms.map((room) =>
					room.id === 'ground-room'
						? { ...room, boundary: [{ wallId: 'missing-wall', direction: 'forward' }] }
						: room,
				),
			},
		];
		for (const candidate of candidates) {
			sameGateResult(gate.validate(candidate), validateLayoutDocument(candidate));
		}
	});

	it('detects a duplicate ID repeated through the same retained reference', () => {
		const base = twoLevelOpenDocument();
		const gate = createLayoutDocumentGateSession();
		sameGateResult(gate.validate(base), validateLayoutDocument(base));
		const duplicate = {
			...base,
			walls: [base.walls[0]!, base.walls[0]!],
		};
		const before = gate.stats();
		const result = gate.validate(duplicate);
		sameGateResult(result, validateLayoutDocument(duplicate));
		expect(codes(result)).toContain('duplicate_id');
		expect(gate.stats().fallbacks - before.fallbacks).toBe(0);
		expect(gate.stats().recordsReused - before.recordsReused).toBeGreaterThan(0);
	});

	it('uses the full gate when a retained reference is not provably immutable', () => {
		const base = JSON.parse(JSON.stringify(twoLevelOpenDocument())) as LayoutDocument;
		const gate = createLayoutDocumentGateSession();
		sameGateResult(gate.validate(base), validateLayoutDocument(base));
		base.walls[0]!.startJunctionId = 'missing-junction';
		const before = gate.stats();
		const result = gate.validate(base);
		sameGateResult(result, validateLayoutDocument(base));
		expect(codes(result)).toContain('missing_reference');
		expect(gate.stats().fullCalls - before.fullCalls).toBe(1);
		expect(gate.stats().fallbacks - before.fallbacks).toBe(1);
	});

	it('does not bless a mutation that is frozen after admission', () => {
		const base = JSON.parse(JSON.stringify(twoLevelOpenDocument())) as LayoutDocument;
		const gate = createLayoutDocumentGateSession();
		sameGateResult(gate.validate(base), validateLayoutDocument(base));
		base.walls[0]!.startJunctionId = 'missing-junction';
		Object.freeze(base.walls[0]!);
		const before = gate.stats();
		const result = gate.validate(base);
		sameGateResult(result, validateLayoutDocument(base));
		expect(codes(result)).toContain('missing_reference');
		expect(gate.stats().fullCalls - before.fullCalls).toBe(1);
		expect(gate.stats().fallbacks - before.fallbacks).toBe(1);
	});

	it('resolves retained dependencies by ID across reordered families', () => {
		const opening = (id: string, wallId: string) => ({
			id,
			wallId,
			kind: 'window' as const,
			offset: 1,
			width: 0.8,
			height: 1,
			sillHeight: 1,
			profile: 'rectangular' as const,
		});
		const base = freezeRecords({
			...twoLevelOpenDocument(),
			openings: [opening('ground-opening', 'ground-w0'), opening('upper-opening', 'upper-w0')],
			objects: [
				objectOn(GROUND.id, 'ground-object', 'ground-room'),
				objectOn(UPPER.id, 'upper-object', 'upper-room'),
			],
		});
		const gate = createLayoutDocumentGateSession();
		sameGateResult(gate.validate(base), validateLayoutDocument(base));
		const compound = {
			...base,
			walls: base.walls.filter((wall) => wall.id !== 'ground-w0'),
			rooms: base.rooms.filter((room) => room.id !== 'ground-room'),
			openings: [base.openings[1]!, base.openings[0]!],
			objects: [base.objects[1]!, base.objects[0]!],
		};
		const before = gate.stats();
		const result = gate.validate(compound);
		sameGateResult(result, validateLayoutDocument(compound));
		expect(codes(result)).toContain('missing_reference');
		expect(gate.stats().fallbacks - before.fallbacks).toBe(0);
		expect(gate.stats().recordsReused - before.recordsReused).toBeGreaterThan(0);
	});

	it('detects a family-array replacement on the retained root', () => {
		const base = twoLevelOpenDocument();
		const gate = createLayoutDocumentGateSession();
		sameGateResult(gate.validate(base), validateLayoutDocument(base));
		// Replace the root property after admission. The gate must remember the
		// admitted membership, not read this caller-owned array as its previous
		// state and silently forget the removed Wall.
		base.walls = base.walls.filter((wall) => wall.id !== 'ground-w0');
		const before = gate.stats();
		const result = gate.validate(base);
		sameGateResult(result, validateLayoutDocument(base));
		expect(codes(result)).toContain('missing_reference');
		expect(gate.stats().fallbacks - before.fallbacks).toBe(0);
		expect(gate.stats().recordsReused - before.recordsReused).toBeGreaterThan(0);
	});

	it('detects an identity replacement on the retained root', () => {
		const base = twoLevelOpenDocument();
		const gate = createLayoutDocumentGateSession();
		sameGateResult(gate.validate(base), validateLayoutDocument(base));
		base.identity = { ...base.identity!, cursor: -1 };
		const before = gate.stats();
		const result = gate.validate(base);
		sameGateResult(result, validateLayoutDocument(base));
		expect(codes(result)).toContain('invalid_value');
		expect(gate.stats().fullCalls - before.fullCalls).toBe(1);
		expect(gate.stats().fallbacks - before.fallbacks).toBe(1);
	});

	it('falls back cleanly for malformed or extra-root candidates', () => {
		const base = twoLevelOpenDocument();
		const gate = createLayoutDocumentGateSession();
		gate.validate(base);
		const candidates: unknown[] = [
			{ units: 'meters', formatVersion: 13 },
			{ ...base, extraRootKey: true },
			{ ...base, walls: [null] },
		];
		for (const candidate of candidates) {
			const incremental = gate.validate(candidate as LayoutDocument);
			sameGateResult(incremental, validateLayoutDocument(candidate as LayoutDocument));
		}
	});

	it('rechecks Objects when a moved boundary Wall moves its Room', () => {
		const base: LayoutDocument = {
			...twoLevelOpenDocument(),
			objects: [objectOn(GROUND.id, 'object-ground', 'ground-room')],
		};
		const gate = createLayoutDocumentGateSession();
		sameGateResult(gate.validate(base), validateLayoutDocument(base));
		const candidate: LayoutDocument = {
			...base,
			walls: base.walls.map((wall) =>
				wall.id === 'ground-w0' ? { ...wall, levelId: UPPER.id } : wall,
			),
		};
		sameGateResult(gate.validate(candidate), validateLayoutDocument(candidate));
	});

	it('deduplicates a pair group when both duplicate Walls changed', () => {
		const base = twoLevelOpenDocument();
		const template = base.walls[0]!;
		const candidate: LayoutDocument = {
			...base,
			walls: [
				...base.walls,
				{ ...template, id: 'duplicate-a' },
				{ ...template, id: 'duplicate-b' },
			],
		};
		const gate = createLayoutDocumentGateSession();
		gate.validate(base);
		sameGateResult(gate.validate(candidate), validateLayoutDocument(candidate));
	});

	it('counts structural work and never runs the full gate on a valid edit', () => {
		const base = withRegions(twoLevelOpenDocument());
		const gate = createLayoutDocumentGateSession();
		gate.validate(base);
		const before = gate.stats();
		const edited = runLevelPlanner(base, GROUND.id, (projection) => ({
			...projection,
			objects: [objectOn(GROUND.id, 'object-a')],
		}));
		const observed = observe(() => gate.validate(edited));
		sameGateResult(observed.result, validateLayoutDocument(edited));
		const after = gate.stats();
		expect(after.recordsReused - before.recordsReused).toBeGreaterThan(10);
		expect(after.recordsParsed - before.recordsParsed).toBeGreaterThan(0);
		expect(after.idsChecked - before.idsChecked).toBe(1);
		expect(after.indexRecords).toBe(
			edited.levels.length +
				edited.junctions.length +
				edited.walls.length +
				edited.rooms.length +
				edited.openings.length +
				edited.objects.length +
				edited.regions.length,
		);
		expect(after.regionsChecked).toBe(0);
		expect(after.fallbacks).toBe(0);
		// The unchanged Level contributes no second structural read; the changed
		// one-Level projection is the only structural parse on this path.
		expect(observed.counts.get('validation:layout-document')).toBe(1);
	});

	it('keeps the one-Level acceptance projection free of a second structural read', () => {
		const base = freezeRecords(createEmptyWallFirstLayoutDocument());
		const levelId = base.levels[0]!.id;
		const gate = createLayoutDocumentGateSession();
		sameGateResult(gate.validate(base), validateLayoutDocument(base));
		const edited = { ...base, objects: [objectOn(levelId, 'object-one')] };
		const observed = observe(() => gate.validate(edited));
		sameGateResult(observed.result, validateLayoutDocument(edited));
		expect(observed.counts.get('validation:gate:level-topology-evaluated')).toBe(1);
		expect(observed.counts.get('validation:layout-document')).toBeUndefined();
	});
});
