/**
 * G4 · where a hit on a curved surface lies among its receiver charts.
 *
 * A patch of a curved surface is a cluster of small faces that share one chart plane, so its surface
 * leaves the plane by millimetres and more. Such a hit belongs to the patch whose own face is nearest,
 * and is read where that face lies in the chart. Flat patches are found by their plane alone.
 */
import type { Vec3 } from '../atmosphere/types';

/** Farther from its plane than this, a patch is curved. */
export const FLAT_WITHIN_M = 1e-4;
/** How far inside its face the point is put, so that rounding does not put it in no cell. */
const INSET = 1e-6;

export type ChartFace = {
	readonly origin: ArrayLike<number>;
	readonly uAxis: ArrayLike<number>;
	readonly vAxis: ArrayLike<number>;
	readonly normal: ArrayLike<number>;
};

const along = (axis: ArrayLike<number>, x: number, y: number, z: number) =>
	axis[0]! * x + axis[1]! * y + axis[2]! * z;

/** The most that corners of `triangles`, nine numbers each, lie off the chart's plane. */
export function bulgeOf(frame: ChartFace, triangles: ArrayLike<number>): number {
	const { origin, normal } = frame;
	let most = 0;
	for (let i = 0; i + 2 < triangles.length; i += 3)
		most = Math.max(
			most,
			Math.abs(
				along(
					normal,
					triangles[i]! - origin[0]!,
					triangles[i + 1]! - origin[1]!,
					triangles[i + 2]! - origin[2]!,
				),
			),
		);
	return most;
}

/** The point of a triangle nearest to `p`. */
function nearestOn(t: ArrayLike<number>, at: number, p: Vec3): Vec3 {
	const a: Vec3 = [t[at]!, t[at + 1]!, t[at + 2]!];
	const ab: Vec3 = [t[at + 3]! - a[0], t[at + 4]! - a[1], t[at + 5]! - a[2]];
	const ac: Vec3 = [t[at + 6]! - a[0], t[at + 7]! - a[1], t[at + 8]! - a[2]];
	const ap: Vec3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
	const [bb, bc, cc] = [along(ab, ...ab), along(ab, ...ac), along(ac, ...ac)];
	const [pb, pc] = [along(ap, ...ab), along(ap, ...ac)];
	const whole = bb * cc - bc * bc;
	let [s, u] = [(cc * pb - bc * pc) / whole, (bb * pc - bc * pb) / whole];
	if (!(s >= 0 && u >= 0 && s + u <= 1)) {
		const clamp = (v: number) => Math.min(1, Math.max(0, v));
		const e = clamp((pc - pb + bb - bc) / (bb - 2 * bc + cc));
		const ways = [
			[clamp(pb / bb), 0],
			[0, clamp(pc / cc)],
			[1 - e, e],
		] as const;
		let least = Infinity;
		for (const [x, y] of ways) {
			const d = x * x * bb + 2 * x * y * bc + y * y * cc - 2 * (x * pb + y * pc);
			if (d < least) [least, s, u] = [d, x, y];
		}
	}
	return [a[0] + s * ab[0] + u * ac[0], a[1] + s * ab[1] + u * ac[1], a[2] + s * ab[2] + u * ac[2]];
}

/** Where `p` lies in the chart of a curved patch, and how far off its surface; null when beyond it. */
export function placeOnCurved(
	frame: ChartFace,
	triangles: ArrayLike<number>,
	bulge: number,
	p: Vec3,
): { readonly u: number; readonly v: number; readonly distance: number } | null {
	const { origin, uAxis, vAxis, normal } = frame;
	const [dx, dy, dz] = [p[0] - origin[0]!, p[1] - origin[1]!, p[2] - origin[2]!];
	// The mesh of a round shape lies within it, by less than its patches bulge.
	const reach = bulge + FLAT_WITHIN_M;
	if (Math.abs(along(normal, dx, dy, dz)) > 2 * reach) return null;
	let best: Vec3 | null = null;
	let least = reach * reach;
	let from = 0;
	for (let at = 0; at + 8 < triangles.length; at += 9) {
		const q = nearestOn(triangles, at, p);
		const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2;
		if (d < least) [best, least, from] = [q, d, at];
	}
	if (!best) return null;
	const t = triangles;
	const chart = (x: number, y: number, z: number) => {
		const d: Vec3 = [x - origin[0]!, y - origin[1]!, z - origin[2]!];
		return [along(uAxis, ...d), along(vAxis, ...d)] as const;
	};
	const [u, v] = chart(...best);
	const mid = (k: number) => (t[from + k]! + t[from + 3 + k]! + t[from + 6 + k]!) / 3;
	const [mu, mv] = chart(mid(0), mid(1), mid(2));
	const inward = Math.min(1, INSET / Math.max(1e-12, Math.hypot(mu - u, mv - v)));
	return { u: u + (mu - u) * inward, v: v + (mv - v) * inward, distance: Math.sqrt(least) };
}
