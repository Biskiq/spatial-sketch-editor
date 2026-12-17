/**
 * P23B.3a S2 — the GENERAL Wall/Junction connectivity test (M-3a-1).
 *
 * The policy slice re-scopes the SUBJECT of the validity gates from "all Walls
 * in the document" to "Walls in the same connected component", so the component
 * test has to exist and be trusted before any gate consumes it. No gate is
 * re-scoped in this step: nothing in the shipped behaviour changes here.
 *
 * What these pins establish:
 *
 * - connectivity is JUNCTION IDENTITY, never coordinates — two Walls at exactly
 *   the same point with distinct ids are independent (D-9);
 * - the test covers Walls no Room boundary references, which the Room-only
 *   helper cannot see (§2.11.3 GAP 1);
 * - Room grouping derived from the general test agrees with `connectedRoomIds`
 *   wherever that helper is already correct, so the existing consumer needs no
 *   change;
 * - the output is deterministic for a given document and its membership does not
 *   depend on the authored Wall order.
 */
import { describe, expect, it } from 'vitest';

import { connectedRoomIds, junctionsShareTopologyComponent, roomIdsConnectedByTopology, topologyComponentKeyByJunctionId, topologyComponentKeyByRoomId, topologyComponentKeyByWallId, UNATTACHED_JUNCTION_COMPONENT, wallIdsConnectedTo, wallJunctionComponents, wallsShareTopologyComponent } from '@portfolio/layout-core/room';
import { createEmptyWallFirstLayoutDocument, LAYOUT_WALL_FIRST_FORMAT_VERSION, wallCubicChain, type LayoutDocumentFields, type LayoutWall, type LayoutWallCenterline } from '@portfolio/layout-core/wall';
import { validateWallFirstTopology } from '@portfolio/layout-core/topology';
import { deriveChainSpans, type LayoutVec2 } from '@portfolio/layout-core/geometry';

const LINE: LayoutWallCenterline = { kind: 'line' };

function wall(id: string, start: string, end: string) {
	return {
		id,
		levelId: 'floor',
		startJunctionId: start,
		endJunctionId: end,
		thickness: 0.2,
		height: 3,
		top: { kind: 'level' },
		centerline: LINE
	} as LayoutWall;
}

function documentOf(
	junctions: Array<[string, number, number]>,
	walls: LayoutWall[]
): LayoutDocumentFields {
	const base = createEmptyWallFirstLayoutDocument();
	base.formatVersion = LAYOUT_WALL_FIRST_FORMAT_VERSION;
	base.junctions = junctions.map(([id, x, z]) => ({ id, point: [x, z] as LayoutVec2 }));
	base.walls = walls;
	return base;
}

/** Two enclosures DELIBERATELY sharing the interior Wall at x = 3 (j-m → j-n). */
function sharedWallDocument(): LayoutDocumentFields {
	const base = documentOf(
		[
			['j-a', 0, 0],
			['j-m', 3, 0],
			['j-b', 6, 0],
			['j-c', 6, 4],
			['j-n', 3, 4],
			['j-d', 0, 4]
		],
		[
			wall('wall-a1', 'j-a', 'j-m'),
			wall('wall-a2', 'j-m', 'j-b'),
			wall('wall-b', 'j-b', 'j-c'),
			wall('wall-c1', 'j-c', 'j-n'),
			wall('wall-c2', 'j-n', 'j-d'),
			wall('wall-d', 'j-d', 'j-a'),
			wall('wall-e', 'j-m', 'j-n')
		]
	);
	base.rooms = [
		{
			id: 'room-left',
			name: 'Left',
			boundary: [
				{ wallId: 'wall-a1', direction: 'forward' },
				{ wallId: 'wall-e', direction: 'forward' },
				{ wallId: 'wall-c2', direction: 'reverse' },
				{ wallId: 'wall-d', direction: 'reverse' }
			],
			virtualEdges: [], overhead: 'closed',
		},
		{
			id: 'room-right',
			name: 'Right',
			boundary: [
				{ wallId: 'wall-a2', direction: 'forward' },
				{ wallId: 'wall-b', direction: 'forward' },
				{ wallId: 'wall-c1', direction: 'forward' },
				{ wallId: 'wall-e', direction: 'reverse' }
			],
			virtualEdges: [],
			overhead: 'closed' as const,
		}
	];
	return base;
}

describe('P23B.3a S2 — general Wall/Junction connectivity', () => {
	it('joins Walls that share an authored Junction id, and only those', () => {
		const document = sharedWallDocument();
		expect(wallsShareTopologyComponent(document, 'wall-a1', 'wall-e')).toBe(true);
		expect(wallsShareTopologyComponent(document, 'wall-a1', 'wall-c2')).toBe(true);
		// Everything in the fixture is one group (the two enclosures share wall-e).
		expect([...wallIdsConnectedTo(document, 'wall-e')].sort()).toEqual(
			[
				'wall-a1',
				'wall-a2',
				'wall-b',
				'wall-c1',
				'wall-c2',
				'wall-d',
				'wall-e'
			].sort()
		);
	});

	it('is coordinate-BLIND: identical endpoints with distinct ids stay independent (D-9)', () => {
		const document = documentOf(
			[
				['j-1-a', 0, 0],
				['j-1-b', 4, 0],
				['j-2-a', 4, 0],
				['j-2-b', 4, 4]
			],
			[wall('wall-1', 'j-1-a', 'j-1-b'), wall('wall-2', 'j-2-a', 'j-2-b')]
		);
		// The endpoints coincide exactly in X/Z...
		expect(document.junctions[1]!.point).toEqual(document.junctions[2]!.point);
		// ... and the two Walls are still separate components.
		expect(wallsShareTopologyComponent(document, 'wall-1', 'wall-2')).toBe(false);
		expect(wallJunctionComponents(document)).toHaveLength(2);
		// The same geometry with ONE shared id is one component.
		const joined = documentOf(
			[
				['j-1-a', 0, 0],
				['j-both', 4, 0],
				['j-2-b', 4, 4]
			],
			[wall('wall-1', 'j-1-a', 'j-both'), wall('wall-2', 'j-both', 'j-2-b')]
		);
		expect(wallsShareTopologyComponent(joined, 'wall-1', 'wall-2')).toBe(true);
		expect(wallJunctionComponents(joined)).toHaveLength(1);
	});

	it('covers Walls that no Room boundary references (GAP 1)', () => {
		const base = sharedWallDocument();
		// A standalone partition stub reaching one of the group's own Junctions.
		const withStub: LayoutDocumentFields = {
			...base,
			junctions: [...base.junctions, { id: 'j-stub', point: [3, 6] as LayoutVec2 }],
			walls: [...base.walls, wall('wall-stub', 'j-n', 'j-stub')]
		};
		expect(wallsShareTopologyComponent(withStub, 'wall-stub', 'wall-e')).toBe(true);
		// The general test sees it as part of the group...
		expect(wallIdsConnectedTo(withStub, 'wall-stub')).toContain('wall-e');
		// ... while the ROOM-only helper cannot (it never visits the stub).
		expect([...connectedRoomIds(withStub, 'room-left')].sort()).toEqual([
			'room-left',
			'room-right'
		]);
		// Derived Room grouping stays equal to the Room-only answer here.
		expect([...roomIdsConnectedByTopology(withStub, 'room-left')].sort()).toEqual([
			'room-left',
			'room-right'
		]);
	});

	it('derives Room grouping that agrees with connectedRoomIds wherever that helper is correct', () => {
		const shared = sharedWallDocument();
		expect(roomIdsConnectedByTopology(shared, 'room-left')).toEqual(
			connectedRoomIds(shared, 'room-left')
		);
		expect(roomIdsConnectedByTopology(shared, 'room-right')).toEqual(
			connectedRoomIds(shared, 'room-right')
		);
		const rooms = topologyComponentKeyByRoomId(shared);
		expect(rooms.get('room-left')).toBe(rooms.get('room-right'));
	});

	it('answers per an UNKNOWN Wall or Room with an empty result rather than a guess', () => {
		const document = sharedWallDocument();
		expect(topologyComponentKeyByWallId(document).get('missing-wall')).toBeUndefined();
		expect(wallIdsConnectedTo(document, 'missing-wall')).toEqual([]);
		expect(roomIdsConnectedByTopology(document, 'missing-room')).toEqual([]);
	});

	it('is deterministic, and its membership does not depend on the authored Wall order', () => {
		const document = sharedWallDocument();
		const first = wallJunctionComponents(document);
		expect(wallJunctionComponents(document)).toEqual(first);

		const reversed = documentOf(
			document.junctions.map((junction) => [junction.id, junction.point[0], junction.point[1]]),
			[...document.walls].reverse()
		);
		const membership = (value: readonly { wallIds: readonly string[] }[]) =>
			value.map((component) => [...component.wallIds].sort().join('|')).sort();
		expect(membership(wallJunctionComponents(reversed))).toEqual(membership(first));

		// Components are labelled by their first member in document order.
		expect(first.map((component) => component.key)).toEqual(['wall-a1']);
	});

	it('counts a CURVED chain as ONE Wall node, and keeps independent groups apart', () => {
		// Two enclosures plus a standalone cubic-chain Wall elsewhere: two components.
		const base = sharedWallDocument();
		const curved = wall('wall-bow', 'j-bow-a', 'j-bow-b');
		curved.centerline = wallCubicChain(
			[{ id: 'wall-bow:knot:1', point: [24, 4] as LayoutVec2 }],
			deriveChainSpans([
				[20, 0],
				[24, 4],
				[28, 0]
			] as LayoutVec2[])
		);
		const withCurve: LayoutDocumentFields = {
			...base,
			junctions: [
				...base.junctions,
				{ id: 'j-bow-a', point: [20, 0] as LayoutVec2 },
				{ id: 'j-bow-b', point: [28, 0] as LayoutVec2 }
			],
			walls: [...base.walls, curved]
		};
		const components = wallJunctionComponents(withCurve);
		expect(components).toHaveLength(2);
		const bowComponent = components.find((component) =>
			component.wallIds.includes('wall-bow')
		)!;
		// The chain is ONE node: its interior knot adds a point, not a Wall and not a
		// Junction, so the component still carries exactly its two endpoint Junctions.
		expect(bowComponent.wallIds).toEqual(['wall-bow']);
		expect(bowComponent.junctionIds).toEqual(['j-bow-a', 'j-bow-b']);
		expect(bowComponent.roomIds).toEqual([]);
		expect(wallsShareTopologyComponent(withCurve, 'wall-bow', 'wall-a1')).toBe(false);
	});

	it('answers for a Junction that NO Wall references, so a scoped coincidence rule cannot drop it', () => {
		const base = { ...sharedWallDocument(), rooms: [] };
		const withOrphans: LayoutDocumentFields = {
			...base,
			junctions: [
				...base.junctions,
				// Two authored Junctions no Wall references, at exactly the same point.
				{ id: 'j-orphan-1', point: [40, 0] as LayoutVec2 },
				{ id: 'j-orphan-2', point: [40, 0] as LayoutVec2 }
			]
		};
		const keyByJunctionId = topologyComponentKeyByJunctionId(withOrphans);
		// Both unattached, so both take the explicit unattached label...
		expect(keyByJunctionId.get('j-orphan-1')).toBe(UNATTACHED_JUNCTION_COMPONENT);
		expect(keyByJunctionId.get('j-orphan-2')).toBe(UNATTACHED_JUNCTION_COMPONENT);
		// ... which keeps their coincidence INVALID rather than silently unclassified.
		expect(junctionsShareTopologyComponent(withOrphans, 'j-orphan-1', 'j-orphan-2')).toBe(true);
		// An unattached Junction is never in a Wall component (D-9: no shared identity).
		expect(keyByJunctionId.get('j-a')).toBe(keyByJunctionId.get('j-b'));
		expect(junctionsShareTopologyComponent(withOrphans, 'j-orphan-1', 'j-a')).toBe(false);
		// Wall components are unaffected: the orphans form none of their own.
		expect(wallJunctionComponents(withOrphans)).toHaveLength(1);
	});
});

describe('component-scoped topology validation', () => {
	it('admits overlap across independent components and refuses the same overlap inside one', () => {
		const independent = documentOf(
			[
				['l-a', 0, 0],
				['l-b', 6, 0],
				['r-a', 3, 0],
				['r-b', 9, 0]
			],
			[wall('wall-left', 'l-a', 'l-b'), wall('wall-right', 'r-a', 'r-b')]
		);
		expect(wallsShareTopologyComponent(independent, 'wall-left', 'wall-right')).toBe(false);
		expect(validateWallFirstTopology(independent)).toBeUndefined();

		const sameComponent = documentOf(
			[
				['j-a', 0, 0],
				['j-b', 6, 0],
				['j-c', 3, 0]
			],
			[wall('wall-long', 'j-a', 'j-b'), wall('wall-short', 'j-c', 'j-b')]
		);
		expect(wallsShareTopologyComponent(sameComponent, 'wall-long', 'wall-short')).toBe(true);
		expect(validateWallFirstTopology(sameComponent)).toMatchObject({
			code: 'unsupported_wall_topology',
			targetId: 'wall-short'
		});
	});

	it('reports the first failing component in document order without changing its verdict', () => {
		const ordered = documentOf(
			[
				['solo-a', 0, 0],
				['solo-b', 6, 0],
				['solo-c', 3, 0],
				['late-a', 0, 10],
				['late-b', 6, 10],
				['late-c', 3, 10]
			],
			[
				wall('solo-long', 'solo-a', 'solo-b'),
				wall('solo-short', 'solo-c', 'solo-b'),
				wall('late-long', 'late-a', 'late-b'),
				wall('late-short', 'late-c', 'late-b')
			]
		);
		expect(validateWallFirstTopology(ordered)).toMatchObject({
			code: 'unsupported_wall_topology',
			targetId: 'solo-short'
		});
		expect(wallsShareTopologyComponent(ordered, 'solo-long', 'late-long')).toBe(false);
		const lateOnly = documentOf(
			[
				['late-a', 0, 10],
				['late-b', 6, 10],
				['late-c', 3, 10]
			],
			[wall('late-long', 'late-a', 'late-b'), wall('late-short', 'late-c', 'late-b')]
		);
		expect(validateWallFirstTopology(lateOnly)).toMatchObject({
			code: 'unsupported_wall_topology',
			targetId: 'late-short'
		});
	});

	it('keeps unattached coincident junctions refused and admits an unattached junction on a wall junction', () => {
		const base = { ...sharedWallDocument(), rooms: [] };
		const withOrphans: LayoutDocumentFields = {
			...base,
			junctions: [
				...base.junctions,
				{ id: 'j-orphan-1', point: [40, 0] as LayoutVec2 },
				{ id: 'j-orphan-2', point: [40, 0] as LayoutVec2 }
			]
		};
		expect(junctionsShareTopologyComponent(withOrphans, 'j-orphan-1', 'j-orphan-2')).toBe(true);
		expect(validateWallFirstTopology(withOrphans)).toMatchObject({
			code: 'duplicate_junction_point',
			targetId: 'j-orphan-2'
		});

		const danglingOnWall: LayoutDocumentFields = {
			...base,
			junctions: [...base.junctions, { id: 'j-dangling', point: [0, 0] as LayoutVec2 }]
		};
		expect(junctionsShareTopologyComponent(danglingOnWall, 'j-dangling', 'j-a')).toBe(false);
		expect(validateWallFirstTopology(danglingOnWall)).toBeUndefined();
	});
});
