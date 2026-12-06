/**
 * SP3 · Finish lineage of a floor-backed Space through the Scene applicator
 * (plan §10, witnesses W13 and W17).
 *
 * The real Layout planners state the rows; `applySurfaceLineage` applies them.
 * Only the Space's `room-floor` and its Region's `region-face top` ever appear,
 * so walled Rooms nested on the slab keep their own Finish, or their own
 * absence of one, byte-for-byte.
 */
import { describe, expect, it } from 'vitest';
import { surfaceKey, type LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import {
	planDuplicateRegion,
	planMakeFloorSpace,
	planRemoveRegion,
} from '@portfolio/layout-core/room';
import { planRemoveSpace, type LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import { applySurfaceLineage } from '@portfolio/project-model/scene-planning';
import type { CameraFreeSceneDocument } from '@portfolio/project-model/units';
import { SCENE_UNIT_FORMAT_VERSION } from '@portfolio/project-model/units';
import { captureFor } from '../../layout-core/tests/__fixtures__/layout-id-capture';
import { box, slab, storey } from '../../layout-core/tests/__fixtures__/physical-surface-layout';

const TOP: LayoutSurfaceRef = { kind: 'region-face', regionId: 'gallery-slab', face: 'top' };
const STONE = { materialId: 'marble-light' } as const;
const OAK = { materialId: 'paper-aged' } as const;
const VELVET = { materialId: 'velvet-dark' } as const;

/**
 * Three walled rooms on one slab; the first is finished, the others are not.
 * With a `base`, the slab stands at that height and the Walls are raised onto
 * it (ML11b), so the rooms are raised Rooms on the slab's top.
 */
function gallery(base = 0): { layout: LayoutDocumentWallFirst; rooms: string[] } {
	const ground = storey('ground', 0, 3, 4, true);
	return {
		layout: {
			...ground,
			walls: base === 0 ? ground.walls : ground.walls.map((wall) => ({ ...wall, baseOffset: base })),
			regions: [slab('gallery-slab', 'ground', 'floor', base, box(-1, -1, 13, 5))],
		},
		rooms: ground.rooms.map(({ id }) => id),
	};
}

function scene(finishes: CameraFreeSceneDocument['surfaceFinishes']): CameraFreeSceneDocument {
	return {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		textures: [],
		materials: [],
		entities: [],
		surfaceFinishes: finishes,
	};
}

function finishes(document: CameraFreeSceneDocument) {
	return new Map(
		(document.surfaceFinishes ?? []).map((entry) => [surfaceKey(entry.surface), entry]),
	);
}

function floorOf(roomId: string): LayoutSurfaceRef {
	return { kind: 'room-floor', roomId };
}

function applied(
	beforeScene: CameraFreeSceneDocument,
	beforeLayout: LayoutDocumentWallFirst,
	afterLayout: LayoutDocumentWallFirst,
	lineage: Parameters<typeof applySurfaceLineage>[0]['lineage'],
) {
	const result = applySurfaceLineage({ beforeScene, beforeLayout, afterLayout, lineage });
	expect(result.kind, JSON.stringify(result)).toBe('ready');
	if (result.kind !== 'ready') throw new Error('lineage refused');
	return result;
}

/** Make a space on the gallery slab, applying its lineage. */
function named(beforeScene: CameraFreeSceneDocument, base = 0) {
	const { layout, rooms } = gallery(base);
	const plan = planMakeFloorSpace(layout, 'gallery-slab', captureFor('makewalkway'));
	if (plan.kind !== 'success') throw new Error(JSON.stringify(plan));
	const result = applied(beforeScene, layout, plan.document, plan.surfaceLineage!);
	return { layout: plan.document, scene: result.scene, spaceId: plan.createdRoomId!, rooms };
}

describe('SP3 W13 · a Finish never disappears on naming', () => {
	it('Make a space copies the top Finish to the Space and the top keeps it', () => {
		const { rooms } = gallery();
		const before = scene([
			{ surface: TOP, finish: STONE },
			{ surface: floorOf(rooms[0]!), finish: OAK },
		]);
		const made = named(before);
		const after = finishes(made.scene);
		expect(after.get(surfaceKey(floorOf(made.spaceId)))?.finish).toEqual(STONE);
		expect(after.get(surfaceKey(TOP))?.finish).toEqual(STONE);
		expect(after.get(surfaceKey(floorOf(rooms[0]!)))).toEqual(before.surfaceFinishes![1]);
		for (const roomId of rooms.slice(1)) expect(after.has(surfaceKey(floorOf(roomId)))).toBe(false);
	});

	it('Remove space returns the Finish to an unfinished top', () => {
		const made = named(scene([{ surface: TOP, finish: STONE }]));
		// The creator re-finishes the walkway; the top has no assignment of its own.
		const walkway = scene([{ surface: floorOf(made.spaceId), finish: VELVET }]);
		const plan = planRemoveSpace(made.layout, made.spaceId, 'ground');
		if (plan.kind !== 'success') throw new Error(JSON.stringify(plan));
		const result = applied(walkway, made.layout, plan.document, plan.surfaceLineage);
		const after = finishes(result.scene);
		expect(after.get(surfaceKey(TOP))?.finish).toEqual(VELVET);
		expect(after.has(surfaceKey(floorOf(made.spaceId)))).toBe(false);
	});

	it('Remove space yields to a top that has its own Finish, and says so', () => {
		const made = named(scene([{ surface: TOP, finish: STONE }]));
		const both = scene([
			{ surface: TOP, finish: STONE },
			{ surface: floorOf(made.spaceId), finish: VELVET },
		]);
		const plan = planRemoveSpace(made.layout, made.spaceId, 'ground');
		if (plan.kind !== 'success') throw new Error(JSON.stringify(plan));
		const result = applied(both, made.layout, plan.document, plan.surfaceLineage);
		expect(finishes(result.scene).get(surfaceKey(TOP))?.finish).toEqual(STONE);
		expect(result.report.replaced).toEqual([
			{ target: TOP, winner: TOP, losing: floorOf(made.spaceId) },
		]);
	});

	it('Duplicate carries the Space Finish to the copy', () => {
		const made = named(scene([{ surface: TOP, finish: STONE }]));
		const plan = planDuplicateRegion(
			made.layout,
			{ regionId: 'gallery-slab', delta: [0, 10] },
			captureFor('duplicatewalk'),
		);
		if (plan.kind !== 'success') throw new Error(JSON.stringify(plan));
		const result = applied(made.scene, made.layout, plan.document, plan.surfaceLineage!);
		const after = finishes(result.scene);
		expect(after.get(surfaceKey(floorOf(plan.createdRoomId!)))?.finish).toEqual(STONE);
		expect(
			after.get(surfaceKey({ kind: 'region-face', regionId: plan.createdRegionId!, face: 'top' }))
				?.finish,
		).toEqual(STONE);
	});
});

describe('SP3 W17 · nested walled Rooms keep their records and Finishes', () => {
	it.each([
		['at the datum', 0],
		['raised onto a +0.30 m slab', 0.3],
	])('through Make a space, Remove space, Duplicate and floor erase (%s)', (_, base) => {
		const { rooms } = gallery(base);
		const roomFinish = { surface: floorOf(rooms[0]!), finish: OAK };
		const made = named(scene([{ surface: TOP, finish: STONE }, roomFinish]), base);
		const walled = (layout: LayoutDocumentWallFirst) =>
			JSON.stringify(layout.rooms.filter((room) => room.floorRegionId === undefined));
		const original = walled(gallery(base).layout);
		const expectNested = (layout: LayoutDocumentWallFirst, next: CameraFreeSceneDocument) => {
			expect(walled(layout)).toBe(original);
			const after = finishes(next);
			expect(after.get(surfaceKey(roomFinish.surface))).toEqual(roomFinish);
			for (const roomId of rooms.slice(1)) {
				expect(after.has(surfaceKey(floorOf(roomId)))).toBe(false);
			}
		};
		expectNested(made.layout, made.scene);

		const removed = planRemoveSpace(made.layout, made.spaceId, 'ground');
		if (removed.kind !== 'success') throw new Error(JSON.stringify(removed));
		expect(removed.document.walls).toEqual(made.layout.walls);
		expectNested(
			removed.document,
			applied(made.scene, made.layout, removed.document, removed.surfaceLineage).scene,
		);

		const copied = planDuplicateRegion(
			made.layout,
			{ regionId: 'gallery-slab', delta: [0, 10] },
			captureFor('duplicatenested'),
		);
		if (copied.kind !== 'success') throw new Error(JSON.stringify(copied));
		expectNested(
			copied.document,
			applied(made.scene, made.layout, copied.document, copied.surfaceLineage!).scene,
		);

		const erased = planRemoveRegion(made.layout, 'gallery-slab');
		if (erased.kind !== 'success') throw new Error(JSON.stringify(erased));
		expect(erased.document.walls).toEqual(made.layout.walls);
		const pruned = applied(made.scene, made.layout, erased.document, erased.surfaceLineage!);
		expectNested(erased.document, pruned.scene);
		expect(finishes(pruned.scene).has(surfaceKey(floorOf(made.spaceId)))).toBe(false);
		expect(pruned.report.pruned).toEqual(expect.arrayContaining([TOP, floorOf(made.spaceId)]));
	});
});
