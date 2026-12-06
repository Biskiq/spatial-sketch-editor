import { describe, expect, it } from 'vitest';
import { compileLayoutDocumentFreshly } from '@portfolio/layout-core/geometry';
import {
	overheadRegionsOverRoom,
	planAddFloorAbove,
	planCreateLevel,
	planRemoveLevel,
	planSetLevel,
	planSetLevelElevation,
	roomOuterEnvelope,
	validateLayoutDocument,
	type LevelPlan,
} from '@portfolio/layout-core/level';
import type { LayoutDocument } from '@portfolio/layout-core/wall';
import { captureFor } from './__fixtures__/layout-id-capture';
import { box, slab, stackStoreys, storey } from './__fixtures__/physical-surface-layout';

function planned(plan: LevelPlan) {
	if (plan.kind !== 'planned') throw new Error(`${plan.code}: ${plan.message}`);
	return plan;
}

const ground = () => storey('ground', 0, 3);
const compile = (document: LayoutDocument) => compileLayoutDocumentFreshly(document).geometry;

function mezzanineRoom(): LayoutDocument {
	const doc = ground();
	return {
		...doc,
		walls: doc.walls.map((wall) => ({ ...wall, baseOffset: 2.4 })),
		regions: [slab('mezzanine', 'ground', 'floor', 2.4, box(-1, -1, 13, 5), 0.2)],
	};
}

describe('ML5 · Level CRUD', () => {
	it('adds a level above and below by the storey height, and takes the midpoint at a neighbour', () => {
		const doc = ground();
		const above = planned(
			planCreateLevel(
				doc,
				compile(doc),
				{ sourceLevelId: 'ground', direction: 'above', defaultStoreyHeight: 3 },
				captureFor('ml5-nonce-above'),
			),
		);
		expect(above.document.levels.map(({ name, elevation }) => [name, elevation])).toEqual([
			['ground', 0],
			['Level 1', 3],
		]);
		const below = planned(
			planCreateLevel(
				doc,
				compile(doc),
				{ sourceLevelId: 'ground', direction: 'below', defaultStoreyHeight: 3 },
				captureFor('ml5-nonce-below'),
			),
		);
		expect(below.document.levels.map(({ elevation }) => elevation)).toEqual([-3, 0]);

		// A neighbour 2 m above: datum + 3 meets it, so the midpoint 1.00 m.
		const tight = {
			...doc,
			levels: [...doc.levels, { id: 'upper', name: 'Upper', elevation: 2 }],
		} as LayoutDocument;
		const mid = planned(
			planCreateLevel(
				tight,
				compile(tight),
				{ sourceLevelId: 'ground', direction: 'above', defaultStoreyHeight: 3 },
				captureFor('ml5-nonce-mid'),
			),
		);
		expect(mid.document.levels.map(({ elevation }) => elevation)).toEqual([0, 1, 2]);
		const touching = {
			...doc,
			levels: [...doc.levels, { id: 'upper', name: 'Upper', elevation: 0.01 }],
		} as LayoutDocument;
		expect(
			planCreateLevel(
				touching,
				compile(touching),
				{ sourceLevelId: 'ground', direction: 'above', defaultStoreyHeight: 3 },
				captureFor('ml5-nonce-none'),
			),
		).toMatchObject({ kind: 'rejected', code: 'level_order' });
	});

	it('renames a level, refuses an empty name and allows duplicates', () => {
		const doc = ground();
		expect(
			planned(planSetLevel(doc, 'ground', { name: ' Gallery ' })).document.levels[0]!.name,
		).toBe('Gallery');
		expect(planSetLevel(doc, 'ground', { name: '  ' })).toMatchObject({
			code: 'invalid_value',
		});
		const two = {
			...doc,
			levels: [...doc.levels, { id: 'b', name: 'B', elevation: 4 }],
		} as LayoutDocument;
		expect(planSetLevel(two, 'b', { name: 'ground' }).kind).toBe('planned');
	});

	it('re-datums a level within its neighbours and names the order and overlap refusals', () => {
		const lower = storey('ground', 0, 3);
		const upper = storey('gallery', 4, 3);
		const doc = {
			...stackStoreys(lower, upper),
			levels: [
				{ id: 'ground', name: 'Ground', elevation: 0 },
				{ id: 'gallery', name: 'Gallery', elevation: 4 },
				{ id: 'top', name: 'Upper', elevation: 8 },
			],
			regions: [
				{
					...slab('ceiling', 'ground', 'floor', 3, box(1, 1, 3, 3), 0.3),
					name: 'Ceiling',
				},
				{
					...slab('deck', 'gallery', 'floor', 0, box(1, 1, 3, 3), 0.2),
					name: 'Deck',
				},
			],
		} as LayoutDocument;
		expect(validateLayoutDocument(doc).success).toBe(true);
		const moved = planned(planSetLevelElevation(doc, 'gallery', 4.5));
		expect(moved.document.levels[1]!.elevation).toBe(4.5);
		expect(moved.document.walls).toBe(doc.walls);
		expect(planSetLevelElevation(doc, 'gallery', 8)).toMatchObject({
			code: 'level_order',
			message: 'Gallery must stay between Ground (0.00 m) and Upper (8.00 m)',
		});
		expect(planSetLevelElevation(doc, 'gallery', 1001)).toMatchObject({
			code: 'level_range',
		});
		expect(planSetLevelElevation(doc, 'gallery', 3.1)).toMatchObject({
			code: 'region_overlap',
			message: 'At 3.10 m, Deck on Gallery would overlap Ceiling on Ground',
		});
	});

	it('deletes a level with its contents and keeps the last one', () => {
		const doc = stackStoreys(ground(), storey('upper', 4, 3));
		const removed = planned(planRemoveLevel(doc, 'upper'));
		expect(removed.removed).toEqual({
			spaces: 1,
			walls: 4,
			openings: 0,
			regions: 0,
			objects: 0,
			voids: 0,
		});
		expect(removed.document.levels.map(({ id }) => id)).toEqual(['ground']);
		expect(removed.document.walls).toEqual(ground().walls);
		expect(removed.document.junctions).toEqual(ground().junctions);
		expect(planRemoveLevel(ground(), 'ground')).toMatchObject({
			code: 'last_level',
			message: 'A project keeps at least one level',
		});
	});
});

describe('ML5 · Add a floor above', () => {
	it('seats the enclosure copied from a raised Room on its new slab', () => {
		const document = mezzanineRoom();
		const roomId = document.rooms[0]!.id;
		expect(validateLayoutDocument(document).success).toBe(true);
		const plan = planned(
			planAddFloorAbove(document, compile(document), { roomId }, captureFor('above-mezzanine')),
		);
		const geometry = compile(plan.document);
		const created = plan.floorAbove!;
		const slab = geometry.regions.find(({ regionId }) => regionId === created.slabRegionId)!;
		const walls = geometry.walls.filter(({ wallId }) => created.createdWallIds.includes(wallId));
		expect(walls).toHaveLength(4);
		expect(walls.map(({ bounds3 }) => bounds3.min[1])).toEqual(Array(4).fill(slab.topY));
		expect(
			geometry.surfaces!
				.filter(({ ref }) => ref.kind === 'room-floor' && ref.roomId === created.roomId)
				.map(({ owner }) => owner.id),
		).toEqual([created.slabRegionId]);
		expect(plan.document.walls.filter(({ levelId }) => levelId === 'ground')).toEqual(document.walls);
	});

	it('keeps a roof below a raised Room on its original Level', () => {
		const base = mezzanineRoom();
		const below = slab('roof-below', 'ground', 'overhead', 1.4, box(1, 1, 5, 3), 0.2);
		const above = slab('roof-above', 'ground', 'overhead', 5.4, box(1, 1, 5, 3), 0.2);
		const document = { ...base, regions: [...base.regions, below, above] };
		expect(validateLayoutDocument(document).success).toBe(true);
		const geometry = compile(document);
		const roomId = document.rooms[0]!.id;
		expect(overheadRegionsOverRoom(document, geometry, roomId)).toEqual([
			{ regionId: above.id, choice: 'lift' },
		]);
		const plan = planned(
			planAddFloorAbove(document, geometry, { roomId }, captureFor('above-lower-roof')),
		);
		expect(plan.floorAbove!.liftedRegionIds).toEqual([above.id]);
		expect(plan.document.regions.find(({ id }) => id === below.id)).toEqual(below);
	});

	it('inserts a slab whose underside claims the lower lid and meets the lower Walls', () => {
		const doc = ground();
		const roomId = doc.rooms[0]!.id;
		const plan = planned(
			planAddFloorAbove(doc, compile(doc), { roomId }, captureFor('ml5-nonce-floor')),
		);
		const created = plan.floorAbove!;
		expect(created.levelCreated).toBe(true);
		const level = plan.document.levels.find(({ id }) => id === plan.levelId)!;
		expect(level.elevation).toBe(3.25);
		const slabRegion = plan.document.regions.find(({ id }) => id === created.slabRegionId)!;
		expect(slabRegion).toMatchObject({
			levelId: plan.levelId,
			role: 'floor',
			elevation: 0,
			thickness: 0.25,
		});
		// The outer envelope: the 12 × 4 centerline box pushed out by half of each Wall.
		const half = doc.walls[0]!.thickness / 2;
		expect(slabRegion.footprint.points).toEqual(
			expect.arrayContaining([
				[-half, -half],
				[12 + half, 4 + half],
			]),
		);

		const geometry = compile(plan.document);
		const lid = geometry.surfaces!.filter(
			({ ref }) => ref.kind === 'room-lid' && ref.roomId === roomId,
		);
		expect(lid.map(({ owner }) => owner)).toEqual([
			{ kind: 'region', id: created.slabRegionId, floorId: plan.levelId },
		]);
		const lowerTops = geometry.walls
			.filter(({ floorId }) => floorId === 'ground')
			.map(({ bounds3 }) => bounds3.max[1]);
		expect(new Set(lowerTops)).toEqual(new Set([3]));
		expect(geometry.regions[0]!.bottomY).toBe(3);

		// The copied enclosure stands on the slab and its floor claims the slab top.
		const upperRoom = geometry.rooms.find(({ roomId: id }) => id === created.roomId)!;
		expect(upperRoom.floorId).toBe(plan.levelId);
		expect(
			geometry
				.surfaces!.filter(({ ref }) => ref.kind === 'room-floor' && ref.roomId === created.roomId)
				.map(({ owner }) => owner.id),
		).toEqual([created.slabRegionId]);
		expect(plan.document.openings).toEqual(doc.openings);
	});

	it('copies Finish lineage for every Wall side, the floor and the lid', () => {
		const doc = ground();
		const roomId = doc.rooms[0]!.id;
		const plan = planned(
			planAddFloorAbove(doc, compile(doc), { roomId }, captureFor('ml5-nonce-lineage')),
		);
		const created = plan.floorAbove!;
		const targets = plan.surfaceLineage.map(({ to }) => to);
		for (const wallId of created.createdWallIds) {
			expect(targets).toContainEqual({
				kind: 'wall-side',
				wallId,
				side: 'left',
			});
			expect(targets).toContainEqual({
				kind: 'wall-side',
				wallId,
				side: 'right',
			});
		}
		expect(plan.surfaceLineage).toContainEqual({
			to: { kind: 'room-floor', roomId: created.roomId },
			from: [{ kind: 'room-floor', roomId }],
		});
		expect(plan.surfaceLineage).toContainEqual({
			to: { kind: 'room-lid', roomId: created.roomId },
			from: [{ kind: 'room-lid', roomId }],
		});
	});

	it('reuses a Level within 1 mm and inserts one beyond it', () => {
		const doc = ground();
		const roomId = doc.rooms[0]!.id;
		const near = {
			...doc,
			levels: [...doc.levels, { id: 'near', name: 'Near', elevation: 3.2509 }],
		} as LayoutDocument;
		const reused = planned(
			planAddFloorAbove(near, compile(near), { roomId }, captureFor('ml5-nonce-reuse')),
		);
		expect(reused.floorAbove!.levelCreated).toBe(false);
		expect(reused.levelId).toBe('near');
		expect(reused.document.levels).toHaveLength(2);
		// The slab spans the Room's ceiling to the reused datum: no 0.9 mm gap,
		// so its underside still claims the lid and its top still carries the floor.
		const reusedSlab = reused.document.regions.find(
			({ id }) => id === reused.floorAbove!.slabRegionId,
		)!;
		expect(reusedSlab.thickness).toBe(0.2509);
		const reusedGeometry = compile(reused.document);
		expect(
			reusedGeometry
				.surfaces!.filter(({ ref }) => ref.kind === 'room-lid' && ref.roomId === roomId)
				.map(({ owner }) => owner.id),
		).toEqual([reusedSlab.id]);
		expect(
			reusedGeometry
				.surfaces!.filter(
					({ ref }) => ref.kind === 'room-floor' && ref.roomId === reused.floorAbove!.roomId,
				)
				.map(({ owner }) => owner.id),
		).toEqual([reusedSlab.id]);
		const far = {
			...doc,
			levels: [...doc.levels, { id: 'far', name: 'Far', elevation: 3.2511 }],
		} as LayoutDocument;
		const inserted = planned(
			planAddFloorAbove(far, compile(far), { roomId }, captureFor('ml5-nonce-insert')),
		);
		expect(inserted.floorAbove!.levelCreated).toBe(true);
		expect(inserted.document.levels.map(({ elevation }) => elevation)).toEqual([0, 3.25, 3.2511]);
	});

	it('lifts an overhead Region inside the Room by default and leaves one that overhangs', () => {
		const doc = ground();
		const roomId = doc.rooms[0]!.id;
		const inside = slab('roof-in', 'ground', 'overhead', 3, box(1, 1, 5, 3), 0.2);
		const overhang = slab('roof-out', 'ground', 'overhead', 3, box(6, -1, 14, 5), 0.2);
		const withRoofs = { ...doc, regions: [inside, overhang] } as LayoutDocument;
		const geometry = compile(withRoofs);
		expect(overheadRegionsOverRoom(withRoofs, geometry, roomId)).toEqual([
			{ regionId: 'roof-in', choice: 'lift' },
			{ regionId: 'roof-out', choice: 'leave' },
		]);
		// Left where it is, the overhanging roof meets the new slab: one refusal.
		expect(
			planAddFloorAbove(withRoofs, geometry, { roomId }, captureFor('ml5-nonce-roof-default')),
		).toMatchObject({ kind: 'rejected', code: 'region_overlap' });
		const lifted = planned(
			planAddFloorAbove(
				withRoofs,
				geometry,
				{ roomId, overhead: { 'roof-out': 'lift' } },
				captureFor('ml5-nonce-roof-lift'),
			),
		);
		expect(lifted.floorAbove!.liftedRegionIds).toEqual(['roof-in', 'roof-out']);
		for (const id of ['roof-in', 'roof-out']) {
			expect(lifted.document.regions.find((region) => region.id === id)).toMatchObject({
				levelId: lifted.levelId,
				elevation: 3,
			});
		}
	});

	it('qualifies an overhead Region by shared footprint area, not by bounding boxes', () => {
		const doc = ground();
		const roomId = doc.rooms[0]!.id;
		// An L that wraps the Room's corner: its box covers the Room, its area does not.
		const wrap = slab(
			'roof-wrap',
			'ground',
			'overhead',
			3,
			[
				[-2, 6],
				[-2, 5],
				[14, 5],
				[14, -2],
				[16, -2],
				[16, 6],
			],
			0.2,
		);
		const withWrap = { ...doc, regions: [wrap] } as LayoutDocument;
		expect(overheadRegionsOverRoom(withWrap, compile(withWrap), roomId)).toEqual([]);
	});

	it('copies the enclosure without Objects, so a read-only profile Object does not refuse it', () => {
		const doc = ground();
		const roomId = doc.rooms[0]!.id;
		const withProfile = {
			...doc,
			objects: [
				{
					id: 'obj-profile',
					levelId: 'ground',
					kind: 'profile',
					position: [3, 0, 2],
					rotation: [0, 0, 0],
					dimensions: [1, 1, 1],
					profile: {
						closed: true,
						segments: [{ id: 'seg-1', kind: 'line', start: [0, 0], end: [1, 0] }],
					},
					roomId,
				},
			],
		} as unknown as LayoutDocument;
		expect(validateLayoutDocument(withProfile).success).toBe(true);
		const plan = planned(
			planAddFloorAbove(
				withProfile,
				compile(withProfile),
				{ roomId },
				captureFor('ml5-nonce-profile'),
			),
		);
		expect(plan.document.objects).toEqual(withProfile.objects);
	});

	it('creates no slab at thickness 0 and refuses a negative thickness', () => {
		const doc = ground();
		const roomId = doc.rooms[0]!.id;
		const plan = planned(
			planAddFloorAbove(
				doc,
				compile(doc),
				{ roomId, slabThickness: 0 },
				captureFor('ml5-nonce-thin'),
			),
		);
		expect(plan.floorAbove!.slabRegionId).toBeUndefined();
		expect(plan.document.levels[1]!.elevation).toBe(3);
		expect(
			planAddFloorAbove(
				doc,
				compile(doc),
				{ roomId, slabThickness: -1 },
				captureFor('ml5-nonce-neg'),
			),
		).toMatchObject({ code: 'invalid_value' });
	});

	it('pushes a straight enclosure out by half of each Wall', () => {
		const doc = ground();
		const geometry = compile(doc);
		const room = geometry.rooms[0]!;
		const half = doc.walls[0]!.thickness / 2;
		const boundary = doc.rooms[0]!.boundary.map(({ wallId }) => wallId);
		// A thick unrelated Wall on the same Level and centerline is listed first,
		// so a nearest-Wall search would take it; only the Room's own Walls count.
		const stranger = { ...geometry.walls[0]!, wallId: 'stranger', thickness: 2 };
		const envelope = roomOuterEnvelope(room, [stranger, ...geometry.walls], boundary);
		expect(envelope).toHaveLength(4);
		const xs = envelope.map(([x]) => x);
		const zs = envelope.map(([, z]) => z);
		expect(Math.min(...xs)).toBeCloseTo(-half, 12);
		expect(Math.max(...xs)).toBeCloseTo(12 + half, 12);
		expect(Math.min(...zs)).toBeCloseTo(-half, 12);
		expect(Math.max(...zs)).toBeCloseTo(4 + half, 12);
	});
});
