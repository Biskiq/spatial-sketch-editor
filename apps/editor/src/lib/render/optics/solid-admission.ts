/**
 * G3 · V1's admission of one `optical-solid/v1` boundary on its evaluated
 * geometry, in the mesh's local frame (orientation there is invariant under a
 * mirrored placement, because V1 decides `front` in local space too).
 *
 * A boundary qualifies when its welded triangles form closed, consistently
 * oriented, edge-manifold shells whose signed volume is positive: every
 * directed edge appears once and its reverse once. A shell with negative
 * volume is a pocket and must lie inside a positive shell. Anything else is
 * refused with a reason V1 reports on every hit (`solid-<reason>`), so no
 * consumer infers an interior from a single camera depth or a hole.
 *
 * Distinct solids must not cross: `solidsCross` tests strict piercing between
 * two boundaries (coplanar or edge contact is a shared interface, not an
 * overlap), and V1 refuses both as `solid-overlapping-media`. A solid wholly
 * inside another is nesting, resolved by G3's medium stack.
 *
 * Not checked: vertex-manifoldness (two shells touching at one vertex) and
 * self-intersection within one boundary. Both keep ray parity consistent away
 * from the touching point and are diagnosed by G3's medium stack (an exit
 * without an entry) rather than here.
 */
import type { Matrix4, Triangle } from 'three';
import { opticalTreePairs } from '../bvh-adapter';

type Tree = Parameters<typeof opticalTreePairs>[0];

export type LocalSolid =
	| {
			status: 'qualified';
			/** Enclosed local volume (outer shells minus pockets). */
			volume: number;
			components: number;
	  }
	| { status: 'refused'; reason: SolidRefusal };

export type SolidRefusal =
	| 'empty'
	| 'degenerate'
	| 'open'
	| 'nonmanifold'
	| 'inconsistent-orientation'
	| 'inverted'
	| 'unenclosed-pocket'
	| 'mixed-media';

/** Relative volume below which a shell is degenerate (flat or collapsed). */
const DEGENERATE_VOLUME = 1e-9;

/** Weld tolerance relative to the boundary's extent (float32 is ~6e-8). */
const WELD_RELATIVE = 1e-6;

/**
 * Weld positions within `WELD_RELATIVE` of the extent. Split normals and UV
 * seams duplicate a vertex, and trigonometric seams (a torus or cylinder
 * closing at 2π) duplicate it only approximately; a weld that demanded equal
 * bits would call such a closed primitive open.
 */
function weldPositions(positions: Float32Array) {
	const n = positions.length / 3;
	let extent = 0;
	for (let i = 0; i < positions.length; i++) extent = Math.max(extent, Math.abs(positions[i]!));
	const tol = Math.max(extent, 1e-12) * WELD_RELATIVE;
	const cells = new Map<string, number[]>();
	const id = new Uint32Array(n);
	const welded: number[] = [];
	for (let v = 0; v < n; v += 1) {
		const x = positions[3 * v]!;
		const y = positions[3 * v + 1]!;
		const z = positions[3 * v + 2]!;
		const cx = Math.floor(x / tol);
		const cy = Math.floor(y / tol);
		const cz = Math.floor(z / tol);
		let w = -1;
		for (let dx = -1; dx <= 1 && w < 0; dx++)
			for (let dy = -1; dy <= 1 && w < 0; dy++)
				for (let dz = -1; dz <= 1 && w < 0; dz++)
					for (const c of cells.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? [])
						if (
							Math.abs(welded[3 * c]! - x) <= tol &&
							Math.abs(welded[3 * c + 1]! - y) <= tol &&
							Math.abs(welded[3 * c + 2]! - z) <= tol
						) {
							w = c;
							break;
						}
		if (w < 0) {
			w = welded.length / 3;
			welded.push(x, y, z);
			const key = `${cx},${cy},${cz}`;
			const list = cells.get(key);
			if (list) list.push(w);
			else cells.set(key, [w]);
		}
		id[v] = w;
	}
	return { id, welded };
}

/**
 * Admit the triangles `indices` (vertex ids into `positions`, three per
 * triangle) as one solid boundary.
 */
export function admitLocalSolid(positions: Float32Array, indices: ArrayLike<number>): LocalSolid {
	const triangles = Math.floor(indices.length / 3);
	if (triangles < 4) return { status: 'refused', reason: triangles ? 'open' : 'empty' };
	const { id, welded } = weldPositions(positions);
	const count = welded.length / 3;
	const edges = new Map<number, number>();
	const edge = (a: number, b: number) => a * count + b;
	const parent = Int32Array.from({ length: count }, (_, i) => i);
	const find = (x: number): number => {
		while (parent[x] !== x) x = parent[x] = parent[parent[x]!]!;
		return x;
	};
	let scale = 0;
	for (const value of welded) scale = Math.max(scale, Math.abs(value));
	for (let t = 0; t < triangles; t += 1) {
		const a = id[indices[3 * t]!]!;
		const b = id[indices[3 * t + 1]!]!;
		const c = id[indices[3 * t + 2]!]!;
		if (a === b || b === c || c === a) return { status: 'refused', reason: 'degenerate' };
		for (const [u, v] of [
			[a, b],
			[b, c],
			[c, a],
		] as const) {
			const key = edge(u, v);
			edges.set(key, (edges.get(key) ?? 0) + 1);
		}
		parent[find(a)] = find(b);
		parent[find(b)] = find(c);
	}
	for (const [key, uses] of edges) {
		const u = Math.floor(key / count);
		const v = key % count;
		const reverse = edges.get(edge(v, u)) ?? 0;
		if (uses + reverse > 2) return { status: 'refused', reason: 'nonmanifold' };
		if (uses === 2) return { status: 'refused', reason: 'inconsistent-orientation' };
		if (reverse === 0) return { status: 'refused', reason: 'open' };
	}
	// Signed volume per shell about a fixed origin near the geometry, so the
	// divergence sum keeps its precision away from the world origin.
	const ox = welded[0]!;
	const oy = welded[1]!;
	const oz = welded[2]!;
	const shells = new Map<number, { volume: number; min: number[]; max: number[] }>();
	for (let t = 0; t < triangles; t += 1) {
		const [a, b, c] = [0, 1, 2].map((k) => id[indices[3 * t + k]!]!) as [number, number, number];
		const p = (w: number, k: number) => welded[3 * w + k]! - [ox, oy, oz][k]!;
		const volume =
			(p(a, 0) * (p(b, 1) * p(c, 2) - p(b, 2) * p(c, 1)) -
				p(a, 1) * (p(b, 0) * p(c, 2) - p(b, 2) * p(c, 0)) +
				p(a, 2) * (p(b, 0) * p(c, 1) - p(b, 1) * p(c, 0))) /
			6;
		const root = find(a);
		const shell = shells.get(root) ?? {
			volume: 0,
			min: [Infinity, Infinity, Infinity],
			max: [-Infinity, -Infinity, -Infinity],
		};
		shell.volume += volume;
		for (const w of [a, b, c])
			for (let k = 0; k < 3; k += 1) {
				shell.min[k] = Math.min(shell.min[k]!, welded[3 * w + k]!);
				shell.max[k] = Math.max(shell.max[k]!, welded[3 * w + k]!);
			}
		shells.set(root, shell);
	}
	const floor = DEGENERATE_VOLUME * Math.max(scale, 1e-30) ** 3;
	let total = 0;
	const outer: { min: number[]; max: number[] }[] = [];
	for (const shell of shells.values()) {
		if (!(Math.abs(shell.volume) > floor)) return { status: 'refused', reason: 'degenerate' };
		total += shell.volume;
		if (shell.volume > 0) outer.push(shell);
	}
	if (!(total > floor) || outer.length === 0) return { status: 'refused', reason: 'inverted' };
	for (const shell of shells.values()) {
		if (shell.volume > 0) continue;
		const enclosed = outer.some((o) =>
			[0, 1, 2].every((k) => o.min[k]! <= shell.min[k]! && shell.max[k]! <= o.max[k]!),
		);
		if (!enclosed) return { status: 'refused', reason: 'unenclosed-pocket' };
	}
	return { status: 'qualified', volume: total, components: shells.size };
}

type V = { x: number; y: number; z: number };
const sub = (a: V, b: V) => [a.x - b.x, a.y - b.y, a.z - b.z] as const;
const dot3 = (a: readonly number[], b: readonly number[]) =>
	a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross3 = (a: readonly number[], b: readonly number[]) =>
	[a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!] as const;

/**
 * True when an edge of `a` strictly pierces the interior of `b`: its endpoints
 * lie strictly on opposite sides of `b`'s plane and the crossing is strictly
 * inside `b`. Coplanar and edge/vertex contact is not a crossing.
 */
function edgePierces(a: Triangle, b: Triangle, tolerance: number): boolean {
	const e1 = sub(b.b, b.a);
	const e2 = sub(b.c, b.a);
	const n = cross3(e1, e2);
	const area = Math.hypot(n[0], n[1], n[2]);
	if (!(area > 0)) return false;
	const unit = [n[0] / area, n[1] / area, n[2] / area];
	const points = [a.a, a.b, a.c];
	for (let k = 0; k < 3; k += 1) {
		const p = points[k]!;
		const q = points[(k + 1) % 3]!;
		const dp = dot3(sub(p, b.a), unit);
		const dq = dot3(sub(q, b.a), unit);
		if (!(dp > tolerance && dq < -tolerance) && !(dp < -tolerance && dq > tolerance)) continue;
		const s = dp / (dp - dq);
		const x = [p.x + s * (q.x - p.x), p.y + s * (q.y - p.y), p.z + s * (q.z - p.z)];
		const r = [x[0]! - b.a.x, x[1]! - b.a.y, x[2]! - b.a.z];
		// Barycentric coordinates of the crossing, strictly inside by the margin.
		const w1 = dot3(cross3(r, e2), n) / (area * area);
		const w2 = dot3(cross3(e1, r), n) / (area * area);
		const margin = tolerance / Math.sqrt(area);
		if (w1 > margin && w2 > margin && 1 - w1 - w2 > margin) return true;
	}
	return false;
}

/**
 * Whether two admitted solid boundaries cross. `secondToFirst` maps the second
 * tree's local frame into the first's; `scale` is the first frame's size, used
 * for the relative contact tolerance.
 */
export function solidsCross(
	first: Tree,
	second: Tree,
	secondToFirst: Matrix4,
	scale: number,
): boolean {
	const tolerance = 1e-7 * Math.max(scale, 1e-6);
	return opticalTreePairs(
		first,
		second,
		secondToFirst,
		(a, b) => edgePierces(a, b, tolerance) || edgePierces(b, a, tolerance),
	);
}
