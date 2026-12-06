/**
 * SP3 · Wall topology never touches a floor-backed Space (plan W6, FB6).
 *
 * Face extraction, reconciliation, I5 and I7 see only walled Spaces. Every
 * Wall planner on a Level with a floor-backed Space must carry the record
 * verbatim and never match it to a Wall face or let a new Room take its id.
 */
import { describe, expect, it } from 'vitest';

import { validateLayoutDocument } from '@portfolio/layout-core/level';
import { planRigidWallMove } from '@portfolio/layout-core/precision';
import {
	planDeleteWall,
	planWallChain,
	planWallSplit,
	type LayoutDocument,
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

function terraceDocument(divisions = false): LayoutDocument {
	const ground = storey('ground', 0, 3, 4, divisions);
	return {
		...ground,
		regions: [slab('terrace-floor', 'ground', 'floor', 0.3, box(14, 0, 20, 4), 0.1)],
		rooms: [...ground.rooms, TERRACE],
	};
}

function expectCarried(document: LayoutDocument) {
	expect(document.rooms.filter((room) => room.id === 'terrace')).toEqual([TERRACE]);
	expect(document.rooms.filter((room) => room.floorRegionId !== undefined)).toHaveLength(1);
	const gate = validateLayoutDocument(document);
	expect(gate.success, JSON.stringify(gate.success ? [] : gate.issues)).toBe(true);
}

describe('SP3 W6 · Wall planners carry a floor-backed Space verbatim', () => {
	it('admits the fixture', () => expectCarried(terraceDocument()));

	it('carries it through a closed chain drawn right over its floor', () => {
		const baseline = terraceDocument();
		const plan = planWallChain({
			baseline,
			levelId: 'ground',
			points: box(13, -1, 21, 5),
			height: 3,
			close: true,
			capture: captureFor('aroundterrace'),
		});
		expect(plan.kind, plan.kind === 'rejected' ? plan.rejection.message : '').toBe('success');
		if (plan.kind !== 'success') return;
		expectCarried(plan.document);
		expect(plan.document.rooms.length).toBe(baseline.rooms.length + 1);
	});

	it('carries it through a divider that splits the hall', () => {
		const plan = planWallChain({
			baseline: terraceDocument(),
			levelId: 'ground',
			points: [
				[6, 0],
				[6, 4],
			],
			height: 3,
			close: false,
			capture: captureFor('dividerplan'),
		});
		expect(plan.kind).toBe('success');
		if (plan.kind === 'success') expectCarried(plan.document);
	});

	it('carries it through a Wall delete that merges Rooms', () => {
		const baseline = terraceDocument(true);
		const divider = baseline.walls.find((wall) => wall.id.includes('divider'))!;
		const plan = planDeleteWall(baseline, divider.id, captureFor('mergeplan'), 'ground');
		expect(plan.kind, plan.kind === 'rejected' ? plan.rejection.message : '').toBe('success');
		if (plan.kind === 'success') expectCarried(plan.document);
	});

	it('carries it through a Wall split and a rigid Wall move', () => {
		const baseline = terraceDocument();
		const wall = baseline.walls[0]!;
		let n = 0;
		const split = planWallSplit(baseline, wall.id, 2, {
			nextJunctionId: () => `split-j-${n++}`,
			nextWallId: () => `split-w-${n++}`,
		});
		expect(split.kind).toBe('success');
		if (split.kind === 'success') expectCarried(split.document);
		const moved = planRigidWallMove(baseline, wall.id, [0, -0.5]);
		expect(moved.kind, JSON.stringify(moved)).toBe('success');
		if (moved.kind === 'success') expectCarried(moved.document);
	});

	it('keeps the Space at its Room-list index through Wall edits', () => {
		const ground = terraceDocument();
		const baseline: LayoutDocument = {
			...ground,
			rooms: [TERRACE, ...ground.rooms.filter((room) => room.id !== 'terrace')],
		};
		const moved = planRigidWallMove(baseline, baseline.walls[0]!.id, [0, -0.5]);
		expect(moved.kind, JSON.stringify(moved)).toBe('success');
		if (moved.kind === 'success') {
			expect(moved.document.rooms.map((room) => room.id)).toEqual(
				baseline.rooms.map((room) => room.id),
			);
		}
		const divided = planWallChain({
			baseline,
			levelId: 'ground',
			points: [
				[6, 0],
				[6, 4],
			],
			height: 3,
			close: false,
			capture: captureFor('dividerorder'),
		});
		expect(divided.kind).toBe('success');
		if (divided.kind === 'success') expect(divided.document.rooms[0]).toEqual(TERRACE);
	});
});
