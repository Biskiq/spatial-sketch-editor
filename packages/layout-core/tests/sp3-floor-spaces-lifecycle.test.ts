/**
 * SP3 · the floor-backed Space lifecycle through the real planners (plan §8,
 * W6 rest, W11, W14 and the lineage rows of W13 as Layout states them).
 *
 * Retirement is one candidate (§8.1): the Space goes and every Object `roomId`
 * and door relation naming it is cleared with it; walled Rooms stay
 * byte-identical. Every refusal leaves the baseline untouched.
 */
import { describe, expect, it } from 'vitest';

import { setWorkObserver } from '@portfolio/layout-core/kernel';
import { planAddFloorAbove, validateLayoutDocument } from '@portfolio/layout-core/level';
import { planDuplicateRoom } from '@portfolio/layout-core/plan';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	planCreateTerrace,
	planDuplicateRegion,
	planMakeFloorSpace,
	planMoveRegion,
	planRemoveRegion,
	planSetRegionElevation,
	planWallFirstRoomMove,
	planWallFirstRoomRotation,
} from '@portfolio/layout-core/room';
import {
	planDeleteWall,
	planRemoveRoom,
	planRemoveSpace,
	planRoomMetadataUpdate,
	serializeWallFirstLayoutDocument,
	type LayoutDocument,
	type LayoutObject,
	type LayoutWallFirstRoom,
} from '@portfolio/layout-core/wall';
import { captureFor } from './__fixtures__/layout-id-capture';
import { box, slab, storey } from './__fixtures__/physical-surface-layout';

const TERRACE: LayoutWallFirstRoom = {
	id: 'terrace',
	name: 'Terrace',
	boundary: [],
	virtualEdges: [],
	overhead: 'open-to-sky',
	floorRegionId: 'terrace-floor',
};

const BENCH: LayoutObject = {
	id: 'bench',
	levelId: 'ground',
	kind: 'box',
	position: [16, 0.9, 2],
	rotation: [0, 0, 0],
	dimensions: [1, 1, 1],
	roomId: 'terrace',
};

/** A walled hall, a terrace slab with its Space, a bench on it and a door relating both. */
function terraceDocument(): LayoutDocument {
	const ground = storey('ground', 0, 3);
	const hall = ground.rooms[0]!;
	const wall = ground.walls.find((candidate) => candidate.id === hall.boundary[0]!.wallId)!;
	return {
		...ground,
		regions: [slab('terrace-floor', 'ground', 'floor', 0.3, box(14, 0, 20, 4), 0.1)],
		rooms: [...ground.rooms, TERRACE],
		objects: [BENCH, { ...BENCH, id: 'lamp', position: [2, 0.5, 2], roomId: hall.id }],
		openings: [
			{
				id: 'door',
				wallId: wall.id,
				kind: 'door',
				offset: 1,
				width: 0.9,
				height: 2.1,
				sillHeight: 0,
				profile: 'rectangular',
				connectsRoomIds: [hall.id, 'terrace'].sort() as [string, string],
			},
		],
	};
}

function bytes(document: LayoutDocument): string {
	return serializeWallFirstLayoutDocument(document);
}

function admitted(document: LayoutDocument) {
	const gate = validateLayoutDocument(document);
	expect(gate.success, JSON.stringify(gate.success ? [] : gate.issues)).toBe(true);
}

function walled(document: LayoutDocument) {
	return document.rooms.filter((room) => room.floorRegionId === undefined);
}

describe('SP3 W11 · creation', () => {
	it('Terrace births a floor Region and its Space from one capture', () => {
		const baseline = storey('ground', 0, 3);
		const plan = planCreateTerrace({
			baseline,
			capture: captureFor('terrace1'),
			intent: { footprint: box(14, 0, 20, 4), elevation: 0.3, thickness: 0.1 },
		});
		expect(plan.kind, JSON.stringify(plan)).toBe('success');
		if (plan.kind !== 'success') return;
		expect(plan.createdRegionId).toBe('region.terrace1');
		expect(plan.createdRoomId).toBe('room.floor.terrace1');
		expect(plan.surfaceLineage).toEqual([]);
		const region = plan.document.regions.find(({ id }) => id === plan.createdRegionId)!;
		expect(region).toMatchObject({ role: 'floor', elevation: 0.3, thickness: 0.1 });
		expect(region.name).toBeUndefined();
		expect(plan.document.rooms.at(-1)).toEqual({
			id: 'room.floor.terrace1',
			name: 'Terrace',
			boundary: [],
			virtualEdges: [],
			overhead: 'open-to-sky',
			floorRegionId: 'region.terrace1',
		});
		admitted(plan.document);
		expect(walled(plan.document)).toEqual(baseline.rooms);

		const second = planCreateTerrace({
			baseline: plan.document,
			capture: captureFor('terrace2'),
			intent: { footprint: box(14, 6, 20, 8), elevation: 0, thickness: 0.1 },
		});
		expect(second.kind === 'success' && second.document.rooms.at(-1)!.name).toBe('Terrace 2');

		// Redo replays the same capture to the same bytes.
		const redo = planCreateTerrace({
			baseline,
			capture: captureFor('terrace1'),
			intent: { footprint: box(14, 0, 20, 4), elevation: 0.3, thickness: 0.1 },
		});
		expect(redo.kind === 'success' && bytes(redo.document)).toBe(bytes(plan.document));
	});

	it('refuses a Terrace with a bad footprint without touching the baseline', () => {
		const baseline = storey('ground', 0, 3);
		const before = bytes(baseline);
		const plan = planCreateTerrace({
			baseline,
			capture: captureFor('badterrace'),
			intent: { footprint: [[0, 0]], elevation: 0, thickness: 0.1 },
		});
		expect(plan.kind).toBe('rejected');
		expect(bytes(baseline)).toBe(before);
	});

	it('Make a space names a floor and carries the top Finish to the new Space', () => {
		const ground = storey('ground', 0, 3);
		const baseline = {
			...ground,
			regions: [
				{ ...slab('walk', 'ground', 'floor', 0.3, box(14, 0, 20, 4)), name: 'Walkway' },
				slab('canopy', 'ground', 'overhead', 3, box(14, 0, 20, 4)),
			],
		};
		const plan = planMakeFloorSpace(baseline, 'walk', captureFor('makewalk'));
		expect(plan.kind, JSON.stringify(plan)).toBe('success');
		if (plan.kind !== 'success') return;
		expect(plan.document.rooms.at(-1)).toMatchObject({
			id: 'room.floor.makewalk',
			name: 'Walkway',
			floorRegionId: 'walk',
		});
		expect(plan.surfaceLineage).toEqual([
			{
				to: { kind: 'room-floor', roomId: 'room.floor.makewalk' },
				from: [{ kind: 'region-face', regionId: 'walk', face: 'top' }],
			},
		]);
		admitted(plan.document);

		const shared = planMakeFloorSpace(plan.document, 'walk', captureFor('makeagain'));
		expect(shared).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'space_floor_shared', message: 'Walkway already belongs to Walkway.' },
		});
		expect(planMakeFloorSpace(baseline, 'canopy', captureFor('makecanopy'))).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'space_floor_not_floor', message: 'Only a floor can carry a space.' },
		});
		expect(planMakeFloorSpace(baseline, 'gone', captureFor('makegone'))).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'unknown_region' },
		});

		const unnamed = {
			...baseline,
			regions: [slab('walk', 'ground', 'floor', 0.3, box(14, 0, 20, 4))],
		};
		const open = planMakeFloorSpace(unnamed, 'walk', captureFor('makeopen'));
		expect(open.kind === 'success' && open.document.rooms.at(-1)!.name).toBe('Open Space 1');
	});
});

describe('SP3 W11 · the Space follows its floor', () => {
	it('moves and lifts with the floor without any Space record change', () => {
		const baseline = terraceDocument();
		const moved = planMoveRegion(baseline, 'terrace-floor', [1, 0]);
		expect(moved.kind).toBe('success');
		if (moved.kind !== 'success') return;
		expect(moved.document.rooms).toEqual(baseline.rooms);
		const lifted = planSetRegionElevation(moved.document, 'terrace-floor', 0.6);
		expect(lifted.kind).toBe('success');
		if (lifted.kind !== 'success') return;
		const compiled = compileWallFirstLayoutGeometry(lifted.document).geometry;
		const room = compiled.rooms.find(({ roomId }) => roomId === 'terrace')!;
		expect(room.floorElevation).toBeCloseTo(0.6);
		expect(lifted.document.rooms).toEqual(baseline.rooms);
	});
});

describe('SP3 W11 · retirement is atomic and local (§8.1)', () => {
	it('Remove space retires the Space, clears its references and keeps the floor', () => {
		const baseline = terraceDocument();
		const before = bytes(baseline);
		const plan = planRemoveSpace(baseline, 'terrace', 'ground');
		expect(plan.kind, JSON.stringify(plan)).toBe('success');
		if (plan.kind !== 'success') return;
		expect(bytes(baseline)).toBe(before);
		const after = plan.document;
		expect(after.rooms.map(({ id }) => id)).not.toContain('terrace');
		expect(after.regions).toEqual(baseline.regions);
		expect(after.junctions).toEqual(baseline.junctions);
		expect(after.objects.find(({ id }) => id === 'bench')!.roomId).toBeUndefined();
		expect(after.objects.find(({ id }) => id === 'lamp')).toEqual(baseline.objects[1]);
		expect(after.openings[0]!.connectsRoomIds).toBeUndefined();
		expect(walled(after)).toEqual(walled(baseline));
		expect(plan.retiredRoomIds).toEqual(['terrace']);
		const top = { kind: 'region-face', regionId: 'terrace-floor', face: 'top' } as const;
		expect(plan.surfaceLineage).toEqual([
			{ to: top, from: [top, { kind: 'room-floor', roomId: 'terrace' }] },
		]);
	});

	it('erasing the floor retires its Space in the same candidate', () => {
		const baseline = terraceDocument();
		const plan = planRemoveRegion(baseline, 'terrace-floor');
		expect(plan.kind, JSON.stringify(plan)).toBe('success');
		if (plan.kind !== 'success') return;
		expect(plan.retiredRoomIds).toEqual(['terrace']);
		expect(plan.surfaceLineage).toEqual([]);
		expect(plan.document.regions).toEqual([]);
		expect(plan.document.rooms).toEqual(walled(baseline));
		expect(plan.document.objects.find(({ id }) => id === 'bench')!.roomId).toBeUndefined();
		expect(plan.document.openings[0]!.connectsRoomIds).toBeUndefined();
		admitted(plan.document);
	});

	it('erasing a floor no Space follows changes no Room', () => {
		const baseline = {
			...terraceDocument(),
			rooms: storey('ground', 0, 3).rooms,
			objects: [],
			openings: [],
		};
		const plan = planRemoveRegion(baseline, 'terrace-floor');
		expect(plan.kind === 'success' && plan.retiredRoomIds).toBeUndefined();
	});

	it('Remove space still refuses an enclosed Room', () => {
		const baseline = terraceDocument();
		const plan = planRemoveSpace(baseline, baseline.rooms[0]!.id, 'ground');
		expect(plan).toMatchObject({ kind: 'rejected', rejection: { code: 'not_open_space' } });
	});
});

describe('SP3 W11 · Duplicate carries the Space and its Finish', () => {
	it('duplicates the floor with a Space following the copy', () => {
		const baseline = terraceDocument();
		const plan = planDuplicateRegion(
			baseline,
			{ regionId: 'terrace-floor', delta: [0, 6] },
			captureFor('dupterrace'),
		);
		expect(plan.kind, JSON.stringify(plan)).toBe('success');
		if (plan.kind !== 'success') return;
		expect(plan.createdRegionId).toBe('region.dupterrace');
		expect(plan.createdRoomId).toBe('room.floor.dupterrace');
		expect(plan.document.rooms.at(-1)).toEqual({
			...TERRACE,
			id: 'room.floor.dupterrace',
			name: 'Terrace copy',
			floorRegionId: 'region.dupterrace',
		});
		expect(plan.surfaceLineage).toEqual([
			{
				to: { kind: 'region-face', regionId: 'region.dupterrace', face: 'top' },
				from: [{ kind: 'region-face', regionId: 'terrace-floor', face: 'top' }],
			},
			{
				to: { kind: 'region-face', regionId: 'region.dupterrace', face: 'underside' },
				from: [{ kind: 'region-face', regionId: 'terrace-floor', face: 'underside' }],
			},
			{
				to: { kind: 'room-floor', roomId: 'room.floor.dupterrace' },
				from: [{ kind: 'room-floor', roomId: 'terrace' }],
			},
		]);
		admitted(plan.document);
	});
});

describe('SP3 W11 · refusals leave the document unchanged', () => {
	const follows = 'Terrace follows its floor. Move or resize the floor instead.';

	it('refuses Room shape edits, Remove Room, Add a floor above and a closed overhead', () => {
		const baseline = terraceDocument();
		const before = bytes(baseline);
		expect(planWallFirstRoomMove(baseline, 'terrace', [1, 0])).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'space_follows_floor', message: follows },
		});
		expect(planWallFirstRoomRotation(baseline, 'terrace', [17, 2], 0.5)).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'space_follows_floor' },
		});
		expect(
			planDuplicateRoom(
				baseline,
				{ roomId: 'terrace', delta: [0, 6] },
				captureFor('duplicateroom'),
				'ground',
			),
		).toMatchObject({ kind: 'rejected', rejection: { code: 'space_follows_floor' } });
		expect(planRemoveRoom(baseline, 'terrace', captureFor('removeroom'), 'ground')).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'space_follows_floor' },
		});
		expect(
			planAddFloorAbove(
				baseline,
				compileWallFirstLayoutGeometry(baseline).geometry,
				{ roomId: 'terrace' },
				captureFor('floorabove'),
			),
		).toMatchObject({
			kind: 'rejected',
			code: 'space_follows_floor',
			message: 'Add a floor above needs a room bounded by walls.',
		});
		expect(planRoomMetadataUpdate(baseline, 'terrace', { overhead: 'closed' })).toMatchObject({
			kind: 'rejected',
			rejection: {
				code: 'space_floor_overhead',
				message:
					'A space on a floor has no walls to carry a ceiling. Draw an overhead region to cover it.',
			},
		});
		expect(bytes(baseline)).toBe(before);
	});

	it('still renames a floor-backed Space', () => {
		const plan = planRoomMetadataUpdate(terraceDocument(), 'terrace', { name: 'Sun deck' });
		expect(plan.kind === 'success' && plan.document.rooms.at(-1)!.name).toBe('Sun deck');
	});
});

describe('SP3 W6 · walled Room edits carry the Space verbatim', () => {
	it('moves, duplicates and removes the walled hall around the terrace', () => {
		const baseline = terraceDocument();
		const hallId = baseline.rooms[0]!.id;
		const unrelated = { ...baseline, openings: [], objects: [BENCH] };
		const moved = planWallFirstRoomMove(unrelated, hallId, [-2, 0]);
		expect(moved.kind, JSON.stringify(moved)).toBe('success');
		if (moved.kind === 'success') expect(moved.document.rooms.at(-1)).toEqual(TERRACE);
		const copied = planDuplicateRoom(
			unrelated,
			{ roomId: hallId, delta: [0, 10] },
			captureFor('duplicatehall'),
			'ground',
		);
		expect(copied.kind, JSON.stringify(copied)).toBe('success');
		if (copied.kind === 'success') {
			expect(copied.document.rooms.filter(({ id }) => id === 'terrace')).toEqual([TERRACE]);
		}
		const removed = planRemoveRoom(unrelated, hallId, captureFor('removehall'), 'ground');
		expect(removed.kind, JSON.stringify(removed)).toBe('success');
		if (removed.kind === 'success') expect(removed.document.rooms).toEqual([TERRACE]);
	});
});

describe('SP3 W14 · locality: Wall edits never count a floor-backed Space', () => {
	it('reports every carried floor-backed Space on a 40-Space Level', () => {
		const ground = storey('ground', 0, 3, 4, true);
		const regions = Array.from({ length: 40 }, (_, i) =>
			slab(
				`deck-${i}`,
				'ground',
				'floor',
				0,
				box(14 + (i % 8) * 3, Math.floor(i / 8) * 3, 16 + (i % 8) * 3, 2 + Math.floor(i / 8) * 3),
				0.1,
			),
		);
		const spaces = regions.map((region, i): LayoutWallFirstRoom => ({
			...TERRACE,
			id: `deck-space-${i}`,
			name: `Deck ${i}`,
			floorRegionId: region.id,
		}));
		const baseline: LayoutDocument = { ...ground, regions, rooms: [...ground.rooms, ...spaces] };
		admitted(baseline);
		const counts = new Map<string, number>();
		const previous = setWorkObserver({
			span() {},
			count(name, amount) {
				counts.set(name, (counts.get(name) ?? 0) + amount);
			},
		});
		let plan;
		try {
			const divider = baseline.walls.find((wall) => wall.id.includes('divider'))!;
			plan = planDeleteWall(baseline, divider.id, captureFor('localdelete'), 'ground');
		} finally {
			setWorkObserver(previous);
		}
		expect(plan.kind, JSON.stringify(plan)).toBe('success');
		if (plan.kind === 'success') {
			expect(plan.document.rooms.filter(({ floorRegionId }) => floorRegionId)).toEqual(spaces);
		}
		const carried = counts.get('reconcile:floor-backed-carried') ?? 0;
		expect(carried % 40).toBe(0);
		expect(carried).toBeGreaterThan(0);
	});
});
