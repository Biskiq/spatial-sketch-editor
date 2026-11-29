/**
 * DISPOSABLE T1 multilevel experiments: X0 span convention, E1 stacked identical
 * geometry, E3 datum move, G0 single-level differential gate.
 */
import { describe, expect, it } from 'vitest';
import { compileWallFirstLayoutGeometryFresh } from '@portfolio/layout-core/geometry';
import { validateWallFirstTopology } from '@portfolio/layout-core/topology';
import { validateWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import { routeCrossesWall } from '@portfolio/layout-core/world';
import {
	blocking,
	compileLevels,
	flatTwinDocument,
	levelIndex,
	liftSingleLevel,
	projectLevel,
	sha,
	singleRectangle,
	stackedDocument,
} from './ml-harness';

describe('X0 — wall-span coordinate convention', () => {
	const at0 = compileWallFirstLayoutGeometryFresh(singleRectangle(0)).geometry;
	const at35 = compileWallFirstLayoutGeometryFresh(singleRectangle(3.5)).geometry;

	it('CompiledSolidSpan / CompiledWallSection Y is floor-local; bounds3 is world', () => {
		const wall0 = at0.walls.find((wall) => wall.wallId === 'R-w0')!;
		const wall35 = at35.walls.find((wall) => wall.wallId === 'R-w0')!;
		expect(wall35.solidSpans).toEqual(wall0.solidSpans);
		expect(wall35.sections).toEqual(wall0.sections);
		const bands = [...new Set(wall0.solidSpans.map((span) => `${span.bottomY}..${span.topY}`))];
		expect(bands).toEqual(['0..3', '2.1..3']);
		expect(wall35.bounds3.min[1]).toBe(3.5);
		expect(wall35.bounds3.max[1]).toBe(6.5);
		const room35 = at35.rooms[0]!;
		expect([room35.floorElevation, room35.ceilingElevation]).toEqual([3.5, 6.5]);
		const junction35 = at35.junctions!.find((junction) => junction.junctionId === 'R-j0')!;
		expect([junction35.bounds3.min[1], junction35.bounds3.max[1]]).toEqual([3.5, 6.5]);
	});

	it('route-wall-read adds the wall datum to floor-local spans (canonical reader agrees)', () => {
		// World y = 4.5 is 1.0 above the raised datum: inside the wall's solid band.
		const read = routeCrossesWall({ geometry: at35, samples: [[0.5, 4.5, -1], [0.5, 4.5, 1]] } as never);
		expect(read).toMatchObject({ crosses: true, wallIds: ['R-w0'], crossingCount: 1 });
		// World y = 1.0 is below the raised datum; a floor-local misread would report a crossing.
		const readLow = routeCrossesWall({ geometry: at35, samples: [[0.5, 1.0, -1], [0.5, 1.0, 1]] } as never);
		expect(readLow).toMatchObject({ crosses: false, wallIds: [], crossingCount: 0 });
	});
});

describe('E1 — identical planar geometry at elevation 0 and 3.5', () => {
	it('today (one floor): coincident rectangles are admitted and both compile at datum 0', () => {
		const flat = flatTwinDocument();
		expect(validateWallFirstLayoutDocument(flat).success).toBe(true);
		expect(validateWallFirstTopology(flat)).toBeUndefined();
		const compiled = compileWallFirstLayoutGeometryFresh(flat);
		expect(blocking(compiled.issues)).toEqual([]);
		// One floor cannot express stacking: both Rooms sit on the same datum.
		expect(compiled.geometry.rooms.map((room) => [room.roomId, room.floorElevation])).toEqual([
			['L0-room', 0],
			['L1-room', 0],
		]);
	});

	it('projection: each level is an ordinary valid document; merge keeps both Rooms at their datums', () => {
		const doc = stackedDocument();
		expect(levelIndex(doc).issues).toEqual([]);
		for (const level of doc.levels) {
			const view = projectLevel(doc, level.id);
			const validated = validateWallFirstLayoutDocument(view);
			expect(validated.success).toBe(true);
			expect(validateWallFirstTopology(view)).toBeUndefined();
		}
		const merged = compileLevels(doc);
		expect(blocking(merged.issues)).toEqual([]);
		expect(merged.geometry.rooms.map((room) => [room.roomId, room.floorElevation, room.ceilingElevation])).toEqual([
			['L0-room', 0, 3],
			['L1-room', 3.5, 6.5],
		]);
		expect(merged.geometry.floors.map((floor) => [floor.floorId, floor.elevation, floor.roomIds])).toEqual([
			['level-0', 0, ['L0-room']],
			['level-1', 3.5, ['L1-room']],
		]);
		const ids = [
			...merged.geometry.rooms.map((room) => room.id),
			...merged.geometry.walls.map((wall) => wall.id),
			...(merged.geometry.junctions ?? []).map((junction) => junction.id),
		];
		expect(new Set(ids).size).toBe(ids.length);
		expect(merged.geometry.walls.map((wall) => wall.floorId)).toEqual([
			'level-0', 'level-0', 'level-0', 'level-0', 'level-1', 'level-1', 'level-1', 'level-1',
		]);
	});

	it('refuses a Wall whose Junctions sit on two levels (wall_spans_levels)', () => {
		const doc = stackedDocument();
		doc.walls[0] = { ...doc.walls[0]!, endJunctionId: 'L1-j1' };
		expect(levelIndex(doc).issues.map((issue) => issue.code)).toContain('wall_spans_levels');
	});
});

describe('G0 — single-level differential gate under the projection', () => {
	it('a one-level document projects to the identical format-12 document and identical compile', () => {
		for (const elevation of [0, 3.5, -2.75]) {
			const original = singleRectangle(elevation);
			const view = projectLevel(liftSingleLevel(original), original.floor.id);
			expect(view).toEqual(original);
			const a = compileWallFirstLayoutGeometryFresh(original);
			const b = compileWallFirstLayoutGeometryFresh(view);
			expect(sha(b)).toBe(sha(a));
		}
	});
});

describe('E3 — move a level datum by +0.5 m', () => {
	it('authored sources unchanged; derived world Y moves; floor-local records bit-identical', () => {
		const before = stackedDocument(3.5);
		const after = { ...before, levels: before.levels.map((level) => (level.id === 'level-1' ? { ...level, elevation: 4 } : level)) };
		expect(after.walls).toBe(before.walls);
		expect(after.junctions).toBe(before.junctions);
		const a = compileLevels(before).geometry;
		const b = compileLevels(after).geometry;
		// Level 0 is untouched bit for bit.
		expect(sha(b.walls.filter((wall) => wall.floorId === 'level-0'))).toBe(
			sha(a.walls.filter((wall) => wall.floorId === 'level-0')),
		);
		let maxDelta = 0;
		let floorLocalEqual = true;
		for (const wallA of a.walls.filter((wall) => wall.floorId === 'level-1')) {
			const wallB = b.walls.find((wall) => wall.wallId === wallA.wallId)!;
			floorLocalEqual &&= sha(wallA.solidSpans) === sha(wallB.solidSpans) && sha(wallA.sections) === sha(wallB.sections);
			maxDelta = Math.max(
				maxDelta,
				Math.abs(wallB.bounds3.min[1] - wallA.bounds3.min[1] - 0.5),
				Math.abs(wallB.bounds3.max[1] - wallA.bounds3.max[1] - 0.5),
			);
		}
		expect(floorLocalEqual).toBe(true);
		expect(maxDelta).toBe(0);
		const roomA = a.rooms.find((room) => room.roomId === 'L1-room')!;
		const roomB = b.rooms.find((room) => room.roomId === 'L1-room')!;
		expect([roomB.floorElevation - roomA.floorElevation, roomB.ceilingElevation - roomA.ceilingElevation]).toEqual([0.5, 0.5]);
		expect(roomB.floorPolygon).toEqual(roomA.floorPolygon);
	});
});
