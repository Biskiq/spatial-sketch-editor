/**
 * T2 P8 — Wall mount facets from the real emitted meshes.
 *
 * These cases read the triangles `buildRoomWallMesh` and the standalone Wall
 * builder emit, not a reconstructed Wall, Opening or junction. They exercise
 * both exposed faces, opening sill/head stations, a rounded arch lip, a host
 * end, and a suppressed T-junction end, then run the one shared mount predicate
 * on a Wall fixture witness and its +0.5 m duplicate.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	type CompiledLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	legJoinsByWall,
	type LayoutDocumentWallFirst,
	type LayoutWall,
} from '@portfolio/layout-core/wall';
import {
	g1ElevatedFloorDocument,
	g1LineRectangleDocument,
	g1MultipleOpeningsDocument,
	g1ProfileMatrixDocument,
} from '../../../../../packages/layout-core/tests/__fixtures__/layout-g1-fixtures';
import { compileRoom } from '../../helpers/wall-mesh-fixtures';
import { buildRoomWallMesh } from '$lib/layout/wall-mesh-room';
import { buildStandaloneWallMesh } from '$lib/layout/wall-mesh-standalone';
import { wallSideMountFacets, type WallMountSide } from '$lib/layout/wall-mount-facets';
import type { IndexedWallMesh } from '$lib/layout/wall-mesh-types';
import {
	duplicateWallFixtureMount,
	wallFixtureMountWitness,
	type WallMountHost,
} from '$lib/authoring/look/fixture-mount-support';
import type { ArmedFixtureMount } from '$lib/authoring/adapters/scene/group-copy-arm';

const REVISIONS = {
	sourceContentId: 'source-p8',
	revisionId: 'revision-p8',
	supportGenerationId: 'support-p8',
};

function wallFacts(): ArmedFixtureMount {
	return {
		id: 'fixture-wall-candidate',
		mount: 'wall',
		contact: {
			width: 0.3,
			depth: 0.2,
			outline: [
				[-0.15, -0.1],
				[0.15, -0.1],
				[0.15, 0.1],
				[-0.15, 0.1],
			],
		},
		body: {
			outline: [
				[-0.15, 0],
				[0.15, 0],
				[0.15, 0.25],
				[-0.15, 0.25],
			],
			minY: -0.3,
			maxY: 0.3,
		},
	};
}

function forSide(documentValue: LayoutDocumentWallFirst, side: WallMountSide): WallMountHost {
	const room = compileRoom(documentValue);
	const wall = room.walls[0]!;
	const built = buildRoomWallMesh(room);
	if (built.mesh === undefined) throw new Error(JSON.stringify(built.issues));
	return {
		roomId: room.roomId,
		wallId: wall.segmentId,
		side,
		floorElevation: room.floorElevation,
		wall,
		mesh: built.mesh,
		levels: compileWallFirstLayoutGeometry(documentValue).geometry,
	};
}

function witnessAt(
	host: WallMountHost,
	point: readonly [number, number, number],
	facts = wallFacts(),
) {
	return wallFixtureMountWitness({ facts, host, point, revisions: REVISIONS });
}

function refusedCode(evidence: ReturnType<typeof wallFixtureMountWitness>): string {
	expect(evidence.kind).toBe('refused');
	return evidence.kind === 'refused' ? evidence.code : '';
}

function roomMesh(documentValue: LayoutDocumentWallFirst): {
	readonly mesh: IndexedWallMesh;
	readonly wallId: string;
	readonly roomId: string;
	readonly levels: CompiledLayoutGeometry;
	readonly halfThickness: number;
} {
	const room = compileRoom(documentValue);
	const wall = room.walls[0]!;
	const built = buildRoomWallMesh(room);
	if (built.mesh === undefined) throw new Error(JSON.stringify(built.issues));
	return {
		mesh: built.mesh,
		wallId: wall.segmentId,
		roomId: room.roomId,
		levels: compileWallFirstLayoutGeometry(documentValue).geometry,
		halfThickness: wall.thickness / 2,
	};
}

describe('wall mount facets — emitted Room mesh', () => {
	it('reads both exposed faces from the same triangles rendering emits', () => {
		const { mesh, wallId, roomId, halfThickness } = roomMesh(g1LineRectangleDocument());
		const left = wallSideMountFacets(mesh, { roomId, wallId, side: 'left' });
		const right = wallSideMountFacets(mesh, { roomId, wallId, side: 'right' });
		expect(left.length).toBeGreaterThan(0);
		expect(right.length).toBeGreaterThan(0);
		expect(left.length).toBe(right.length);
		for (const [side, facets] of [
			['left', left],
			['right', right],
		] as const) {
			const sign = facets[0]!.normal[2];
			expect(side).toBe(sign > 0 ? 'left' : 'right');
			for (const facet of facets) {
				expect(Math.abs(facet.normal[2])).toBeCloseTo(1, 9);
				expect(Math.abs(facet.normal[0])).toBeLessThan(1e-9);
				expect(Math.abs(facet.normal[1])).toBeLessThan(1e-9);
				for (const vertex of facet.polygon) {
					expect(vertex[2]).toBeCloseTo(sign * halfThickness, 6);
				}
			}
		}
	});

	it('certifies a small mount on both faces and re-runs the duplicate +0.5 m', () => {
		const documentValue = g1LineRectangleDocument();
		for (const side of ['left', 'right'] as const) {
			const host = forSide(documentValue, side);
			const evidence = witnessAt(host, [3, 1.5, 0]);
			if (evidence.kind !== 'witness') throw new Error(JSON.stringify(evidence));
			expect(evidence.witness.basis).toBe('wall');
			expect(evidence.witness.facets.length).toBeGreaterThan(0);
			const duplicate = duplicateWallFixtureMount(evidence.witness);
			if (duplicate.kind !== 'witness') throw new Error(JSON.stringify(duplicate));
			const shift = duplicate.witness.frame.origin[0] - evidence.witness.frame.origin[0];
			expect(Math.abs(shift)).toBeCloseTo(0.5, 9);
			expect(duplicate.witness.frame.origin[2]).toBeCloseTo(
				evidence.witness.frame.origin[2],
				9,
			);
			expect(shift).toBeCloseTo(evidence.witness.frame.tangent[0] * 0.5, 9);
		}
	});

	it('repeats coverage and duplicate on the raised-datum witness', () => {
		const layout = g1ElevatedFloorDocument();
		const host = forSide(layout, 'left');
		expect(host.floorElevation).toBeCloseTo(2.5, 9);
		const point: [number, number, number] = [3, host.floorElevation + 1.5, 0];
		const evidence = witnessAt(host, point);
		if (evidence.kind !== 'witness') throw new Error(JSON.stringify(evidence));
		expect(evidence.witness.frame.origin[1]).toBeCloseTo(4, 9);
		expect(evidence.witness.body.minY).toBeCloseTo(3.7, 9);
		const duplicate = duplicateWallFixtureMount(evidence.witness);
		expect(duplicate.kind).toBe('witness');
	});

	it('refuses a footprint that loses the host at a wall end', () => {
		const host = forSide(g1LineRectangleDocument(), 'left');
		expect(refusedCode(witnessAt(host, [5.9, 1.5, 0]))).toBe('host-does-not-cover');
		// Just inside the end's miter the same footprint is supported.
		expect(witnessAt(host, [5.7, 1.5, 0]).kind).toBe('witness');
	});

	it('follows opening sill and head stations, including an arch lip', () => {
		const host = forSide(g1MultipleOpeningsDocument(), 'left');
		// The window spans x = 4.0 … 5.2, y = 1.0 … 2.2. Its centre has no side.
		expect(refusedCode(witnessAt(host, [4.6, 1.5, 0]))).toBe('host-does-not-cover');
		// The same footprint above the head is the solid lintel band on the face.
		expect(witnessAt(host, [4.6, 2.7, 0]).kind).toBe('witness');
		// A footprint across the head station is supported on one side only.
		expect(refusedCode(witnessAt(host, [4.6, 2.2, 0]))).toBe('host-does-not-cover');
		// The rounded profile's underside is curved; the upright back plate
		// cannot straddle the lip even where the flat side band resumes.
		const arch = forSide(g1ProfileMatrixDocument(), 'left');
		expect(refusedCode(witnessAt(arch, [4.7, 2.75, 0]))).toBe('host-does-not-cover');
	});
});

describe('wall mount facets — standalone Wall with a suppressed Junction end', () => {
	function junctionDocument(): LayoutDocumentWallFirst {
		const junctionById = new Map<string, LayoutVec2>([
			['ja', [-4, 0]],
			['j', [0, 0]],
			['jb', [4, 0]],
			['js', [0, 4]],
		]);
		return {
			units: 'meters',
			formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
			levels: [{ id: 'floor-1', name: 'Floor 1', elevation: 0 }],
			junctions: [...junctionById].map(([id, point]) => ({ id, point })),
			walls: [
				{ id: 'wa', startJunctionId: 'ja', endJunctionId: 'j' },
				{ id: 'wb', startJunctionId: 'j', endJunctionId: 'jb' },
				{ id: 'ws', startJunctionId: 'j', endJunctionId: 'js' },
			].map(
				(wall): LayoutWall =>
					({
						...wall,
						thickness: 0.2,
						height: 3,
						top: { kind: 'level' },
						centerline: { kind: 'line' },
					}) as LayoutWall,
			),
			rooms: [],
			openings: [],
			objects: [],
			voids: [],
			regions: [],
		};
	}

	it('mounts on the standalone stem and leaves its suppressed end unsupported', () => {
		const documentValue = junctionDocument();
		const geometry = compileWallFirstLayoutGeometry(documentValue).geometry;
		const wall = geometry.walls.find((candidate) => candidate.wallId === 'ws');
		if (wall === undefined) throw new Error('the stem Wall did not compile');
		const ends = legJoinsByWall(geometry.junctions).get('ws') ?? null;
		const built = buildStandaloneWallMesh(wall, 0, ends);
		if (built.mesh === undefined) throw new Error(JSON.stringify(built.issues));
		const host: WallMountHost = {
			roomId: wall.wallId,
			wallId: wall.wallId,
			side: 'left',
			floorElevation: 0,
			wall: { ...wall, segmentId: wall.wallId },
			mesh: built.mesh,
			levels: geometry,
		};
		expect(
			wallSideMountFacets(built.mesh, {
				roomId: wall.wallId,
				wallId: wall.wallId,
				side: 'left',
			}).length,
		).toBeGreaterThan(0);
		// Well away from the T, the stem's exposed side supports the plate.
		expect(witnessAt(host, [0, 1.5, 2]).kind).toBe('witness');
		// The suppressed end has no face, so a plate spanning it is refused.
		expect(refusedCode(witnessAt(host, [0, 1.5, 0.2]))).toBe('host-does-not-cover');
	});
});
