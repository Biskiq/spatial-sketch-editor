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
import type {
	HorizontalSurfaceRef,
	PhysicalSurface,
	SurfaceOwner,
	SurfacePiece,
} from './types';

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

function samePlanRing(polygon: readonly { readonly 0: number; readonly 2: number }[], ring: readonly LayoutVec2[]): boolean {
	if (polygon.length !== ring.length) return false;
	const forward = polygon.every(
		(point, index) =>
			Math.abs(point[0] - ring[index]![0]) <= 1e-9 &&
			Math.abs(point[2] - ring[index]![1]) <= 1e-9,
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
	const region = compiled.regions.find(
		(candidate) => candidate.regionId === evaluation.regionId,
	);
	const face = region?.faces.find(
		(candidate) =>
			candidate.surface === evaluation.face && samePlanRing(candidate.polygon, piece.ring),
	);
	if (face === undefined || face.polygon.length < 3) return null;
	const normal = normalize([
		face.normal[0],
		face.normal[1],
		face.normal[2],
	] as MountVec3);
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
		(facet) =>
			Math.abs(facet.elevation - nearest) <= MOUNT_CERTIFICATION.arithmeticMeters,
	);
	host.sort(
		(left, right) =>
			left.elevation - right.elevation || left.surface.localeCompare(right.surface),
	);
	return { kind: 'facets', facets: host };
}

function pointInsidePolygon(polygon: readonly LayoutVec2[], point: LayoutVec2): boolean {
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
		const distance = Math.hypot(
			sample.point[0] - input.point[0],
			sample.point[1] - input.point[2],
		);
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
				: ([normal[0] === 0 ? 0 : -normal[0], normal[1] === 0 ? 0 : -normal[1], normal[2] === 0 ? 0 : -normal[2]] as const);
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

const CLIP_EPSILON = MOUNT_CERTIFICATION.arithmeticMeters;

/** Sutherland–Hodgman against the contact rectangle, preserving the polygon. */
function clipToRectangle(
	vertices: readonly Projected[],
	minimum: LayoutVec2,
	maximum: LayoutVec2,
): Projected[] {
	let polygon = [...vertices];
	const edges: readonly {
		readonly inside: (vertex: Projected) => boolean;
		readonly intersect: (a: Projected, b: Projected) => Projected;
	}[] = [
		{
			inside: (vertex) => vertex.u >= minimum[0] - CLIP_EPSILON,
			intersect: (a, b) => interpolate(a, b, 'u', minimum[0]),
		},
		{
			inside: (vertex) => vertex.u <= maximum[0] + CLIP_EPSILON,
			intersect: (a, b) => interpolate(a, b, 'u', maximum[0]),
		},
		{
			inside: (vertex) => vertex.v >= minimum[1] - CLIP_EPSILON,
			intersect: (a, b) => interpolate(a, b, 'v', minimum[1]),
		},
		{
			inside: (vertex) => vertex.v <= maximum[1] + CLIP_EPSILON,
			intersect: (a, b) => interpolate(a, b, 'v', maximum[1]),
		},
	];
	for (const edge of edges) {
		if (polygon.length === 0) return [];
		const clipped: Projected[] = [];
		for (let index = 0; index < polygon.length; index += 1) {
			const current = polygon[index]!;
			const previous = polygon[(index + polygon.length - 1) % polygon.length]!;
			const currentInside = edge.inside(current);
			const previousInside = edge.inside(previous);
			if (currentInside) {
				if (!previousInside) clipped.push(edge.intersect(previous, current));
				clipped.push(current);
			} else if (previousInside) {
				clipped.push(edge.intersect(previous, current));
			}
		}
		polygon = clipped;
	}
	return polygon;
}

function interpolate(
	a: Projected,
	b: Projected,
	axis: 'u' | 'v',
	value: number,
): Projected {
	const from = a[axis];
	const to = b[axis];
	const span = to - from;
	const t = Math.abs(span) <= CLIP_EPSILON ? 0 : (value - from) / span;
	return {
		u: a.u + (b.u - a.u) * t,
		v: a.v + (b.v - a.v) * t,
		depth: a.depth + (b.depth - a.depth) * t,
	};
}

function polygonArea(vertices: readonly Projected[]): number {
	let twice = 0;
	for (let index = 0; index < vertices.length; index += 1) {
		const current = vertices[index]!;
		const next = vertices[(index + 1) % vertices.length]!;
		twice += current.u * next.v - next.u * current.v;
	}
	return Math.abs(twice) / 2;
}

/** The interval a clipped convex piece occupies at one u station. */
function intervalAt(vertices: readonly Projected[], u: number): [number, number] | null {
	const values: number[] = [];
	for (let index = 0; index < vertices.length; index += 1) {
		const a = vertices[index]!;
		const b = vertices[(index + 1) % vertices.length]!;
		if ((a.u <= u && b.u >= u) || (b.u <= u && a.u >= u)) {
			const span = b.u - a.u;
			const t = Math.abs(span) <= CLIP_EPSILON ? 0 : (u - a.u) / span;
			values.push(a.v + (b.v - a.v) * t);
		}
	}
	if (values.length < 2) return null;
	return [Math.min(...values), Math.max(...values)];
}

function uniqueSorted(values: readonly number[]): number[] {
	const sorted = [...values].sort((left, right) => left - right);
	const unique: number[] = [];
	for (const value of sorted) {
		if (unique.length === 0 || Math.abs(value - unique[unique.length - 1]!) > CLIP_EPSILON) {
			unique.push(value);
		}
	}
	return unique;
}

/**
 * Every u at which the covered set can change.
 *
 * Rectangle sides, every clipped vertex and every intersection of a nonparallel
 * projected edge with another one (inside one piece or between two pieces). A
 * narrow gap that starts between two vertices must not slip through, so
 * cross-piece crossings are split points too.
 */
function coverageStations(
	pieces: readonly (readonly Projected[])[],
	minimum: LayoutVec2,
	maximum: LayoutVec2,
): number[] {
	const stations: number[] = [minimum[0], maximum[0]];
	const clamp = (value: number): number => Math.min(maximum[0], Math.max(minimum[0], value));
	for (const piece of pieces) for (const vertex of piece) stations.push(clamp(vertex.u));
	for (let first = 0; first < pieces.length; first += 1) {
		const a = pieces[first]!;
		for (let second = first; second < pieces.length; second += 1) {
			const b = pieces[second]!;
			for (let index = 0; index < a.length; index += 1) {
				const a0 = a[index]!;
				const a1 = a[(index + 1) % a.length]!;
				for (let other = 0; other < b.length; other += 1) {
					if (first === second && other === index) continue;
					if (first === second && other === (index + 1) % b.length) continue;
					const b0 = b[other]!;
					const b1 = b[(other + 1) % b.length]!;
					const ru = a1.u - a0.u;
					const rv = a1.v - a0.v;
					const su = b1.u - b0.u;
					const sv = b1.v - b0.v;
					const denominator = ru * sv - rv * su;
					if (Math.abs(denominator) <= CLIP_EPSILON) continue;
					const t = ((b0.u - a0.u) * sv - (b0.v - a0.v) * su) / denominator;
					const s = ((b0.u - a0.u) * rv - (b0.v - a0.v) * ru) / denominator;
					if (t < 0 || t > 1 || s < 0 || s > 1) continue;
					const u = a0.u + ru * t;
					if (u > minimum[0] && u < maximum[0]) stations.push(u);
				}
			}
		}
	}
	return uniqueSorted(stations);
}

// ---------------------------------------------------------------------------
// Footprint certification
// ---------------------------------------------------------------------------

export type MountCoverageRefusalCode =
	| 'invalid-footprint'
	| 'missing-host'
	| 'ambiguous-host'
	| 'host-does-not-cover'
	| 'enclosed-hole'
	| 'narrow-gap'
	| 'incomplete-coverage'
	| 'overlapping-interior'
	| 'sloped-host'
	| 'folded-surface'
	| 'wrong-normal'
	| 'excess-depth';

export type MountCoverageVerdict =
	| {
			readonly kind: 'certified';
			readonly basis: MountBasis;
			readonly surface: string;
			/** Deepest signed depth of the certified host facets, in metres. */
			readonly contactMinY: number;
			/** Projected area of the certified contact, in square metres. */
			readonly coverageMeters2: number;
			/** Distinct compiled facets that cover the footprint. */
			readonly witnessCount: number;
	  }
	| {
			readonly kind: 'refused';
			readonly code: MountCoverageRefusalCode;
			readonly message: string;
			readonly at: MountVec3 | null;
			readonly surface: string;
	  };

type Candidate = {
	readonly facet: MountFacet;
	readonly polygon: Projected[];
	readonly depths: readonly [number, number];
};

function refusal(
	frame: MountFrame,
	code: MountCoverageRefusalCode,
	message: string,
	at: MountVec3 | null,
): MountCoverageVerdict {
	return { kind: 'refused', code, message, at, surface: frame.surface };
}

/**
 * Certify one mount footprint against the compiled facets of its host.
 *
 * `facets` must already be the facets of the host the frame belongs to: the
 * certified contact is exactly their union, never whatever else in the World
 * happens to share the plane. The expanded rectangle is only the contact
 * rectangle; it is never a coverage claim.
 */
export function certifyMountFootprint(input: {
	readonly frame: MountFrame;
	readonly footprint: MountFootprint;
	readonly facets: readonly MountFacet[];
}): MountCoverageVerdict {
	const { frame, footprint } = input;
	const outline = footprint.outline;
	if (
		outline.length < 3 ||
		outline.some((point) => !Number.isFinite(point[0]) || !Number.isFinite(point[1]))
	) {
		return refusal(
			frame,
			'invalid-footprint',
			'A mount footprint needs a finite polygon of at least three points.',
			null,
		);
	}
	let minimum: LayoutVec2 = [Infinity, Infinity];
	let maximum: LayoutVec2 = [-Infinity, -Infinity];
	for (const point of outline) {
		minimum = [Math.min(minimum[0], point[0]), Math.min(minimum[1], point[1])];
		maximum = [Math.max(maximum[0], point[0]), Math.max(maximum[1], point[1])];
	}
	const area = polygonArea(outline.map(([u, v]) => ({ u, v, depth: 0 })));
	if (area < MOUNT_CERTIFICATION.arithmeticMeters) {
		return refusal(frame, 'invalid-footprint', 'The mount footprint encloses no area.', null);
	}
	// The footprint's own rectangle is the coverage claim; the expanded
	// rectangle is only the contact rectangle of the certification.
	const footprintMin: LayoutVec2 = [minimum[0], minimum[1]];
	const footprintMax: LayoutVec2 = [maximum[0], maximum[1]];
	minimum = [
		minimum[0] - MOUNT_CERTIFICATION.marginMeters,
		minimum[1] - MOUNT_CERTIFICATION.marginMeters,
	];
	maximum = [
		maximum[0] + MOUNT_CERTIFICATION.marginMeters,
		maximum[1] + MOUNT_CERTIFICATION.marginMeters,
	];

	const candidates: Candidate[] = [];
	for (const facet of input.facets) {
		if (facet.polygon.length < 3) continue;
		// Contact-prism AABB: a facet that cannot reach the expanded contact
		// rectangle never needs clipping.
		const vertices: Projected[] = [];
		let uMin = Infinity;
		let uMax = -Infinity;
		let vMin = Infinity;
		let vMax = -Infinity;
		let usable = true;
		for (const vertex of facet.polygon) {
			const relative = sub(vertex, frame.origin);
			if (!finite(relative)) {
				usable = false;
				break;
			}
			const u = dot(relative, frame.tangent);
			const v = dot(relative, frame.up);
			vertices.push({ u, v, depth: dot(relative, frame.normal) });
			uMin = Math.min(uMin, u);
			uMax = Math.max(uMax, u);
			vMin = Math.min(vMin, v);
			vMax = Math.max(vMax, v);
		}
		if (!usable) continue;
		if (uMax < minimum[0] || uMin > maximum[0] || vMax < minimum[1] || vMin > maximum[1]) {
			continue;
		}
		const clipped = clipToRectangle(vertices, minimum, maximum);
		// Screen zero projected area before normals: a vertical lintel, sill,
		// reveal or cap projects to a line and is ignored, not refused as a
		// foreign plane. Depth stays affine under clipping, so clipped vertex
		// extrema bound every interior depth of the contact.
		if (polygonArea(clipped) <= MOUNT_CERTIFICATION.arithmeticMeters) continue;
		let [depthLow, depthHigh] = [Infinity, -Infinity];
		for (const vertex of clipped) {
			depthLow = Math.min(depthLow, vertex.depth);
			depthHigh = Math.max(depthHigh, vertex.depth);
		}
		if (!Number.isFinite(depthLow) || !Number.isFinite(depthHigh)) continue;
		// Facets wholly disjoint from the ±10 mm contact slab are ignored; a
		// facet that only partly reaches it is a body in front of the plane.
		if (depthHigh < -MOUNT_CERTIFICATION.depthMeters) continue;
		if (depthLow > MOUNT_CERTIFICATION.depthMeters) continue;
		if (
			depthLow < -MOUNT_CERTIFICATION.depthMeters ||
			depthHigh > MOUNT_CERTIFICATION.depthMeters
		) {
			return refusal(
				frame,
				'excess-depth',
				`Facet "${facet.surface}" crosses the mount plane by more than ${MOUNT_CERTIFICATION.depthMeters} m (${depthLow} m to ${depthHigh} m).`,
				facet.polygon[0] ?? null,
			);
		}
		if (facet.sloped === true) {
			return refusal(
				frame,
				'sloped-host',
				`Facet "${facet.surface}" is a sloped or gabled patch; an upright mount cannot rest on it.`,
				facet.polygon[0] ?? null,
			);
		}
		const normal = normalize(facet.normal);
		if (normal === null) continue;
		const agreement = dot(normal, frame.normal);
		if (agreement < MOUNT_CERTIFICATION.normalCosine) {
			if (agreement < 0) {
				return refusal(
					frame,
					'folded-surface',
					`Facet "${facet.surface}" is folded against the mount plane.`,
					facet.polygon[0] ?? null,
				);
			}
			return refusal(
				frame,
				'wrong-normal',
				`Facet "${facet.surface}" is ${(Math.acos(Math.min(1, agreement)) * 180) / Math.PI}° from the mount normal; only 5° is admitted.`,
				facet.polygon[0] ?? null,
			);
		}
		candidates.push({
			facet,
			polygon: clipped,
			depths: [depthLow, depthHigh],
		});
	}

	if (candidates.length === 0) {
		return refusal(
			frame,
			'host-does-not-cover',
			`No compiled facet of "${frame.surface}" covers the mount footprint.`,
			frame.origin,
		);
	}

	// Sweep vertical slabs across the footprint. A slab midpoint orders the
	// facets' Y intervals deterministically, and every depth is affine inside
	// it, so this proves coverage, enclosed holes, narrow gaps and multiply
	// covered interiors even when all four corners and the centre are covered.
	// Stations sweep the *footprint* rectangle, not the expanded contact
	// rectangle: the 1 µm margin is contact slack, never a claim that the host
	// covers space outside the fixture.
	const stations = coverageStations(
		candidates.map((candidate) => candidate.polygon),
		footprintMin,
		footprintMax,
	);
	for (let index = 1; index < stations.length; index += 1) {
		const from = stations[index - 1]!;
		const to = stations[index]!;
		if (to - from <= CLIP_EPSILON) continue;
		// The contact rectangle's own 1 µm margin is not a coverage claim.
		const overlapFrom = Math.max(from, footprintMin[0]);
		const overlapTo = Math.min(to, footprintMax[0]);
		if (overlapTo - overlapFrom <= CLIP_EPSILON) continue;
		const u = (overlapFrom + overlapTo) / 2;
		const intervals = coverageIntervals(candidates, u);
		// Multiply covered interiors: two compiled facets may share a seam, but
		// they cannot both claim a nonzero area of the same contact.
		for (let first = 0; first < intervals.length; first += 1) {
			for (let second = first + 1; second < intervals.length; second += 1) {
				const overlap =
					Math.min(intervals[first]!.hi, intervals[second]!.hi) -
					Math.max(intervals[first]!.lo, intervals[second]!.lo);
				if (overlap <= MOUNT_CERTIFICATION.arithmeticMeters) continue;
				return refusal(
					frame,
					'overlapping-interior',
					`Two compiled facets claim a ${overlap} m overlap of the same contact at ${u} m.`,
					add(
						frame.origin,
						add(
							scale(frame.tangent, u),
							scale(frame.up, Math.max(intervals[first]!.lo, intervals[second]!.lo)),
						),
					),
				);
			}
		}
		const gaps = uncoveredIntervals(intervals, footprintMin[1], footprintMax[1]);
		if (gaps.length === 0) continue;
		const at = add(frame.origin, scale(frame.tangent, u));
		// A gap that spans the full footprint height is a slit between facet
		// bands. Its limiting slabs say whether it is interior and how wide it
		// is; a slit that reaches the footprint boundary is an incursion.
		const fullHeight =
			gaps.length === 1 &&
			gaps[0]!.lo <= footprintMin[1] + CLIP_EPSILON &&
			gaps[0]!.hi >= footprintMax[1] - CLIP_EPSILON;
		if (
			fullHeight &&
			coversHeight(coverageIntervals(candidates, from), footprintMin[1], footprintMax[1]) &&
			coversHeight(coverageIntervals(candidates, to), footprintMin[1], footprintMax[1])
		) {
			const width = to - from;
			return refusal(
				frame,
				width <= MOUNT_CERTIFICATION.depthMeters ? 'narrow-gap' : 'enclosed-hole',
				width <= MOUNT_CERTIFICATION.depthMeters
					? `The host leaves a ${width} m narrow gap inside the mount footprint at ${u} m.`
					: `The host encloses a ${width} m hole inside the mount footprint at ${u} m.`,
				at,
			);
		}
		for (const gap of gaps) {
			const boundary =
				gap.lo <= footprintMin[1] + CLIP_EPSILON ||
				gap.hi >= footprintMax[1] - CLIP_EPSILON;
			const gapAt = add(frame.origin, add(scale(frame.tangent, u), scale(frame.up, gap.lo)));
			if (boundary) {
				return refusal(
					frame,
					'incomplete-coverage',
					`The host does not cover the mount footprint from ${gap.lo} m to ${gap.hi} m at ${u} m.`,
					gapAt,
				);
			}
			const width = gap.hi - gap.lo;
			return refusal(
				frame,
				width <= MOUNT_CERTIFICATION.depthMeters ? 'narrow-gap' : 'enclosed-hole',
				width <= MOUNT_CERTIFICATION.depthMeters
					? `The host leaves a ${width} m narrow gap inside the mount footprint at ${u} m.`
					: `The host encloses a ${width} m hole inside the mount footprint at ${u} m.`,
				gapAt,
			);
		}
	}

	// The closed host boundary at every event X must still cover the
	// footprint height: a zero-width crack or an edge incursion is refused.
	for (const station of stations) {
		if (station < footprintMin[0] - CLIP_EPSILON || station > footprintMax[0] + CLIP_EPSILON) {
			continue;
		}
		if (!coversHeight(coverageIntervals(candidates, station), footprintMin[1], footprintMax[1])) {
			return refusal(
				frame,
				'incomplete-coverage',
				`The host does not meet the mount boundary at ${station} m.`,
				add(frame.origin, scale(frame.tangent, station)),
			);
		}
	}

	let contactMinY = -Infinity;
	for (const candidate of candidates) {
		contactMinY = Math.max(contactMinY, candidate.depths[0]);
	}
	return {
		kind: 'certified',
		basis: frame.basis,
		surface: frame.surface,
		contactMinY: Number.isFinite(contactMinY) ? contactMinY : 0,
		coverageMeters2: area,
		witnessCount: candidates.length,
	};
}

type Interval = { readonly lo: number; readonly hi: number };

/** The frame-local Y intervals of every compiled facet at one X station. */
function coverageIntervals(candidates: readonly Candidate[], u: number): Interval[] {
	const intervals: Interval[] = [];
	for (const candidate of candidates) {
		const interval = intervalAt(candidate.polygon, u);
		if (interval !== null) intervals.push({ lo: interval[0], hi: interval[1] });
	}
	return intervals;
}

/** Whether a union of intervals covers the full footprint height. */
function coversHeight(intervals: readonly Interval[], vMin: number, vMax: number): boolean {
	let coveredTo = vMin;
	for (const interval of [...intervals].sort((left, right) => left.lo - right.lo)) {
		if (interval.hi <= coveredTo + CLIP_EPSILON) continue;
		if (interval.lo > coveredTo + CLIP_EPSILON) return false;
		coveredTo = Math.max(coveredTo, interval.hi);
	}
	return coveredTo >= vMax - CLIP_EPSILON;
}

/** The Y intervals a union of compiled facets leaves uncovered. */
function uncoveredIntervals(
	intervals: readonly Interval[],
	vMin: number,
	vMax: number,
): Interval[] {
	let coveredTo = vMin;
	const gaps: Interval[] = [];
	for (const interval of [...intervals].sort((left, right) => left.lo - right.lo)) {
		if (interval.hi <= coveredTo + CLIP_EPSILON) continue;
		if (interval.lo > coveredTo + CLIP_EPSILON) {
			gaps.push({ lo: coveredTo, hi: interval.lo });
		}
		coveredTo = Math.max(coveredTo, interval.hi);
	}
	if (coveredTo < vMax - CLIP_EPSILON) gaps.push({ lo: coveredTo, hi: vMax });
	return gaps;
}

// ---------------------------------------------------------------------------
// Body clearance
// ---------------------------------------------------------------------------

/** The body a mount must fit: conservative X/Z polygon and vertical extents. */
export type MountBody = {
	readonly footprint: readonly LayoutVec2[];
	readonly minY: number;
	readonly maxY: number;
};

export type MountClearanceRefusalCode =
	| 'invalid-body'
	| 'floor-penetration'
	| 'overhead-penetration';

export type MountClearanceVerdict =
	| { readonly kind: 'clear'; readonly witnesses: number }
	| {
			readonly kind: 'refused';
			readonly code: MountClearanceRefusalCode;
			readonly message: string;
			readonly surface: string;
			readonly at: MountVec3 | null;
	  };

/** The certified canopy contact; crossing it is the intended contact. */
export type MountContact = {
	readonly surface: string;
	readonly frame: MountFrame;
	readonly footprint: MountFootprint;
};

function boundsOf(polygon: readonly LayoutVec2[]): {
	readonly min: LayoutVec2;
	readonly max: LayoutVec2;
} {
	let min: LayoutVec2 = [Infinity, Infinity];
	let max: LayoutVec2 = [-Infinity, -Infinity];
	for (const point of polygon) {
		min = [Math.min(min[0], point[0]), Math.min(min[1], point[1])];
		max = [Math.max(max[0], point[0]), Math.max(max[1], point[1])];
	}
	return { min, max };
}

function segmentsCross(
	a0: LayoutVec2,
	a1: LayoutVec2,
	b0: LayoutVec2,
	b1: LayoutVec2,
): boolean {
	const orient = (p: LayoutVec2, q: LayoutVec2, r: LayoutVec2): number =>
		(q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
	const d1 = orient(b0, b1, a0);
	const d2 = orient(b0, b1, a1);
	const d3 = orient(a0, a1, b0);
	const d4 = orient(a0, a1, b1);
	return (
		((d1 > CLIP_EPSILON && d2 < -CLIP_EPSILON) || (d1 < -CLIP_EPSILON && d2 > CLIP_EPSILON)) &&
		((d3 > CLIP_EPSILON && d4 < -CLIP_EPSILON) || (d3 < -CLIP_EPSILON && d4 > CLIP_EPSILON))
	);
}

function footprintsOverlap(
	a: readonly LayoutVec2[],
	b: readonly LayoutVec2[],
	boundsA: { readonly min: LayoutVec2; readonly max: LayoutVec2 },
	boundsB: { readonly min: LayoutVec2; readonly max: LayoutVec2 },
): boolean {
	if (
		Math.min(boundsA.max[0], boundsB.max[0]) <= Math.max(boundsA.min[0], boundsB.min[0]) ||
		Math.min(boundsA.max[1], boundsB.max[1]) <= Math.max(boundsA.min[1], boundsB.min[1])
	) {
		return false;
	}
	const inside = (polygon: readonly LayoutVec2[], point: LayoutVec2): boolean =>
		pointInsidePolygon(polygon, point);
	if (a.some((point) => inside(b, point)) || b.some((point) => inside(a, point))) return true;
	for (let index = 0; index < a.length; index += 1) {
		const a0 = a[index]!;
		const a1 = a[(index + 1) % a.length]!;
		for (let other = 0; other < b.length; other += 1) {
			const b0 = b[other]!;
			const b1 = b[(other + 1) % b.length]!;
			if (segmentsCross(a0, a1, b0, b1)) return true;
		}
	}
	return false;
}

/**
 * The only crossing of a body surface that is admitted: the certified canopy
 * contact, anywhere inside its own contact rectangle.
 */
function contactAllows(
	contact: MountContact,
	facet: MountFacet,
	body: MountBody,
): boolean {
	if (facet.surface !== contact.surface || facet.sloped === true) return false;
	const frame = contact.frame;
	let minimum: LayoutVec2 = [Infinity, Infinity];
	let maximum: LayoutVec2 = [-Infinity, -Infinity];
	for (const [u, v] of contact.footprint.outline) {
		minimum = [Math.min(minimum[0], u), Math.min(minimum[1], v)];
		maximum = [Math.max(maximum[0], u), Math.max(maximum[1], v)];
	}
	minimum = [minimum[0] - MOUNT_CERTIFICATION.marginMeters, minimum[1] - MOUNT_CERTIFICATION.marginMeters];
	maximum = [maximum[0] + MOUNT_CERTIFICATION.marginMeters, maximum[1] + MOUNT_CERTIFICATION.marginMeters];
	for (const point of body.footprint) {
		const relative = sub([point[0], frame.origin[1], point[1]], frame.origin);
		const u = dot(relative, frame.tangent);
		const v = dot(relative, frame.up);
		if (u < minimum[0] || u > maximum[0] || v < minimum[1] || v > maximum[1]) return false;
	}
	return true;
}

/**
 * Clear the fixture body against every compiled floor and overhead facet on
 * every Level.
 *
 * A body may rest on its certified canopy contact and nothing else. Any other
 * crossing of a floor top or an overhead underside by more than the admitted
 * depth is a penetration, including a floor or overhead the layout only
 * exposes between compiled samples. Wall solids are deliberately out of scope:
 * the existing entity collision behavior keeps handling them.
 */
export function certifyBodyClearance(input: {
	readonly body: MountBody;
	readonly facets: readonly MountFacet[];
	/** The certified contact; crossing it is the intended canopy contact. */
	readonly contact: MountContact | null;
}): MountClearanceVerdict {
	const { body } = input;
	if (
		body.footprint.length < 3 ||
		!Number.isFinite(body.minY) ||
		!Number.isFinite(body.maxY) ||
		body.maxY < body.minY ||
		body.footprint.some(
			(point) => !Number.isFinite(point[0]) || !Number.isFinite(point[1]),
		)
	) {
		return {
			kind: 'refused',
			code: 'invalid-body',
			message: 'A mount body needs a finite footprint polygon and vertical extent.',
			surface: input.contact?.surface ?? 'none',
			at: null,
		};
	}
	const bodyBounds = boundsOf(body.footprint);
	let witnesses = 0;
	for (const facet of input.facets) {
		if (facet.polygon.length < 3) continue;
		// A vertical facet is a Wall solid, not a floor or an overhead; entity
		// collision behavior owns it.
		if (Math.abs(facet.normal[1]) <= 0.2) continue;
		let elevationLow = Infinity;
		let elevationHigh = -Infinity;
		for (const vertex of facet.polygon) {
			if (!Number.isFinite(vertex[1])) continue;
			elevationLow = Math.min(elevationLow, vertex[1]);
			elevationHigh = Math.max(elevationHigh, vertex[1]);
		}
		if (!Number.isFinite(elevationLow) || !Number.isFinite(elevationHigh)) continue;
		const polygon = facet.polygon.map(([x, _y, z]): LayoutVec2 => [x, z]);
		if (!footprintsOverlap(body.footprint, polygon, bodyBounds, boundsOf(polygon))) {
			continue;
		}
		const tolerance = MOUNT_CERTIFICATION.depthMeters;
		// A surface is a boundary, not an infinite solid on one side. A body
		// wholly below a higher floor, or wholly above a lower overhead, never
		// reaches it. Only a body interval that overlaps the facet's own
		// elevation range is a penetration; the intended canopy is exempt.
		const overlaps = body.minY < elevationHigh - tolerance && body.maxY > elevationLow + tolerance;
		if (!overlaps) continue;
		witnesses += 1;
		const down = facet.normal[1] < 0;
		if (!down) {
			if (input.contact !== null && contactAllows(input.contact, facet, body)) continue;
			return {
				kind: 'refused',
				code: 'floor-penetration',
				message: `The body crosses the floor of "${facet.surface}" below ${elevationHigh} m.`,
				surface: facet.surface,
				at: [body.footprint[0]![0], elevationHigh, body.footprint[0]![1]],
			};
		}
		if (input.contact !== null && contactAllows(input.contact, facet, body)) continue;
		return {
			kind: 'refused',
			code: 'overhead-penetration',
			message: `The body crosses the underside of "${facet.surface}" above ${elevationLow} m.`,
			surface: facet.surface,
			at: [body.footprint[0]![0], elevationLow, body.footprint[0]![1]],
		};
	}
	return { kind: 'clear', witnesses };
}
