/**
 * ML11b — raised architecture authored through the production planners.
 *
 * These cases do not construct a finished document by hand. A floor slab is
 * authored with `planCreateRegion`, the closet and mezzanine are chains planned
 * by `planWallChain`, and the mezzanine partition is planned against the actual
 * slab-base host Walls. The production path is the oracle: what compiles here is
 * what the editor's Ink commit can produce.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometryFresh,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	createEmptyWallFirstLayoutDocument,
	planWallChain,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import { planCreateRegion } from '@portfolio/layout-core/room';
import { validateWallFirstTopology } from '@portfolio/layout-core/topology';
import { captureFor } from './__fixtures__/layout-id-capture';

const FOOTPRINT: LayoutVec2[] = [
	[0, 0],
	[6, 0],
	[6, 4],
	[0, 4],
];
const SLAB_TOP = 3;
const CLOSET_HEIGHT = 2.6;
const MEZZANINE_HEIGHT = 1.1;

function planRegion(baseline: LayoutDocumentWallFirst) {
	const plan = planCreateRegion({
		baseline,
		capture: captureFor('ml11b-authored-slab'),
		intent: {
			role: 'floor',
			footprint: FOOTPRINT,
			elevation: SLAB_TOP,
			thickness: 0.2,
		},
	});
	if (plan.kind !== 'success') throw new Error(plan.rejection.message);
	return plan;
}

function planRing(
	baseline: LayoutDocumentWallFirst,
	name: string,
	baseOffset: number,
	height: number,
) {
	const plan = planWallChain({
		baseline,
		points: FOOTPRINT,
		close: true,
		capture: captureFor(`ml11b-authored-${name}`),
		levelId: baseline.levels[0]!.id,
		baseOffset,
		height,
	});
	if (plan.kind !== 'success') throw new Error(plan.rejection.message);
	return plan;
}

function compile(document: LayoutDocumentWallFirst) {
	const result = compileWallFirstLayoutGeometryFresh(document);
	expect(result.issues.filter((issue) => issue.severity !== 'warning')).toEqual([]);
	return result.geometry;
}

function junctionPoint(document: LayoutDocumentWallFirst, junctionId: string): LayoutVec2 {
	return document.junctions.find((junction) => junction.id === junctionId)!.point;
}

function wallAt(
	document: LayoutDocumentWallFirst,
	baseOffset: number,
	from: LayoutVec2,
	to: LayoutVec2,
) {
	const wall = document.walls.find((candidate) => {
		if ((candidate.baseOffset ?? 0) !== baseOffset) return false;
		const start = junctionPoint(document, candidate.startJunctionId);
		const end = junctionPoint(document, candidate.endJunctionId);
		const forward =
			Math.hypot(start[0] - from[0], start[1] - from[1]) < 1e-9 &&
			Math.hypot(end[0] - to[0], end[1] - to[1]) < 1e-9;
		const reverse =
			Math.hypot(start[0] - to[0], start[1] - to[1]) < 1e-9 &&
			Math.hypot(end[0] - from[0], end[1] - from[1]) < 1e-9;
		return forward || reverse;
	});
	if (wall === undefined) throw new Error(`Missing Wall ${from} → ${to} at base ${baseOffset}`);
	return wall;
}

function authoredStack() {
	const baseline = createEmptyWallFirstLayoutDocument();
	const slab = planRegion(baseline);
	const closet = planRing(slab.document, 'closet', 0, CLOSET_HEIGHT);
	const mezzanine = planRing(closet.document, 'mezzanine', SLAB_TOP, MEZZANINE_HEIGHT);
	return { document: mezzanine.document, regionId: slab.regionId };
}

describe('ML11b — raised architecture through production authoring', () => {
	it('plans a closet under a mezzanine slab without sharing its topology', () => {
		const { document, regionId } = authoredStack();
		expect(validateWallFirstTopology(document)).toBeUndefined();
		const geometry = compile(document);
		const region = document.regions.find((candidate) => candidate.id === regionId)!;
		expect(region.elevation).toBe(SLAB_TOP);
		expect(region.role).toBe('floor');

		const ground = geometry.rooms.find((room) => room.floorElevation === 0)!;
		const raised = geometry.rooms.find((room) => room.floorElevation === SLAB_TOP)!;
		expect(ground).toBeDefined();
		expect(raised).toBeDefined();
		expect(ground.ceilingElevation).toBe(CLOSET_HEIGHT);
		expect(raised.ceilingElevation).toBe(SLAB_TOP + MEZZANINE_HEIGHT);

		// Same plan corners, two distinct nodes: the closet is physically under the
		// mezzanine, never joined to it by a projected identity.
		const groundJunctions = document.junctions.filter((junction) =>
			document.walls.some(
				(wall) =>
					(wall.startJunctionId === junction.id || wall.endJunctionId === junction.id) &&
					(wall.baseOffset ?? 0) === 0,
			),
		);
		const raisedJunctions = document.junctions.filter((junction) =>
			document.walls.some(
				(wall) =>
					(wall.startJunctionId === junction.id || wall.endJunctionId === junction.id) &&
					wall.baseOffset === SLAB_TOP,
			),
		);
		expect(groundJunctions).toHaveLength(4);
		expect(raisedJunctions).toHaveLength(4);
		expect(groundJunctions.map((junction) => junction.id)).not.toEqual(
			raisedJunctions.map((junction) => junction.id),
		);
		const raisedIds = new Set(raisedJunctions.map(({ id }) => id));
		expect(groundJunctions.filter(({ id }) => raisedIds.has(id))).toHaveLength(0);
		expect(groundJunctions.map(({ point }) => point).sort()).toEqual(
			raisedJunctions.map(({ point }) => point).sort(),
		);
	});

	it('stands and splits a partition on the authored slab', () => {
		const { document: stacked, regionId } = authoredStack();
		const south = wallAt(stacked, SLAB_TOP, [0, 0], [6, 0]);
		const north = wallAt(stacked, SLAB_TOP, [0, 4], [6, 4]);
		const partition = planWallChain({
			baseline: stacked,
			points: [
				[3, 0],
				[3, 4],
			],
			close: false,
			capture: captureFor('ml11b-authored-partition'),
			levelId: stacked.levels[0]!.id,
			baseOffset: SLAB_TOP,
			height: MEZZANINE_HEIGHT,
			endpointHostSnaps: [
				{ pointIndex: 0, wallId: south.id },
				{ pointIndex: 1, wallId: north.id },
			],
		});
		if (partition.kind !== 'success') throw new Error(partition.rejection.message);
		const document = partition.document;
		expect(validateWallFirstTopology(document)).toBeUndefined();
		const geometry = compile(document);
		expect(document.regions.find((candidate) => candidate.id === regionId)!.elevation).toBe(
			SLAB_TOP,
		);

		// The partition rests on the slab top and divides the mezzanine Room.
		const raisedRooms = geometry.rooms.filter((room) => room.floorElevation === SLAB_TOP);
		expect(raisedRooms).toHaveLength(2);
		for (const room of raisedRooms) expect(room.baseOffset).toBe(SLAB_TOP);
		const partitionWall = document.walls.find(
			(wall) =>
				wall.baseOffset === SLAB_TOP &&
				Math.abs(junctionPoint(document, wall.startJunctionId)[0] - 3) < 1e-9 &&
				Math.abs(junctionPoint(document, wall.endJunctionId)[0] - 3) < 1e-9,
		)!;
		expect(partitionWall).toBeDefined();
		for (const junctionId of [
			partitionWall.startJunctionId,
			partitionWall.endJunctionId,
		]) {
			const incidentBases = document.walls
				.filter(
					(wall) =>
						wall.startJunctionId === junctionId || wall.endJunctionId === junctionId,
				)
				.map((wall) => wall.baseOffset ?? 0);
			expect(new Set(incidentBases)).toEqual(new Set([SLAB_TOP]));
		}
		// The closet below remains untouched by the slab partition.
		expect(geometry.rooms.find((room) => room.floorElevation === 0)).toBeDefined();
	});

	it('refuses an explicit attachment across bases without writing', () => {
		const { document } = authoredStack();
		const mezzanineSouth = wallAt(document, SLAB_TOP, [0, 0], [6, 0]);
		const before = JSON.stringify(document);
		const hostRefusal = planWallChain({
			baseline: document,
			points: [
				[3, 0],
				[3, 4],
			],
			close: false,
			capture: captureFor('ml11b-authored-cross-base-host'),
			levelId: document.levels[0]!.id,
			baseOffset: 0,
			height: CLOSET_HEIGHT,
			endpointHostSnaps: [{ pointIndex: 0, wallId: mezzanineSouth.id }],
		});
		expect(hostRefusal).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'junction_mixed_base' },
		});
		expect(JSON.stringify(document)).toBe(before);

		const mezzanineJunction = mezzanineSouth.startJunctionId;
		const junctionRefusal = planWallChain({
			baseline: document,
			points: [
				junctionPoint(document, mezzanineJunction),
				[3, 3],
			],
			close: false,
			capture: captureFor('ml11b-authored-cross-base-junction'),
			levelId: document.levels[0]!.id,
			baseOffset: 0,
			height: CLOSET_HEIGHT,
			endpointJunctionSnaps: [{ pointIndex: 0, junctionId: mezzanineJunction }],
		});
		expect(junctionRefusal).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'junction_mixed_base' },
		});
		expect(JSON.stringify(document)).toBe(before);
	});

	it('refuses a same offset on another Level without writing', () => {
		const document = createEmptyWallFirstLayoutDocument();
		document.levels[0] = {
			...document.levels[0]!,
			id: 'lower',
			name: 'Lower',
			elevation: 0,
		};
		document.levels.push({
			...document.levels[0]!,
			id: 'upper',
			name: 'Upper',
			elevation: 3,
		});
		const lower = planWallChain({
			baseline: document,
			points: FOOTPRINT,
			close: true,
			capture: captureFor('ml11b-authored-lower'),
			levelId: 'lower',
			baseOffset: 0,
			height: CLOSET_HEIGHT,
		});
		if (lower.kind !== 'success') throw new Error(lower.rejection.message);
		const lowerSouth = wallAt(lower.document, 0, [0, 0], [6, 0]);
		const upperStart = lower.document.junctions.find(
			(junction) => junction.id === lowerSouth.startJunctionId,
		)!;
		const upperEnd = lower.document.junctions.find(
			(junction) => junction.id === lowerSouth.endJunctionId,
		)!;
		lower.document.junctions.push(
			{ ...upperStart, id: 'upper-start' },
			{ ...upperEnd, id: 'upper-end' },
		);
		const upperSouth = {
			...lowerSouth,
			id: 'upper-south',
			levelId: 'upper',
			startJunctionId: 'upper-start',
			endJunctionId: 'upper-end',
		};
		lower.document.walls.push(upperSouth);
		const before = JSON.stringify(lower.document);

		const hostRefusal = planWallChain({
			baseline: lower.document,
			points: [
				[3, 0],
				[3, 4],
			],
			close: false,
			capture: captureFor('ml11b-authored-cross-level-host'),
			levelId: document.levels[0]!.id,
			baseOffset: 0,
			height: CLOSET_HEIGHT,
			endpointHostSnaps: [{ pointIndex: 0, wallId: upperSouth.id }],
		});
		expect(hostRefusal).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'junction_mixed_base' },
		});
		expect(JSON.stringify(lower.document)).toBe(before);

		const upperJunction = 'upper-start';
		const junctionRefusal = planWallChain({
			baseline: lower.document,
			points: [junctionPoint(lower.document, upperJunction), [3, 3]],
			close: false,
			capture: captureFor('ml11b-authored-cross-level-junction'),
			levelId: document.levels[0]!.id,
			baseOffset: 0,
			height: CLOSET_HEIGHT,
			endpointJunctionSnaps: [{ pointIndex: 0, junctionId: upperJunction }],
		});
		expect(junctionRefusal).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'junction_mixed_base' },
		});
		expect(JSON.stringify(lower.document)).toBe(before);
	});
});
