/**
 * Canonical Layout surface identities and their resolvers.
 *
 * References name authored identities plus fixed faces. They never contain
 * compiled record ids, face indices, mesh groups, normals or session state.
 * This is the one vocabulary shared by Wall sides, Space planes and region
 * faces. The geometry resolver retains V1d's compiled region/Space behavior;
 * lifecycle and membership queries read the authored Layout document.
 */
import { carrierPlanRings } from '../geometry/surface-stage/material';
import { flatFace } from '../geometry/surface-stage/evaluate';
import type { LayoutDocumentWallFirst } from '../wall/types';
import type { CompiledLayoutGeometry, CompiledRegion, CompiledRoom } from '../geometry/types';
import type { LayoutVec2 } from '../geometry/coordinates';
import { pointStrictlyInsidePolygon, polygonIntersectionArea } from '../geometry/face-extraction';
import { polygonInteriorPoint } from '../geometry/face-extraction/polygons';
import { polygonContainsPolygon } from '../room/space-outline';
import { compileWallFirstLayoutGeometry } from '../geometry/compiler';
import type { Vec3 } from '../kernel/types';
import {
	normalizeLayoutSurfaceLineage,
	resolveLayoutSurface,
	surfaceKey,
} from './surface-lineage-normalize';

export { normalizeLayoutSurfaceLineage, resolveLayoutSurface, surfaceKey };
export type {
	LayoutSurfaceLifecycle,
	LayoutSurfaceLineageNormalization,
} from './surface-lineage-normalize';

export type LayoutWallSide = 'left' | 'right';
export type LayoutWallSideSurfaceRef = {
	readonly kind: 'wall-side';
	readonly wallId: string;
	readonly side: LayoutWallSide;
};
export type LayoutRoomFloorSurfaceRef = { readonly kind: 'room-floor'; readonly roomId: string };
export type LayoutRoomLidSurfaceRef = { readonly kind: 'room-lid'; readonly roomId: string };
export type LayoutSpaceSurfaceRef = LayoutRoomFloorSurfaceRef | LayoutRoomLidSurfaceRef;
export type LayoutRegionSurfaceRef = {
	readonly kind: 'region-face';
	readonly regionId: string;
	readonly face: 'top' | 'underside' | 'edge';
};

/** One authored identity vocabulary for every Layout surface consumer. */
export type LayoutSurfaceRef =
	| LayoutWallSideSurfaceRef
	| LayoutRoomFloorSurfaceRef
	| LayoutRoomLidSurfaceRef
	| LayoutRegionSurfaceRef;

/** V1d's compiled geometry resolver covers the original Space and region faces. */
export type LayoutGeometrySurfaceRef = Exclude<LayoutSurfaceRef, LayoutWallSideSurfaceRef>;

/** One source's canonical chart relation to a shared target chart. */
export type LayoutSourceChartShift = {
	readonly source: LayoutSurfaceRef;
	readonly chartShift: readonly [number, number];
};

export type LayoutSurfaceLineageEntry = {
	readonly to: LayoutSurfaceRef;
	readonly from: readonly LayoutSurfaceRef[];
	/**
	 * The canonical chart relation `p_old = p_new + d` in metres of the target's
	 * own chart, when Layout can prove one. A Wall side is chainage U (V is
	 * base-relative and never moves with a Level datum); a horizontal face is
	 * world X/−Z. Absent on a Wall side means no witness and a local adjustment
	 * cannot be carried; absent on a horizontal face is world phase and needs no
	 * witness (C6).
	 */
	readonly chartShift?: readonly [number, number];
	/**
	 * Per-source chart relations where predecessors do not share one origin, as
	 * in a Join (the absorbed Wall starts at the Junction, not the joined Wall's
	 * start). When present this replaces `chartShift`; a source absent here has
	 * no witness.
	 */
	readonly sourceChartShifts?: readonly LayoutSourceChartShift[];
	/**
	 * Sources whose oriented charts are known to run opposite the target's.
	 * Reversal is a permanent correspondence limitation in P4: there is no
	 * reflection support, so a local adjustment on such a source is cleared, not
	 * guessed or deferred.
	 */
	readonly reversedSources?: readonly LayoutSurfaceRef[];
};
export type LayoutSurfaceLineage = readonly LayoutSurfaceLineageEntry[];
export { splitWallSurfaceLineage, splitWallSurfaceLineageAt } from './surface-chart-lineage';
export {
	duplicateRegionSurfaceLineage,
	duplicateRoomSurfaceLineage,
} from './surface-duplicate-lineage';
export {
	joinWallSurfaceLineage,
	repackWallSurfaceLineage,
	roomSurfaceLineage,
} from './surface-lineage-producers';
export function wallSideSurfaceRef(wallId: string, side: LayoutWallSide): LayoutWallSideSurfaceRef {
	return { kind: 'wall-side', wallId, side };
}
/** One resolved face; `edge` yields one face per perimeter side. */
export type LayoutSurfaceFace = {
	readonly surface: LayoutRegionSurfaceRef['face'] | 'floor' | 'lid';
	/** World-space closed polygon, copied from compiled output. */
	readonly polygon: readonly Vec3[];
	/** Outward normal of the face. `top`/`floor` point up; `underside`/`lid` down. */
	readonly normal: Vec3;
};

/** A point inside the compiled planar face, including vertical edges and concave rings. */
export function layoutSurfaceFaceAnchor({ polygon, normal }: LayoutSurfaceFace): Vec3 | null {
	const [drop, u, v] = ([0, 1, 2] as const)
		.slice()
		.sort((a, b) => Math.abs(normal[b]) - Math.abs(normal[a])) as [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2];
	const origin = polygon[0];
	if (!origin || normal[drop] === 0) return null;
	const point = polygonInteriorPoint(polygon.map((vertex) => [vertex[u], vertex[v]]));
	if (point === null) return null;
	const result: Vec3 = [0, 0, 0];
	[result[u], result[v]] = point;
	result[drop] =
		origin[drop] -
		(normal[u] * (result[u] - origin[u]) + normal[v] * (result[v] - origin[v])) / normal[drop];
	return result;
}

export type LayoutSurfaceResolution =
	| {
			readonly kind: 'resolved';
			readonly reference: LayoutGeometrySurfaceRef;
			readonly subject:
				| { readonly kind: 'region'; readonly id: string }
				| { readonly kind: 'room'; readonly id: string };
			readonly faces: readonly LayoutSurfaceFace[];
			/** World Y of a horizontal face; `null` for the whole-perimeter edge. */
			readonly elevation: number | null;
	  }
	| {
			readonly kind: 'unresolved';
			readonly reference: LayoutGeometrySurfaceRef;
			readonly code:
				| 'missing-region'
				| 'missing-space'
				| 'open-to-sky'
				| 'missing-face'
				| 'degenerate';
			readonly message: string;
	  };

/** Resolve V1d Space and region face identities against canonical compiled output. */
export function resolveLayoutSurfaceReference(
	compiled: CompiledLayoutGeometry,
	reference: LayoutGeometrySurfaceRef,
): LayoutSurfaceResolution {
	return reference.kind === 'region-face'
		? resolveRegionSurface(compiled, reference)
		: resolveSpaceSurface(compiled, reference);
}

function resolveRegionSurface(
	compiled: CompiledLayoutGeometry,
	reference: LayoutRegionSurfaceRef,
): LayoutSurfaceResolution {
	const region = compiled.regions.find((candidate) => candidate.regionId === reference.regionId);
	if (!region) {
		return {
			kind: 'unresolved',
			reference,
			code: 'missing-region',
			message: `Region "${reference.regionId}" is not part of this compiled Layout.`,
		};
	}
	const faces = region.faces
		.filter(
			(face) =>
				face.surface === reference.face &&
				(face.ref === undefined || face.ref.kind === 'region-face'),
		)
		.map(
			(face): LayoutSurfaceFace => ({
				surface: face.surface,
				polygon: face.polygon.map((point): Vec3 => [point[0], point[1], point[2]]),
				normal: [face.normal[0], face.normal[1], face.normal[2]],
			}),
		);
	if (faces.length === 0) {
		return {
			kind: 'unresolved',
			reference,
			code: 'missing-face',
			message: `Region "${reference.regionId}" has no compiled ${reference.face} face.`,
		};
	}
	return {
		kind: 'resolved',
		reference,
		subject: { kind: 'region', id: region.regionId },
		faces,
		elevation: regionSurfaceElevation(region, reference.face),
	};
}

function resolveSpaceSurface(
	compiled: CompiledLayoutGeometry,
	reference: LayoutSpaceSurfaceRef,
): LayoutSurfaceResolution {
	const room = compiled.rooms.find((candidate) => candidate.roomId === reference.roomId);
	if (!room) {
		return {
			kind: 'unresolved',
			reference,
			code: 'missing-space',
			message: `Space "${reference.roomId}" is not part of this compiled Layout.`,
		};
	}
	if (reference.kind === 'room-lid' && room.overhead === 'open-to-sky') {
		return {
			kind: 'unresolved',
			reference,
			code: 'open-to-sky',
			message: `Space "${reference.roomId}" is open to the sky, so it has no lid.`,
		};
	}
	if (compiled.surfaces) {
		const matching = compiled.surfaces.filter(
			({ ref }) =>
				(ref.kind === 'room-floor' || ref.kind === 'room-lid') &&
				ref.kind === reference.kind &&
				ref.roomId === reference.roomId,
		);
		const faces: LayoutSurfaceFace[] = matching.flatMap((entry) =>
			entry.pieces.map((piece) => ({
				...flatFace(entry, piece),
				surface: reference.kind === 'room-floor' ? ('floor' as const) : ('lid' as const),
			})),
		);
		if (!faces.length)
			return {
				kind: 'unresolved',
				reference,
				code: 'missing-face',
				message: `Space "${room.roomId}" has no exposed ${reference.kind}.`,
			};
		return {
			kind: 'resolved',
			reference,
			subject: { kind: 'room', id: room.roomId },
			faces,
			elevation: faces[0]!.polygon[0]![1],
		};
	}
	if (reference.kind === 'room-lid') {
		return horizontalSpaceFace(
			room,
			reference,
			'lid',
			room.ceilingPolygon,
			room.ceilingElevation,
			[0, -1, 0],
		);
	}
	return horizontalSpaceFace(
		room,
		reference,
		'floor',
		room.floorPolygon,
		room.floorElevation,
		[0, 1, 0],
	);
}

function horizontalSpaceFace(
	room: CompiledRoom,
	reference: LayoutSpaceSurfaceRef,
	surface: 'floor' | 'lid',
	polygon: readonly LayoutVec2[],
	elevation: number,
	normal: Vec3,
): LayoutSurfaceResolution {
	if (
		polygon.length < 3 ||
		!Number.isFinite(elevation) ||
		polygon.some((point) => !Number.isFinite(point[0]) || !Number.isFinite(point[1]))
	) {
		return {
			kind: 'unresolved',
			reference,
			code: 'degenerate',
			message: `Space "${room.roomId}" has no usable compiled ${surface} polygon.`,
		};
	}
	return {
		kind: 'resolved',
		reference,
		subject: { kind: 'room', id: room.roomId },
		faces: [
			{
				surface,
				polygon: polygon.map((point): Vec3 => [point[0], elevation, point[1]]),
				normal: [normal[0], normal[1], normal[2]],
			},
		],
		elevation,
	};
}

function regionSurfaceElevation(
	region: CompiledRegion,
	surface: LayoutRegionSurfaceRef['face'],
): number | null {
	if (surface === 'top') return region.topY;
	if (surface === 'underside') return region.bottomY;
	return null;
}

/**
 * Map an X/Z point to the nearest physical side of a compiled Wall. Positive
 * signed offset is the canonical left side. Centerline points and ambiguous
 * nearest projections intentionally have no side answer.
 */
export function wallSideAt(
	compiled: CompiledLayoutGeometry,
	wallId: string,
	point: LayoutVec2,
): LayoutWallSide | null {
	const wall = compiled.walls.find((candidate) => candidate.wallId === wallId);
	if (!wall || !Number.isFinite(point[0]) || !Number.isFinite(point[1]) || wall.samples.length < 2)
		return null;
	let bestDistanceSq = Infinity;
	let bestOffset = 0;
	let ambiguous = false;
	for (let index = 1; index < wall.samples.length; index += 1) {
		const a = wall.samples[index - 1]!;
		const b = wall.samples[index]!;
		const dx = b.point[0] - a.point[0];
		const dz = b.point[1] - a.point[1];
		const lengthSq = dx * dx + dz * dz;
		if (!(lengthSq > 0) || !Number.isFinite(lengthSq)) continue;
		const t = Math.max(
			0,
			Math.min(1, ((point[0] - a.point[0]) * dx + (point[1] - a.point[1]) * dz) / lengthSq),
		);
		const nearestX = a.point[0] + dx * t;
		const nearestZ = a.point[1] + dz * t;
		const offset = (dx * (point[1] - nearestZ) - dz * (point[0] - nearestX)) / Math.sqrt(lengthSq);
		const distanceSq = (point[0] - nearestX) ** 2 + (point[1] - nearestZ) ** 2;
		if (distanceSq < bestDistanceSq - 1e-12) {
			bestDistanceSq = distanceSq;
			bestOffset = offset;
			ambiguous = false;
		} else if (
			Math.abs(distanceSq - bestDistanceSq) <= 1e-12 &&
			Math.sign(offset) !== Math.sign(bestOffset)
		) {
			ambiguous = true;
		}
	}
	if (!Number.isFinite(bestDistanceSq) || ambiguous || Math.abs(bestOffset) <= 1e-8) return null;
	return bestOffset > 0 ? 'left' : 'right';
}

export type SpaceSurfaceExclusion = {
	readonly ref: LayoutRegionSurfaceRef;
	readonly reason: 'spans-spaces';
};
export type SurfacesOfSpace = {
	readonly surfaces: readonly LayoutSurfaceRef[];
	readonly excluded: readonly SpaceSurfaceExclusion[];
};

/** The one containment rule shared by Region membership and Space scope. */
function regionFootprintWhollyInsideSpace(
	outline: readonly LayoutVec2[],
	footprint: readonly LayoutVec2[],
): boolean {
	return (
		footprint.length >= 3 &&
		outline.length >= 3 &&
		polygonContainsPolygon(outline, footprint) &&
		footprint.every((point) => pointStrictlyInsidePolygon(outline, point))
	);
}

/** The same whole-footprint membership and spanning rule used by Space scope. */
export function regionFootprintSpaceRelation(
	outline: readonly LayoutVec2[],
	footprint: readonly LayoutVec2[],
): 'inside' | 'spans' | 'outside' {
	if (regionFootprintWhollyInsideSpace(outline, footprint)) return 'inside';
	return footprint.length >= 3 &&
		outline.length >= 3 &&
		polygonIntersectionArea(outline, footprint) > 1e-9
		? 'spans'
		: 'outside';
}

function materialSpaceRelation(
	outline: readonly LayoutVec2[],
	rings: readonly LayoutVec2[][],
): ReturnType<typeof regionFootprintSpaceRelation> {
	const relations = rings.map((ring) => regionFootprintSpaceRelation(outline, ring));
	if (relations.length === 0 || relations.every((relation) => relation === 'outside'))
		return 'outside';
	return relations.every((relation) => relation === 'inside') ? 'inside' : 'spans';
}

/** The same expansion over one accepted compiled reading. */
function surfacesOfSpaceFrom(
	document: LayoutDocumentWallFirst,
	roomId: string,
	compiled: CompiledLayoutGeometry,
): SurfacesOfSpace {
	const room = document.rooms.find((candidate) => candidate.id === roomId);
	if (!room) return { surfaces: [], excluded: [] };
	const outline =
		compiled.rooms.find((candidate) => candidate.roomId === roomId)?.floorPolygon ?? [];
	const surfaces: LayoutSurfaceRef[] = room.boundary.map((boundary) => ({
		kind: 'wall-side',
		wallId: boundary.wallId,
		side: boundary.direction === 'forward' ? 'left' : 'right',
	}));
	surfaces.push({ kind: 'room-floor', roomId });
	if (resolveLayoutSurface(document, { kind: 'room-lid', roomId }) === 'present') {
		surfaces.push({ kind: 'room-lid', roomId });
	}
	const excluded: SpaceSurfaceExclusion[] = [];
	for (const region of document.regions) {
		const reference: LayoutRegionSurfaceRef = {
			kind: 'region-face',
			regionId: region.id,
			face: region.role === 'floor' ? 'top' : 'underside',
		};
		const carrier = compiled.regions.find(({ regionId }) => region.id === regionId);
		if (!carrier) continue;
		const relation = materialSpaceRelation(outline, carrierPlanRings(carrier));
		if (relation === 'inside') surfaces.push(reference);
		else if (relation === 'spans') {
			excluded.push({ ref: reference, reason: 'spans-spaces' });
		}
	}
	return { surfaces, excluded };
}

/** Expand the Wall sides and face identities owned by one authored Space. */
export function surfacesOfSpace(
	document: LayoutDocumentWallFirst,
	roomId: string,
): SurfacesOfSpace {
	if (!document.rooms.some((candidate) => candidate.id === roomId))
		return { surfaces: [], excluded: [] };
	return surfacesOfSpaceFrom(document, roomId, compileWallFirstLayoutGeometry(document).geometry);
}

export type SpaceOfSurface =
	| { readonly kind: 'none' }
	| { readonly kind: 'unique'; readonly roomId: string }
	| { readonly kind: 'ambiguous'; readonly roomIds: readonly string[] };

/**
 * Find the one Space whose scope owns this surface: a Wall side by the oriented
 * boundary, a Space plane by its own Space, and a Region face by the same
 * whole-footprint containment rule Space scope uses. Two containing Spaces are
 * reported ambiguous rather than guessed.
 *
 * The compiled reading is supplied by the caller so membership and scope can
 * share it; only a Region face ever asks for it.
 */
function membershipOf(
	document: LayoutDocumentWallFirst,
	reference: LayoutSurfaceRef,
	compiled: () => CompiledLayoutGeometry,
): SpaceOfSurface {
	if (reference.kind === 'room-floor' || reference.kind === 'room-lid') {
		return document.rooms.some((room) => room.id === reference.roomId)
			? { kind: 'unique', roomId: reference.roomId }
			: { kind: 'none' };
	}
	if (reference.kind === 'region-face') {
		const geometry = compiled();
		const carrier = geometry.regions.find(({ regionId }) => regionId === reference.regionId);
		if (!carrier) return { kind: 'none' };
		const rings = carrierPlanRings(carrier);
		const roomIds = geometry.rooms
			.filter((room) => materialSpaceRelation(room.floorPolygon, rings) === 'inside')
			.map((room) => room.roomId);
		if (roomIds.length === 0) return { kind: 'none' };
		if (roomIds.length > 1) return { kind: 'ambiguous', roomIds };
		return { kind: 'unique', roomId: roomIds[0]! };
	}
	const roomIds = document.rooms
		.filter((room) =>
			room.boundary.some(
				(boundary) =>
					boundary.wallId === reference.wallId &&
					reference.side === (boundary.direction === 'forward' ? 'left' : 'right'),
			),
		)
		.map((room) => room.id);
	if (roomIds.length === 0) return { kind: 'none' };
	if (roomIds.length > 1) return { kind: 'ambiguous', roomIds };
	return { kind: 'unique', roomId: roomIds[0]! };
}

/** One pick from one authored surface; compiles only when a Region face asks. */
export function spaceOfSurface(
	document: LayoutDocumentWallFirst,
	reference: LayoutSurfaceRef,
): SpaceOfSurface {
	let reading: CompiledLayoutGeometry | null = null;
	return membershipOf(document, reference, () => {
		if (reading !== null) return reading;
		const next = compileWallFirstLayoutGeometry(document).geometry;
		reading = next;
		return next;
	});
}

/**
 * Paint's one Space reading: the picked surface's membership and, when exactly
 * one Space owns it, that Space's whole scope. Membership and scope expansion
 * both need the compiled outlines, so this holds one reading for both — one
 * compile per hover, not one per query.
 */
export function spacePaintReading(
	document: LayoutDocumentWallFirst,
	reference: LayoutSurfaceRef,
): { readonly membership: SpaceOfSurface; readonly scope: SurfacesOfSpace } {
	let reading: CompiledLayoutGeometry | null = null;
	const compiled = (): CompiledLayoutGeometry => {
		if (reading !== null) return reading;
		const next = compileWallFirstLayoutGeometry(document).geometry;
		reading = next;
		return next;
	};
	const membership = membershipOf(document, reference, compiled);
	return {
		membership,
		scope:
			membership.kind === 'unique'
				? surfacesOfSpaceFrom(document, membership.roomId, compiled())
				: { surfaces: [], excluded: [] },
	};
}
