/**
 * S1 · surviving correspondence versus physical change, on real Layout Walls,
 * a real native Form and the occurrence-aware boundary. Every moved case keeps
 * its map and is touched; the unchanged control is not; a handedness change
 * refuses everything while a proper rotation does not.
 */
import { describe, expect, it } from 'vitest';
import {
	evaluatePiercedProfile,
	extrudeProfile,
	formMeshDigest,
	formSurfaceTransition,
	type FormChartFrame,
} from '@portfolio/geometry-core';
import { LAYOUT_WALL_FIRST_FORMAT_VERSION, type LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import { layoutSurfaceTransition, layoutWallChart } from '$lib/render/correspondence/layout-correspondence';
import { occurrenceSurfaceTransition } from '$lib/render/correspondence/occurrence-transition';
import type { Matrix4Elements } from '$lib/render/correspondence/trace-primitive';

function wallDocument(offset: LayoutVec2 = [0, 0], elevation = 0): LayoutDocumentFields {
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [{ id: 'floor', name: 'Floor', elevation }],
		junctions: [
			{ id: 'A', point: [offset[0], offset[1]] },
			{ id: 'B', point: [offset[0] + 4, offset[1] + 1] },
		],
		walls: [
			{
				levelId: 'floor',
				id: 'w',
				startJunctionId: 'A',
				endJunctionId: 'B',
				thickness: 0.2,
				height: 3,
				top: { kind: 'level' },
				centerline: { kind: 'line' },
			},
		],
		rooms: [],
		openings: [],
		objects: [],
		regions: [],
		voids: [],
	};
}
const wallDomains = (document: LayoutDocumentFields) => {
	const chart = layoutWallChart(compileWallFirstLayoutGeometry(document).geometry, 'w');
	if ('kind' in chart) throw new Error(chart.message);
	return chart.domains;
};

describe('S1 · Layout Wall physical change', () => {
	it('keeps an unchanged Wall untouched', () => {
		const transition = layoutSurfaceTransition(wallDomains(wallDocument()), wallDomains(wallDocument()));
		expect(transition.pieces.every((piece) => piece.physicallyUnchanged)).toBe(true);
		expect(transition.touchedRoleKeys).toEqual([]);
		expect(transition.oldBounds).toBeNull();
	});

	for (const [name, document] of [
		['a rigid plan displacement', wallDocument([1.5, -2])],
		['a Level elevation change', wallDocument([0, 0], 2.75)],
	] as const) {
		it(`keeps every side's map through ${name} and touches both sides`, () => {
			const before = wallDomains(wallDocument());
			const transition = layoutSurfaceTransition(before, wallDomains(document));
			expect(transition.pieces).toHaveLength(2);
			for (const piece of transition.pieces) {
				expect(piece).toMatchObject({ class: 'isometry', mapEligible: true, physicallyUnchanged: false });
				expect(piece.worstDisplacement).toBeGreaterThan(0.1);
			}
			expect(transition.touchedRoleKeys).toEqual(before.map((domain) => domain.roleKey).sort());
			expect(transition.oldBounds).not.toEqual(transition.newBounds);
		});
	}
});

const outline = [
	[0, 0],
	[3, 0],
	[3, 2],
	[0, 2],
].map(([u, v], index) => ({ key: index + 1, u: u!, v: v!, smooth: false }));
function stele(extent = 1) {
	const profile = evaluatePiercedProfile({ outer: outline, holes: [] });
	const frame: FormChartFrame = { plane: 'plan', extent, scale: [1, 1, 1] };
	const mesh = extrudeProfile({ profile, ...frame });
	return { mesh, frame, contentId: formMeshDigest(mesh) };
}
const identity: Matrix4Elements = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const translated: Matrix4Elements = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, -2, 1];
/** A proper quarter turn about Y, then a shift. */
const rotated: Matrix4Elements = [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 2, 3, 1];
const mirrored: Matrix4Elements = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

describe('S1 · occurrence-aware boundary', () => {
	const local = formSurfaceTransition(stele(), stele());
	const roles = local.pieces.map((piece) => piece.roleKey).sort();

	it('keeps an unchanged occurrence untouched, with no bounds', () => {
		const result = occurrenceSurfaceTransition(local, identity, identity);
		expect(result).toMatchObject({ placement: 'none', correspondence: true, touchedRoleKeys: [] });
		expect(result.mapEligibleRoleKeys).toEqual(roles);
		expect(result.oldBounds).toBeNull();
	});

	it('keeps every map through a rigid translation and a proper rotation, touching every role', () => {
		for (const matrix of [translated, rotated]) {
			const result = occurrenceSurfaceTransition(local, identity, matrix);
			expect(result).toMatchObject({ placement: 'isometry', correspondence: true });
			expect(result.mapEligibleRoleKeys).toEqual(roles);
			expect(result.touchedRoleKeys).toEqual(roles);
			expect(result.oldBounds).toEqual({ min: [0, 0, 0], max: [3, 1, 2] });
		}
		expect(occurrenceSurfaceTransition(local, identity, translated).newBounds).toEqual({
			min: [5, 0, -2],
			max: [8, 1, 0],
		});
		expect(occurrenceSurfaceTransition(local, identity, rotated).newBounds).toEqual({
			min: [1, 2, 0],
			max: [3, 3, 3],
		});
	});

	it('refuses every correspondence through a handedness change (a reversed side)', () => {
		const result = occurrenceSurfaceTransition(local, identity, mirrored);
		expect(result).toMatchObject({ correspondence: false, reason: 'occurrence-handedness-changed' });
		expect(result.mapEligibleRoleKeys).toEqual([]);
		expect(result.touchedRoleKeys).toEqual(roles);
	});

	it('composes a local top-cap move under a fixed placement into world bounds', () => {
		const taller = formSurfaceTransition(stele(1), stele(1.5));
		const result = occurrenceSurfaceTransition(taller, translated, translated);
		expect(result.placement).toBe('none');
		expect(result.touchedRoleKeys).toContain('cap:top');
		expect(result.touchedRoleKeys).not.toContain('cap:base');
		expect(result.mapEligibleRoleKeys).toContain('cap:top');
		expect(result.newBounds!.max[1]).toBeCloseTo(1.5, 12);
		expect(result.newBounds!.min[0]).toBeCloseTo(5, 12);
	});
});
