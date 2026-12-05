/**
 * P4 geometry authority — the chart must read the vertices the Wall builder
 * actually emits, not a second endpoint reconstruction. The mesh's side UVs
 * are raw metres; `worldToBasis` over the emitted position must recover them.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import { metricSurfaceBasis, worldToBasis } from '@portfolio/layout-core/plan';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	legJoinsByWall,
	type LayoutDocumentWallFirst,
	type LayoutWall,
} from '@portfolio/layout-core/wall';
import { buildStandaloneWallMesh } from '$lib/layout/wall-mesh-standalone';

function wall(id: string, a: string, b: string): LayoutWall {
	return {
		id,
		startJunctionId: a,
		endJunctionId: b,
		thickness: 0.24,
		height: 3,
		top: { kind: 'level' },
		centerline: { kind: 'line' },
	} as LayoutWall;
}

function layout(points: Record<string, LayoutVec2>, walls: LayoutWall[]): LayoutDocumentWallFirst {
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [{ id: 'floor-1', name: 'Floor 1', elevation: 0.4 }],
		junctions: Object.entries(points).map(([id, point]) => ({ id, point })),
		walls,
		rooms: [],
		openings: [],
		objects: [],
		voids: [],
		regions: [],
	} as unknown as LayoutDocumentWallFirst;
}

describe('P4 metric chart against emitted Wall vertices', () => {
	it('round-trips both sides of a straight continuation through resolved ends', () => {
		const compiled = compileWallFirstLayoutGeometry(
			layout(
				{ a: [0, 0], b: [5, 0], c: [10, 0] },
				[wall('ab', 'a', 'b'), wall('bc', 'b', 'c')],
			),
		);
		const joins = legJoinsByWall(compiled.geometry.junctions);
		let checked = 0;
		for (const compiledWall of compiled.geometry.walls) {
			const elevation =
				compiled.geometry.floors.find((floor) => floor.floorId === compiledWall.floorId)
					?.elevation ?? 0;
			const built = buildStandaloneWallMesh(
				compiledWall,
				elevation,
				joins.get(compiledWall.wallId) ?? null,
			);
			expect(built.issues).toEqual([]);
			const mesh = built.mesh!;
			for (const side of ['left', 'right'] as const) {
				const basis = metricSurfaceBasis(compiled.geometry, {
					kind: 'wall-side',
					wallId: compiledWall.wallId,
					side,
				});
				expect(basis.kind).toBe('basis');
				if (basis.kind !== 'basis') return;
				const ranges = mesh.pickRanges.filter(
					(range) =>
						range.kind === 'wall' &&
						range.segmentId === compiledWall.wallId &&
						range.surface === 'side' &&
						range.paintSide === side,
				);
				expect(ranges.length).toBeGreaterThan(0);
				for (const range of ranges) {
					for (let index = range.start; index < range.start + range.count; index += 1) {
						const vertex = mesh.indices[index]!;
						const u = mesh.uvs[vertex * 2]!;
						const v = mesh.uvs[vertex * 2 + 1]!;
						const chart = worldToBasis(basis, [
							mesh.positions[vertex * 3]!,
							mesh.positions[vertex * 3 + 1]!,
							mesh.positions[vertex * 3 + 2]!,
						]);
						expect(chart).not.toBeNull();
						expect(Math.abs(chart![0] - u)).toBeLessThan(1e-5);
						expect(Math.abs(chart![1] - v)).toBeLessThan(1e-5);
						checked += 1;
					}
				}
			}
		}
		expect(checked).toBeGreaterThan(0);
	});

	it('refuses a mitered side whose emitted corner leaves its chainage line', () => {
		const compiled = compileWallFirstLayoutGeometry(
			layout(
				{ a: [0, 0], b: [5, 0], c: [5, 4] },
				[wall('ab', 'a', 'b'), wall('bc', 'b', 'c')],
			),
		);
		const basis = metricSurfaceBasis(compiled.geometry, {
			kind: 'wall-side',
			wallId: 'ab',
			side: 'left',
		});
		expect(basis).toMatchObject({ kind: 'refused', code: 'non-planar' });
	});
});
