/**
 * S1 · Layout surface correspondence on the production Wall builder.
 *
 * Each case runs a real Layout planner, compiles both revisions, charts the
 * emitted Wall and Room surfaces and transitions them through the planner's
 * own accepted lineage. Samples are drawn on a chart grid and at every chart
 * vertex; assertions measure transfers, not intentions.
 */
import { describe, expect, it } from 'vitest';
import {
	chartBarycentric,
	chartDomainPoint,
	locateChartTriangle,
	type Chart2,
	type ChartDomain,
	type ChartTransition,
} from '@portfolio/geometry-core';
import {
	createEmptyWallFirstLayoutDocument,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	planDissolveJunction,
	planMoveWallFirstOpening,
	planWallChain,
	planWallSplit,
	type LayoutDocumentFields,
	type NodingIdAllocator,
} from '@portfolio/layout-core/wall';
import {
	compileLayoutDocumentFreshly,
	compileWallFirstLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import { mintLayoutIdCapture, surfaceKey } from '@portfolio/layout-core/plan';
import {
	layoutRoomCharts,
	layoutSurfaceTransition,
	layoutWallChart,
} from '$lib/render/correspondence/layout-correspondence';
import { layoutRegionAnswer, layoutRegionChart, layoutWallAnswer } from '$lib/render/correspondence/layout-surface-answers';

const side = (wallId: string, which: 'left' | 'right') =>
	surfaceKey({ kind: 'wall-side', wallId, side: which });

function domains(document: LayoutDocumentFields): ChartDomain[] {
	const { geometry } = compileWallFirstLayoutGeometry(document);
	const out: ChartDomain[] = [];
	for (const wall of document.walls) {
		const chart = layoutWallChart(geometry, wall.id);
		if ('kind' in chart) throw new Error(`${chart.code}: ${chart.message}`);
		out.push(...chart.domains);
	}
	return [...out, ...layoutRoomCharts(document, geometry)];
}

function positionAt(domain: ChartDomain, point: Chart2) {
	const triangle = locateChartTriangle(domain.chart, point);
	if (triangle < 0) return null;
	const [a, b, c] = domain.chart[triangle]!;
	return chartDomainPoint(domain, triangle, chartBarycentric(point, a, b, c)!)!.position;
}

/** Chart grid samples plus every chart vertex of a domain. */
function samples(domain: ChartDomain, step = 0.05): Chart2[] {
	const points: Chart2[] = domain.chart.flatMap((triangle) => [...triangle]);
	if (points.length === 0) return [];
	const us = points.map((point) => point[0]);
	const vs = points.map((point) => point[1]);
	for (let u = Math.min(...us); u <= Math.max(...us); u += step)
		for (let v = Math.min(...vs); v <= Math.max(...vs); v += step)
			if (locateChartTriangle(domain.chart, [u, v]) >= 0) points.push([u, v]);
	return points;
}

type Report = {
	mapped: number;
	births: number;
	worstPosition: number;
	worstRoundTrip: number;
	/** Old chart points on a seam two successors share: toNew conservatively refuses. */
	seams: Chart2[];
};

/** Map every sample of `next` back; mapped points must sit where they were. */
function audit(
	transition: ChartTransition,
	previous: readonly ChartDomain[],
	next: readonly ChartDomain[],
	keys: readonly string[],
	expectSamePlace = true,
): Report {
	const before = new Map(previous.map((domain) => [domain.roleKey, domain]));
	const report: Report = { mapped: 0, births: 0, worstPosition: 0, worstRoundTrip: 0, seams: [] };
	for (const domain of next.filter((candidate) => keys.includes(candidate.roleKey))) {
		for (const point of samples(domain)) {
			const old = transition.toOld(domain.roleKey, point);
			if (old === null) {
				report.births += 1;
				continue;
			}
			report.mapped += 1;
			const back = transition.toNew(old.roleKey, old.point);
			if (back === null) report.seams.push(old.point);
			else {
				expect(back.roleKey).toBe(domain.roleKey);
				report.worstRoundTrip = Math.max(
					report.worstRoundTrip,
					Math.hypot(back.point[0] - point[0], back.point[1] - point[1]),
				);
			}
			if (!expectSamePlace) continue;
			const now = positionAt(domain, point)!;
			const was = positionAt(before.get(old.roleKey)!, old.point)!;
			report.worstPosition = Math.max(
				report.worstPosition,
				Math.hypot(now[0] - was[0], now[1] - was[1], now[2] - was[2]),
			);
		}
	}
	return report;
}

function roomSeed(overhead: 'closed' | 'open-to-sky' = 'closed'): LayoutDocumentFields {
	const wall = (id: string, start: string, end: string) => ({
		levelId: 'floor',
		id,
		startJunctionId: start,
		endJunctionId: end,
		thickness: 0.2,
		height: 3,
		top: { kind: 'level' as const },
		centerline: { kind: 'line' as const },
	});
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [{ id: 'floor', name: 'Floor 1', elevation: 0 }],
		junctions: [
			{ id: 'A', point: [0, 0] as LayoutVec2 },
			{ id: 'M', point: [2, 0] as LayoutVec2 },
			{ id: 'B', point: [4, 0] as LayoutVec2 },
			{ id: 'C', point: [4, 3] as LayoutVec2 },
			{ id: 'D', point: [0, 3] as LayoutVec2 },
		],
		walls: [
			wall('w1a', 'A', 'M'),
			wall('w1b', 'M', 'B'),
			wall('w2', 'B', 'C'),
			wall('w3', 'C', 'D'),
			wall('w4', 'D', 'A'),
		],
		rooms: [
			{
				id: 'room',
				name: 'Room',
				boundary: ['w1a', 'w1b', 'w2', 'w3', 'w4'].map((wallId) => ({
					wallId,
					direction: 'forward' as const,
				})),
				virtualEdges: [],
				overhead,
			},
		],
		openings: [
			{
				id: 'door',
				wallId: 'w1a',
				kind: 'door',
				offset: 0.3,
				width: 0.9,
				height: 2,
				sillHeight: 0,
				profile: 'rectangular',
			},
		],
		objects: [] as LayoutDocumentFields['objects'],
		voids: [],
		regions: [],
	} as LayoutDocumentFields;
}

function success<T extends { kind: string }>(plan: T): Extract<T, { kind: 'success' }> {
	if (plan.kind !== 'success') throw new Error(JSON.stringify(plan));
	return plan as Extract<T, { kind: 'success' }>;
}

const allocator: NodingIdAllocator = {
	nextWallId: (base, seed) => `${seed}-${base.walls.length + 1}`,
	nextJunctionId: (base, seed) => `j-${seed}-${base.junctions.length + 1}`,
};

describe('S1 · Layout correspondence', () => {
	it('moves an Opening: the wall face is an isometry with zero transfers into the new hole', () => {
		const before = roomSeed();
		const after = success(planMoveWallFirstOpening(before, 'door', 1.0)).document;
		const previous = domains(before);
		const next = domains(after);
		const transition = layoutSurfaceTransition(previous, next);
		const keys = [side('w1a', 'left'), side('w1a', 'right')];
		for (const key of keys) {
			const piece = transition.pieces.find((candidate) => candidate.roleKey === key)!;
			expect(piece.class).toBe('isometry');
			expect(piece.overlapArea).toBeLessThan(piece.newArea);
		}
		const report = audit(transition, previous, next, keys);
		expect(report.mapped).toBeGreaterThan(0);
		expect(report.births).toBeGreaterThan(0);
		expect(report.worstPosition).toBeLessThan(1e-9);
		expect(report.worstRoundTrip).toBe(0);
		expect(report.seams).toHaveLength(0);

		// Every old point that the new revision can no longer cover must be
		// inside the moved Opening, and none of them transfers.
		let refused = 0;
		for (const key of keys) {
			const old = previous.find((domain) => domain.roleKey === key)!;
			const fresh = next.find((domain) => domain.roleKey === key)!;
			for (const point of samples(old)) {
				const target = transition.toNew(key, point);
				if (locateChartTriangle(fresh.chart, point) >= 0) continue;
				expect(target).toBeNull();
				refused += 1;
			}
		}
		expect(refused).toBeGreaterThan(0);
	});

	it('splits a curved Wall at a known chainage through the planner witness', () => {
		const baseline = createEmptyWallFirstLayoutDocument();
		const chain = success(
			planWallChain({
				baseline,
				points: [
					[0, 0],
					[6, 0],
				],
				close: false,
				arc: { pointIndex: 0, apex: [3, 1.5] },
				capture: mintLayoutIdCapture(),
				levelId: baseline.levels[0]!.id,
			}),
		);
		const wallId = chain.document.walls[0]!.id;
		expect(chain.document.walls[0]!.centerline.kind).not.toBe('line');
		const split = success(planWallSplit(chain.document, wallId, 2.5, allocator));
		const createdId = split.createdWallIds[0]!;
		const witness = split.surfaceLineage.find(
			(entry) => surfaceKey(entry.to) === side(createdId, 'left'),
		)!;
		expect(witness.from).toEqual([{ kind: 'wall-side', wallId, side: 'left' }]);
		// The planner's arc-length witness at the requested chainage.
		expect(witness.chartShift![0]).toBeCloseTo(2.5, 9);
		const previous = domains(chain.document);
		const next = domains(split.document);
		const transition = layoutSurfaceTransition(previous, next, split.surfaceLineage, {
			metricTolerance: 1e-3,
		});
		const keys = [side(createdId, 'left'), side(createdId, 'right'), side(wallId, 'left')];
		const report = audit(transition, previous, next, keys);
		expect(report.mapped).toBeGreaterThan(0);
		// Chord tolerance of the resampled arc: the face is the same surface.
		expect(report.worstPosition).toBeLessThan(5e-3);
		expect(report.worstRoundTrip).toBeLessThan(1e-12);
		// Only the cut itself is shared by both fragments; there the inverse refuses.
		expect(report.seams.length).toBeGreaterThan(0);
		for (const seam of report.seams) expect(Math.abs(seam[0] - witness.chartShift![0])).toBeLessThan(1e-6);
		const created = transition.pieces.filter((piece) => piece.roleKey === side(createdId, 'left'));
		expect(created.map((piece) => piece.class)).toEqual(['isometry']);

		// Without the witness the same split has no map.
		const unwitnessed = split.surfaceLineage.map(({ chartShift: _shift, ...entry }) => entry);
		const refused = layoutSurfaceTransition(previous, next, unwitnessed);
		const blind = refused.pieces.find((piece) => piece.roleKey === side(createdId, 'left'))!;
		expect(blind).toMatchObject({ class: 'ambiguous', reason: 'no-chart-witness' });
		const fresh = next.find((domain) => domain.roleKey === side(createdId, 'left'))!;
		expect(samples(fresh).every((point) => refused.toOld(fresh.roleKey, point) === null)).toBe(true);
	});

	it('joins compatible alignments: the absorbed side maps through its own source shift', () => {
		const before = roomSeed();
		const plan = success(planDissolveJunction(before, 'M', mintLayoutIdCapture(), 'floor'));
		const previous = domains(before);
		const next = domains(plan.document);
		const transition = layoutSurfaceTransition(previous, next, plan.surfaceLineage);
		const report = audit(transition, previous, next, [side('w1a', 'left'), side('w1a', 'right')]);
		expect(report.mapped).toBeGreaterThan(0);
		expect(report.worstPosition).toBeLessThan(1e-9);
		const sources = new Set(
			transition.pieces
				.filter((piece) => piece.roleKey === side('w1a', 'left'))
				.map((piece) => piece.sourceRoleKey),
		);
		expect(sources).toEqual(new Set([side('w1a', 'left'), side('w1b', 'left')]));
	});

	it('merges incompatible alignments: the reversed side is refused, never reflected', () => {
		const document = createEmptyWallFirstLayoutDocument();
		document.junctions = [
			{ id: 'west', point: [-3, 0] },
			{ id: 'joint', point: [0, 0] },
			{ id: 'east', point: [3, 0] },
		];
		const wall = (id: string, end: string) => ({
			levelId: 'floor',
			id,
			startJunctionId: 'joint',
			endJunctionId: end,
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' as const },
			centerline: { kind: 'line' as const },
		});
		document.walls = [wall('a-survivor', 'west'), wall('b-absorbed', 'east')];
		const plan = success(planDissolveJunction(document, 'joint', mintLayoutIdCapture(), 'floor'));
		const previous = domains(document);
		const next = domains(plan.document);
		const transition = layoutSurfaceTransition(previous, next, plan.surfaceLineage);
		const target = side('a-survivor', 'left');
		const pieces = transition.pieces.filter((piece) => piece.roleKey === target);
		expect(pieces.find((piece) => piece.sourceRoleKey === side('a-survivor', 'right'))).toMatchObject({
			class: 'ambiguous',
			reason: 'reversed-orientation',
		});
		expect(pieces.find((piece) => piece.sourceRoleKey === side('b-absorbed', 'left'))!.class).toBe(
			'isometry',
		);
		const fresh = next.find((domain) => domain.roleKey === target)!;
		let reversedRefused = 0;
		for (const point of samples(fresh)) {
			const old = transition.toOld(target, point);
			if (point[0] < 3 - 0.15) {
				// The reversed survivor's former face: zero transfers.
				expect(old).toBeNull();
				reversedRefused += 1;
			} else if (old !== null) {
				expect(old.roleKey).toBe(side('b-absorbed', 'left'));
			}
		}
		expect(reversedRefused).toBeGreaterThan(0);
		// Old reversed-side points never reach the new chart.
		const oldReversed = previous.find((domain) => domain.roleKey === side('a-survivor', 'right'))!;
		expect(samples(oldReversed).every((point) => transition.toNew(oldReversed.roleKey, point) === null)).toBe(true);
	});

	it('opens a dormant lid as a birth and closes it as a death, keeping the identity', () => {
		const dormant = domains(roomSeed('open-to-sky'));
		const closed = domains(roomSeed('closed'));
		const lid = surfaceKey({ kind: 'room-lid', roomId: 'room' });
		expect(dormant.find((domain) => domain.roleKey === lid)!.chart).toHaveLength(0);
		const opened = layoutSurfaceTransition(dormant, closed);
		expect(opened.pieces.find((piece) => piece.roleKey === lid)!.class).toBe('birth');
		const fresh = closed.find((domain) => domain.roleKey === lid)!;
		expect(samples(fresh).every((point) => opened.toOld(lid, point) === null)).toBe(true);
		const shut = layoutSurfaceTransition(closed, dormant);
		expect(shut.pieces.find((piece) => piece.roleKey === lid)!.class).toBe('death');
		// The floor is untouched in both directions.
		const floor = surfaceKey({ kind: 'room-floor', roomId: 'room' });
		expect(opened.pieces.find((piece) => piece.roleKey === floor)!.class).toBe('isometry');
	});

	it('keeps reveals revision-local: no persistent role, no transfer', () => {
		const { geometry } = compileWallFirstLayoutGeometry(roomSeed());
		const chart = layoutWallChart(geometry, 'w1a');
		if ('kind' in chart) throw new Error(chart.message);
		const local = chart.triangles.filter((role) => role.kind === 'revision-local');
		expect(local.some((role) => role.kind === 'revision-local' && role.local.pick.kind === 'opening')).toBe(true);
		expect(chart.domains.map((domain) => domain.roleKey).sort()).toEqual(
			[side('w1a', 'left'), side('w1a', 'right')].sort(),
		);
	});

	it('gives every reveal an evaluable revision-local chart whose identity names the revision', () => {
		const { geometry } = compileWallFirstLayoutGeometry(roomSeed());
		const chart = layoutWallChart(geometry, 'w1a');
		if ('kind' in chart) throw new Error(chart.message);
		chart.triangles.forEach((role, triangle) => {
			if (role.kind !== 'revision-local') return;
			const answer = layoutWallAnswer(chart, triangle, [0.2, 0.3, 0.5]);
			expect(answer).toMatchObject({ kind: 'revision-local', chartKind: 'triangle-local', chartParity: 1 });
			if (answer.kind === 'refused') return;
			expect(answer.roleKey).toContain(`:${triangle}`);
			expect(answer.intrinsic.every(Number.isFinite)).toBe(true);
		});
	});
});

describe('S1 · Layout Region correspondence', () => {
	const slab = (voidCenter: LayoutVec2): LayoutDocumentFields => ({
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [
			{ id: 'ground', name: 'Ground', elevation: 0 },
			{ id: 'upper', name: 'Upper', elevation: 4 },
		],
		junctions: [],
		walls: [],
		rooms: [],
		openings: [],
		objects: [],
		regions: [
			{
				id: 's1-slab',
				levelId: 'upper',
				role: 'floor',
				footprint: {
					kind: 'polygon',
					points: [
						[0, 0],
						[12, 0],
						[12, 8],
						[0, 8],
					],
				},
				elevation: 0,
				thickness: 0.25,
				form: { kind: 'flat' },
				intendedGaps: [],
			},
		],
		voids: [
			{
				id: 'V-s1',
				levelId: 'upper',
				contour: { kind: 'rectangle', center: voidCenter, width: 3, depth: 2, rotation: 0 },
				cuts: ['s1-slab'],
				span: { bottom: -0.3, top: 0.05 },
			},
		],
	});
	const region = (document: LayoutDocumentFields) => {
		const { geometry, issues } = compileLayoutDocumentFreshly(document);
		expect(issues).toEqual([]);
		return layoutRegionChart(geometry.regions[0]!);
	};
	const inVoid = (center: LayoutVec2, point: Chart2) =>
		Math.abs(point[0] - center[0]) < 1.5 - 1e-6 && Math.abs(-point[1] - center[1]) < 1 - 1e-6;

	it('moves a Void: the slab faces map in place, nothing transfers into or out of either hole', () => {
		const [from, to]: LayoutVec2[] = [
			[6, 4],
			[7.5, 4.5],
		];
		const before = region(slab(from));
		const after = region(slab(to));
		const transition = layoutSurfaceTransition(before.domains, after.domains, [], {
			previousIdentity: 'slab@1',
			nextIdentity: 'slab@2',
		});
		expect(transition.pieces.map((piece) => piece.class)).toEqual(['isometry', 'isometry']);
		expect(transition.touchedRoleKeys.length).toBe(2);
		expect(transition.oldBounds).not.toBeNull();
		const report = audit(
			transition,
			before.domains,
			after.domains,
			after.domains.map((domain) => domain.roleKey),
		);
		expect(report.mapped).toBeGreaterThan(0);
		expect(report.births).toBeGreaterThan(0);
		expect(report.worstPosition).toBeLessThan(1e-5);
		for (const domain of after.domains) {
			const previous = before.domains.find((candidate) => candidate.roleKey === domain.roleKey)!;
			for (const point of samples(domain))
				if (inVoid(from, point)) expect(transition.toOld(domain.roleKey, point)).toBeNull();
			for (const point of samples(previous))
				if (inVoid(to, point)) expect(transition.toNew(previous.roleKey, point)).toBeNull();
		}
	});

	it('charts top and underside in X/−Z with opposite parity; edges stay revision-local', () => {
		const chart = region(slab([6, 4]));
		const parities = new Map<string, Set<number>>();
		chart.triangles.forEach((role, triangle) => {
			const answer = layoutRegionAnswer(chart, triangle, [1 / 3, 1 / 3, 1 / 3]);
			if (answer.kind === 'refused') throw new Error(answer.code);
			parities.set(role.face, (parities.get(role.face) ?? new Set()).add(answer.chartParity));
			expect(answer.kind).toBe(role.face === 'edge' ? 'revision-local' : 'persistent');
		});
		expect(parities.get('top')).toEqual(new Set([1]));
		expect(parities.get('underside')).toEqual(new Set([-1]));
		expect(chart.domains.map((domain) => domain.roleKey).sort()).toEqual(
			(['top', 'underside'] as const).map((face) => surfaceKey({ kind: 'region-face', regionId: 's1-slab', face })).sort(),
		);
	});
});
