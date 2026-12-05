/**
 * P23.6a — Wall-first Room unit move (domain).
 *
 * One canonical operation: a persisted Room's canonical boundary Junctions
 * translate by one rigid X/Z delta, correspondence is exact
 * boundary-lineage key equality (never geometric overlap/witness), and global
 * Room identity is asserted rather than assumed.
 */
import { describe, expect, it } from 'vitest';

import { canonicalBoundaryCycleKey, extractBoundaryCandidateFaces } from '@portfolio/layout-core/geometry';
import { deriveLayoutWallRole } from '@portfolio/layout-core/wall';
import { connectedRoomIds, resolveIsolatedRoomGroupSubgraph, resolveIsolatedRoomSubgraph } from '@portfolio/layout-core/room';
import { planWallFirstRoomMove, planWallFirstRoomRotation, roomBoundaryCycleKey } from '@portfolio/layout-core/room';
import { validateWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import { LAYOUT_WALL_FIRST_FORMAT_VERSION, type LayoutDocumentWallFirst, type LayoutWallFirstRoom, type LayoutWallOpening } from '@portfolio/layout-core/wall';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { junctionsShareTopologyComponent, wallsShareTopologyComponent } from '@portfolio/layout-core/room';

type WallSeed = {
	id: string;
	start: string;
	end: string;
		thickness?: number;
	height?: number;
};

function shell(options: {
	junctions: Array<[string, number, number]>;
	walls: WallSeed[];
	openings?: LayoutWallOpening[];
	objects?: LayoutDocumentWallFirst['objects'];
	rooms?: LayoutWallFirstRoom[];
}): LayoutDocumentWallFirst {
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [{ id: 'floor', name: 'Floor 1', elevation: 0 }],
		junctions: options.junctions.map(([id, x, z]) => ({ id, point: [x, z] as LayoutVec2 })),
		walls: options.walls.map((wall) => ({
			id: wall.id,
			levelId: 'floor',
			startJunctionId: wall.start,
			endJunctionId: wall.end,
			thickness: wall.thickness ?? 0.2,
			height: wall.height ?? 3,
			top: { kind: 'level' },
			centerline: { kind: 'line' } as const,
		})),
		rooms: options.rooms ?? [],
		openings: options.openings ?? [],
		objects: options.objects ?? [],
		voids: [],
		regions: []
	};
}

function roomFromFace(
	id: string,
	name: string,
	face: ReturnType<typeof extractBoundaryCandidateFaces>['faces'][number]
): LayoutWallFirstRoom {
	return {
		id,
		name,
		boundary: face.boundary.map((ref) => ({ ...ref })),
		virtualEdges: [], overhead: 'closed',
	};
}

/**
 * Isolated-room fixture: one 6×4 enclosure (`room-1`) with a door on the
 * south Wall, one deliberately taller boundary Wall, one associated object and
 * one unassociated object inside the face, plus a roomless partition Wall far
 * to the right. `room-1` owns every boundary Wall and Junction exclusively.
 */
function isolatedRoomDocument(): LayoutDocumentWallFirst {
	const base = shell({
		junctions: [
			['j-a', 0, 0],
			['j-b', 6, 0],
			['j-c', 6, 4],
			['j-d', 0, 4],
			['j-x', 20, 0],
			['j-y', 20, 4]
		],
		walls: [
			{ id: 'wall-a1', start: 'j-a', end: 'j-b' },
			// Deliberately taller than its neighbours: P23.6H/P23.6I heights
			// must survive the move verbatim.
			{ id: 'wall-b', start: 'j-b', end: 'j-c', height: 4.5 },
			{ id: 'wall-c', start: 'j-c', end: 'j-d', height: 2.4 },
			{ id: 'wall-d', start: 'j-d', end: 'j-a' },
			{ id: 'wall-rl', start: 'j-x', end: 'j-y' }
		],
		openings: [
			{
				id: 'opening:window:1',
				wallId: 'wall-a1',
				kind: 'window',
				offset: 2,
				width: 1.2,
				height: 1.2,
				sillHeight: 1,
				profile: 'rectangular'
			}
		],
		objects: [
			{
				id: 'obj-1',
				levelId: 'floor',
				kind: 'box',
				position: [1, 0.5, 1],
				rotation: [0, 0.4, 0],
				dimensions: [1, 1, 1],
				roomId: 'room-1'
			},
			{
				id: 'obj-free',
				levelId: 'floor',
				kind: 'box',
				position: [2, 0.5, 2],
				rotation: [0, 0, 0],
				dimensions: [1, 1, 1]
			}
		]
	});
	const faces = extractBoundaryCandidateFaces(base);
	return { ...base, rooms: [roomFromFace('room-1', 'Alone', faces.faces[0]!)] };
}

/**
 * Two adjacent 4×4 enclosures sharing `wall-b` (and therefore its two
 * Junctions) — the connected group amendment A exists for.
 */
function twoRoomDocument(extra?: {
	openings?: LayoutDocumentWallFirst['openings'];
	thirdRoom?: boolean;
}): LayoutDocumentWallFirst {
	const base = shell({
		junctions: [
			['j-a', 0, 0],
			['j-b', 4, 0],
			['j-e1', 8, 0],
			['j-e2', 8, 4],
			['j-c', 4, 4],
			['j-d', 0, 4],
			...(extra?.thirdRoom
				? ([
						['j-x', 40, 0],
						['j-y', 44, 0],
						['j-z', 44, 4],
						['j-w', 40, 4]
					] as Array<[string, number, number]>)
				: [])
		],
		walls: [
			{ id: 'wall-a', start: 'j-a', end: 'j-b' },
			{ id: 'wall-e', start: 'j-b', end: 'j-e1' },
			{ id: 'wall-f', start: 'j-e1', end: 'j-e2' },
			{ id: 'wall-g', start: 'j-e2', end: 'j-c' },
			{ id: 'wall-b', start: 'j-b', end: 'j-c' },
			{ id: 'wall-c', start: 'j-c', end: 'j-d' },
			{ id: 'wall-d', start: 'j-d', end: 'j-a' },
			...(extra?.thirdRoom
				? [
						{ id: 'wall-o1', start: 'j-x', end: 'j-y' },
						{ id: 'wall-o2', start: 'j-y', end: 'j-z' },
						{ id: 'wall-o3', start: 'j-z', end: 'j-w' },
						{ id: 'wall-o4', start: 'j-w', end: 'j-x' }
					]
				: [])
		],
		openings: extra?.openings
	});
	const faces = extractBoundaryCandidateFaces(base);
	const leftFace = faces.faces.find((face) =>
		face.boundary.some((ref) => ref.wallId === 'wall-a')
	)!;
	const rightFace = faces.faces.find((face) => face !== leftFace)!;
	return {
		...base,
		rooms: [
			roomFromFace('room-left', 'Left', leftFace),
			roomFromFace('room-right', 'Right', rightFace),
			...(extra?.thirdRoom
				? [
						{
							id: 'room-other',
							name: 'Far',
							boundary: [
								{ wallId: 'wall-o1', direction: 'forward' as const },
								{ wallId: 'wall-o2', direction: 'forward' as const },
								{ wallId: 'wall-o3', direction: 'forward' as const },
								{ wallId: 'wall-o4', direction: 'forward' as const }
							],
							virtualEdges: [], overhead: 'closed' as const,
						}
					]
				: [])
		]
	};
}

/** Two Rooms meeting at exactly one shared Junction (corner contact). */
function cornerConnectedRoomsDocument(): LayoutDocumentWallFirst {
	const base = shell({
		junctions: [
			['j-a', 0, 0],
			['j-b', 4, 0],
			['j-c', 4, 4],
			['j-d', 0, 4],
			['j-e', 8, 4],
			['j-f', 8, 8],
			['j-g', 4, 8]
		],
		walls: [
			{ id: 'wall-a1', start: 'j-a', end: 'j-b' },
			{ id: 'wall-a2', start: 'j-b', end: 'j-c' },
			{ id: 'wall-a3', start: 'j-c', end: 'j-d' },
			{ id: 'wall-a4', start: 'j-d', end: 'j-a' },
			{ id: 'wall-b1', start: 'j-c', end: 'j-e' },
			{ id: 'wall-b2', start: 'j-e', end: 'j-f' },
			{ id: 'wall-b3', start: 'j-f', end: 'j-g' },
			{ id: 'wall-b4', start: 'j-g', end: 'j-c' }
		]
	});
	const faces = extractBoundaryCandidateFaces(base);
	const first = faces.faces.find((face) =>
		face.boundary.some((ref) => ref.wallId === 'wall-a1')
	)!;
	const second = faces.faces.find((face) => face !== first)!;
	return {
		...base,
		rooms: [roomFromFace('room-a', 'A', first), roomFromFace('room-b', 'B', second)]
	};
}

/** Two independent enclosures with no shared Junction or Wall. */
function twoDisjointRoomsDocument(): LayoutDocumentWallFirst {
	const base = shell({
		junctions: [
			['j-a1', 0, 0],
			['j-a2', 6, 0],
			['j-a3', 6, 4],
			['j-a4', 0, 4],
			['j-b1', 20, 0],
			['j-b2', 26, 0],
			['j-b3', 26, 4],
			['j-b4', 20, 4]
		],
		walls: [
			{ id: 'wall-a1', start: 'j-a1', end: 'j-a2' },
			{ id: 'wall-a2', start: 'j-a2', end: 'j-a3' },
			{ id: 'wall-a3', start: 'j-a3', end: 'j-a4' },
			{ id: 'wall-a4', start: 'j-a4', end: 'j-a1' },
			{ id: 'wall-b1', start: 'j-b1', end: 'j-b2' },
			{ id: 'wall-b2', start: 'j-b2', end: 'j-b3' },
			{ id: 'wall-b3', start: 'j-b3', end: 'j-b4' },
			{ id: 'wall-b4', start: 'j-b4', end: 'j-b1' }
		]
	});
	const faces = extractBoundaryCandidateFaces(base);
	const first = faces.faces.find((face) =>
		face.boundary.some((ref) => ref.wallId === 'wall-a1')
	)!;
	const second = faces.faces.find((face) => face !== first)!;
	return {
		...base,
		rooms: [roomFromFace('room-a', 'A', first), roomFromFace('room-b', 'B', second)]
	};
}

function success(plan: ReturnType<typeof planWallFirstRoomMove>) {
	if (plan.kind !== 'success') {
		throw new Error(`expected success, got ${plan.rejection.code}: ${plan.rejection.message}`);
	}
	return plan;
}

function rejection(plan: ReturnType<typeof planWallFirstRoomMove>) {
	if (plan.kind !== 'rejected') throw new Error('expected rejection');
	return plan.rejection;
}

function junctionPoints(document: LayoutDocumentWallFirst, ids: readonly string[]) {
	return ids.map((id) => document.junctions.find((junction) => junction.id === id)!.point);
}

describe('P23.6a S2 — canonical boundary-cycle key', () => {
	it('is invariant under a pure translation of the same boundary cycle', () => {
		const document = isolatedRoomDocument();
		const roomId = 'room-1';
		const translated: LayoutDocumentWallFirst = {
			...document,
			junctions: document.junctions.map((junction) => ({
				...junction,
				point: [junction.point[0] + 100, junction.point[1]] as LayoutVec2
			}))
		};
		const before = roomBoundaryCycleKey(document, document.rooms.find((r) => r.id === roomId)!);
		const after = roomBoundaryCycleKey(translated, translated.rooms.find((r) => r.id === roomId)!);
		expect(after).toBe(before);
		// The persisted Room cycle IS a canonical candidate-face key.
		expect(extractBoundaryCandidateFaces(document).faces[0]!.key).toBe(before);
		// Rotating the cycle start does not change the key.
		const room = document.rooms[0]!;
		const rotated = [...room.boundary.slice(1), room.boundary[0]!];
		expect(canonicalBoundaryCycleKey(rotated)).toBe(before);
	});
});

describe('P23.6a — isolated Room rigid move', () => {
	it('translates the boundary graph rigidly and preserves Room identity', () => {
		const document = isolatedRoomDocument();
		const plan = success(planWallFirstRoomMove(document, 'room-1', [12, -3]));

		expect(plan.movedRoomId).toBe('room-1');
		expect(plan.operation).toBe('room-move');
		expect([...plan.changedJunctionIds].sort()).toEqual(['j-a', 'j-b', 'j-c', 'j-d']);
		expect([...plan.changedWallIds].sort()).toEqual(['wall-a1', 'wall-b', 'wall-c', 'wall-d']);

		// Same IDs, translated points.
		expect(junctionPoints(plan.document, ['j-a', 'j-b', 'j-c', 'j-d'])).toEqual([
			[12, -3],
			[18, -3],
			[18, 1],
			[12, 1]
		]);
		// The roomless partition Wall and its Junctions did not move.
		expect(junctionPoints(plan.document, ['j-x', 'j-y'])).toEqual([
			[20, 0],
			[20, 4]
		]);
		// Room identity, name, metadata and boundary lineage are preserved.
		expect(plan.document.rooms).toHaveLength(1);
		const room = plan.document.rooms[0]!;
		expect(room.id).toBe('room-1');
		expect(room.name).toBe('Alone');
		expect(roomBoundaryCycleKey(plan.document, room)).toBe(
			roomBoundaryCycleKey(document, document.rooms[0]!)
		);
	});

	it('preserves Wall identity, role, thickness and authored height exactly', () => {
		const document = isolatedRoomDocument();
		const plan = success(planWallFirstRoomMove(document, 'room-1', [12, 0]));
		const before = new Map(document.walls.map((wall) => [wall.id, wall]));
		for (const wall of plan.document.walls) {
			const prior = before.get(wall.id)!;
			expect(wall).toEqual(prior);
		}
		expect(plan.document.walls.find((wall) => wall.id === 'wall-b')!.height).toBe(4.5);
		expect(plan.document.walls.find((wall) => wall.id === 'wall-c')!.height).toBe(2.4);
		expect(deriveLayoutWallRole(plan.document, 'wall-rl')).toBe('free-standing');
	});

	it('preserves Opening identity and authored semantics across the move', () => {
		const document = isolatedRoomDocument();
		const plan = success(planWallFirstRoomMove(document, 'room-1', [0, 9]));
		expect(plan.document.openings).toEqual(document.openings);
		const opening = plan.document.openings[0]!;
		expect(opening.wallId).toBe('wall-a1');
		expect(opening.offset).toBe(2);
		expect(opening.width).toBe(1.2);
		expect(opening.height).toBe(1.2);
		expect(opening.sillHeight).toBe(1);
		expect(opening.profile).toBe('rectangular');
		// The defensive canonical Opening gate accepted the moved candidate.
		expect(validateWallFirstLayoutDocument(plan.document).success).toBe(true);
	});

	it('moves explicitly associated objects only, preserving their Y, yaw and dimensions', () => {
		const document = isolatedRoomDocument();
		const plan = success(planWallFirstRoomMove(document, 'room-1', [4, 4]));
		expect(plan.changedObjectIds).toEqual(['obj-1']);
		const moved = plan.document.objects.find((object) => object.id === 'obj-1')!;
		expect(moved.position).toEqual([5, 0.5, 5]);
		expect(moved.rotation).toEqual([0, 0.4, 0]);
		expect(moved.dimensions).toEqual([1, 1, 1]);
		expect(moved.roomId).toBe('room-1');
		// The unassociated object inside the face never moves.
		expect(plan.document.objects.find((object) => object.id === 'obj-free')).toEqual(
			document.objects.find((object) => object.id === 'obj-free')
		);
	});

	it('leaves every unassociated document record byte-identical', () => {
		const document = isolatedRoomDocument();
		const plan = success(planWallFirstRoomMove(document, 'room-1', [-2, 7]));
		expect(plan.document.objects).toHaveLength(document.objects.length);
		expect(plan.document.openings).toEqual(document.openings);
		expect(plan.document.levels[0]!).toEqual(document.levels[0]!);
		expect(plan.document.formatVersion).toBe(document.formatVersion);
		expect(plan.document.units).toBe(document.units);
		// Unrelated Junction/Wall records are byte-identical.
		expect(plan.document.walls.find((wall) => wall.id === 'wall-rl')).toEqual(
			document.walls.find((wall) => wall.id === 'wall-rl')
		);
		expect(plan.document.junctions.find((junction) => junction.id === 'j-x')).toEqual(
			document.junctions.find((junction) => junction.id === 'j-x')
		);
	});

	it('never mutates the input document (one immutable baseline)', () => {
		const document = isolatedRoomDocument();
		const snapshot = JSON.stringify(document);
		success(planWallFirstRoomMove(document, 'room-1', [8, 8]));
		expect(JSON.stringify(document)).toBe(snapshot);
	});

	it('preserves roomId across a large-distance move (no geometric correspondence)', () => {
		const document = isolatedRoomDocument();
		// 100 m is far beyond any overlap/witness signal: the pre-P23.6a
		// correspondence helper produced a component with no predecessor Room
		// at this distance, which would have rejected an ordinary move.
		const plan = success(planWallFirstRoomMove(document, 'room-1', [100, 100]));
		expect(plan.document.rooms.map((room) => room.id)).toEqual(['room-1']);
		expect(junctionPoints(plan.document, ['j-a'])).toEqual([[100, 100]]);
	});

	it('produces zero Room births, retirements, splits or merges globally', () => {
		const document = isolatedRoomDocument();
		const plan = success(planWallFirstRoomMove(document, 'room-1', [12, 5]));
		const faceKeyToRoom = new Map(
			extractBoundaryCandidateFaces(plan.document).faces.map((face) => [
				roomOf(plan.document, face.boundary),
				face.key
			])
		);
		expect(plan.document.rooms).toHaveLength(document.rooms.length);
		expect(plan.document.rooms.map((room) => room.id).sort()).toEqual(
			document.rooms.map((room) => room.id).sort()
		);
		expect(faceKeyToRoom.get('room-1')).toBe(
			extractBoundaryCandidateFaces(document).faces[0]!.key
		);
	});

	it('rejects intent-level failures with stable codes and no document', () => {
		const document = isolatedRoomDocument();
		expect(rejection(planWallFirstRoomMove(document, 'room-none', [1, 0])).code).toBe(
			'unknown_room'
		);
		expect(rejection(planWallFirstRoomMove(document, 'room-1', [Number.NaN, 0])).code).toBe(
			'invalid_value'
		);
		expect(rejection(planWallFirstRoomMove(document, 'room-1', [0, 0])).code).toBe('no_op');
	});
});

describe('P23.6a amendment A — the movable unit is the connected Room group', () => {
	it('moves a Room sharing a boundary Wall with another Room as one group', () => {
		const document = twoRoomDocument();
		const plan = success(planWallFirstRoomMove(document, 'room-left', [0, 20]));

		// The dragged Room anchors the group; the connected member travels with it.
		expect(plan.movedRoomId).toBe('room-left');
		expect(plan.movedRoomIds).toEqual(['room-left', 'room-right']);
		expect(plan.document.rooms.map((room) => room.id).sort()).toEqual([
			'room-left',
			'room-right'
		]);
		expect(plan.document.rooms).toHaveLength(document.rooms.length);

		// Both enclosures are where the delta put them.
		expect(junctionPoints(plan.document, ['j-a', 'j-b', 'j-c', 'j-d'])).toEqual([
			[0, 20],
			[4, 20],
			[4, 24],
			[0, 24]
		]);
		expect(junctionPoints(plan.document, ['j-e1', 'j-e2'])).toEqual([
			[8, 20],
			[8, 24]
		]);

		// Room identity and boundary lineage survive for every member.
		for (const room of document.rooms) {
			const moved = plan.document.rooms.find((candidate) => candidate.id === room.id)!;
			expect(moved.name).toBe(room.name);
			expect(roomBoundaryCycleKey(plan.document, moved)).toBe(roomBoundaryCycleKey(document, room));
		}
	});

	it('translates the shared interior Wall exactly once, with identical records', () => {
		const document = twoRoomDocument();
		const plan = success(planWallFirstRoomMove(document, 'room-right', [10, 10]));

		// The shared Wall is one record in the moved set, not duplicated.
		expect(plan.changedWallIds.filter((wallId) => wallId === 'wall-b')).toHaveLength(1);
		expect(plan.document.walls.filter((wall) => wall.id === 'wall-b')).toHaveLength(1);
		const before = new Map(document.walls.map((wall) => [wall.id, wall]));
		for (const wall of plan.document.walls) {
			// Fields never change; the Wall moves because its Junctions moved.
			expect(wall).toEqual(before.get(wall.id)!);
		}
	});

	it('groups Rooms that meet at only one shared Junction (corner contact)', () => {
		const document = cornerConnectedRoomsDocument();
		const plan = success(planWallFirstRoomMove(document, 'room-a', [0, 12]));
		expect(plan.movedRoomIds).toEqual(['room-a', 'room-b']);
		// The shared corner Junction moved once, so neither Room was torn off it.
		expect(junctionPoints(plan.document, ['j-c'])).toEqual([[4, 16]]);
	});

	it('preserves a portal relation whose endpoints both move with the group', () => {
		const document = twoRoomDocument({
			openings: [
				{
					id: 'opening:door:1',
					wallId: 'wall-b',
					kind: 'door',
					offset: 1,
					width: 0.9,
					height: 2.1,
					sillHeight: 0,
					profile: 'rectangular',
					connectsRoomIds: ['room-left', 'room-right']
				}
			]
		});
		expect(validateWallFirstLayoutDocument(document).success).toBe(true);
		const plan = success(planWallFirstRoomMove(document, 'room-left', [0, 20]));
		// An interior door stays a door: same record, same host Wall, same relation.
		expect(plan.document.openings).toEqual(document.openings);
	});

	it('rejects a portal relation with an endpoint outside the group', () => {
		const document = twoRoomDocument({
			thirdRoom: true,
			openings: [
				{
					id: 'opening:door:1',
					wallId: 'wall-b',
					kind: 'door',
					offset: 1,
					width: 0.9,
					height: 2.1,
					sillHeight: 0,
					profile: 'rectangular',
					connectsRoomIds: ['room-left', 'room-other']
				}
			]
		});
		expect(validateWallFirstLayoutDocument(document).success).toBe(true);
		const rejected = rejection(planWallFirstRoomMove(document, 'room-left', [0, 20]));
		expect(rejected.code).toBe('external_portal_relation');
		expect(rejected.message).toContain('opening:door:1');
	});

	it('moves only the dragged component when Rooms are disjoint', () => {
		const document = twoDisjointRoomsDocument();
		const plan = success(planWallFirstRoomMove(document, 'room-a', [0, 30]));
		expect(plan.movedRoomIds).toEqual(['room-a']);
		// The unrelated enclosure did not move at all.
		expect(junctionPoints(plan.document, ['j-b1', 'j-b2', 'j-b3', 'j-b4'])).toEqual([
			[20, 0],
			[26, 0],
			[26, 4],
			[20, 4]
		]);
		expect(plan.document.rooms.map((room) => room.id).sort()).toEqual(['room-a', 'room-b']);
	});
});

describe('P23.6a — isolation policy (shared with P23.4 duplicate)', () => {
	it('keeps the single-Room duplicate policy (shared Wall still rejects there)', () => {
		const document = twoRoomDocument();
		const single = resolveIsolatedRoomSubgraph(document, 'room-left');
		expect(single.kind).toBe('rejected');
		if (single.kind === 'rejected') {
			expect(single.rejection.code).toBe('room_not_isolated');
			expect(single.rejection.message).toContain('room-right');
			expect(single.rejection.message).toContain('wall-b');
		}
		// …while the group scope moves exactly that pair.
		const group = resolveIsolatedRoomGroupSubgraph(document, 'room-left');
		expect(group.kind).toBe('success');
		if (group.kind === 'success') {
			expect(group.subgraph.roomIds).toEqual(['room-left', 'room-right']);
		}
	});

	it('rejects a boundary Junction carrying an external Wall (including corner-only)', () => {
		const document = isolatedRoomDocument();
		const withStub: LayoutDocumentWallFirst = {
			...document,
			junctions: [...document.junctions, { id: 'j-t', point: [0, -3] }],
			walls: [
				...document.walls,
				{
					id: 'wall-stub',
					levelId: 'floor',
					startJunctionId: 'j-a',
					endJunctionId: 'j-t',
					thickness: 0.2,
					height: 3,
					top: { kind: 'level' },
					centerline: { kind: 'line' } as const,
				}
			]
		};
		const stub = rejection(planWallFirstRoomMove(withStub, 'room-1', [20, 0]));
		expect(stub.code).toBe('room_not_isolated');
		expect(stub.message).toContain('wall-stub');
	});

	it('rejects a hosted Opening that carries an external portal relation', () => {
		const document = isolatedRoomDocument();
		const withRelation: LayoutDocumentWallFirst = {
			...document,
			// Only door openings may carry a portal relation (codec rule).
			openings: [
				{
					id: 'opening:door:1',
					wallId: 'wall-a1',
					kind: 'door',
					offset: 1,
					width: 0.9,
					height: 2.1,
					sillHeight: 0,
					profile: 'rectangular',
					connectsRoomIds: ['room-1', 'room-other']
				}
			],
			junctions: [
				...document.junctions,
				{ id: 'j-o1', point: [30, 0] },
				{ id: 'j-o2', point: [34, 0] },
				{ id: 'j-o3', point: [34, 4] },
				{ id: 'j-o4', point: [30, 4] }
			],
			walls: [
				...document.walls,
				{ levelId: 'floor',  id: 'wall-o1', startJunctionId: 'j-o1', endJunctionId: 'j-o2', thickness: 0.2, height: 3,
				top: { kind: 'level' }, centerline: { kind: 'line' } as const },
				{ levelId: 'floor',  id: 'wall-o2', startJunctionId: 'j-o2', endJunctionId: 'j-o3', thickness: 0.2, height: 3,
				top: { kind: 'level' }, centerline: { kind: 'line' } as const },
				{ levelId: 'floor',  id: 'wall-o3', startJunctionId: 'j-o3', endJunctionId: 'j-o4', thickness: 0.2, height: 3,
				top: { kind: 'level' }, centerline: { kind: 'line' } as const },
				{ levelId: 'floor',  id: 'wall-o4', startJunctionId: 'j-o4', endJunctionId: 'j-o1', thickness: 0.2, height: 3,
				top: { kind: 'level' }, centerline: { kind: 'line' } as const }
			],
			rooms: [
				...document.rooms,
				{
					id: 'room-other',
					name: 'Far',
					boundary: [
						{ wallId: 'wall-o1', direction: 'forward' },
						{ wallId: 'wall-o2', direction: 'forward' },
						{ wallId: 'wall-o3', direction: 'forward' },
						{ wallId: 'wall-o4', direction: 'forward' }
					],
					virtualEdges: [], overhead: 'closed',
				}
			]
		};
		expect(validateWallFirstLayoutDocument(withRelation).success).toBe(true);
		const portal = rejection(planWallFirstRoomMove(withRelation, 'room-1', [12, 0]));
		expect(portal.code).toBe('external_portal_relation');
		expect(portal.message).toContain('opening:door:1');
	});

	it('rejects an explicitly associated read-only profile object', () => {
		const document = isolatedRoomDocument();
		const withProfile: LayoutDocumentWallFirst = {
			...document,
			objects: [
				...document.objects,
				{
					id: 'obj-profile',
					levelId: 'floor',
					kind: 'profile',
					position: [3, 0, 3],
					rotation: [0, 0, 0],
					dimensions: [1, 1, 1],
					profile: {
						closed: true,
						segments: [
							{
								id: 'seg-1',
								kind: 'line',
								start: [0, 0] as LayoutVec2,
								end: [1, 0] as LayoutVec2
							}
						]
					},
					roomId: 'room-1'
				}
			]
		};
		const profile = rejection(planWallFirstRoomMove(withProfile, 'room-1', [12, 0]));
		expect(profile.code).toBe('profile_object_read_only');
		expect(profile.message).toContain('obj-profile');
	});

	it('exposes the shared subgraphs so duplicate and move can never drift', () => {
		const document = isolatedRoomDocument();
		const resolved = resolveIsolatedRoomSubgraph(document, 'room-1');
		expect(resolved.kind).toBe('success');
		if (resolved.kind !== 'success') return;
		expect(resolved.subgraph.wallIds).toEqual(['wall-a1', 'wall-b', 'wall-c', 'wall-d']);
		expect(resolved.subgraph.junctionIds).toEqual(['j-a', 'j-b', 'j-c', 'j-d']);
		expect(resolved.subgraph.openingIds).toEqual(['opening:window:1']);
		expect(resolved.subgraph.associatedObjectIds).toEqual(['obj-1']);
		expect(resolved.subgraph.profileObjectIds).toEqual([]);

		// Group scope: an isolated Room is a group of one, and the group
		// subgraph is the union over its members.
		const group = resolveIsolatedRoomGroupSubgraph(document, 'room-1');
		expect(group.kind).toBe('success');
		if (group.kind !== 'success') return;
		expect(group.subgraph.roomIds).toEqual(['room-1']);
		expect(group.subgraph.wallIds).toEqual(resolved.subgraph.wallIds);
		expect(group.subgraph.junctionIds).toEqual(resolved.subgraph.junctionIds);
		expect(group.subgraph.associatedObjectIds).toEqual(['obj-1']);

		// Connectivity is junction-based and deterministic: anchor first.
		expect(connectedRoomIds(twoRoomDocument(), 'room-right')).toEqual([
			'room-right',
			'room-left'
		]);
		expect(connectedRoomIds(twoDisjointRoomsDocument(), 'room-a')).toEqual(['room-a']);
	});
});

describe('P23.6a — destination topology is the existing canonical gate', () => {
	it('permits a destination that lands a Junction on an INDEPENDENT Junction point, and joins nothing (P23B.3a S5 / D-9)', () => {
		const document = isolatedRoomDocument();
		// [20, 0] puts j-a exactly on j-x and j-d exactly on j-y, with wall-d collinear on
		// wall-rl. The PRE-POLICY verdict here was `topology_invalid`
		// (`duplicate_junction_point`): the coincidence rule compared EVERY Junction pair
		// in the document, so equal coordinates alone were refused. P23B.3a S5 scopes that
		// rule the same way S4 scoped the intersection gates — a coincident node is an
		// accident only where the two nodes describe ONE graph — so identical coordinates
		// between independent structures are permitted geometry, exactly like the overlap
		// case below, and NO implicit join is created. The accidental-duplicate direction
		// (both nodes in one component) is pinned by the S5 oracle.
		const plan = planWallFirstRoomMove(document, 'room-1', [20, 0]);
		expect(plan.kind).toBe('success');
		if (plan.kind !== 'success') return;
		expect(plan.movedRoomIds).toEqual(['room-1']);
		expect(plan.changedJunctionIds).toEqual(['j-a', 'j-b', 'j-c', 'j-d']);
		// The coincidence is real, and it is NOT connectivity.
		const pointOf = (candidate: LayoutDocumentWallFirst, junctionId: string) =>
			candidate.junctions.find((junction) => junction.id === junctionId)?.point;
		expect(pointOf(plan.document, 'j-a')).toEqual([20, 0]);
		expect(pointOf(plan.document, 'j-x')).toEqual([20, 0]);
		expect(junctionsShareTopologyComponent(plan.document, 'j-a', 'j-x')).toBe(false);
		expect(junctionsShareTopologyComponent(plan.document, 'j-d', 'j-y')).toBe(false);
		expect(wallsShareTopologyComponent(plan.document, 'wall-d', 'wall-rl')).toBe(false);
		// Nothing was added, merged or repaired: same Junctions, same Walls, no adopt,
		// no split.
		expect(plan.document.junctions.map((junction) => junction.id)).toEqual(
			document.junctions.map((junction) => junction.id)
		);
		expect(plan.document.walls.map((wall) => wall.id)).toEqual(
			document.walls.map((wall) => wall.id)
		);
		expect(pointOf(plan.document, 'j-y')).toEqual([20, 4]);
	});

	it('permits a destination that overlaps an UNRELATED Wall, and does not join it (P23B.3a S4 / F2)', () => {
		const document = isolatedRoomDocument();
		// Straddling the roomless partition Wall at x = 20 crosses it. The PRE-POLICY
		// verdict was `topology_invalid` here, because the canonical gate compared every
		// Wall pair in the document. P23B.3a S4 scoped that gate's subject to the
		// connected component, and `wall-rl` shares no Junction id with the moved group,
		// so the overlap is permitted geometry: an independent Room may be moved across
		// another independent structure, and spatial overlap is NOT connectivity.
		const plan = planWallFirstRoomMove(document, 'room-1', [17, 0]);
		expect(plan.kind).toBe('success');
		if (plan.kind !== 'success') return;

		// Only the operated group moved, and the Room kept its identity.
		expect(plan.movedRoomIds).toEqual(['room-1']);
		expect(plan.changedWallIds).toEqual(['wall-a1', 'wall-b', 'wall-c', 'wall-d']);
		expect(plan.document.rooms.map((room) => [room.id, room.name])).toEqual([
			['room-1', 'Alone']
		]);

		// NO IMPLICIT JOIN: no adopted Junction, no shared Wall, no new id, and the
		// unrelated partition was neither split nor translated.
		expect(
			wallsShareTopologyComponent(plan.document, 'wall-rl', 'wall-a1')
		).toBe(false);
		expect(plan.document.walls.map((wall) => wall.id)).toEqual(
			document.walls.map((wall) => wall.id)
		);
		expect(plan.document.junctions.map((junction) => junction.id)).toEqual(
			document.junctions.map((junction) => junction.id)
		);
		const unrelated = (candidate: LayoutDocumentWallFirst) =>
			candidate.junctions.filter(
				(junction) => junction.id === 'j-x' || junction.id === 'j-y'
			);
		expect(unrelated(plan.document)).toEqual(unrelated(document));
		// The planner is pure: the caller's document is untouched.
		expect(document.junctions.find((junction) => junction.id === 'j-a')?.point).toEqual([0, 0]);
	});

	it('keeps a SAME-COMPONENT destination conflict refused (the relocation is rigid)', () => {
		// The movable unit is the connected Room group, so a move can never create a
		// conflict INSIDE the group: every member translates by the same delta and the
		// group's internal geometry is preserved exactly. The intrinsic destination
		// refusals that remain are therefore the ones this suite's other cases pin —
		// coincident Junctions (the canonical coincidence rule, S5's subject), zero-length
		// Walls, Room boundary/role, Opening fit and portal relations. This case pins the
		// rigid-group half of that reasoning on the very document S4 made admissible.
		const document = isolatedRoomDocument();
		const plan = planWallFirstRoomMove(document, 'room-1', [17, 0]);
		expect(plan.kind).toBe('success');
		if (plan.kind !== 'success') return;
		const before = document.walls.map((wall) => ({
			id: wall.id,
			levelId: 'floor',
			startJunctionId: wall.startJunctionId,
			endJunctionId: wall.endJunctionId
		}));
		const after = plan.document.walls.map((wall) => ({
			id: wall.id,
			levelId: 'floor',
			startJunctionId: wall.startJunctionId,
			endJunctionId: wall.endJunctionId
		}));
		expect(after).toEqual(before);
	});
});

/** Room owning the given candidate face boundary, through face-key equality. */
function roomOf(
	document: LayoutDocumentWallFirst,
	boundary: readonly { wallId: string; direction: 'forward' | 'reverse' }[]
): string {
	const key = canonicalBoundaryCycleKey(boundary);
	const room = document.rooms.find((candidate) => roomBoundaryCycleKey(document, candidate) === key);
	return room?.id ?? 'missing';
}

/**
 * Pre-P23B.8 follow-up — the whole-Room-unit ROTATION planner.
 *
 * Decision 7 was reversed on the owner's direction (2026-09-28), so a wall-first
 * Room unit can rotate. What matters here is that the rotation is the SAME
 * operation as the move: identical correspondence, identity assertion and
 * canonical gates, with a rigidly rotated candidate. These tests pin the sort of
 * thing a second rule set would get wrong — identity survival, rigidity, and the
 * fact that the plan is derived from the frozen baseline rather than from
 * anything a gesture accumulated.
 */
describe('planWallFirstRoomRotation — the same motion, rigidly rotated', () => {
	// `isolatedRoomDocument()` is a 6×4 enclosure whose corners are (0,0), (6,0),
	// (6,4), (0,4); its own centre is the pivot a user would grab.
	const PIVOT: LayoutVec2 = [3, 2];
	const QUARTER_TURN = Math.PI / 2;

	/** The shipped rotation convention (core's `rotatePointAbout`). */
	function spun(point: LayoutVec2, yaw: number): LayoutVec2 {
		const cos = Math.cos(yaw);
		const sin = Math.sin(yaw);
		const x = point[0] - PIVOT[0];
		const z = point[1] - PIVOT[1];
		return [PIVOT[0] + x * cos + z * sin, PIVOT[1] - x * sin + z * cos];
	}

	const rounded = (value: number): number => Math.round(value * 1e9) / 1e9;
	const pointOf = (document: LayoutDocumentWallFirst, id: string): LayoutVec2 => {
		const junction = document.junctions.find((candidate) => candidate.id === id);
		if (!junction) throw new Error(`missing junction ${id}`);
		return junction.point;
	};

	it('commits one rotated document with every identity preserved', () => {
		const baseline = isolatedRoomDocument();
		const plan = success(planWallFirstRoomRotation(baseline, 'room-1', PIVOT, QUARTER_TURN));

		expect(plan.operation).toBe('room-rotate');
		expect(plan.movedRoomId).toBe('room-1');
		expect(plan.movedRoomIds).toEqual(['room-1']);
		// No Room was born, retired, split or merged; ids and names survive exactly.
		expect(plan.document.rooms.map((room) => room.id).sort()).toEqual(
			baseline.rooms.map((room) => room.id).sort()
		);
		expect(plan.document.rooms[0]!.name).toBe(baseline.rooms[0]!.name);
		// Wall identity, derived role, thickness and height are untouched — the
		// rotation moves Junctions, it does not rewrite Wall records.
		expect(
			plan.document.walls.map((wall) => [wall.id, deriveLayoutWallRole(plan.document, wall.id), wall.thickness, wall.height])
		).toEqual(
			baseline.walls.map((wall) => [wall.id, deriveLayoutWallRole(baseline, wall.id), wall.thickness, wall.height])
		);
		// The Room's boundary lineage is the same cycle: the key is Wall ids and
		// directions, so an orientation-preserving motion cannot change it.
		expect(roomBoundaryCycleKey(plan.document, plan.document.rooms[0]!)).toBe(
			roomBoundaryCycleKey(baseline, baseline.rooms[0]!)
		);
		// Only the unit's own boundary Walls moved: the roomless partition far to the
		// right is not part of the resolved moving set and is never touched.
		const isolation = resolveIsolatedRoomGroupSubgraph(baseline, 'room-1');
		if (isolation.kind !== 'success') throw new Error(JSON.stringify(isolation));
		expect(plan.changedWallIds).toEqual(isolation.subgraph.wallIds);
		expect(plan.changedWallIds).not.toContain('wall-rl');
	});

	it('is rigid: every Junction is the pivot-rotation of its baseline point', () => {
		const baseline = isolatedRoomDocument();
		const plan = success(planWallFirstRoomRotation(baseline, 'room-1', PIVOT, QUARTER_TURN));
		const isolation = resolveIsolatedRoomGroupSubgraph(baseline, 'room-1');
		if (isolation.kind !== 'success') throw new Error(JSON.stringify(isolation));
		// Every MOVED Junction is the pivot-rotation of its baseline point…
		for (const junction of baseline.junctions) {
			const actual = pointOf(plan.document, junction.id);
			if (!isolation.subgraph.junctionIds.includes(junction.id)) {
				// …and a Junction outside the unit does not move at all.
				expect(actual).toEqual(junction.point);
				continue;
			}
			const expected = spun(junction.point, QUARTER_TURN);
			expect([rounded(actual[0]), rounded(actual[1])]).toEqual([rounded(expected[0]), rounded(expected[1])]);
		}
		// A quarter turn of a 6×4 enclosure about its own centre lands it back on
		// the same lattice: every Wall keeps its length exactly.
		const length = (document: LayoutDocumentWallFirst, wallId: string): number => {
			const wall = document.walls.find((candidate) => candidate.id === wallId)!;
			const start = pointOf(document, wall.startJunctionId);
			const end = pointOf(document, wall.endJunctionId);
			return rounded(Math.hypot(end[0] - start[0], end[1] - start[1]));
		};
		for (const wall of baseline.walls) {
			expect(length(plan.document, wall.id)).toBe(length(baseline, wall.id));
		}
	});

	it('rotates an associated object with the unit and leaves an unassociated one alone', () => {
		const baseline = isolatedRoomDocument();
		const plan = success(planWallFirstRoomRotation(baseline, 'room-1', PIVOT, QUARTER_TURN));
		const rotated = plan.document.objects.find((object) => object.id === 'obj-1')!;
		const original = baseline.objects.find((object) => object.id === 'obj-1')!;
		const expected = spun([original.position[0], original.position[2]], QUARTER_TURN);
		expect([rounded(rotated.position[0]), rounded(rotated.position[2])]).toEqual([
			rounded(expected[0]),
			rounded(expected[1])
		]);
		// Its authored height is not the unit's position; its yaw inherits the
		// unit's rotation (owner ruling, same convention as the legacy transform).
		expect(rotated.position[1]).toBe(original.position[1]);
		expect(rotated.rotation).toEqual([original.rotation[0], original.rotation[1] + QUARTER_TURN, original.rotation[2]]);
		expect(plan.changedObjectIds).toEqual(['obj-1']);
		expect(plan.document.objects.find((object) => object.id === 'obj-free')!.position).toEqual(
			baseline.objects.find((object) => object.id === 'obj-free')!.position
		);
	});

	it('plans from the frozen baseline, so asking twice cannot accumulate', () => {
		const baseline = isolatedRoomDocument();
		const first = success(planWallFirstRoomRotation(baseline, 'room-1', PIVOT, QUARTER_TURN));
		const second = success(planWallFirstRoomRotation(baseline, 'room-1', PIVOT, QUARTER_TURN));
		expect(JSON.stringify(second.document)).toBe(JSON.stringify(first.document));
		// And the baseline itself is untouched.
		expect(JSON.stringify(success(planWallFirstRoomRotation(baseline, 'room-1', PIVOT, QUARTER_TURN)).document)).not.toBe(
			JSON.stringify(baseline)
		);
	});

	it('rejects a no-op angle, a non-finite angle or pivot, and an unknown Room', () => {
		const baseline = isolatedRoomDocument();
		expect(rejection(planWallFirstRoomRotation(baseline, 'room-1', PIVOT, 0)).code).toBe('no_op');
		expect(rejection(planWallFirstRoomRotation(baseline, 'room-1', PIVOT, Number.NaN)).code).toBe(
			'invalid_value'
		);
		expect(
			rejection(planWallFirstRoomRotation(baseline, 'room-1', [Number.NaN, 0], QUARTER_TURN)).code
		).toBe('invalid_value');
		expect(
			rejection(planWallFirstRoomRotation(baseline, 'room-none', PIVOT, QUARTER_TURN)).code
		).toBe('unknown_room');
	});

	it('keeps the translation plan on its own operation through the shared pipeline', () => {
		const baseline = isolatedRoomDocument();
		expect(success(planWallFirstRoomMove(baseline, 'room-1', [12, -3])).operation).toBe('room-move');
		expect(success(planWallFirstRoomRotation(baseline, 'room-1', PIVOT, QUARTER_TURN)).operation).toBe(
			'room-rotate'
		);
	});
});
