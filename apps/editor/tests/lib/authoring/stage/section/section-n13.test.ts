/**
 * T1 SL3c N13 — the Section differential against SL2's mesh caps.
 *
 * The same straight Wall is compiled once, cut by SL3b's analytic evaluator and
 * by SL2's plane section of the drawn Wall mesh. The per-source Hausdorff
 * distance between the analytic cut polygons and the cap loops must stay within
 * 2τ, τ = `SECTION_WELD_TOLERANCE_METERS`. Both sides read the same compiled
 * body; no value is read from a property or re-derived from a Plan.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import { legJoinsByWall } from '@portfolio/layout-core/wall';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import {
	evaluateLayoutSection,
	type SectionEvaluation,
	type SectionParameters,
} from '@portfolio/layout-core/world';
import { buildStandaloneWallMesh } from '$lib/layout/wall-mesh-standalone';
import {
	SECTION_WELD_TOLERANCE_METERS,
	sectionMeshes,
	type SectionBasis,
	type SectionLoop,
} from '$lib/authoring/stage/slice/mesh-plane-section';
import {
	sectionFrameOf,
	sectionLocalPoint,
} from '$lib/authoring/stage/section/section-frame';

const GEN = { generationId: 'gen-n13' };
const TAU = SECTION_WELD_TOLERANCE_METERS;

type Point = readonly [number, number];
type Vec3 = readonly [number, number, number];

function wallDocument(withDoor: boolean): LayoutDocumentWallFirst {
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		floor: { id: 'floor-1', name: 'Floor 1', elevation: 0 },
		junctions: [
			{ id: 'j1', point: [0, 0] as LayoutVec2 },
			{ id: 'j2', point: [4, 0] as LayoutVec2 },
		],
		walls: [
			{
				id: 'w1',
				startJunctionId: 'j1',
				endJunctionId: 'j2',
				thickness: 0.2,
				height: 2.4,
				top: { kind: 'level' },
				centerline: { kind: 'line' },
			},
		],
		rooms: [],
		openings: withDoor
			? [
					{
						id: 'door-1',
						wallId: 'w1',
						kind: 'door',
						offset: 1.2,
						width: 0.9,
						height: 2.1,
						sillHeight: 0,
						profile: 'rectangular',
					},
				]
			: [],
		objects: [],
		regions: [],
	};
}

function parameters(): SectionParameters {
	return {
		origin: [2, 0],
		along: [0, -1],
		normal: [1, 0],
		halfLength: 3,
		depthMeters: 4,
		datumMeters: 0,
		sourceKindFilter: null,
		reveal: [],
	};
}

function analytic(compiled: ReturnType<typeof compileWallFirstLayoutGeometry>['geometry']): SectionEvaluation {
	const result = evaluateLayoutSection(compiled, parameters(), GEN);
	if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
	return result.section;
}

/** Every Section boundary of one source: cut polygons plus symbol outlines. */
function capRings(loops: readonly SectionLoop[], basis: SectionBasis, frame: ReturnType<typeof sectionFrameOf>): Point[][] {
	return loops.map((loop) =>
		loop.points.map(([u, v]) => {
			const world: Vec3 = [
				basis.origin[0] + u * basis.u[0] + v * basis.v[0],
				basis.origin[1] + u * basis.u[1] + v * basis.v[1],
				basis.origin[2] + u * basis.u[2] + v * basis.v[2],
			];
			return sectionLocalPoint(frame, world as Parameters<typeof sectionLocalPoint>[1]);
		}),
	);
}

function distanceToSegment(point: Point, a: Point, b: Point): number {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const squared = dx * dx + dy * dy;
	const t =
		squared === 0
			? 0
			: Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / squared));
	return Math.hypot(point[0] - (a[0] + dx * t), point[1] - (a[1] + dy * t));
}

function distanceToRings(point: Point, rings: readonly Point[][]): number {
	let best = Infinity;
	for (const ring of rings) {
		for (let index = 0; index < ring.length; index += 1) {
			best = Math.min(best, distanceToSegment(point, ring[index]!, ring[(index + 1) % ring.length]!));
		}
	}
	return best;
}

function samples(rings: readonly Point[][]): Point[] {
	const out: Point[] = [];
	for (const ring of rings) {
		for (let index = 0; index < ring.length; index += 1) {
			const a = ring[index]!;
			const b = ring[(index + 1) % ring.length]!;
			out.push(a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
		}
	}
	return out;
}

function hausdorff(a: readonly Point[][], b: readonly Point[][]): number {
	let worst = 0;
	for (const point of samples(a)) worst = Math.max(worst, distanceToRings(point, b));
	for (const point of samples(b)) worst = Math.max(worst, distanceToRings(point, a));
	return worst;
}

describe('SL3c N13: analytic Section against SL2 caps', () => {
	for (const withDoor of [false, true]) {
		it(`${withDoor ? 'door lintel' : 'straight Wall'}: per-source Hausdorff stays within 2τ`, () => {
			const compilation = compileWallFirstLayoutGeometry(wallDocument(withDoor));
			expect(compilation.issues.filter((issue) => issue.severity !== 'warning')).toEqual([]);
			const geometry = compilation.geometry;
			const wall = geometry.walls[0]!;
			const ends = legJoinsByWall(geometry.junctions);
			const built = buildStandaloneWallMesh(
				wall,
				0,
				ends.get(wall.wallId) ?? { start: null, end: null },
			);
			expect(built.issues).toEqual([]);
			expect(built.mesh).toBeDefined();
			const mesh = built.mesh!;
			const result = sectionMeshes(
				[
					{
						identity: `wall:${wall.wallId}`,
						positions: mesh.positions,
						index: mesh.indices,
					},
				],
				{ normal: [1, 0, 0], constant: -2 },
				{ weldToleranceMeters: TAU },
			);
			expect(result.issues).toEqual([]);
			const group = result.groups[0]!;
			expect(group.loops.length).toBeGreaterThan(0);
			const section = analytic(geometry);
			const frame = sectionFrameOf(section.parameters);
			const caps = capRings(group.loops, result.basis, frame);
			// N13 compares analytic **cut polygons** with cap loops. Jamb/sill/head
			// symbols are drawn outlines, not mesh boundary edges, and are excluded.
			const sourceRings = section.fragments
				.filter(
					(fragment) =>
						fragment.ref.stream === 'cut' &&
						fragment.ref.sourceId.endsWith('w1') &&
						fragment.geometry.kind === 'polygon',
				)
				.map((fragment) => [
					...(fragment.geometry as { readonly polygon: readonly Point[] }).polygon,
				] as Point[]);
			expect(sourceRings.length).toBeGreaterThan(0);
			const distance = hausdorff(sourceRings, caps);
			expect(distance).toBeLessThanOrEqual(2 * TAU);
			// The Wall's cut width is its thickness, and the lintel case is shorter.
			const outer = caps.reduce((best, ring) => {
				const us = ring.map((point) => point[0]);
				const extent = Math.max(...us) - Math.min(...us);
				return Math.max(best, extent);
			}, 0);
			expect(outer).toBeCloseTo(0.2, 6);
		});
	}
});
