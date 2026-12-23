/**
 * The accepted analytic surfaces: one Three-free record and one intersection each, shared
 * by V1, D1, G3, G4, the media and the skylight's own ray field. The raster evaluates the
 * same surface per sample (`resources/exact-surface-material.ts`).
 *
 * A mesh that carries an `AnalyticSurface` *is* that solid in local space; its triangles
 * remain only a proxy and an attribute source. The record is part of the mesh's captured
 * content key, so a change of representation is a change of geometry for every cache,
 * address, dependency and replay that names the mesh.
 *
 * Both solids are convex, so a ray has two boundary points or none, and a ray that leaves
 * a boundary point outward never meets the solid again. The shading normal is the
 * geometric normal: a reflection cannot point into the surface.
 */
import type { Vec3 } from '../atmosphere/types';

export type AnalyticKind = 'sphere' | 'cylinder';
export type AnalyticSurface = { readonly kind: AnalyticKind; readonly version: 1 };

/** The sphere of radius 0.5 about the local origin. */
export const ANALYTIC_SPHERE: AnalyticSurface = Object.freeze({ kind: 'sphere', version: 1 });
/** The closed cylinder of radius 0.5 and height 1 about the local origin, along local y. */
export const ANALYTIC_CYLINDER: AnalyticSurface = Object.freeze({ kind: 'cylinder', version: 1 });
export const ANALYTIC_SURFACES: Readonly<Record<AnalyticKind, AnalyticSurface>> = Object.freeze({
	sphere: ANALYTIC_SPHERE,
	cylinder: ANALYTIC_CYLINDER,
});
/** Appended to the captured content key of a mesh accepted as `surface`. */
export const analyticSurfaceKey = ({ kind, version }: AnalyticSurface) => `|${kind}/${version}`;
export const ANALYTIC_RADIUS = 0.5;

export type WorldSphere = {
	readonly kind: 'sphere';
	readonly centre: Vec3;
	readonly radius: number;
};
export type WorldCylinder = {
	readonly kind: 'cylinder';
	readonly centre: Vec3;
	/** Unit axis, towards the top cap. */
	readonly axis: Vec3;
	readonly radius: number;
	/** Half the height. */
	readonly half: number;
};
export type WorldSurface = WorldSphere | WorldCylinder;

/** Which smooth part of the boundary a point lies on; also its stable face address. */
export const SURFACE_SIDE = 0;
export const SURFACE_TOP = 1;
export const SURFACE_BOTTOM = 2;
export type SurfacePart = typeof SURFACE_SIDE | typeof SURFACE_TOP | typeof SURFACE_BOTTOM;
export type SurfaceRoot = { readonly distance: number; readonly part: SurfacePart };

/** Largest relative departure from a similarity that a float32-authored transform makes. */
const SIMILARITY = 1e-6;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * The world solid of a placed unit surface, or null when the transform does not keep its
 * kind: a sphere needs a similarity; a cylinder needs orthogonal axes and a round section,
 * and may have any height.
 */
export function worldSurface(kind: AnalyticKind, world: ArrayLike<number>): WorldSurface | null {
	const x: Vec3 = [world[0]!, world[1]!, world[2]!];
	const y: Vec3 = [world[4]!, world[5]!, world[6]!];
	const z: Vec3 = [world[8]!, world[9]!, world[10]!];
	const centre: Vec3 = [world[12]!, world[13]!, world[14]!];
	const [xx, yy, zz] = [dot(x, x), dot(y, y), dot(z, z)];
	const round = kind === 'sphere' ? (xx + yy + zz) / 3 : (xx + zz) / 2;
	if (!(round > 0) || !(yy > 0) || !Number.isFinite(round + yy) || !centre.every(Number.isFinite))
		return null;
	const height = kind === 'sphere' ? round : yy;
	const skew = Math.max(
		Math.abs(xx - round) / round,
		Math.abs(zz - round) / round,
		Math.abs(yy - height) / height,
		Math.abs(dot(z, x)) / round,
		Math.abs(dot(x, y)) / Math.sqrt(round * height),
		Math.abs(dot(y, z)) / Math.sqrt(round * height),
	);
	if (skew > 2 * SIMILARITY) return null;
	const radius = ANALYTIC_RADIUS * Math.sqrt(round);
	if (kind === 'sphere') return { kind, centre, radius };
	const length = Math.sqrt(yy);
	return {
		kind,
		centre,
		axis: [y[0] / length, y[1] / length, y[2] / length],
		radius,
		half: length / 2,
	};
}

/** Half extents of the solid's own world box. */
export function surfaceReach(surface: WorldSurface): Vec3 {
	const { radius } = surface;
	if (surface.kind === 'sphere') return [radius, radius, radius];
	const { axis, half } = surface;
	const reach = (k: 0 | 1 | 2) =>
		Math.abs(axis[k]) * half + radius * Math.sqrt(Math.max(0, 1 - axis[k] * axis[k]));
	return [reach(0), reach(1), reach(2)];
}

export const surfaceVolume = (surface: WorldSurface): number =>
	surface.kind === 'sphere'
		? (4 / 3) * Math.PI * surface.radius ** 3
		: 2 * Math.PI * surface.radius ** 2 * surface.half;

/**
 * Both signed boundary distances along a unit ray, near first, or null for a miss. The
 * discriminant comes from the ray's distance to the centre or axis, so a distant or
 * grazing surface keeps its precision. A tangent whose two roots are one number is a
 * miss: it has no interior and no orientation.
 */
export function intersectSurface(
	origin: Vec3,
	direction: Vec3,
	surface: WorldSurface,
): readonly [SurfaceRoot, SurfaceRoot] | null {
	const { centre, radius } = surface;
	const x = centre[0] - origin[0];
	const y = centre[1] - origin[1];
	const z = centre[2] - origin[2];
	if (surface.kind === 'sphere') {
		const along = x * direction[0] + y * direction[1] + z * direction[2];
		const ax = x - along * direction[0];
		const ay = y - along * direction[1];
		const az = z - along * direction[2];
		const away = Math.sqrt(ax * ax + ay * ay + az * az);
		const half = Math.sqrt((radius - away) * (radius + away));
		if (!(half > 32 * Number.EPSILON * Math.max(1, Math.abs(along)))) return null;
		return [
			{ distance: along - half, part: SURFACE_SIDE },
			{ distance: along + half, part: SURFACE_SIDE },
		];
	}
	const { axis, half } = surface;
	// The solid is a slab between the caps cut by an endless round bar.
	const height = x * axis[0] + y * axis[1] + z * axis[2];
	const climb = direction[0] * axis[0] + direction[1] * axis[1] + direction[2] * axis[2];
	let near = -Infinity;
	let far = Infinity;
	let nearPart: SurfacePart = climb > 0 ? SURFACE_BOTTOM : SURFACE_TOP;
	let farPart: SurfacePart = climb > 0 ? SURFACE_TOP : SURFACE_BOTTOM;
	if (Math.abs(climb) > Number.EPSILON) {
		const reach = half / Math.abs(climb);
		near = height / climb - reach;
		far = height / climb + reach;
	} else if (!(Math.abs(height) < half)) return null;
	const ox = x - height * axis[0];
	const oy = y - height * axis[1];
	const oz = z - height * axis[2];
	const dx = direction[0] - climb * axis[0];
	const dy = direction[1] - climb * axis[1];
	const dz = direction[2] - climb * axis[2];
	const across = dx * dx + dy * dy + dz * dz;
	// Below this the ray runs along the axis to within rounding, and only a cap can end it.
	if (across > 1e-28) {
		const along = (ox * dx + oy * dy + oz * dz) / across;
		const ax = ox - along * dx;
		const ay = oy - along * dy;
		const az = oz - along * dz;
		const away = Math.sqrt(ax * ax + ay * ay + az * az);
		const chord = Math.sqrt(((radius - away) * (radius + away)) / across);
		if (!(chord > 0)) return null;
		if (along - chord > near) {
			near = along - chord;
			nearPart = SURFACE_SIDE;
		}
		if (along + chord < far) {
			far = along + chord;
			farPart = SURFACE_SIDE;
		}
	} else if (!(ox * ox + oy * oy + oz * oz < radius * radius)) return null;
	if (!(far - near > 64 * Number.EPSILON * Math.max(1, Math.abs(near), Math.abs(far)))) return null;
	return [
		{ distance: near, part: nearPart },
		{ distance: far, part: farPart },
	];
}

/** The boundary point nearest `at` on `part`, and its outward normal; null at the centre or axis. */
export function surfacePoint(
	surface: WorldSurface,
	part: SurfacePart,
	at: Vec3,
): { readonly position: Vec3; readonly normal: Vec3 } | null {
	const { centre, radius } = surface;
	let from = centre;
	if (surface.kind === 'cylinder') {
		const { axis, half } = surface;
		const height =
			(at[0] - centre[0]) * axis[0] + (at[1] - centre[1]) * axis[1] + (at[2] - centre[2]) * axis[2];
		if (part !== SURFACE_SIDE) {
			const sign = part === SURFACE_TOP ? 1 : -1;
			const lift = sign * half - height;
			return {
				position: [at[0] + lift * axis[0], at[1] + lift * axis[1], at[2] + lift * axis[2]],
				normal: [sign * axis[0], sign * axis[1], sign * axis[2]],
			};
		}
		from = [
			centre[0] + height * axis[0],
			centre[1] + height * axis[1],
			centre[2] + height * axis[2],
		];
	}
	const x = at[0] - from[0];
	const y = at[1] - from[1];
	const z = at[2] - from[2];
	const length = Math.sqrt(x * x + y * y + z * z);
	if (!(length > 0) || !Number.isFinite(length)) return null;
	const normal: Vec3 = [x / length, y / length, z / length];
	return {
		position: [
			from[0] + radius * normal[0],
			from[1] + radius * normal[1],
			from[2] + radius * normal[2],
		],
		normal,
	};
}

/** Half the solid's extent along a unit direction. */
export function surfaceSupport(surface: WorldSurface, direction: Vec3): number {
	if (surface.kind === 'sphere') return surface.radius;
	const along = Math.abs(dot(surface.axis, direction));
	return surface.half * along + surface.radius * Math.sqrt(Math.max(0, 1 - along * along));
}

/** Largest gap between a rim and the polygon that stands for it where only polygons are cut. */
export const RIM_TOLERANCE = 1e-4;

/** Rim corners that keep a chord within `RIM_TOLERANCE` of a circle of this radius. */
export const rimSegments = (radius: number): number =>
	Math.max(16, Math.ceil(Math.PI / Math.acos(Math.max(0, 1 - RIM_TOLERANCE / radius))));

/**
 * The closed prism about a cylinder with `segments` sides, as triangles of three corners
 * and an outward normal (12 numbers each). It contains the solid, so cutting by it never
 * leaves area under a cap exposed.
 */
export function cylinderPrism(
	{ centre, axis, radius, half }: WorldCylinder,
	segments = rimSegments(radius),
): Float64Array {
	const seed: Vec3 = Math.abs(axis[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
	const lean = dot(seed, axis);
	const ux = seed[0] - lean * axis[0];
	const uy = seed[1] - lean * axis[1];
	const uz = seed[2] - lean * axis[2];
	const length = Math.sqrt(ux * ux + uy * uy + uz * uz);
	const u: Vec3 = [ux / length, uy / length, uz / length];
	// u × w = axis, so increasing angles run counter-clockwise about the axis.
	const w: Vec3 = [
		axis[1] * u[2] - axis[2] * u[1],
		axis[2] * u[0] - axis[0] * u[2],
		axis[0] * u[1] - axis[1] * u[0],
	];
	const outer = radius / Math.cos(Math.PI / segments);
	const at = (turn: number, reach: number, height: number): Vec3 => {
		const angle = (2 * Math.PI * turn) / segments;
		const [c, s] = [Math.cos(angle) * reach, Math.sin(angle) * reach];
		return [
			centre[0] + c * u[0] + s * w[0] + height * axis[0],
			centre[1] + c * u[1] + s * w[1] + height * axis[1],
			centre[2] + c * u[2] + s * w[2] + height * axis[2],
		];
	};
	const down: Vec3 = [-axis[0], -axis[1], -axis[2]];
	const top = at(0, 0, half);
	const bottom = at(0, 0, -half);
	const faces = new Float64Array(segments * 4 * 12);
	for (let i = 0; i < segments; i++) {
		const next = (i + 1) % segments;
		const [a, b] = [at(i, outer, -half), at(next, outer, -half)];
		const [c, d] = [at(i, outer, half), at(next, outer, half)];
		const middle = at(i + 0.5, 1, 0);
		const side: Vec3 = [middle[0] - centre[0], middle[1] - centre[1], middle[2] - centre[2]];
		faces.set([...a, ...b, ...d, ...side], i * 48);
		faces.set([...a, ...d, ...c, ...side], i * 48 + 12);
		faces.set([...top, ...c, ...d, ...axis], i * 48 + 24);
		faces.set([...bottom, ...b, ...a, ...down], i * 48 + 36);
	}
	return faces;
}

/** Distance from a point to a triangle (Ericson, Real-Time Collision Detection 5.1.5). */
export function pointTriangleDistance(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
	const sub = (u: Vec3, v: Vec3): Vec3 => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
	const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
	const to = (s: number, u: Vec3, t: number, v: Vec3) =>
		Math.hypot(
			p[0] - a[0] - s * u[0] - t * v[0],
			p[1] - a[1] - s * u[1] - t * v[1],
			p[2] - a[2] - s * u[2] - t * v[2],
		);
	const ab = sub(b, a);
	const ac = sub(c, a);
	const ap = sub(p, a);
	const d1 = dot(ab, ap);
	const d2 = dot(ac, ap);
	if (d1 <= 0 && d2 <= 0) return Math.hypot(...ap);
	const bp = sub(p, b);
	const d3 = dot(ab, bp);
	const d4 = dot(ac, bp);
	if (d3 >= 0 && d4 <= d3) return Math.hypot(...bp);
	const vc = d1 * d4 - d3 * d2;
	if (vc <= 0 && d1 >= 0 && d3 <= 0) return to(d1 / (d1 - d3), ab, 0, ac);
	const cp = sub(p, c);
	const d5 = dot(ab, cp);
	const d6 = dot(ac, cp);
	if (d6 >= 0 && d5 <= d6) return Math.hypot(...cp);
	const vb = d5 * d2 - d1 * d6;
	if (vb <= 0 && d2 >= 0 && d6 <= 0) return to(0, ab, d2 / (d2 - d6), ac);
	const va = d3 * d6 - d5 * d4;
	if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
		const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
		return to(1 - w, ab, w, ac);
	}
	const scale = 1 / (va + vb + vc);
	return to(vb * scale, ab, vc * scale, ac);
}
