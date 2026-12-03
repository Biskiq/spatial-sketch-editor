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
 * Tolerances are the approved ones and are not tunable per caller: the contact
 * rectangle is expanded by the Layout geometry epsilon (1 µm) on each edge, the
 * mounted body crosses its plane by at most 10 mm, facet normals agree within
 * 5°, and numeric comparisons use 1 nm in local metres.
 */
import type { LayoutVec2 } from '../coordinates';
import type { CompiledLayoutGeometry, CompiledWall } from '../types';
import { LAYOUT_GEOMETRY_EPSILON } from '../openings';
import type { HorizontalSurfaceRef, PhysicalSurface, SurfaceOwner, SurfacePiece } from './types';

/** The approved certification tolerances. Owner rulings, not per-call options. */
export const MOUNT_CERTIFICATION = Object.freeze({
	/** Contact rectangle expansion on each edge (the Layout geometry epsilon). */
	marginMeters: LAYOUT_GEOMETRY_EPSILON,
	/** Maximum mounted-body depth on either side of the mount plane. */
	depthMeters: 0.01,
	/** Facet normals must agree with the mount normal within 5°. */
	normalCosine: Math.cos((5 * Math.PI) / 180),
	/** Arithmetic only; never a visible quantity. */
	arithmeticMeters: 1e-9,
});

export type MountBasis = 'wall' | 'overhead';
export type MountVec3 = readonly [number, number, number];

/** A planar mount frame: `normal` points out of the host into the mount. */
export type MountFrame = {
	readonly basis: MountBasis;
	readonly surface: string;
	readonly origin: MountVec3;
	readonly normal: MountVec3;
	/** In-plane axis: increasing chainage on a Wall side, the canopy's own footprint X overhead. */
	readonly tangent: MountVec3;
	/** In-plane second axis, right-handed with `tangent` and `normal`. */
	readonly up: MountVec3;
};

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

export type MountFootprint = {
	/** Simple canonical polygon in metres around the mount origin, in frame u/v. */
	readonly outline: readonly LayoutVec2[];
};

// ---------------------------------------------------------------------------
// Vector helpers. All in metres; `readonly` tuples so a caller cannot write
// the compiled output it was handed.
// ---------------------------------------------------------------------------

const add = (a: MountVec3, b: MountVec3): MountVec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: MountVec3, b: MountVec3): MountVec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: MountVec3, k: number): MountVec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: MountVec3, b: MountVec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: MountVec3, b: MountVec3): MountVec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const length = (a: MountVec3): number => Math.sqrt(dot(a, a));

function normalize(a: MountVec3): MountVec3 | null {
	const size = length(a);
	if (!(size > 0) || !Number.isFinite(size)) return null;
	return [a[0] / size, a[1] / size, a[2] / size];
}

function finite(point: MountVec3): boolean {
	return point.every((value) => Number.isFinite(value));
}

/** The in-plane axis that is right-handed with `normal` and `tangent`. */
export function mountUp(normal: MountVec3, tangent: MountVec3): MountVec3 | null {
	return normalize(cross(normal, tangent));
}

/**
 * The in-plane axis along a Wall's signed tangent: `up × outward`.
 *
 * A canonical left face has `outward` on the left normal, so this axis runs
 * along the Wall's increasing chainage. The right face's outward normal is the
 * opposite one, so its axis runs the other way: the same rule `wallSideAt`
 * uses, applied to the face the fixture actually rests on.
 */
export function mountSideTangent(up: MountVec3, outward: MountVec3): MountVec3 | null {
	return normalize(cross(up, outward));
}

function surfaceLabel(ref: HorizontalSurfaceRef): string {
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

type SurfaceFacet = {
	readonly polygon: readonly MountVec3[];
	readonly normal: MountVec3;
	readonly elevation?: number;
	readonly sloped: boolean;
};

function samePlanRing(
	polygon: readonly { readonly 0: number; readonly 2: number }[],
	ring: readonly LayoutVec2[],
): boolean {
	if (polygon.length !== ring.length) return false;
	const forward = polygon.every(
		(point, index) =>
			Math.abs(point[0] - ring[index]![0]) <= 1e-9 && Math.abs(point[2] - ring[index]![1]) <= 1e-9,
	);
	if (forward) return true;
	return polygon.every(
		(point, index) =>
			Math.abs(point[0] - ring[ring.length - 1 - index]![0]) <= 1e-9 &&
			Math.abs(point[2] - ring[ring.length - 1 - index]![1]) <= 1e-9,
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
function surfaceFacet(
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
	const normal = normalize([face.normal[0], face.normal[1], face.normal[2]] as MountVec3);
	if (normal === null || Math.abs(normal[1]) <= 0.2) return null;
	const polygon = face.polygon.map(([x, y, z]): MountVec3 => [x, y, z]);
	if (polygon.some((point) => !finite(point))) return null;
	return { polygon, normal, sloped: true };
}

/** The y of a planar piece at one world X/Z, or null when it is vertical. */
function planeElevation(
	polygon: readonly MountVec3[],
	normal: MountVec3,
	x: number,
	z: number,
): number | null {
	const base = polygon[0];
	if (base === undefined) return null;
	if (Math.abs(normal[1]) <= 1e-9) return null;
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

/**
 * The facets of the nearest overhead host above one world point (T2 C4).
 *
 * Every downward facet whose projection contains the point is a candidate; the
 * nearest host is the lowest elevation among them, and a host's own pieces at
 * that elevation are all returned (a claimed lid membrane plus its claimed
 * pieces). Nothing here reads a ray hit height or a `ceilingElevation` scalar;
 * candidates order by increasing elevation, so the caller hangs from
 * `facets[0]`.
 */
export type OverheadHostFacet = MountFacet & {
	readonly ref: HorizontalSurfaceRef;
	readonly elevation: number;
};

export type OverheadHostFacetsResult =
	| { readonly kind: 'facets'; readonly facets: readonly OverheadHostFacet[] }
	| { readonly kind: 'none' }
	| { readonly kind: 'stale-generation'; readonly message: string }
	| { readonly kind: 'invalid-input'; readonly message: string }
	| { readonly kind: 'unsupported'; readonly message: string };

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
	const facets: OverheadHostFacet[] = [];
	let nearest = Infinity;
	for (const surface of compiled.surfaces) {
		if (surface.facing !== 'down') continue;
		for (const piece of surface.pieces) {
			const facet = surfaceFacet(compiled, surface, piece);
			if (facet === null) continue;
			if (!pointInsidePolygon(piece.ring, query)) continue;
			const elevation =
				facet.elevation !== undefined
					? facet.elevation
					: planeElevation(facet.polygon, facet.normal, witness.x, witness.z);
			if (elevation === null || !Number.isFinite(elevation)) continue;
			if (elevation < witness.aboveElevation - MOUNT_CERTIFICATION.arithmeticMeters) continue;
			facets.push({
				surface: surfaceLabel(surface.ref),
				owner: surface.owner,
				ref: surface.ref,
				elevation,
				polygon: facet.polygon,
				normal: facet.normal,
				...(facet.sloped ? { sloped: true } : {}),
			});
			nearest = Math.min(nearest, elevation);
		}
	}
	if (facets.length === 0) return { kind: 'none' };
	// Only the nearest host: a fixture may legitimately reach an upper storey's
	// carrier through a void, but it cannot hang from two lids at once.
	const host = facets.filter(
		(facet) => Math.abs(facet.elevation - nearest) <= MOUNT_CERTIFICATION.arithmeticMeters,
	);
	host.sort(
		(left, right) => left.elevation - right.elevation || left.surface.localeCompare(right.surface),
	);
	return { kind: 'facets', facets: host };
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
 * canopy rests against. The in-plane axis is the facet's own longest edge, so
 * the frame never depends on camera or pointer state.
 */
export function overheadMountFrame(
	facet: Pick<MountFacet, 'polygon' | 'normal' | 'surface'> & { readonly elevation?: number },
	point: MountVec3,
): MountFrame | null {
	if (!finite(point) || facet.polygon.length < 3) return null;
	const normal = normalize(facet.normal);
	if (normal === null) return null;
	let longest = 0;
	let tangent: MountVec3 | null = null;
	for (let index = 0; index < facet.polygon.length; index += 1) {
		const a = facet.polygon[index]!;
		const b = facet.polygon[(index + 1) % facet.polygon.length]!;
		const edge = sub(b, a);
		const size = length(edge);
		if (size > longest) {
			const candidate = normalize(edge);
			if (candidate !== null) {
				longest = size;
				tangent = candidate;
			}
		}
	}
	if (tangent === null) return null;
	const up = mountUp(normal, tangent);
	if (up === null) return null;
	const elevation = facet.elevation ?? facet.polygon[0]![1];
	if (!Number.isFinite(elevation)) return null;
	return {
		basis: 'overhead',
		surface: facet.surface,
		origin: [point[0], elevation, point[2]],
		normal,
		tangent,
		up,
	};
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
