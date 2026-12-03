/**
 * The geometric half of qualified carry (§6.10): support faces over the stage,
 * footprint classification and the moved-architecture warnings. Positive area
 * means area above `LAYOUT_GEOMETRY_EPSILON²`.
 */
import { FLOOR_SUPPORT_TOLERANCES, stageSurfaceOffersSupport } from '@portfolio/layout-core/room';
import {
	LAYOUT_GEOMETRY_EPSILON,
	ringOverlapArea,
	type CompiledLayoutGeometry,
	type LayoutVec2,
	type SurfaceOwner,
} from '@portfolio/layout-core/geometry';
import type { MovementBounds, MovementVec3, RootContact } from './contact';

/** The movement facts the geometry reads. */
export type MovementFacts = {
	readonly translation: MovementVec3;
	readonly movesOwner: (owner: SurfaceOwner) => boolean;
	readonly movesWall: (wall: { readonly wallId: string; readonly floorId: string }) => boolean;
};

export type ContactClass = 'confirmed' | 'candidate';

export const POSITIVE_AREA = LAYOUT_GEOMETRY_EPSILON * LAYOUT_GEOMETRY_EPSILON;
export const COPLANAR = FLOOR_SUPPORT_TOLERANCES.coplanarElevationMeters;
const BOUNDARY = FLOOR_SUPPORT_TOLERANCES.boundaryMeters;

export type SupportFace = {
	readonly owner: SurfaceOwner;
	readonly facing: 'up' | 'down';
	readonly moving: boolean;
	/** Flat pieces at one elevation, or a sloped Region band (never better than candidate). */
	readonly plane:
		| { readonly kind: 'flat'; readonly y: number }
		| { readonly kind: 'band'; readonly bottom: number; readonly top: number };
	readonly rings: LayoutVec2[][];
};

export function supportFacesOf(
	geometry: CompiledLayoutGeometry,
	movement: MovementFacts,
): SupportFace[] {
	const faces: SupportFace[] = [];
	for (const surface of geometry.surfaces ?? []) {
		// Carry reads the same support eligibility as ML4's floor query.
		if (!stageSurfaceOffersSupport(geometry, surface)) continue;
		const moving = movement.movesOwner(surface.owner);
		const flat = new Map<number, LayoutVec2[][]>();
		const banded = new Map<string, LayoutVec2[][]>();
		for (const piece of surface.pieces) {
			if (piece.evaluation.kind === 'flat') {
				const rings = flat.get(piece.evaluation.elevation) ?? [];
				rings.push(piece.ring);
				flat.set(piece.evaluation.elevation, rings);
			} else {
				const rings = banded.get(piece.evaluation.regionId) ?? [];
				rings.push(piece.ring);
				banded.set(piece.evaluation.regionId, rings);
			}
		}
		for (const [y, rings] of flat) {
			faces.push({
				owner: surface.owner,
				facing: surface.facing,
				moving,
				plane: { kind: 'flat', y },
				rings,
			});
		}
		for (const [regionId, rings] of banded) {
			const region = geometry.regions.find((candidate) => candidate.regionId === regionId);
			if (region === undefined) continue;
			faces.push({
				owner: surface.owner,
				facing: surface.facing,
				moving,
				plane: { kind: 'band', bottom: region.bottomY, top: region.topY },
				rings,
			});
		}
	}
	return faces;
}

export function pointClass(point: LayoutVec2, rings: readonly LayoutVec2[][]): ContactClass | null {
	let best: ContactClass | null = null;
	for (const ring of rings) {
		let inside = false;
		let edge = Infinity;
		for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
			const [ax, az] = ring[j]!;
			const [bx, bz] = ring[i]!;
			if (
				bz > point[1] !== az > point[1] &&
				point[0] < ((ax - bx) * (point[1] - bz)) / (az - bz) + bx
			) {
				inside = !inside;
			}
			const dx = bx - ax;
			const dz = bz - az;
			const len2 = dx * dx + dz * dz;
			const t =
				len2 === 0
					? 0
					: Math.max(0, Math.min(1, ((point[0] - ax) * dx + (point[1] - az) * dz) / len2));
			edge = Math.min(edge, Math.hypot(point[0] - (ax + t * dx), point[1] - (az + t * dz)));
		}
		if (edge <= BOUNDARY) best = 'candidate';
		else if (inside) return 'confirmed';
	}
	return best;
}

export function classify(
	root: Extract<RootContact, { kind: 'resting' | 'overhead' }>,
	rings: readonly LayoutVec2[][],
): ContactClass | null {
	if (root.point) return pointClass(root.outer[0]!, rings);
	const meets = (footprint: readonly LayoutVec2[]) =>
		rings.reduce((sum, ring) => sum + ringOverlapArea(footprint, ring), 0) > POSITIVE_AREA;
	if (root.inner !== null && meets(root.inner)) return 'confirmed';
	return meets(root.outer) ? 'candidate' : null;
}

export type MovingExtent = {
	readonly bottom: number;
	readonly top: number;
	readonly rings: LayoutVec2[][];
};

export function movingExtent(
	geometry: CompiledLayoutGeometry,
	movement: MovementFacts,
	faces: readonly SupportFace[],
): MovingExtent | null {
	let [bottom, top] = [Infinity, -Infinity];
	const rings: LayoutVec2[][] = [];
	for (const face of faces) {
		if (!face.moving) continue;
		const [lo, hi] =
			face.plane.kind === 'flat'
				? [face.plane.y, face.plane.y]
				: [face.plane.bottom, face.plane.top];
		bottom = Math.min(bottom, lo);
		top = Math.max(top, hi);
		if (face.facing === 'up') rings.push(...face.rings);
	}
	for (const wall of geometry.walls) {
		if (!movement.movesWall(wall)) continue;
		bottom = Math.min(bottom, wall.bounds3.min[1]);
		top = Math.max(top, wall.bounds3.max[1]);
	}
	return bottom <= top ? { bottom, top, rings } : null;
}

export function rectOf(bounds: MovementBounds): LayoutVec2[] {
	return [
		[bounds.min[0], bounds.min[2]],
		[bounds.max[0], bounds.min[2]],
		[bounds.max[0], bounds.max[2]],
		[bounds.min[0], bounds.max[2]],
	];
}

export function meetsRings(
	footprint: readonly LayoutVec2[],
	rings: readonly LayoutVec2[][],
): boolean {
	return rings.some((ring) => ringOverlapArea(footprint, ring) > POSITIVE_AREA);
}

function wallQuads(wall: CompiledLayoutGeometry['walls'][number]): LayoutVec2[][] {
	const half = wall.thickness / 2;
	const quads: LayoutVec2[][] = [];
	for (let i = 0; i + 1 < wall.samples.length; i++) {
		const [ax, az] = wall.samples[i]!.point;
		const [bx, bz] = wall.samples[i + 1]!.point;
		const len = Math.hypot(bx - ax, bz - az);
		if (len === 0) continue;
		const nx = (-(bz - az) / len) * half;
		const nz = ((bx - ax) / len) * half;
		quads.push([
			[ax + nx, az + nz],
			[bx + nx, bz + nz],
			[bx - nx, bz - nz],
			[ax - nx, az - nz],
		]);
	}
	return quads;
}

/** A moved Region or Wall that meets a staying root's bounds after the move and not before. */
export function newlyIntersected(
	contact: RootContact,
	geometry: CompiledLayoutGeometry,
	movement: MovementFacts,
): { readonly kind: 'region' | 'wall'; readonly id: string } | null {
	if (contact.kind === 'free') return null;
	const bounds = contact.bounds;
	const [tx, ty, tz] = movement.translation;
	const meets = (
		rings: readonly LayoutVec2[][],
		bottom: number,
		top: number,
		dx: number,
		dy: number,
		dz: number,
	) =>
		Math.min(bounds.max[1], top + dy) - Math.max(bounds.min[1], bottom + dy) > COPLANAR &&
		meetsRings(
			rectOf(bounds),
			rings.map((ring) => ring.map(([x, z]) => [x + dx, z + dz] as LayoutVec2)),
		);
	for (const region of geometry.regions) {
		if (
			!movement.movesOwner({
				kind: 'region',
				id: region.regionId,
				floorId: region.floorId,
			})
		)
			continue;
		const rings = [region.footprint];
		if (
			meets(rings, region.bottomY, region.topY, tx, ty, tz) &&
			!meets(rings, region.bottomY, region.topY, 0, 0, 0)
		) {
			return { kind: 'region', id: region.regionId };
		}
	}
	for (const wall of geometry.walls) {
		if (!movement.movesWall(wall)) continue;
		const quads = wallQuads(wall);
		const [bottom, top] = [wall.bounds3.min[1], wall.bounds3.max[1]];
		if (meets(quads, bottom, top, tx, ty, tz) && !meets(quads, bottom, top, 0, 0, 0)) {
			return { kind: 'wall', id: wall.wallId };
		}
	}
	return null;
}
