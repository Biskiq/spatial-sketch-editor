/**
 * The compiled facet reader for the one fixture-mount authority.
 *
 * A facet is read from the same compiled records rendering reads, so a piece the
 * Stage cut (a void, a claimed lid, a soffit subtraction) is absent here for
 * the same reason it is absent when rendered. This module never reconstructs a
 * footprint polygon and never adds a datum to an elevation.
 */
import type { LayoutVec2 } from '../coordinates';
import type { CompiledLayoutGeometry } from '../types';
import type { HorizontalSurfaceRef, PhysicalSurface, SurfaceOwner, SurfacePiece } from './types';
import { finite, MOUNT_CERTIFICATION, normalize, type MountVec3 } from './mount-tolerances';

/** One exposed compiled facet, in world metres with its outward normal. */
export type MountFacet = {
	readonly surface: string;
	readonly owner: SurfaceOwner;
	readonly polygon: readonly MountVec3[];
	readonly normal: MountVec3;
	/**
	 * A maximal planar face of an authored sloped/gabled Region. An upright
	 * canopy or Wall plate cannot rest on it; the certification refuses it
	 * rather than flattening the piece to a false horizontal plane.
	 */
	readonly sloped?: boolean;
};

export function surfaceLabel(ref: HorizontalSurfaceRef): string {
	switch (ref.kind) {
		case 'room-floor':
			return `room-floor:${ref.roomId}`;
		case 'room-lid':
			return `room-lid:${ref.roomId}`;
		case 'room-soffit':
			return `room-soffit:${ref.roomId}`;
		case 'region-face':
			return `region-${ref.face}:${ref.regionId}`;
	}
}

export type SurfaceFacet = {
	readonly polygon: readonly MountVec3[];
	readonly normal: MountVec3;
	readonly elevation?: number;
	readonly sloped: boolean;
};

function samePlanRing(
	polygon: readonly { readonly 0: number; readonly 2: number }[],
	ring: readonly LayoutVec2[],
): boolean {
	const arithmetic = MOUNT_CERTIFICATION.arithmeticMeters;
	if (polygon.length !== ring.length) return false;
	const forward = polygon.every(
		(point, index) =>
			Math.abs(point[0] - ring[index]![0]) <= arithmetic &&
			Math.abs(point[2] - ring[index]![1]) <= arithmetic,
	);
	if (forward) return true;
	return polygon.every(
		(point, index) =>
			Math.abs(point[0] - ring[ring.length - 1 - index]![0]) <= arithmetic &&
			Math.abs(point[2] - ring[ring.length - 1 - index]![1]) <= arithmetic,
	);
}

/**
 * One compiled PhysicalSurface piece with its actual geometry.
 *
 * A flat Region/plane publishes its elevation. A sloped or gabled Region
 * publishes the form compiler's maximal planar faces: the true 3D polygon and
 * normal, never a horizontal reconstruction at the ridge or eave. Those faces
 * are marked `sloped`, so the mount predicate refuses an upright contact.
 */
export function surfaceFacet(
	compiled: Pick<CompiledLayoutGeometry, 'regions'>,
	surface: PhysicalSurface,
	piece: SurfacePiece,
): SurfaceFacet | null {
	if (piece.ring.length < 3) return null;
	const evaluation = piece.evaluation;
	if (evaluation.kind === 'flat') {
		const elevation = evaluation.elevation;
		if (!Number.isFinite(elevation)) return null;
		const polygon = piece.ring.map(([x, z]): MountVec3 => [x, elevation, z]);
		return {
			polygon,
			normal: surface.facing === 'up' ? [0, 1, 0] : [0, -1, 0],
			elevation,
			sloped: false,
		};
	}
	const region = compiled.regions.find((candidate) => candidate.regionId === evaluation.regionId);
	const face = region?.faces.find(
		(candidate) =>
			candidate.surface === evaluation.face && samePlanRing(candidate.polygon, piece.ring),
	);
	if (face === undefined || face.polygon.length < 3) return null;
	const normal = normalize([face.normal[0], face.normal[1], face.normal[2]]);
	if (normal === null || Math.abs(normal[1]) <= 0.2) return null;
	const polygon = face.polygon.map(([x, y, z]): MountVec3 => [x, y, z]);
	if (polygon.some((point) => !finite(point))) return null;
	return { polygon, normal, sloped: true };
}

/** The y of a planar piece at one world X/Z, or null when it is vertical. */
export function planeElevation(
	polygon: readonly MountVec3[],
	normal: MountVec3,
	x: number,
	z: number,
): number | null {
	const base = polygon[0];
	if (base === undefined) return null;
	if (Math.abs(normal[1]) <= MOUNT_CERTIFICATION.arithmeticMeters) return null;
	const y = base[1] - (normal[0] * (x - base[0]) + normal[2] * (z - base[2])) / normal[1];
	return Number.isFinite(y) ? y : null;
}

/**
 * Every exposed horizontal facet on the surface stage, flattened to world
 * polygons with the outward normal of the face they belong to.
 *
 * This is a read of the Stage, never a second evaluation: a piece the Stage cut
 * (a void, a claimed lid, a soffit subtraction) is absent here for the same
 * reason it is absent when rendered.
 */
export function mountSurfaceFacets(
	compiled: Pick<CompiledLayoutGeometry, 'surfaces' | 'regions'>,
): readonly MountFacet[] {
	const facets: MountFacet[] = [];
	for (const surface of compiled.surfaces ?? []) {
		for (const piece of surface.pieces) {
			const facet = surfaceFacet(compiled, surface, piece);
			if (facet === null) continue;
			facets.push({
				surface: surfaceLabel(surface.ref),
				owner: surface.owner,
				polygon: facet.polygon,
				normal: facet.normal,
				...(facet.sloped ? { sloped: true } : {}),
			});
		}
	}
	return facets;
}

export function pointInsidePolygon(polygon: readonly LayoutVec2[], point: LayoutVec2): boolean {
	let inside = false;
	for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
		const a = polygon[index]!;
		const b = polygon[previous]!;
		if (
			a[1] > point[1] !== b[1] > point[1] &&
			point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]
		) {
			inside = !inside;
		}
	}
	return inside;
}
