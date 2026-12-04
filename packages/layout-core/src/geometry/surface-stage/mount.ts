/**
 * T2 P8 — one geometric authority for fixture mounts.
 *
 * A fixture can only rest where the compiled Layout actually has material. That
 * answer is derived here once, from the same compiled records rendering reads,
 * and every consumer (the Lights shelf's preview, accepted placement and wall
 * fixture duplication) consumes this result instead of approximating a Wall, an
 * Opening or a ceiling:
 *
 * - **Horizontals are the surface stage.** Room floors and lids, authored
 *   region tops and undersides and earliest soffits all come from
 *   `CompiledLayoutGeometry.surfaces` (`PhysicalSurface`), including the
 *   Stage's own void cuts and claimed-lid subtraction. This module never
 *   reconstructs a footprint polygon or adds a datum to an elevation.
 * - **Wall sides are the emitted mesh.** `wallSideMountFacets` (editor) reduces
 *   the exact triangles `buildRoomWallMesh` emits — opening sill/head stations,
 *   arched lips and junction suppression already applied — to the world facets
 *   this module certifies. A face that cannot carry a mount cannot be
 *   certified by reading a centreline instead.
 * - **Certification is one predicate.** Frame → projected clipping → signed
 *   depth interpolation → normal agreement → vertical-slab coverage. A region
 *   that fails any step is a typed refusal with its reason; nothing here
 *   relaxes a tolerance to admit a candidate.
 *
 * The approved tolerances and the facet reader live beside this module so each
 * can share one ruling set without importing the others. A contact is measured
 * in the frame's in-plane axes (chainage × height on a Wall face, the approved
 * X/−Z basis on a lid); a body is never projected there, because clearance
 * reads its own world X/Z footprint and its signed vertical extents.
 *
 * A level host's in-plane axes are the approved ones — world +X projected into
 * the plane, then its right-handed partner — so no certified pose, drawn ghost
 * or installed model depends on how the compiler happened to triangulate a lid.
 */
import type { LayoutVec2 } from '../coordinates';
import type { CompiledLayoutGeometry, CompiledWall } from '../types';
import type { HorizontalSurfaceRef, PhysicalSurface, SurfacePiece } from './types';
import {
	dot,
	finite,
	MOUNT_CERTIFICATION,
	mountSideTangent,
	mountUp,
	normalize,
	scale,
	sub,
	type MountVec3,
} from './mount-tolerances';
import {
	planeElevation,
	pointInsidePolygon,
	surfaceFacet,
	surfaceLabel,
	type MountFacet,
} from './mount-facets';

export { MOUNT_CERTIFICATION, mountSideTangent, mountUp, type MountVec3 } from './mount-tolerances';
export { mountSurfaceFacets, pointInsidePolygon, type MountFacet } from './mount-facets';

export type MountBasis = 'wall' | 'overhead';

/** A planar mount frame: `normal` points out of the host into the mount. */
export type MountFrame = {
	readonly basis: MountBasis;
	readonly surface: string;
	readonly origin: MountVec3;
	readonly normal: MountVec3;
	/**
	 * In-plane axis: the signed Wall tangent (increasing chainage) on a Wall
	 * face, the approved world-X projection on a lid. Never a compiled edge.
	 */
	readonly tangent: MountVec3;
	/**
	 * In-plane second axis, right-handed with `tangent` and `normal`: world up
	 * on a Wall face (so the contact is chainage × height), the approved −Z
	 * partner on a lid (so the contact is the approved X/−Z basis).
	 */
	readonly up: MountVec3;
};

/**
 * The measured canopy contact, in the frame's in-plane axes (frame u/v).
 *
 * This is contact geometry only: a Wall face is chainage × height, a lid is
 * the approved X/−Z basis. It is never the body's plan footprint, which
 * clearance measures separately in world X/Z with its own vertical extents,
 * so no contact tolerance is read as a body allowance.
 */
export type MountFootprint = {
	/** Simple canonical polygon in metres around the mount origin, in frame u/v. */
	readonly outline: readonly LayoutVec2[];
};

/**
 * The approved in-plane axes of a level host plane.
 *
 * World +X is projected into the plane and used first, then world −Z, so the
 * basis is a function of the plane alone: no facet edge, vertex order, winding
 * or triangulation can turn it. `up` is the right-handed partner of the
 * projected axis, so a horizontal lid yields (X, Z) and a lid that is tilted
 * in its own plane keeps the same projected X.
 */
function levelInPlane(normal: MountVec3): { readonly tangent: MountVec3; up: MountVec3 } | null {
	for (const axis of [
		[1, 0, 0],
		[0, 0, -1],
	] as const) {
		const projected = normalize(
			sub(axis as MountVec3, scale(normal, dot(axis as MountVec3, normal))),
		);
		if (projected === null) continue;
		const up = mountUp(normal, projected);
		if (up !== null) return { tangent: projected, up };
	}
	return null;
}

// ---------------------------------------------------------------------------
// Mount frames
// ---------------------------------------------------------------------------

export type MountFrameResolution =
	| { readonly kind: 'resolved'; readonly frame: MountFrame }
	| {
			readonly kind: 'refused';
			readonly code: 'missing-host' | 'degenerate-host' | 'invalid-point';
			readonly message: string;
	  };

/** The wall facts a Wall-side mount frame is resolved from. */
export type MountWallSide = Pick<CompiledWall, 'samples' | 'thickness' | 'segmentId'>;

/** The canonical label of a Wall-side facet, matching `wallSideMountFrame`. */
export function wallSideFacetSurface(wallId: string, side: 'left' | 'right'): string {
	return `wall-side:${side}:${wallId}`;
}

/**
 * The mount frame of the wall side the pointer hit.
 *
 * The frame is upright: local Y is world up, local Z is the outward face
 * normal and local X is `Y × Z`, so on the canonical left face X runs along the
 * Wall's increasing chainage and on the right face it runs the other way. The
 * frame origin is the hit's own point carried onto the face plane at its
 * chainage, so a hit on the face does not move the mount.
 */
export function wallSideMountFrame(
	wall: MountWallSide,
	floorElevation: number,
	input: {
		readonly side: 'left' | 'right';
		readonly point: MountVec3;
	},
): MountFrameResolution {
	if (!finite(input.point) || !Number.isFinite(floorElevation)) {
		return { kind: 'refused', code: 'invalid-point', message: 'A mount needs a finite point.' };
	}
	const { samples, thickness } = wall;
	if (samples.length < 2 || !Number.isFinite(thickness) || !(thickness > 0)) {
		return {
			kind: 'refused',
			code: 'degenerate-host',
			message: 'The wall has too few samples or no finite thickness to mount on.',
		};
	}
	let best: (typeof samples)[number] | null = null;
	let bestDistance = Infinity;
	for (const sample of samples) {
		const distance = Math.hypot(sample.point[0] - input.point[0], sample.point[1] - input.point[2]);
		if (distance < bestDistance - MOUNT_CERTIFICATION.arithmeticMeters) {
			bestDistance = distance;
			best = sample;
		}
	}
	if (best === null) {
		return { kind: 'refused', code: 'degenerate-host', message: 'The wall has no usable sample.' };
	}
	const normal = normalize([best.normal[0], 0, best.normal[1]]);
	const outward =
		normal === null
			? null
			: input.side === 'left'
				? normal
				: ([
						normal[0] === 0 ? 0 : -normal[0],
						normal[1] === 0 ? 0 : -normal[1],
						normal[2] === 0 ? 0 : -normal[2],
					] as const);
	if (outward === null) {
		return {
			kind: 'refused',
			code: 'degenerate-host',
			message: `Wall "${wall.segmentId}" has a degenerate face normal.`,
		};
	}
	const tangent = mountSideTangent([0, 1, 0], outward);
	if (tangent === null) {
		return {
			kind: 'refused',
			code: 'degenerate-host',
			message: `Wall "${wall.segmentId}" has a degenerate tangent.`,
		};
	}
	// The frame sits on the requested exposed face: the centreline sample
	// carried outward by half the compiled thickness. Outward is the requested
	// side's normal, so the right face is the opposite of the sample normal.
	const face: MountVec3 = [
		best.point[0] + outward[0] * (thickness / 2),
		0,
		best.point[1] + outward[2] * (thickness / 2),
	];
	// Carry the hit's own height and its chainage onto the face plane.
	const along = dot(sub(input.point, face), tangent);
	const origin: MountVec3 = [
		face[0] + tangent[0] * along,
		input.point[1],
		face[2] + tangent[2] * along,
	];
	if (origin[1] < floorElevation - MOUNT_CERTIFICATION.arithmeticMeters) {
		return {
			kind: 'refused',
			code: 'invalid-point',
			message: 'The mount point is below its own floor datum.',
		};
	}
	return {
		kind: 'resolved',
		frame: {
			basis: 'wall',
			surface: wallSideFacetSurface(wall.segmentId, input.side),
			origin,
			normal: outward,
			tangent,
			up: [0, 1, 0],
		},
	};
}

/**
 * The mount frame of one downward facet: the plane of the overhead host the
 * canopy rests against.
 *
 * The in-plane axes are the approved level basis, never the facet's own edges:
 * the certified contact, the body a ghost draws and the installed model all
 * derive from this one frame, so a compiler that retriangulates a lid cannot
 * rotate the fixture. The host's own elevation places the datum, so the pose
 * and the yaw the candidate is shown and installed at are the same one.
 */
export function overheadMountFrame(
	facet: {
		readonly normal: MountVec3;
		readonly surface: string;
		readonly elevation: number;
	},
	point: MountVec3,
): MountFrame | null {
	if (!finite(point) || !Number.isFinite(facet.elevation)) return null;
	const normal = normalize(facet.normal);
	if (normal === null) return null;
	const plane = levelInPlane(normal);
	if (plane === null) return null;
	return {
		basis: 'overhead',
		surface: facet.surface,
		origin: [point[0], facet.elevation, point[2]],
		normal,
		tangent: plane.tangent,
		up: plane.up,
	};
}

// ---------------------------------------------------------------------------
// The nearest overhead host (T2 C4)
// ---------------------------------------------------------------------------

/**
 * The facets of the nearest overhead host above one world point (T2 C4).
 *
 * Two ordered steps, never one mixed sweep:
 *
 * 1. **Resolve the host first.** Only a downward piece that actually spans
 *    the point can name the host above it; the lowest such host wins, and two
 *    hosts at the same elevation stay two hosts (the canonical label decides)
 *    rather than being merged into one coplanar set.
 * 2. **Then enumerate that host's facets.** Every piece the resolved host
 *    publishes is returned — a claimed lid membrane plus its claimed pieces,
 *    and a canopy that spans a seam between two compiled pieces — not only
 *    the piece the pointer happens to fall in. Coverage then certifies the
 *    measured contact against that whole union.
 *
 * Nothing here reads a ray hit height or a `ceilingElevation` scalar;
 * candidates order by increasing elevation, so the caller hangs from
 * `facets[0]` and reads the host's own plane from `elevation`.
 */
export type OverheadHostFacet = MountFacet & {
	readonly ref: HorizontalSurfaceRef;
	readonly elevation: number;
};

export type OverheadHostFacetsResult =
	| {
			readonly kind: 'facets';
			/** The resolved host's own plane elevation, in world metres. */
			readonly elevation: number;
			readonly facets: readonly OverheadHostFacet[];
	  }
	| { readonly kind: 'none' }
	| { readonly kind: 'stale-generation'; readonly message: string }
	| { readonly kind: 'invalid-input'; readonly message: string }
	| { readonly kind: 'unsupported'; readonly message: string };

/**
 * One compiled piece's elevation at a world X/Z.
 *
 * A flat piece publishes its own elevation; a planar face interpolates it at
 * the query when it spans the query, and at its own first vertex otherwise.
 * That keeps the enumeration total for a host whose pieces are not all under
 * the pointer, without inventing an elevation for a piece that has none.
 */
function pieceElevationAt(
	compiled: Pick<CompiledLayoutGeometry, 'regions'>,
	surface: PhysicalSurface,
	piece: SurfacePiece,
	x: number,
	z: number,
): number | null {
	const facet = surfaceFacet(compiled, surface, piece);
	if (facet === null) return null;
	if (facet.elevation !== undefined) return facet.elevation;
	const vertex = pointInsidePolygon(piece.ring, [x, z]) ? [x, z] : piece.ring[0];
	if (vertex === undefined) return null;
	const elevation = planeElevation(facet.polygon, facet.normal, vertex[0], vertex[1]);
	return elevation === null || !Number.isFinite(elevation) ? null : elevation;
}

export function overheadHostFacets(
	compiled: Pick<CompiledLayoutGeometry, 'surfaces' | 'regions' | 'surfaceRevision'>,
	witness: {
		readonly generationId: string;
		/** The generation the caller's evidence was captured under, if any. */
		readonly evidenceGenerationId?: string;
		readonly x: number;
		readonly z: number;
		/** Select faces strictly above this starting elevation. */
		readonly aboveElevation: number;
	},
): OverheadHostFacetsResult {
	if (!Number.isFinite(witness.x) || !Number.isFinite(witness.z)) {
		return { kind: 'invalid-input', message: 'An overhead host needs a finite world X/Z point.' };
	}
	if (!Number.isFinite(witness.aboveElevation)) {
		return {
			kind: 'invalid-input',
			message: 'An overhead host needs a finite starting elevation.',
		};
	}
	if (
		witness.evidenceGenerationId !== undefined &&
		witness.evidenceGenerationId !== witness.generationId
	) {
		return {
			kind: 'stale-generation',
			message: `The overhead host was resolved against generation "${witness.evidenceGenerationId}" and this snapshot is "${witness.generationId}".`,
		};
	}
	if (compiled.surfaces === undefined) {
		return {
			kind: 'unsupported',
			message: 'This compiled Layout publishes no surface stage, so it has no overhead host.',
		};
	}
	const query: LayoutVec2 = [witness.x, witness.z];
	const arithmetic = MOUNT_CERTIFICATION.arithmeticMeters;
	// 1. The nearest host is resolved from the pieces that actually span the
	//    point, and only those pieces may name it.
	let nearest = Infinity;
	let host: string | null = null;
	for (const surface of compiled.surfaces) {
		if (surface.facing !== 'down') continue;
		const label = surfaceLabel(surface.ref);
		for (const piece of surface.pieces) {
			if (!pointInsidePolygon(piece.ring, query)) continue;
			const elevation = pieceElevationAt(compiled, surface, piece, witness.x, witness.z);
			if (elevation === null) continue;
			if (elevation < witness.aboveElevation - arithmetic) continue;
			if (elevation < nearest - arithmetic) {
				nearest = elevation;
				host = label;
				continue;
			}
			// Two hosts at one elevation are still two hosts; the canonical
			// label decides which one is overhead instead of merging them.
			if (elevation <= nearest + arithmetic && host !== null && label.localeCompare(host) < 0) {
				host = label;
			}
		}
	}
	if (host === null) return { kind: 'none' };
	// 2. Then enumerate that host's own compiled facets, whatever piece the
	//    pointer happens to fall in.
	const facets: OverheadHostFacet[] = [];
	for (const surface of compiled.surfaces) {
		if (surface.facing !== 'down') continue;
		const label = surfaceLabel(surface.ref);
		if (label !== host) continue;
		for (const piece of surface.pieces) {
			const facet = surfaceFacet(compiled, surface, piece);
			if (facet === null) continue;
			const elevation = pieceElevationAt(compiled, surface, piece, witness.x, witness.z);
			if (elevation === null) continue;
			facets.push({
				surface: label,
				owner: surface.owner,
				ref: surface.ref,
				elevation,
				polygon: facet.polygon,
				normal: facet.normal,
				...(facet.sloped ? { sloped: true } : {}),
			});
		}
	}
	if (facets.length === 0) return { kind: 'none' };
	facets.sort(
		(left, right) => left.elevation - right.elevation || left.surface.localeCompare(right.surface),
	);
	return { kind: 'facets', elevation: nearest, facets };
}

// ---------------------------------------------------------------------------
// Projection, screening and clipping
// ---------------------------------------------------------------------------

type Projected = {
	/** Frame-local u. */
	readonly u: number;
	/** Frame-local v. */
	readonly v: number;
	/** Signed depth along the mount normal; positive is away from the host. */
	readonly depth: number;
};

export type MountProjection =
	| {
			readonly kind: 'projected';
			readonly vertices: readonly Projected[];
			readonly depths: readonly [number, number];
	  }
	| {
			readonly kind: 'refused';
			readonly code: 'wrong-normal' | 'folded-surface';
			readonly message: string;
	  };

/**
 * Project one facet into the mount frame.
 *
 * The facet's own plane gives an affine depth, so the extreme depths are the
 * interpolation of its vertices: no per-sample ray or approximate depth is
 * used. A facet whose normal is not within 5° of the mount normal is either a
 * foreign plane (`wrong-normal`) or a fold (`folded-surface`) and never
 * contributes support. Certification screens zero projected area before calling
 * this, so a horizontal lintel or sill is ignored rather than refused here.
 */
export function projectMountFacet(frame: MountFrame, facet: MountFacet): MountProjection {
	const normal = normalize(facet.normal);
	if (normal === null) {
		return { kind: 'refused', code: 'wrong-normal', message: 'The facet has no usable normal.' };
	}
	const agreement = dot(normal, frame.normal);
	if (agreement < MOUNT_CERTIFICATION.normalCosine) {
		return {
			kind: 'refused',
			code: agreement < 0 ? 'folded-surface' : 'wrong-normal',
			message:
				agreement < 0
					? `Facet "${facet.surface}" is folded against the mount plane.`
					: `Facet "${facet.surface}" is ${(Math.acos(Math.min(1, agreement)) * 180) / Math.PI}° from the mount normal; only 5° is admitted.`,
		};
	}
	const vertices: Projected[] = [];
	for (const vertex of facet.polygon) {
		const relative = sub(vertex, frame.origin);
		vertices.push({
			u: dot(relative, frame.tangent),
			v: dot(relative, frame.up),
			depth: dot(relative, frame.normal),
		});
	}
	let min = Infinity;
	let max = -Infinity;
	for (const vertex of vertices) {
		min = Math.min(min, vertex.depth);
		max = Math.max(max, vertex.depth);
	}
	if (!Number.isFinite(min) || !Number.isFinite(max)) {
		return { kind: 'refused', code: 'wrong-normal', message: 'The facet projects to no depth.' };
	}
	return { kind: 'projected', vertices, depths: [min, max] };
}
