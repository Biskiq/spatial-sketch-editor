/**
 * T2 P8 — the mount facets of one emitted Wall mesh.
 *
 * Certification must not reconstruct a Wall, an Opening or a junction. The
 * facets it certifies are exactly the triangles `buildRoomWallMesh` emits, so
 * opening sill/head stations, arched lips, junction suppression and the corner
 * bridges are already applied by the same builder rendering uses. This module
 * only groups those triangles into one side's coplanar exposed facets and turns
 * them into the world polygons the shared certification reads.
 *
 * The side is selected by the mesh's own paint side, not by a `front`/`back`
 * convention: `left` is the canonical left of the Wall's own increasing
 * chainage, the same rule `wallSideAt` and `wallSideMountFrame` use. Reveals,
 * sills, caps and bridges are never mount facets: they are not on the face
 * plane the fixture's back plate rests against, and their projected area on
 * that plane is zero or belongs to another surface.
 */
import {
	type MountFacet,
	type MountVec3,
	wallSideFacetSurface,
} from '@portfolio/layout-core/geometry';
import type { IndexedWallMesh, Layout3dTriangleRef } from './wall-mesh-types';

/** The mount-side surface a Wall-side facet belongs to. */
export type WallMountSide = 'left' | 'right';

function triangleVertices(
	mesh: IndexedWallMesh,
	start: number,
): readonly [MountVec3, MountVec3, MountVec3] | null {
	if (start < 0 || start + 2 >= mesh.indices.length) return null;
	const read = (offset: number): MountVec3 | null => {
		const index = mesh.indices[offset];
		if (index === undefined) return null;
		const x = mesh.positions[index * 3];
		const y = mesh.positions[index * 3 + 1];
		const z = mesh.positions[index * 3 + 2];
		if (x === undefined || y === undefined || z === undefined) return null;
		if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
		return [x, y, z];
	};
	const a = read(start);
	const b = read(start + 1);
	const c = read(start + 2);
	return a === null || b === null || c === null ? null : [a, b, c];
}

function triangleNormal(
	a: MountVec3,
	b: MountVec3,
	c: MountVec3,
): MountVec3 | null {
	const ab: MountVec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	const ac: MountVec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
	const normal: MountVec3 = [
		ab[1] * ac[2] - ab[2] * ac[1],
		ab[2] * ac[0] - ab[0] * ac[2],
		ab[0] * ac[1] - ab[1] * ac[0],
	];
	const size = Math.hypot(normal[0], normal[1], normal[2]);
	if (!(size > 0) || !Number.isFinite(size)) return null;
	return [normal[0] / size, normal[1] / size, normal[2] / size];
}

/**
 * One emitted pick range as a Wall-side surface, or `null` when it is not one.
 *
 * A `lintel` exists on both sides of the wall/opening union, so the kind is
 * explicit. A `bridge` is a beveled corner joint and belongs to no face
 * plane; an `opening` range is a reveal, sill or cap. Only the Wall's own
 * `side` and `lintel` bands on the requested paint side qualify.
 */
function sideSurface(
	range: IndexedWallMesh['pickRanges'][number],
	side: WallMountSide,
	wallId: string,
	roomId: string,
): Layout3dTriangleRef | null {
	if (range.kind !== 'wall') return null;
	if (range.roomId !== roomId) return null;
	if (range.segmentId !== wallId) return null;
	const surface = range.surface;
	if (surface !== 'side' && surface !== 'lintel') return null;
	if (range.paintSide !== side) return null;
	const ref: Layout3dTriangleRef = {
		kind: 'wall',
		roomId,
		segmentId: wallId,
		surface,
	};
	return range.paintSide === undefined
		? ref
		: { ...ref, paintSide: range.paintSide };
}

/**
 * Every coplanar exposed facet of one Wall side, exactly as emitted.
 *
 * A face on the other side, an opening reveal, a sill, a cap or a corner
 * bridge is absent here for the same reason rendering paints it on a different
 * surface or not at all. The caller certifies the mount contact against these
 * facets only.
 */
export function wallSideMountFacets(
	mesh: IndexedWallMesh,
	input: {
		readonly roomId: string;
		readonly wallId: string;
		readonly side: WallMountSide;
	},
): readonly MountFacet[] {
	const facets: MountFacet[] = [];
	const surface = wallSideFacetSurface(input.wallId, input.side);
	for (const range of mesh.pickRanges) {
		if (sideSurface(range, input.side, input.wallId, input.roomId) === null) continue;
		for (let index = range.start; index < range.start + range.count; index += 3) {
			const triangle = triangleVertices(mesh, index);
			if (triangle === null) continue;
			const normal = triangleNormal(triangle[0], triangle[1], triangle[2]);
			if (normal === null) continue;
			// A side band is the Wall's own face and its outward normal is
			// horizontal. A sloped reveal, an arch soffit or a caps face is not
			// a mount facet even when it shares the paint side.
			if (Math.abs(normal[1]) > 0.2) continue;
			facets.push({
				surface,
				owner: { kind: 'room', id: input.roomId, floorId: '' },
				polygon: [triangle[0], triangle[1], triangle[2]],
				normal,
			});
		}
	}
	return facets;
}

