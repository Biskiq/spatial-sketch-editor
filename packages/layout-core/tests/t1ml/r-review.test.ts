/**
 * DISPOSABLE T1 multilevel review experiments: R1 identity and global validation,
 * R2 world-band Region overlap, R3 Layout Object ownership, R4 overhead
 * undersides, R5 one-shot datum carry, R6 level order.
 */
import { describe, expect, it } from 'vitest';
import { compileWallFirstLayoutGeometryFresh, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import { withLayoutIdentity } from '@portfolio/layout-core/plan';
import { regionGeometryIssues } from '@portfolio/layout-core/room';
import { planWallChain, validateWallFirstLayoutDocument, type LayoutObject } from '@portfolio/layout-core/wall';
import { freshCapture } from '../__fixtures__/layout-id-capture';
import {
	carryPartition,
	compileLevels,
	globalIssues,
	levelOrderIssues,
	overheadProposed,
	overheadToday,
	projectLevel,
	rectangleParts,
	RECT,
	spliceLevel,
	stackedDocument,
	worldRegionOverlaps,
	type MlDocument,
	type MlRegion,
} from './ml-harness';

const region = (
	id: string,
	levelId: string,
	role: 'floor' | 'overhead',
	points: LayoutVec2[],
	elevation: number,
	thickness: number,
	form: MlRegion['form'] = { kind: 'flat' },
): MlRegion => ({
	id,
	levelId,
	role,
	footprint: { kind: 'polygon', points },
	elevation,
	thickness,
	form,
	intendedGaps: [],
});

const SQUARE: LayoutVec2[] = [
	[1, 1],
	[3, 1],
	[3, 2],
	[1, 2],
];
const ELSEWHERE: LayoutVec2[] = [
	[10, 10],
	[12, 10],
	[12, 12],
	[10, 12],
];

describe('R1 — identity and reference integrity across projection and splice', () => {
	it('per-level validation passes while a cross-level duplicate id exists; only the global gate refuses it', () => {
		const doc = stackedDocument();
		// A faulty copy reuses a level-0 Region id on level 1; each projection holds one 'deck'.
		const bad: MlDocument = {
			...doc,
			regions: [region('deck', 'level-0', 'floor', SQUARE, 0.3, 0.3), region('deck', 'level-1', 'floor', SQUARE, 0.3, 0.3)],
		};
		for (const level of bad.levels)
			expect(validateWallFirstLayoutDocument(projectLevel(bad, level.id)).success).toBe(true);
		expect(globalIssues(bad).map((issue) => [issue.code, issue.id])).toEqual([['duplicate_id', 'deck']]);
	});

	it('detects a duplicate across families and levels (a level-1 Region named like a level-0 Wall)', () => {
		const doc = stackedDocument();
		const bad: MlDocument = { ...doc, regions: [region('L0-w0', 'level-1', 'floor', SQUARE, 0, 0.1)] };
		expect(validateWallFirstLayoutDocument(projectLevel(bad, 'level-1')).success).toBe(true);
		expect(globalIssues(bad).map((issue) => issue.code)).toEqual(['duplicate_id']);
	});

	it('captured ids from a level planner do not collide with other levels and pass the global gate', () => {
		const doc = stackedDocument();
		const view = projectLevel(doc, 'level-1');
		const plan = planWallChain({
			baseline: view,
			points: [
				[5, 0],
				[7, 0],
			],
			close: false,
			capture: freshCapture(),
			levelId: view.floor.id,
			height: 3,
		});
		expect(plan.kind).toBe('success');
		if (plan.kind !== 'success') return;
		expect(globalIssues(spliceLevel(doc, 'level-1', plan.document))).toEqual([]);
	});

	it('identity resolution on a projection prunes other levels; resolution on the whole document keeps them', () => {
		const doc = stackedDocument();
		const ledger = withLayoutIdentity(projectLevel(doc, 'level-0') as never).identity!;
		const whole = { ...doc, identity: ledger };
		// Resolving the level-1 projection drops every level-0 assignment.
		const projected = withLayoutIdentity(projectLevel(whole, 'level-1')).identity!;
		expect(Object.keys(projected.rooms)).toEqual(['L1-room']);
		// The splice ignores a projection's ledger: the document keeps its own.
		const spliced = spliceLevel(whole, 'level-1', { ...projectLevel(whole, 'level-1'), identity: projected });
		expect(spliced.identity).toBe(ledger);
		expect(spliced.identity!.rooms['L0-room']).toBe(ledger.rooms['L0-room']);
	});
});

describe('R2 — Region overlap on world bands across every level', () => {
	// Levels at 0, 3 and 6; a level-0 gable roof rises through level 1 into level 2.
	const threeLevels = (): MlDocument => ({
		...stackedDocument(),
		levels: [
			{ id: 'level-0', name: 'Ground', elevation: 0 },
			{ id: 'level-1', name: 'First', elevation: 3.5 },
			{ id: 'level-2', name: 'Second', elevation: 7 },
		],
		regions: [
			region('roof', 'level-0', 'overhead', SQUARE, 3.2, 0.2, {
				kind: 'gable',
				rise: 4.5,
				azimuth: Math.PI / 2,
				ridgeOffset: 0,
			}),
			region('platform', 'level-2', 'floor', SQUARE, 0.4, 0.3),
			region('terrace', 'level-2', 'floor', ELSEWHERE, 0.4, 0.3),
		],
	});

	it('world-band G5 agrees with today’s same-level G5 on a single level', () => {
		const doc = stackedDocument();
		const same: MlDocument = {
			...doc,
			regions: [region('a', 'level-0', 'floor', SQUARE, 0.5, 0.3), region('b', 'level-0', 'floor', SQUARE, 0.6, 0.3)],
		};
		const today = regionGeometryIssues(projectLevel(same, 'level-0').regions).filter((issue) => issue.code === 'region_overlap');
		expect(today.length).toBe(1);
		expect(worldRegionOverlaps(same)).toEqual([{ a: 'a', b: 'b', levels: ['level-0', 'level-0'] }]);
	});

	it('finds a non-adjacent overlap that a neighbour-level check misses', () => {
		const doc = threeLevels();
		expect(worldRegionOverlaps(doc, { adjacentOnly: true })).toEqual([]);
		expect(worldRegionOverlaps(doc)).toEqual([{ a: 'platform', b: 'roof', levels: ['level-2', 'level-0'] }]);
		expect(globalIssues(doc).map((issue) => [issue.code, issue.id])).toEqual([['region_overlap', 'platform|roof']]);
	});

	it('a datum edit that brings two levels’ Regions into contact is refused by the same gate', () => {
		const doc: MlDocument = {
			...stackedDocument(),
			regions: [
				region('ceiling', 'level-0', 'overhead', SQUARE, 3.2, 0.2),
				region('deck', 'level-1', 'floor', SQUARE, 0, 0.05),
			],
		};
		expect(globalIssues(doc)).toEqual([]);
		const lowered = { ...doc, levels: doc.levels.map((level) => (level.id === 'level-1' ? { ...level, elevation: 3.4 } : level)) };
		expect(globalIssues(lowered).map((issue) => issue.code)).toEqual(['region_overlap']);
	});
});

describe('R3 — Layout Object ownership', () => {
	const box = (id: string, levelId: string, y: number, roomId?: string) => ({
		id,
		levelId,
		kind: 'box' as const,
		position: [2, y, 1.5] as [number, number, number],
		rotation: [0, 0, 0] as [number, number, number],
		dimensions: [0.5, 0.5, 0.5] as [number, number, number],
		...(roomId ? { roomId } : {}),
	});

	it('an object compiles in its own level, with world Y = level datum + authored Y', () => {
		const doc: MlDocument = { ...stackedDocument(), objects: [box('lamp', 'level-1', 0.25, 'L1-room')] };
		expect(globalIssues(doc)).toEqual([]);
		const merged = compileLevels(doc).geometry;
		const lamp = merged.objects.find((object) => object.objectId === 'lamp')!;
		expect([lamp.worldAabb.min[1], lamp.worldAabb.max[1]]).toEqual([3.5, 4]);
		expect(merged.floors.find((floor) => floor.floorId === 'level-1')!.roomIds).toEqual(['L1-room']);
	});

	it('a datum edit moves owned objects with no authored change', () => {
		const doc: MlDocument = { ...stackedDocument(), objects: [box('lamp', 'level-1', 0.25)] };
		const raised = { ...doc, levels: doc.levels.map((level) => (level.id === 'level-1' ? { ...level, elevation: 4 } : level)) };
		expect(raised.objects).toBe(doc.objects);
		const y = (d: MlDocument) => compileLevels(d).geometry.objects[0]!.worldAabb.min[1];
		expect(y(raised) - y(doc)).toBe(0.5);
	});

	it('an object naming another level’s Room is refused as cross_level_reference, not missing_reference', () => {
		const doc: MlDocument = { ...stackedDocument(), objects: [box('lamp', 'level-1', 0.25, 'L0-room')] };
		// The projection alone sees a dangling Room and would report the wrong cause.
		const projected = validateWallFirstLayoutDocument(projectLevel(doc, 'level-1'));
		expect(projected.success ? [] : projected.issues.map((issue) => issue.code)).toContain('missing_reference');
		expect(globalIssues(doc).map((issue) => issue.code)).toEqual(['cross_level_reference']);
	});

	it('round trip: splice keeps level-relative Y and the owning level', () => {
		const doc: MlDocument = { ...stackedDocument(), objects: [box('lamp', 'level-1', 0.25)] };
		const view = projectLevel(doc, 'level-1');
		expect((view.objects[0] as LayoutObject).position[1]).toBe(3.75);
		const back = spliceLevel(doc, 'level-1', view);
		expect(back.objects[0]).toMatchObject({ levelId: 'level-1', position: [2, 0.25, 1.5] });
	});
});

describe('R4 — overhead support under upper storeys, raised Regions and double height', () => {
	it('an open-to-sky lower Room under an upper storey hangs from the upper floor, not the upper lid', () => {
		const doc = stackedDocument();
		const open: MlDocument = {
			...doc,
			rooms: doc.rooms.map((room) => (room.id === 'L0-room' ? { ...room, overhead: 'open-to-sky' as const } : room)),
		};
		const merged = compileLevels(open).geometry;
		expect(overheadToday(merged, 2, 1.5, 1)).toBe(6.5);
		expect(overheadProposed(open, merged, 2, 1.5, 1)).toEqual({ elevation: 3.5, source: 'room-floor:L1-room' });
	});

	it('a closed lower Room keeps its own lid when it sits below the upper floor', () => {
		const doc = stackedDocument();
		const merged = compileLevels(doc).geometry;
		expect(overheadProposed(doc, merged, 2, 1.5, 1)).toEqual({ elevation: 3, source: 'lid-or-overhead-region' });
	});

	it('a raised floor Region offers its underside to content below it', () => {
		const doc: MlDocument = { ...stackedDocument(), regions: [region('mezzanine', 'level-0', 'floor', SQUARE, 1.5, 0.2)] };
		const merged = compileLevels(doc).geometry;
		expect(overheadToday(merged, 2, 1.5, 0.5)).toBe(3);
		expect(overheadProposed(doc, merged, 2, 1.5, 0.5)).toEqual({ elevation: 1.3, source: 'region-underside:mezzanine' });
		// Above the platform the Room lid remains the overhead.
		expect(overheadProposed(doc, merged, 2, 1.5, 1.6)!.elevation).toBe(3);
	});

	it('double height: the void reaches the tall lid; the gallery above part of it is nearer', () => {
		const hall = rectangleParts('H', RECT, { height: 7 });
		const gallery = rectangleParts('G', [
			[0, 2],
			[4, 2],
			[4, 3],
			[0, 3],
		]);
		const doc: MlDocument = {
			...stackedDocument(),
			junctions: [
				...hall.junctions.map((junction) => ({ ...junction, levelId: 'level-0' })),
				...gallery.junctions.map((junction) => ({ ...junction, levelId: 'level-1' })),
			],
			walls: [...hall.walls, ...gallery.walls],
			rooms: [hall.room, gallery.room],
		};
		expect(globalIssues(doc)).toEqual([]);
		const merged = compileLevels(doc).geometry;
		expect(overheadProposed(doc, merged, 2, 1, 1)).toEqual({ elevation: 7, source: 'lid-or-overhead-region' });
		expect(overheadProposed(doc, merged, 2, 2.5, 1)).toEqual({ elevation: 3.5, source: 'room-floor:G-room' });
	});
});

describe('R5 — one-shot datum carry eligibility', () => {
	const doc: MlDocument = {
		...stackedDocument(),
		regions: [
			// A level-1 dais and a level-0 plinth whose top meets the level-1 floor plane.
			region('dais', 'level-1', 'floor', [[0.5, 0.5], [1.5, 0.5], [1.5, 1.5], [0.5, 1.5]], 0.3, 0.3),
			region('plinth', 'level-0', 'floor', [[2.5, 0.5], [3.5, 0.5], [3.5, 1.5], [2.5, 1.5]], 3.5, 0.5),
		],
	};
	const merged = compileLevels(doc).geometry;
	const root = (id: string, x: number, z: number, baseY: number, height = 0.5) => ({
		id,
		x,
		z,
		baseY,
		topY: baseY + height,
		halfWidth: 0.2,
	});

	it('partitions roots by the supports touching their base', () => {
		const result = carryPartition(merged, 'level-1', [
			root('bench', 2, 2.5, 3.5),
			root('statue', 1, 1, 3.8),
			root('vase', 1, 1, 4.3),
			root('table', 2, 2.5, 0),
			root('drone', 2, 2.5, 5),
			root('urn', 3, 1, 4),
			root('bust', 3, 1, 3.5),
		]);
		expect(result.carry).toEqual(['bench', 'statue', 'vase']);
		expect(result.stay).toEqual([
			{ id: 'table', reason: 'rests-on-another-level' },
			{ id: 'drone', reason: 'not-resting' },
			{ id: 'urn', reason: 'rests-on-content-that-stays' },
			{ id: 'bust', reason: 'also-rests-on-another-level' },
		]);
	});
});

describe('R6 — strictly increasing level elevations', () => {
	it('refuses equal or descending elevations in stored order', () => {
		const doc = stackedDocument();
		expect(levelOrderIssues(doc)).toEqual([]);
		const equal = { ...doc, levels: doc.levels.map((level) => ({ ...level, elevation: 0 })) };
		expect(levelOrderIssues(equal).map((issue) => issue.code)).toEqual(['level_order']);
		const swapped = { ...doc, levels: [...doc.levels].reverse() };
		expect(globalIssues(swapped).map((issue) => issue.code)).toEqual(['level_order']);
	});
});

it('R0 — the single-level compile is unchanged by the harness object lift', () => {
	const single = projectLevel(stackedDocument(), 'level-0');
	expect(compileWallFirstLayoutGeometryFresh(single).issues.filter((issue) => issue.severity !== 'warning')).toEqual([]);
});
