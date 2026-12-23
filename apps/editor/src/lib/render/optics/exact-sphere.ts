/**
 * The accepted analytic sphere: one Three-free record and one intersection, shared by
 * V1, D1, G3, G4, the media and the skylight's own ray field. The raster evaluates the
 * same surface per sample (`resources/exact-sphere-surface.ts`).
 *
 * A mesh that carries `ANALYTIC_SPHERE` *is* the sphere of radius 0.5 about its local
 * origin; its triangles remain only a proxy and an attribute source. The record is part
 * of the mesh's captured content key, so a change of representation is a change of
 * geometry for every cache, address, dependency and replay that names the mesh.
 */
import type { Vec3 } from '../atmosphere/types';

export type AnalyticSurface = { readonly kind: 'sphere'; readonly version: 1 };
export const ANALYTIC_SPHERE: AnalyticSurface = Object.freeze({ kind: 'sphere', version: 1 });
/** Appended to the captured content key of a mesh accepted as `ANALYTIC_SPHERE`. */
export const ANALYTIC_SPHERE_KEY = '|sphere/1';
export const ANALYTIC_SPHERE_RADIUS = 0.5;

export type WorldSphere = { readonly centre: Vec3; readonly radius: number };

/** Largest relative departure from a similarity that a float32-authored transform makes. */
const SIMILARITY = 1e-6;

/** The world sphere of a placed unit sphere, or null when the transform is no similarity. */
export function worldSphere(world: ArrayLike<number>): WorldSphere | null {
	const x = [world[0]!, world[1]!, world[2]!] as const;
	const y = [world[4]!, world[5]!, world[6]!] as const;
	const z = [world[8]!, world[9]!, world[10]!] as const;
	const dot = (a: readonly number[], b: readonly number[]) =>
		a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
	const square = [dot(x, x), dot(y, y), dot(z, z)];
	const mean = (square[0]! + square[1]! + square[2]!) / 3;
	const centre: Vec3 = [world[12]!, world[13]!, world[14]!];
	if (!(mean > 0) || !Number.isFinite(mean) || !centre.every(Number.isFinite)) return null;
	const skew = Math.max(
		...square.map((s) => Math.abs(s - mean)),
		Math.abs(dot(x, y)),
		Math.abs(dot(y, z)),
		Math.abs(dot(z, x)),
	);
	if (skew > 2 * SIMILARITY * mean) return null;
	return { centre, radius: ANALYTIC_SPHERE_RADIUS * Math.sqrt(mean) };
}

/**
 * Both signed distances along a unit ray, near first, or null for a miss. The
 * discriminant comes from the ray's distance to the centre, so a distant or grazing
 * sphere keeps its precision. A tangent whose two roots are one number is a miss: it
 * has no interior and no orientation.
 */
export function intersectSphere(
	origin: Vec3,
	direction: Vec3,
	{ centre, radius }: WorldSphere,
): readonly [number, number] | null {
	const x = centre[0] - origin[0];
	const y = centre[1] - origin[1];
	const z = centre[2] - origin[2];
	const along = x * direction[0] + y * direction[1] + z * direction[2];
	const ax = x - along * direction[0];
	const ay = y - along * direction[1];
	const az = z - along * direction[2];
	const away = Math.sqrt(ax * ax + ay * ay + az * az);
	const half = Math.sqrt((radius - away) * (radius + away));
	if (!(half > 32 * Number.EPSILON * Math.max(1, Math.abs(along)))) return null;
	return [along - half, along + half];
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
