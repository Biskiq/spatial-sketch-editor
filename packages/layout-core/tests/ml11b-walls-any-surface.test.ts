/**
 * ML11b — Walls on any surface.
 *
 * Format 15 adds this branch's Wall `baseOffset` to format 14. SP3's
 * floor-backed Space is the next additive bump (16). These cases pin the four exits:
 *
 * 1. a mezzanine railing and the closet under it validate and compile on one
 *    Level without joining;
 * 2. a balcony partition stands on a raised slab and its Room floor reads the
 *    slab top;
 * 3. a raised pair meeting by abutment keeps its bands from the base (E1b);
 * 4. offset 0 compiles like an absent offset; an authored explicit zero stays
 *    explicit, and the G0 behavioural digest is unchanged.
 *
 * They also pin the scoped topology index and the Ink horizon height rule, the
 * two ML11a obligations this format makes reachable.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	compileWallFirstLayoutGeometryFresh,
	createLayoutCompileReuse,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import { validateLayoutDocument } from '@portfolio/layout-core/level';
import { planDuplicateIsolatedRoom } from '@portfolio/layout-core/plan';
import { planCreateCircularRoom, spacePlacementIssues } from '@portfolio/layout-core/room';
import { validateWallFirstTopology } from '@portfolio/layout-core/topology';
import {
	cowMoveJunctions,
	cowMoveRigidWall,
	cowSetWallCenterline,
} from '@portfolio/layout-core/world';
import {
	createEmptyWallFirstLayoutDocument,
	planDissolveJunction,
	planExactWallHeight,
	planWallChain,
	planWallSegment,
	planWallSplit,
	resolveWallBirthHeightAtHorizon,
	type LayoutDocumentWallFirst,
	type LayoutJunction,
	type LayoutWall,
	type LayoutWallFirstRoom,
	type LayoutWallOpening,
	WALL_AUTHORING_DEFAULT_HEIGHT,
} from '@portfolio/layout-core/wall';
import {
	createWallClassIndex,
	validateCrossClassPlanarity,
} from '../src/topology/cross-class-planarity';
import { captureFor } from './__fixtures__/layout-id-capture';

type WallSpec = {
	base?: number;
	height?: number;
	thickness?: number;
};

function junction(id: string, point: LayoutVec2): LayoutJunction {
	return { id, point };
}

function wall(id: string, start: string, end: string, spec: WallSpec = {}): LayoutWall {
	return {
		id,
		levelId: 'floor',
		...(spec.base !== undefined ? { baseOffset: spec.base } : {}),
		startJunctionId: start,
		endJunctionId: end,
		thickness: spec.thickness ?? 0.2,
		height: spec.height ?? 3,
		top: { kind: 'level' },
		centerline: { kind: 'line' },
	};
}

function ring(
	prefix: string,
	[x0, z0, x1, z1]: [number, number, number, number],
	spec: WallSpec = {},
): { junctions: LayoutJunction[]; walls: LayoutWall[]; room: LayoutWallFirstRoom } {
	const corners: LayoutVec2[] = [
		[x0, z0],
		[x1, z0],
		[x1, z1],
		[x0, z1],
	];
	const junctions = corners.map((point, index) => junction(`${prefix}-j${index}`, point));
	const walls = corners.map((_, index) =>
		wall(`${prefix}-w${index}`, `${prefix}-j${index}`, `${prefix}-j${(index + 1) % 4}`, spec),
	);
	return {
		junctions,
		walls,
		room: {
			id: `${prefix}-room`,
			name: `${prefix} Room`,
			boundary: walls.map((entry) => ({ wallId: entry.id, direction: 'forward' as const })),
			virtualEdges: [],
			overhead: 'closed',
		},
	};
}

function documentOf(
	parts: {
		elevation?: number;
		junctions?: LayoutJunction[];
		walls?: LayoutWall[];
		rooms?: LayoutWallFirstRoom[];
		openings?: LayoutWallOpening[];
	} = {},
): LayoutDocumentWallFirst {
	const document = createEmptyWallFirstLayoutDocument();
	return {
		...document,
		levels: [{ ...document.levels[0]!, elevation: parts.elevation ?? 0 }],
		junctions: parts.junctions ?? [],
		walls: parts.walls ?? [],
		rooms: parts.rooms ?? [],
		openings: parts.openings ?? [],
	};
}

function compile(document: LayoutDocumentWallFirst) {
	const result = compileWallFirstLayoutGeometry(document);
	const errors = result.issues.filter((issue) => issue.severity !== 'warning');
	expect(errors, JSON.stringify(errors)).toEqual([]);
	return result.geometry;
}

function countsFor<T>(run: () => T): { result: T; counts: Map<string, number> } {
	const counts = new Map<string, number>();
	const previous = setWorkObserver({
		span() {},
		count(key, value = 1) {
			counts.set(key, (counts.get(key) ?? 0) + value);
		},
	});
	try {
		return { result: run(), counts };
	} finally {
		setWorkObserver(previous);
	}
}

describe('ML11b format 15 codec', () => {
	it('reads an authored base, preserves an explicit zero and refuses older formats whole', () => {
		const closet = ring('closet', [0, 0, 4, 3], { base: 1.25 });
		const document = documentOf({
			junctions: closet.junctions,
			walls: closet.walls,
			rooms: [closet.room],
		});
		const result = validateLayoutDocument(JSON.parse(JSON.stringify(document)));
		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.document.walls.map((entry) => entry.baseOffset)).toEqual([
				1.25, 1.25, 1.25, 1.25,
			]);
		}

		const zero = validateLayoutDocument(
			JSON.parse(JSON.stringify({ ...document, walls: document.walls.map((entry) => ({ ...entry, baseOffset: 0 })) })),
		);
		expect(zero.success).toBe(true);
		if (zero.success) expect(zero.document.walls[0]!.baseOffset).toBe(0);

		const absent = validateLayoutDocument(
			JSON.parse(
				JSON.stringify({
					...document,
					walls: document.walls.map(({ baseOffset: _base, ...entry }) => entry),
				}),
			),
		);
		expect(absent.success).toBe(true);
		if (absent.success) expect('baseOffset' in absent.document.walls[0]!).toBe(false);

		const oldFormat = validateLayoutDocument(
			JSON.parse(JSON.stringify({ ...document, formatVersion: 14 })),
		);
		expect(oldFormat.success).toBe(false);
		if (!oldFormat.success) expect(oldFormat.issues[0]!.code).toBe('unsupported_format_version');
	});

	it('refuses a non-finite or out-of-envelope offset', () => {
		const closet = ring('closet', [0, 0, 4, 3], { base: 1 });
		const document = documentOf({ junctions: closet.junctions, walls: closet.walls });
		for (const baseOffset of [Number.NaN, 1000.5]) {
			const result = validateLayoutDocument(
				JSON.parse(
					JSON.stringify({
						...document,
						walls: document.walls.map((entry) => ({ ...entry, baseOffset })),
					}),
				),
			);
			expect(result.success).toBe(false);
			if (!result.success)
				expect(['invalid_number', 'invalid_value']).toContain(result.issues[0]!.code);
		}
	});
});

describe('ML11b compile from the base', () => {
	it('lifts a raised Room, its Walls and its Junctions from the Level datum', () => {
		const closet = ring('closet', [0, 0, 4, 3], { base: 1.5, height: 2.4 });
		const document = documentOf({
			elevation: 4,
			junctions: closet.junctions,
			walls: closet.walls,
			rooms: [closet.room],
		});
		expect(validateWallFirstTopology(document)).toBeUndefined();
		const geometry = compile(document);
		const room = geometry.rooms.find((entry) => entry.roomId === closet.room.id)!;
		expect(room.baseOffset).toBe(1.5);
		expect(room.floorElevation).toBe(5.5);
		expect(room.ceilingElevation).toBe(7.9);
		for (const compiledWall of geometry.walls) {
			expect(compiledWall.baseOffset).toBe(1.5);
			expect(compiledWall.bounds3.min[1]).toBeCloseTo(5.5, 9);
			expect(compiledWall.bounds3.max[1]).toBeCloseTo(7.9, 9);
		}
		for (const compiledJunction of (geometry.junctions ?? [])) {
			expect(compiledJunction.baseOffset).toBe(1.5);
			expect(compiledJunction.bounds3.min[1]).toBeCloseTo(5.5, 9);
			expect(compiledJunction.bounds3.max[1]).toBeCloseTo(7.9, 9);
			for (const leg of compiledJunction.legs) {
				expect(leg.bottomY).toBeCloseTo(0, 9);
				expect(leg.topY).toBeCloseTo(2.4, 9);
			}
		}
	});

	it('keeps an Opening floor-local to its Wall base', () => {
		const closet = ring('closet', [0, 0, 4, 3], { base: 2, height: 3 });
		const opening: LayoutWallOpening = {
			id: 'closet-window',
			wallId: 'closet-w0',
			kind: 'window',
			offset: 1,
			width: 1,
			height: 1.2,
			sillHeight: 0.9,
			profile: 'rectangular',
		};
		const document = documentOf({
			elevation: 4,
			junctions: closet.junctions,
			walls: closet.walls,
			rooms: [closet.room],
			openings: [opening],
		});
		const geometry = compile(document);
		const compiledWall = geometry.walls.find((entry) => entry.wallId === opening.wallId)!;
		const compiledOpening = compiledWall.openings.find((entry) => entry.openingId === opening.id)!;
		expect(compiledOpening.sillHeight).toBe(0.9);
		expect(compiledWall.baseOffset).toBe(2);
		expect(compiledWall.bounds3.min[1]).toBe(6);
	});

	it('admits a mezzanine railing and the closet under it without joining them', () => {
		const ground = ring('closet', [0, 0, 4, 3], { base: 0, height: 2.6 });
		const mezzanine = ring('mezzanine', [0, 0, 4, 3], { base: 2.6, height: 1.1 });
		const railing = line('railing', [0.5, 1.5], [3.5, 1.5], { base: 2.6, height: 1.1 });
		const document = documentOf({
			junctions: [...ground.junctions, ...mezzanine.junctions, ...railing.junctions],
			walls: [...ground.walls, ...mezzanine.walls, railing.wall],
			rooms: [ground.room, mezzanine.room],
		});
		expect(validateWallFirstTopology(document)).toBeUndefined();
		const geometry = compile(document);
		const groundRoom = geometry.rooms.find((entry) => entry.roomId === ground.room.id)!;
		const mezzanineRoom = geometry.rooms.find((entry) => entry.roomId === mezzanine.room.id)!;
		expect(groundRoom.floorElevation).toBe(0);
		expect(mezzanineRoom.floorElevation).toBe(2.6);
		expect(groundRoom.ceilingElevation).toBe(2.6);
		expect(mezzanineRoom.ceilingElevation).toBe(3.7);
		expect(geometry.walls.some((entry) => entry.wallId === railing.wall.id)).toBe(true);
	});

	it('stands a balcony partition on the slab and refuses a mixed-base Room', () => {
		const balcony = ring('balcony', [0, 0, 5, 4], { base: 3, height: 2.8 });
		const partition = line('partition', [2.5, 0], [2.5, 4], { base: 3, height: 2.8 });
		const valid = documentOf({
			junctions: [...balcony.junctions, ...partition.junctions],
			walls: [...balcony.walls, partition.wall],
			rooms: [balcony.room],
		});
		expect(validateWallFirstTopology(valid)).toBeUndefined();
		const room = compile(valid).rooms.find((entry) => entry.roomId === balcony.room.id)!;
		expect(room.floorElevation).toBe(3);
		expect(room.baseOffset).toBe(3);

		const mixed = documentOf({
			junctions: balcony.junctions,
			walls: balcony.walls.map((entry, index) => (index === 0 ? { ...entry, baseOffset: 0 } : entry)),
			rooms: [balcony.room],
		});
		expect(validateWallFirstTopology(mixed)).toMatchObject({ code: 'junction_mixed_base' });
	});

	it('keeps each base\'s bands for a different-base abutment', () => {
		const tall = line('tall', [0, -5], [0, 5], { height: 6 });
		const upper = line('upper', [0, 5], [0, 8], { base: 3, height: 2.5 });
		const document = documentOf({
			junctions: [...tall.junctions, ...upper.junctions],
			walls: [tall.wall, upper.wall],
		});
		expect(validateWallFirstTopology(document)).toBeUndefined();
		const geometry = compile(document);
		const tallJunction = geometry.junctions!.find((entry) => entry.junctionId === 'tall-b')!;
		expect(tallJunction.baseOffset).toBeUndefined();
		expect(tallJunction.bounds3.min[1]).toBe(0);
		expect(tallJunction.bounds3.max[1]).toBe(6);
		expect(tallJunction.legs[0]!.bottomY).toBe(0);
		expect(tallJunction.legs[0]!.topY).toBe(6);
		const upperJunction = geometry.junctions!.find((entry) => entry.junctionId === 'upper-a')!;
		expect(upperJunction.baseOffset).toBe(3);
		expect(upperJunction.bounds3.min[1]).toBe(3);
		expect(upperJunction.bounds3.max[1]).toBe(5.5);
		expect(upperJunction.legs[0]!.bottomY).toBe(0);
		expect(upperJunction.legs[0]!.topY).toBe(2.5);
	});

	it('keeps E1b bands from the base for a raised junction', () => {
		// A T at world base 3: a through Wall along z and a branch along x. The
		// branch begins with a full-height Opening, so its junction end is open;
		// the through Walls still carry their solid [0, 3] class-local band.
		const base = 3;
		const height = 3;
		const throughA = wall('through-a', 'j', 'a', { base, height });
		const throughB = wall('through-b', 'j', 'b', { base, height });
		const branch = wall('branch', 'j', 'c', { base, height });
		const document = documentOf({
			junctions: [
				junction('a', [0, -4]),
				junction('j', [0, 0]),
				junction('b', [0, 4]),
				junction('c', [4, 0]),
			],
			walls: [throughA, throughB, branch],
			openings: [
				{
					id: 'branch-opening',
					wallId: branch.id,
					kind: 'door',
					offset: 0,
					width: 4,
					height,
					sillHeight: 0,
					profile: 'rectangular',
				},
			],
		});
		expect(validateWallFirstTopology(document)).toBeUndefined();
		const geometry = compile(document);
		const compiled = (geometry.junctions ?? []).find((entry) => entry.junctionId === 'j')!;
		expect(compiled.baseOffset).toBe(base);
		const throughLegs = compiled.legs.filter((leg) => leg.wallId !== branch.id);
		expect(throughLegs).toHaveLength(2);
		for (const leg of throughLegs) {
			expect(leg.bottomY).toBe(0);
			expect(leg.topY).toBe(height);
			expect(leg.endpointSolidBands).toContainEqual({ bottomY: 0, topY: height, solid: true });
		}
		const branchLeg = compiled.legs.find((leg) => leg.wallId === branch.id)!;
		expect(branchLeg.endpointOpen).toBe(true);
		expect(branchLeg.bottomY).toBe(0);
		expect(branchLeg.topY).toBe(height);
		// Only the Junction record's bounds bake the class base into world.
		expect(compiled.bounds3.min[1]).toBe(base);
		expect(compiled.bounds3.max[1]).toBe(base + height);
	});
});

describe('ML11b G0 and locality', () => {
	it('keeps the class base through split, dissolve and duplicate', () => {
		const base = 2;
		const line = documentOf({
			junctions: [junction('a', [0, 0]), junction('b', [2, 0]), junction('c', [4, 0])],
			walls: [
				wall('w1', 'a', 'b', { base, height: 3 }),
				wall('w2', 'b', 'c', { base, height: 3 }),
			],
		});
		const allocator = {
			nextWallId: () => 'w-split',
			nextJunctionId: () => 'j-split',
		};
		const split = planWallSplit(line, 'w1', 1, allocator);
		expect(split.kind).toBe('success');
		if (split.kind !== 'success') return;
		expect(split.document.walls.every((entry) => entry.baseOffset === base)).toBe(true);

		const dissolved = planDissolveJunction(line, 'b', captureFor('dissolve-base'), 'floor');
		expect(dissolved.kind).toBe('success');
		if (dissolved.kind !== 'success') return;
		expect(dissolved.document.walls).toHaveLength(1);
		expect(dissolved.document.walls[0]!.baseOffset).toBe(base);

		const room = ring('raised', [0, 0, 4, 3], { base, height: 3 });
		const duplicated = planDuplicateIsolatedRoom(
			documentOf({ junctions: room.junctions, walls: room.walls, rooms: [room.room] }),
			{ roomId: room.room.id, delta: [10, 0] },
			captureFor('duplicate-base'),
			'floor',
		);
		expect(duplicated.kind).toBe('success');
		if (duplicated.kind !== 'success') return;
		const copied = duplicated.document.walls.filter((entry) => !room.walls.some((source) => source.id === entry.id));
		expect(copied.length).toBe(room.walls.length);
		expect(copied.every((entry) => entry.baseOffset === base)).toBe(true);
	});

	it('places a circular Room on the working horizon and caps only its default height', () => {
		const plan = planCreateCircularRoom({
			baseline: documentOf(),
			center: [0, 0],
			rim: [5, 0],
			capture: captureFor('circle-base'),
			levelId: 'floor',
			baseOffset: 3,
			maxHeight: 2.2,
		});
		expect(plan.kind).toBe('success');
		if (plan.kind !== 'success') return;
		expect(plan.document.walls[0]!.baseOffset).toBe(3);
		expect(plan.document.walls[0]!.height).toBe(2.2);

		const explicit = planCreateCircularRoom({
			baseline: documentOf(),
			center: [0, 0],
			rim: [5, 0],
			capture: captureFor('circle-explicit'),
			levelId: 'floor',
			baseOffset: 3,
			height: 4,
			maxHeight: 2.2,
		});
		expect(explicit.kind).toBe('success');
		if (explicit.kind !== 'success') return;
		expect(explicit.document.walls[0]!.height).toBe(4);
	});

	it('recomputes junction records for a base-only edit with reuse', () => {
		const flat = ring('flat', [0, 0, 4, 3], { height: 3 });
		const document = documentOf({ junctions: flat.junctions, walls: flat.walls });
		const reuse = createLayoutCompileReuse();
		const cold = compileWallFirstLayoutGeometry(document, undefined, reuse);
		expect(cold.issues).toEqual([]);
		const coldKeys = (cold.geometry.junctions ?? []).map((entry) => entry.cacheKey);
		const raised = {
			...document,
			walls: document.walls.map((entry) => ({ ...entry, baseOffset: 3 })),
		};
		const retained = compileWallFirstLayoutGeometry(raised, undefined, reuse);
		expect(retained.issues).toEqual([]);
		const fresh = compileWallFirstLayoutGeometryFresh(raised);
		expect(retained.geometry.junctions).toEqual(fresh.geometry.junctions);
		expect((retained.geometry.junctions ?? []).map((entry) => entry.cacheKey)).not.toEqual(coldKeys);
	});

	it('recompiles a raised document instead of retaining datum-level walls', () => {
		const balcony = ring('balcony', [0, 0, 5, 2], { base: 3, height: 2.6 });
		const document = documentOf({
			junctions: balcony.junctions,
			walls: balcony.walls,
			rooms: [balcony.room],
		});
		const reuse = createLayoutCompileReuse();
		const first = compileWallFirstLayoutGeometry(document, undefined, reuse);
		expect(first.issues).toEqual([]);
		const changed = {
			...document,
			walls: document.walls.map((entry) => ({ ...entry, height: 2.8 })),
		};
		const retained = compileWallFirstLayoutGeometry(changed, undefined, reuse);
		expect(retained.issues).toEqual([]);
		const fresh = compileWallFirstLayoutGeometryFresh(changed);
		expect(retained.geometry.walls.map((entry) => entry.bounds3)).toEqual(
			fresh.geometry.walls.map((entry) => entry.bounds3),
		);
		for (const entry of retained.geometry.walls) {
			expect(entry.baseOffset).toBe(3);
			expect(entry.bounds3.min[1]).toBe(3);
			expect(entry.bounds3.max[1]).toBe(5.8);
		}
	});

	it('preserves a raised authored base across a precise height edit', () => {
		const balcony = ring('height-base', [0, 0, 5, 2], { base: 3, height: 2.6 });
		const document = documentOf({
			junctions: balcony.junctions,
			walls: balcony.walls,
			rooms: [balcony.room],
		});
		const wallId = document.walls[0]!.id;
		const plan = planExactWallHeight(document, wallId, 2.8);
		if (plan.kind !== 'success') throw new Error(`expected success: ${JSON.stringify(plan)}`);
		const edited = plan.document.walls.find((entry) => entry.id === wallId)!;
		expect(edited.baseOffset).toBe(3);
		expect(edited.height).toBe(2.8);
		const compiled = compile(plan.document);
		const compiledWall = compiled.walls.find((entry) => entry.wallId === wallId)!;
		expect(compiledWall.baseOffset).toBe(3);
		expect(compiledWall.bounds3.min[1]).toBe(3);
		expect(compiledWall.bounds3.max[1]).toBe(5.8);
		expect(compiled.walls.every((entry) => entry.baseOffset === 3)).toBe(true);
	});

	it('preserves a raised base through junction, rigid and centerline edits', () => {
		const base = documentOf({
			junctions: [junction('a', [0, 0]), junction('b', [4, 0])],
			walls: [wall('w', 'a', 'b', { base: 3, height: 2.6 })]
		});
		const edits: Array<[string, LayoutDocumentWallFirst]> = [
			['junction', cowMoveJunctions(base, new Map<string, LayoutVec2>([['a', [0, 0.5]]]), ['w'])],
			['rigid', cowMoveRigidWall(base, 'w', [1, 0], ['a', 'b'], ['w'])],
			[
				'centerline',
				cowSetWallCenterline(base, 'w', {
					kind: 'cubic-chain',
					knots: [],
					spans: [{ handleOut: [1.333, 1], handleIn: [2.667, 1] }]
				})
			]
		];
		for (const [label, edited] of edits) {
			const record = edited.walls.find((entry) => entry.id === 'w')!;
			expect(record.baseOffset, label).toBe(3);
			const compiled = compile(edited).walls.find((entry) => entry.wallId === 'w')!;
			expect(compiled.baseOffset, label).toBe(3);
			expect(compiled.bounds3.min[1], label).toBe(3);
		}
	});

	it('compiles an absent offset and an explicit zero identically', () => {
		const plain = ring('plain', [0, 0, 6, 4], { height: 3 });
		const absent = documentOf({
			junctions: plain.junctions,
			walls: plain.walls,
			rooms: [plain.room],
		});
		const zero = documentOf({
			junctions: plain.junctions,
			walls: plain.walls.map((entry) => ({ ...entry, baseOffset: 0 })),
			rooms: [plain.room],
		});
		const absentGeometry = compile(absent);
		const zeroGeometry = compile(zero);
		expect(JSON.stringify(zeroGeometry)).toBe(JSON.stringify(absentGeometry));
		expect(zeroGeometry.walls.every((entry) => !('baseOffset' in entry))).toBe(true);
	});

	it('lets open Spaces on different bases share plan area and keeps one base conservative', () => {
		const open = (prefix: string, base: number) => {
			const ringed = ring(prefix, [0, 0, 4, 3], { base, height: 2.6 });
			const missing = ringed.walls[0]!;
			return {
				...ringed,
				room: {
					...ringed.room,
					boundary: ringed.room.boundary.slice(1),
					virtualEdges: [
						{ startJunctionId: missing.startJunctionId, endJunctionId: missing.endJunctionId },
					],
				},
			};
		};
		const lower = open('lower', 0);
		const upper = open('upper', 2.6);
		const document = documentOf({
			junctions: [...lower.junctions, ...upper.junctions],
			walls: [...lower.walls, ...upper.walls],
			rooms: [lower.room, upper.room],
		});
		expect(spacePlacementIssues(document)).toEqual([]);
		const sameBase = {
			...document,
			walls: document.walls.map((entry) => ({ ...entry, baseOffset: 0 })),
		};
		expect(spacePlacementIssues(sameBase).length).toBeGreaterThan(0);
	});

	it('scopes a planar pair pass to the affected entry over a maintained index', () => {
		const base = ring('base', [0, 0, 6, 4]);
		const crossing = line('crossing', [-2, 2], [8, 2], { base: 1, height: 3 });
		const document = documentOf({
			junctions: [...base.junctions, ...crossing.junctions],
			walls: [...base.walls, crossing.wall],
		});
		const points = new Map(document.junctions.map((entry) => [entry.id, entry.point] as const));
		const built = countsFor(() => createWallClassIndex(document, points));
		expect(built.result).toBeDefined();
		expect(built.counts.get('topology:wall-class-index-build')).toBe(document.walls.length);

		const scoped = countsFor(() =>
			validateCrossClassPlanarity(
				document,
				points,
				undefined,
				new Set([crossing.wall.id]),
				built.result,
			),
		);
		expect(scoped.result).toMatchObject({ code: 'wall_crossing' });
		expect(scoped.counts.get('topology:wall-class-index-reused')).toBe(1);
		expect(scoped.counts.get('topology:wall-class-entry')).toBe(1);
		expect(scoped.counts.get('topology:wall-class-index-query')).toBe(1);
		expect(scoped.counts.get('topology:wall-class-index-build')).toBeUndefined();
	});

	it('does not resample untouched Walls when the scoped edit is clear', () => {
		const base = ring('base', [0, 0, 6, 4]);
		const near = line('near', [8, 5], [12, 5], { base: 1, height: 3 });
		const document = documentOf({
			junctions: [...base.junctions, ...near.junctions],
			walls: [...base.walls, near.wall],
		});
		const points = new Map(document.junctions.map((entry) => [entry.id, entry.point] as const));
		const index = createWallClassIndex(document, points)!;
		const moved = {
			...document,
			junctions: document.junctions.map((entry) =>
				entry.id === 'near-b' ? { ...entry, point: [12, -4] as LayoutVec2 } : entry,
			),
		};
		const movedPoints = new Map(moved.junctions.map((entry) => [entry.id, entry.point] as const));
		const scoped = countsFor(() =>
			validateCrossClassPlanarity(
				moved,
				movedPoints,
				undefined,
				new Set([near.wall.id]),
				index,
			),
		);
		expect(scoped.result).toBeUndefined();
		expect(scoped.counts.get('topology:wall-class-entry')).toBe(1);
		expect(scoped.counts.get('topology:wall-class-index-build')).toBeUndefined();
	});
});

describe('ML11b Ink horizon', () => {
	it('resolves explicit, inherited and capped heights', () => {
		const base = ring('base', [0, 0, 4, 3], { base: 2, height: 2.2 });
		const document = documentOf({ junctions: base.junctions, walls: base.walls });
		expect(resolveWallBirthHeightAtHorizon(document, 'base-j0', 2, 4, 2.5)).toBe(4);
		// An inherited height is a deliberate continuation, so 2.5 m headroom
		// does not cap it; only a default birth under that headroom becomes 2.5 m.
		const tall = ring('tall', [0, 0, 4, 3], { base: 2, height: 4 });
		const tallDocument = documentOf({ junctions: tall.junctions, walls: tall.walls });
		expect(resolveWallBirthHeightAtHorizon(tallDocument, 'tall-j0', 2, undefined, 2.5)).toBe(4);
		expect(resolveWallBirthHeightAtHorizon(document, 'base-j0', 3, undefined, 2.5)).toBe(2.5);
		expect(resolveWallBirthHeightAtHorizon(document, null, 2, undefined, 2.5)).toBe(2.5);
		expect(resolveWallBirthHeightAtHorizon(document, null, 2, undefined, 0)).toBe(0);
	});

	it('creates a chain at the horizon with the next-Level headroom', () => {
		const empty = documentOf();
		const planned = planWallChain({
			baseline: empty,
			levelId: 'floor',
			capture: captureFor('ml11b-chain'),
			points: [
				[0, 0],
				[4, 0],
			],
			close: false,
			baseOffset: 2,
			maxHeight: 2.4,
		});
		expect(planned.kind).toBe('success');
		if (planned.kind !== 'success') return;
		const created = planned.document.walls.find((entry) => entry.id === planned.createdWallIds[0])!;
		expect(created.baseOffset).toBe(2);
		expect(created.height).toBe(2.4);
	});

	it('keeps the pre-ML11b default when no horizon is supplied', () => {
		const empty = documentOf();
		const planned = planWallChain({
			baseline: empty,
			levelId: 'floor',
			capture: captureFor('ml11b-chain-g0'),
			points: [
				[0, 0],
				[4, 0],
			],
			close: false,
		});
		expect(planned.kind).toBe('success');
		if (planned.kind !== 'success') return;
		const created = planned.document.walls.find((entry) => entry.id === planned.createdWallIds[0])!;
		expect(created.height).toBe(WALL_AUTHORING_DEFAULT_HEIGHT);
		expect('baseOffset' in created).toBe(false);
	});

	it('refuses a base outside the authored envelope and zero headroom', () => {
		const empty = documentOf();
		const tooHigh = planWallChain({
			baseline: empty,
			levelId: 'floor',
			capture: captureFor('ml11b-chain-high'),
			points: [
				[0, 0],
				[4, 0],
			],
			close: false,
			baseOffset: 1000.5,
		});
		expect(tooHigh.kind).toBe('rejected');
		const noHeadroom = planWallChain({
			baseline: empty,
			levelId: 'floor',
			capture: captureFor('ml11b-chain-zero'),
			points: [
				[0, 0],
				[4, 0],
			],
			close: false,
			baseOffset: 2,
			maxHeight: 0,
		});
		expect(noHeadroom.kind).toBe('rejected');
		if (noHeadroom.kind === 'rejected')
			expect(noHeadroom.rejection.code).toBe('dimension_out_of_range');
	});

	it('creates a single segment at the same horizon', () => {
		const empty = documentOf();
		const planned = planWallSegment({
			baseline: empty,
			start: [0, 0],
			end: [4, 0],
			levelId: 'floor',
			capture: captureFor('ml11b-segment'),
			baseOffset: 2,
			maxHeight: 1.8,
		});
		expect(planned.kind).toBe('success');
		if (planned.kind !== 'success') return;
		const created = planned.document.walls.find((entry) => entry.id === planned.createdWallIds[0])!;
		expect(created.baseOffset).toBe(2);
		expect(created.height).toBe(1.8);
	});
});

function line(id: string, from: LayoutVec2, to: LayoutVec2, spec: WallSpec = {}) {
	return {
		junctions: [junction(`${id}-a`, from), junction(`${id}-b`, to)],
		wall: wall(id, `${id}-a`, `${id}-b`, spec),
	};
}
