import { expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometryFresh,
	spaceAtPoint,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import { validateLayoutDocument } from '@portfolio/layout-core/level';
import {
	findSpaceCreationOutline,
	floorSupportSnapshotOf,
	planCreateOpenSpace,
	planCreateRegion,
	polygonContainsWithTolerance,
	queryFloorSupports,
} from '@portfolio/layout-core/room';
import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
import { captureFor } from './__fixtures__/layout-id-capture';

it('admits a same-Level booth and hall whose floor outlines are both contained by one slab', () => {
	const bare = createEmptyWallFirstLayoutDocument();
	const levelId = bare.levels[0]!.id;
	const hall = planWallChain({
		baseline: bare,
		levelId,
		capture: captureFor('claim-hall'),
		close: true,
		height: 3,
		points: [
			[0, 0],
			[12, 0],
			[12, 8],
			[0, 8],
		],
	});
	if (hall.kind !== 'success') throw new Error(JSON.stringify(hall));
	const boothWalls = planWallChain({
		baseline: hall.document,
		levelId,
		capture: captureFor('claim-booth-walls'),
		close: false,
		height: 3,
		points: [
			[2, 5],
			[2, 2],
			[5, 2],
			[5, 5],
		],
	});
	if (boothWalls.kind !== 'success') throw new Error(JSON.stringify(boothWalls));
	const sample: LayoutVec2 = [3, 3];
	const outline = findSpaceCreationOutline(boothWalls.document, levelId, sample);
	if (outline.kind !== 'outline') throw new Error(JSON.stringify(outline));
	const booth = planCreateOpenSpace({
		baseline: boothWalls.document,
		levelId,
		capture: captureFor('claim-booth'),
		cycle: outline.cycle,
	});
	if (booth.kind !== 'planned') throw new Error(JSON.stringify(booth));
	const slab = planCreateRegion({
		baseline: booth.document,
		capture: captureFor('claim-slab'),
		intent: {
			role: 'floor',
			elevation: 0,
			thickness: 0.25,
			footprint: [
				[-0.1, -0.1],
				[12.1, -0.1],
				[12.1, 8.1],
				[-0.1, 8.1],
			],
		},
	});
	if (slab.kind !== 'success') throw new Error(JSON.stringify(slab));
	const admitted = validateLayoutDocument(slab.document);
	expect(admitted.success).toBe(true);
	const compiled = compileWallFirstLayoutGeometryFresh(slab.document);
	expect(compiled.issues).toEqual([]);
	const { rooms, regions } = compiled.geometry;
	expect(rooms).toHaveLength(2);
	expect(
		rooms.map(({ floorElevation, ceilingElevation, floorId }) => [
			floorElevation,
			ceilingElevation,
			floorId,
		]),
	).toEqual([
		[0, 3, levelId],
		[0, 3, levelId],
	]);
	expect(regions[0]?.topY).toBe(0);
	for (const room of rooms) {
		expect(polygonContainsWithTolerance(sample, room.floorPolygon)).toBe(true);
		expect(
			room.floorPolygon.every((point) =>
				polygonContainsWithTolerance(point, regions[0]!.footprint),
			),
		).toBe(true);
	}
	expect(spaceAtPoint(sample, rooms)?.roomId).toBe(booth.roomId);
	const support = queryFloorSupports(floorSupportSnapshotOf(compiled.geometry), {
		generationId: 'ml3-nested-rooms',
		x: sample[0],
		z: sample[1],
	});
	expect(support.kind).toBe('candidates');
	if (support.kind !== 'candidates') throw new Error(JSON.stringify(support));
	expect(
		support.candidates.map(({ elevation, witnesses }) => [
			elevation,
			witnesses.map(({ source }) => source.kind).sort(),
		]),
	).toEqual([[0, ['region', 'room', 'room']]]);
});
