/**
 * Regressions for the SL3c Section screening pass.
 *
 * Each case is a minimal reproduction of a reviewed defect. They are deliberately
 * unit-level: the failure is a geometric predicate, not a drawing, and the
 * canonical fixture would only make the same predicate harder to see.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	createEmptyWallFirstLayoutDocument,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import { evaluateLayoutSection } from '@portfolio/layout-core/world';
import { createSectionFrame } from '../src/plan/section/frame';
import { measureSectionSource } from '../src/plan/section/membership';
import type {
	ClippedSectionFace,
	SectionEdge,
	SectionFace,
	SectionOccluder,
	SectionSource,
	SectionVec2,
} from '../src/plan/section/types';
import {
	buildOccluders,
	classifySectionEdges,
	featureEdges,
} from '../src/plan/section/visibility';
import { dropDominatedFaces, type DominanceFace } from '../src/plan/section/visibility-dominance';
import type { Vec3 } from '../src/kernel/types';

function frame(depthMeters = 4, halfLength = 100) {
	return createSectionFrame({
		origin: [0, 0],
		along: [1, 0],
		normal: [0, 1],
		halfLength,
		depthMeters,
		datumMeters: 0,
		sourceKindFilter: null,
		reveal: [],
	});
}

/** World point at `(u, v, w)` for the axis frame above (`w = -z`). */
function world(u: number, v: number, w: number): Vec3 {
	return [u, v, -w];
}

function box(minU: number, maxU: number, minV: number, maxV: number) {
	return { minU, maxU, minV, maxV };
}

function face(
	sourceId: string,
	vertices: readonly Vec3[],
	overrides: Partial<SectionFace> = {},
): SectionFace {
	return {
		sourceId,
		sourceKind: 'wall',
		role: 'body',
		subRef: null,
		vertices,
		normal: [0, 0, 1],
		seam: `${sourceId}:front`,
		convex: true,
		...overrides,
	};
}

function clipped(sourceId: string, vertices: readonly Vec3[]): ClippedSectionFace {
	return {
		face: face(sourceId, vertices),
		vertices,
		clipEdges: vertices.map(() => false),
	};
}

function occluder(
	polygon: readonly SectionVec2[],
	depth: number,
	interior: readonly (readonly [SectionVec2, SectionVec2])[] = [],
	openSides = 15,
): SectionOccluder {
	const u = polygon.map(([value]) => value);
	const v = polygon.map(([, value]) => value);
	return {
		sourceId: 's1',
		polygon,
		depth: { du: 0, dv: 0, c: depth },
		meanDepth: depth,
		wMin: depth,
		openSides,
		box: box(Math.min(...u), Math.max(...u), Math.min(...v), Math.max(...v)),
		interior,
	};
}

function edge(sourceId: string, a: Vec3, b: Vec3): SectionEdge {
	return {
		sourceId,
		sourceKind: 'wall',
		role: 'body',
		subRef: null,
		seam: `${sourceId}:front`,
		a,
		b,
	};
}

function fiveWallRoom(): LayoutDocumentWallFirst {
	const corners: Array<[string, number, number]> = [
		['j0', 0, -9.9],
		['j1', 2, -9.9],
		['j2', 4, -9.9],
		['j3', 4, -14],
		['j4', 0, -14],
	];
	return {
		...createEmptyWallFirstLayoutDocument(),
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		junctions: corners.map(([id, x, z]) => ({ id, point: [x, z] as LayoutVec2 })),
		walls: ([
			['w1', 'j0', 'j1'],
			['w2', 'j1', 'j2'],
			['w3', 'j2', 'j3'],
			['w4', 'j3', 'j4'],
			['w5', 'j4', 'j0'],
		] as const).map(([id, startJunctionId, endJunctionId]) => ({
			levelId: 'floor',
			id,
			startJunctionId,
			endJunctionId,
			thickness: 0.2,
			height: 3,
			top: { kind: 'level' as const },
			centerline: { kind: 'line' as const },
		})),
		rooms: [
			{
				id: 'room-1',
				name: 'Room',
				boundary: (['w1', 'w2', 'w3', 'w4', 'w5'] as const).map((wallId) => ({
					wallId,
					direction: 'forward' as const,
				})),
				virtualEdges: [],
				overhead: 'closed' as const,
			},
		],
		openings: [],
		objects: [],
		regions: [],
	};
}

describe('SL3c Section visibility regressions', () => {
	it('keeps a five-junction floor that only grazes the depth plane out of the cut', () => {
		const compiled = compileWallFirstLayoutGeometry(fiveWallRoom());
		expect(compiled.issues.filter((issue) => issue.severity !== 'warning')).toEqual([]);
		const result = evaluateLayoutSection(
			compiled.geometry,
			{
				origin: [2, 0],
				along: [1, 0],
				normal: [0, 1],
				halfLength: 2.5,
				depthMeters: 9.9,
				datumMeters: 0,
				sourceKindFilter: null,
				reveal: [],
			},
			{ generationId: 'gen-grazing-room' },
		);
		expect(result.kind).toBe('evaluated');
		if (result.kind !== 'evaluated') return;
		const floors = result.section.membership.filter((row) => row.sourceKind === 'room-floor');
		expect(floors.length).toBeGreaterThan(0);
		for (const floor of floors) expect(floor.reason).toBe('outside-depth');
	});

	it('matches the frame-free suppression scan across bucket boundaries', () => {
		const suppressed = [
			{ sourceId: 'w1', a: world(0, 0, 0), b: world(0, 3, 0) },
			{ sourceId: 'w1', a: world(0.5, 0, 0), b: world(0.5, 3, 0) },
			{ sourceId: 'w1', a: world(-0.25, 0.5, 0), b: world(-0.25, 2.5, 0) },
		];
		const faces: ClippedSectionFace[] = [];
		for (const base of [0, 0.5, -0.25]) {
			for (const shift of [-1e-16, 0, 1e-16]) {
				const u = base + shift;
				faces.push(clipped('w1', [world(u, 0.25, 0), world(u, 2.75, 0)]));
			}
		}
		faces.push(clipped('w1', [world(0.125, 0.25, 0), world(0.125, 2.75, 0)]));
		const optimized = featureEdges(faces, suppressed, undefined, frame(4, 4));
		const reference = featureEdges(faces, suppressed);
		const key = (entry: SectionEdge): string =>
			`${entry.a.join(',')}|${entry.b.join(',')}`;
		expect(optimized.map(key).sort()).toEqual(reference.map(key).sort());
	});

	it('finds a suppressed seam one ULP outside its u-bucket', () => {
		const parameters = frame(4, 4);
		// A longer seam: the candidate is a clipped sub-segment, so the exact
		// keyed identity misses and only the tolerance scan can suppress it.
		const suppressed = [{ sourceId: 'w1', a: world(0, 0, 0), b: world(0, 3, 0) }];
		// Clipped reconstruction lands one representable step left of u = 0, the
		// bucket boundary. The 1e-7 point-on-segment tolerance still applies.
		const at = -1.66e-16;
		const edges = featureEdges(
			[clipped('w1', [world(at, 2.43, 0), world(at, 2.2286, 0)])],
			suppressed,
			undefined,
			parameters,
		);
		expect(edges).toEqual([]);
	});

	it('rejects a zero-area convex clip that only grazes the depth boundary', () => {
		const source: SectionSource = {
			sourceId: 'room-1',
			sourceKind: 'room-floor',
			// Three collinear points on z = -9.9, the rest beyond depth 9.9.
			body: [
				[
					[0, -9.9],
					[2, -9.9],
					[4, -9.9],
					[4, -14],
					[0, -14],
				],
			],
		};
		const measured = measureSectionSource(source, frame(9.9, 4));
		expect(measured.reason).toBe('outside-depth');
	});

	it('does not drop a far face that carries an interior seam its near face lacks', () => {
		const polygon: readonly SectionVec2[] = [
			[0, 0],
			[1, 0],
			[1, 1],
			[0, 1],
		];
		const shared = { polygon, box: box(0, 1, 0, 1) };
		const near: DominanceFace = {
			...shared,
			sourceId: 's1',
			depth: { du: 0, dv: 0, c: 1 },
			meanDepth: 1,
			interior: [],
		};
		const far: DominanceFace = {
			...shared,
			sourceId: 's1',
			depth: { du: 0, dv: 0, c: 2 },
			meanDepth: 2,
			interior: [[[1, 0], [1, 1]] as const],
		};
		const kept = dropDominatedFaces([near, far]);
		expect(kept).toHaveLength(2);

		// The far face's seam is material: the stroke on it stays hidden.
		const occluders = kept.map((draft) =>
			occluder(draft.polygon, draft.depth.c, draft.interior, draft.meanDepth === 2 ? 13 : 15),
		);
		const result = classifySectionEdges(
			[edge('s1', world(1, 0.2, 3), world(1, 0.8, 3))],
			occluders,
			frame(),
		);
		expect(result.projected).toEqual([]);
		expect(result.hidden).toHaveLength(1);
	});

	it('treats a side reached by a tilted interior seam as material', () => {
		// Two coplanar faces share a seam tilted 2e-9 away from the minU side.
		const a = clipped('s1', [world(0, 0, 1), world(2e-9, 1, 1), world(2, 1, 1)]);
		const b = clipped('s1', [world(0, 0, 3), world(2e-9, 1, 3), world(-2, 0, 3)]);
		const occluders = buildOccluders([a, b], [], frame());
		const near = occluders.find((entry) => entry.meanDepth === 1)!;
		expect(near.openSides & 1).toBe(0);

		const result = classifySectionEdges(
			[edge('s1', world(0.2e-9, 0.05, 2), world(0.2e-9, 0.45, 2))],
			occluders,
			frame(),
		);
		expect(result.projected).toEqual([]);
		expect(result.hidden).toHaveLength(1);
	});

	it('keeps the general boundary path for near-boundary seam coverage', () => {
		const occluders = [
			occluder(
				[
					[0, 0],
					[1, 0],
					[1, 1],
					[0, 1],
				],
				1,
				[[[1, 0], [1, 1]]],
				13,
			),
		];
		const result = classifySectionEdges(
			[edge('s1', world(1, 0.2, 2), world(1 + 1.4e-9, 0.8, 2))],
			occluders,
			frame(),
		);
		expect(result.projected).toEqual([]);
		expect(result.hidden).toHaveLength(1);
	});

	it('does not snap a hidden span to [0, 1] when no occluder reaches both ends', () => {
		const nearEnd = 5e-8;
		const occluders = [
			occluder(
				[
					[nearEnd, 0],
					[100 - nearEnd, 0],
					[100 - nearEnd, 1],
					[nearEnd, 1],
				],
				1,
			),
			occluder(
				[
					[-1, 0],
					[101, 0],
					[101, 1],
					[-1, 1],
				],
				1,
			),
		];
		const result = classifySectionEdges(
			[edge('s1', world(0, 0.5, 3), world(100, 0.5, 3))],
			occluders,
			frame(4, 100),
		);
		expect(result.projected).toEqual([]);
		expect(result.hidden).toHaveLength(1);
		// With the early break the first occluder's 5e-8 inset survives instead.
		expect(result.hidden[0]!.start[0]).toBeCloseTo(0, 12);
		expect(result.hidden[0]!.end[0]).toBeCloseTo(100, 12);
	});
});
