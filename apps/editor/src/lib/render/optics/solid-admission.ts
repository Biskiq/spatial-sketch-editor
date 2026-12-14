/**
 * G3 · V1's admission of one `optical-solid/v1` boundary on its evaluated
 * geometry, in the mesh's local frame (orientation there is invariant under a
 * mirrored placement, because V1 decides `front` in local space too).
 *
 * A boundary qualifies when its welded triangles form closed, consistently
 * oriented, edge-manifold shells whose net signed volume is positive: every
 * directed edge appears once and its reverse once. Distinct shells inside one
 * occurrence must not pierce or touch; containment is decided by the exact
 * solid-angle generalized winding number (Van Oosterom–Strackee), so an
 * inverted pocket in a concave cavity (such as a torus hole) is refused as
 * `unenclosed-pocket` rather than admitted by AABB alone.
 *
 * Distinct solids must not pierce, coincide or touch: `solidsCross` tests both
 * strict piercing and coplanar/edge/vertex contact within tolerance, and V1
 * conservatively refuses both as `solid-overlapping-media`. Separated nested
 * media (such as water wholly inside glass with non-touching boundaries) pass
 * and are resolved by G3's medium stack. Touching-media priority support is
 * recorded as a future capability rather than worked around with fake gaps.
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
	| 'overlapping-shells'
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

type V = { x: number; y: number; z: number };
type Tri = { a: V; b: V; c: V };
const sub = (a: V, b: V) => [a.x - b.x, a.y - b.y, a.z - b.z] as const;
const dot3 = (a: readonly number[], b: readonly number[]) =>
	a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross3 = (a: readonly number[], b: readonly number[]) =>
	[
		a[1]! * b[2]! - a[2]! * b[1]!,
		a[2]! * b[0]! - a[0]! * b[2]!,
		a[0]! * b[1]! - a[1]! * b[0]!,
	] as const;

function pointInTriOnPlane(
	p: readonly number[],
	b: Tri,
	e1: readonly number[],
	e2: readonly number[],
	n: readonly number[],
	area: number,
	tolerance: number,
): boolean {
	const r = [p[0]! - b.a.x, p[1]! - b.a.y, p[2]! - b.a.z];
	const inv = 1 / (area * area);
	const w1 = dot3(cross3(r, e2), n) * inv;
	const w2 = dot3(cross3(e1, r), n) * inv;
	const margin = tolerance / Math.sqrt(area);
	return w1 >= -margin && w2 >= -margin && 1 - w1 - w2 >= -margin;
}

type P2 = readonly [number, number];
const orient2 = (a: P2, b: P2, c: P2) =>
	(b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

function pointInTri2(p: P2, a: P2, b: P2, c: P2, eps: number): boolean {
	const d1 = orient2(a, b, p);
	const d2 = orient2(b, c, p);
	const d3 = orient2(c, a, p);
	const hasNeg = d1 < -eps || d2 < -eps || d3 < -eps;
	const hasPos = d1 > eps || d2 > eps || d3 > eps;
	return !(hasNeg && hasPos);
}

function segmentsOverlap2(a: P2, b: P2, c: P2, d: P2, eps: number): boolean {
	if (
		Math.max(a[0], b[0]) + eps < Math.min(c[0], d[0]) ||
		Math.max(c[0], d[0]) + eps < Math.min(a[0], b[0]) ||
		Math.max(a[1], b[1]) + eps < Math.min(c[1], d[1]) ||
		Math.max(c[1], d[1]) + eps < Math.min(a[1], b[1])
	)
		return false;
	const o1 = orient2(a, b, c);
	const o2 = orient2(a, b, d);
	const o3 = orient2(c, d, a);
	const o4 = orient2(c, d, b);
	return o1 * o2 <= eps * eps && o3 * o4 <= eps * eps;
}

function coplanarOverlap(a: Tri, b: Tri, unit: readonly number[], tolerance: number): boolean {
	// Drop the dominant normal axis to project onto a well-conditioned 2D plane.
	const ax = Math.abs(unit[0]!);
	const ay = Math.abs(unit[1]!);
	const az = Math.abs(unit[2]!);
	const proj = (v: V): P2 =>
		ax >= ay && ax >= az ? [v.y, v.z] : ay >= az ? [v.x, v.z] : [v.x, v.y];
	const pa: [P2, P2, P2] = [proj(a.a), proj(a.b), proj(a.c)];
	const pb: [P2, P2, P2] = [proj(b.a), proj(b.b), proj(b.c)];
	const scale = Math.max(
		Math.hypot(pa[1][0] - pa[0][0], pa[1][1] - pa[0][1]),
		Math.hypot(pa[2][0] - pa[0][0], pa[2][1] - pa[0][1]),
		Math.hypot(pb[1][0] - pb[0][0], pb[1][1] - pb[0][1]),
		Math.hypot(pb[2][0] - pb[0][0], pb[2][1] - pb[0][1]),
		1e-12,
	);
	const eps = tolerance * scale;
	for (const p of pa) if (pointInTri2(p, pb[0], pb[1], pb[2], eps)) return true;
	for (const p of pb) if (pointInTri2(p, pa[0], pa[1], pa[2], eps)) return true;
	for (let i = 0; i < 3; i++)
		for (let j = 0; j < 3; j++)
			if (segmentsOverlap2(pa[i]!, pa[(i + 1) % 3]!, pb[j]!, pb[(j + 1) % 3]!, tolerance))
				return true;
	return false;
}

/**
 * True when triangle `a` pierces, touches or overlaps `b` within `tolerance`.
 */
function triangleMeetsPlane(a: Tri, b: Tri, tolerance: number): boolean {
	const e1 = sub(b.b, b.a);
	const e2 = sub(b.c, b.a);
	const n = cross3(e1, e2);
	const area = Math.hypot(n[0], n[1], n[2]);
	if (!(area > 0)) return false;
	const unit = [n[0] / area, n[1] / area, n[2] / area];
	const pts = [a.a, a.b, a.c];
	const d = pts.map((p) => dot3(sub(p, b.a), unit));
	if (d[0]! > tolerance && d[1]! > tolerance && d[2]! > tolerance) return false;
	if (d[0]! < -tolerance && d[1]! < -tolerance && d[2]! < -tolerance) return false;
	if (Math.abs(d[0]!) <= tolerance && Math.abs(d[1]!) <= tolerance && Math.abs(d[2]!) <= tolerance)
		return coplanarOverlap(a, b, unit, tolerance);
	for (let k = 0; k < 3; k += 1) {
		const p = pts[k]!;
		const q = pts[(k + 1) % 3]!;
		const dp = d[k]!;
		const dq = d[(k + 1) % 3]!;
		if (Math.abs(dp) <= tolerance) {
			if (pointInTriOnPlane([p.x, p.y, p.z], b, e1, e2, n, area, tolerance)) return true;
			continue;
		}
		if ((dp > 0 && dq < 0) || (dp < 0 && dq > 0)) {
			const s = dp / (dp - dq);
			const x = [p.x + s * (q.x - p.x), p.y + s * (q.y - p.y), p.z + s * (q.z - p.z)];
			if (pointInTriOnPlane(x, b, e1, e2, n, area, tolerance)) return true;
		}
	}
	return false;
}

function trianglesConflict(a: Tri, b: Tri, tolerance: number): boolean {
	for (const k of ['x', 'y', 'z'] as const) {
		const minA = Math.min(a.a[k], a.b[k], a.c[k]);
		const maxA = Math.max(a.a[k], a.b[k], a.c[k]);
		const minB = Math.min(b.a[k], b.b[k], b.c[k]);
		const maxB = Math.max(b.a[k], b.b[k], b.c[k]);
		if (maxA + tolerance < minB || maxB + tolerance < minA) return false;
	}
	return triangleMeetsPlane(a, b, tolerance) || triangleMeetsPlane(b, a, tolerance);
}

/**
 * Exact solid-angle generalized winding number of a closed triangle shell
 * around `p` (Van Oosterom–Strackee 1983). Returns +1 inside an outward shell,
 * −1 inside an inward pocket, and 0 outside.
 */
function windingNumber(
	p: readonly [number, number, number],
	welded: readonly number[],
	tris: readonly (readonly [number, number, number])[],
): number {
	let omega = 0;
	for (const [ia, ib, ic] of tris) {
		const ax = welded[3 * ia]! - p[0];
		const ay = welded[3 * ia + 1]! - p[1];
		const az = welded[3 * ia + 2]! - p[2];
		const bx = welded[3 * ib]! - p[0];
		const by = welded[3 * ib + 1]! - p[1];
		const bz = welded[3 * ib + 2]! - p[2];
		const cx = welded[3 * ic]! - p[0];
		const cy = welded[3 * ic + 1]! - p[1];
		const cz = welded[3 * ic + 2]! - p[2];
		const la = Math.hypot(ax, ay, az);
		const lb = Math.hypot(bx, by, bz);
		const lc = Math.hypot(cx, cy, cz);
		if (la === 0 || lb === 0 || lc === 0) return 0;
		const num = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
		const den =
			la * lb * lc +
			(ax * bx + ay * by + az * bz) * lc +
			(bx * cx + by * cy + bz * cz) * la +
			(cx * ax + cy * ay + cz * az) * lb;
		omega += 2 * Math.atan2(num, den);
	}
	return omega / (4 * Math.PI);
}

function triOf(welded: readonly number[], t: readonly [number, number, number]): Tri {
	return {
		a: { x: welded[3 * t[0]]!, y: welded[3 * t[0] + 1]!, z: welded[3 * t[0] + 2]! },
		b: { x: welded[3 * t[1]]!, y: welded[3 * t[1] + 1]!, z: welded[3 * t[1] + 2]! },
		c: { x: welded[3 * t[2]]!, y: welded[3 * t[2] + 1]!, z: welded[3 * t[2] + 2]! },
	};
}

function boxesOverlap(
	a: { min: number[]; max: number[] },
	b: { min: number[]; max: number[] },
	tol: number,
) {
	return (
		a.max[0]! + tol >= b.min[0]! &&
		b.max[0]! + tol >= a.min[0]! &&
		a.max[1]! + tol >= b.min[1]! &&
		b.max[1]! + tol >= a.min[1]! &&
		a.max[2]! + tol >= b.min[2]! &&
		b.max[2]! + tol >= a.min[2]!
	);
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
	const ox = welded[0]!;
	const oy = welded[1]!;
	const oz = welded[2]!;
	type Shell = {
		volume: number;
		min: number[];
		max: number[];
		tris: [number, number, number][];
	};
	const shells = new Map<number, Shell>();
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
			tris: [],
		};
		shell.volume += volume;
		shell.tris.push([a, b, c]);
		for (const w of [a, b, c])
			for (let k = 0; k < 3; k += 1) {
				shell.min[k] = Math.min(shell.min[k]!, welded[3 * w + k]!);
				shell.max[k] = Math.max(shell.max[k]!, welded[3 * w + k]!);
			}
		shells.set(root, shell);
	}
	const floor = DEGENERATE_VOLUME * Math.max(scale, 1e-30) ** 3;
	let total = 0;
	const list = [...shells.values()];
	let outerCount = 0;
	for (const shell of list) {
		if (!(Math.abs(shell.volume) > floor)) return { status: 'refused', reason: 'degenerate' };
		total += shell.volume;
		if (shell.volume > 0) outerCount++;
	}
	if (!(total > floor) || outerCount === 0) return { status: 'refused', reason: 'inverted' };

	if (list.length > 1) {
		const tol = 1e-7 * Math.max(scale, 1e-6);
		// Reject piercing or touching shells within the same occurrence.
		for (let i = 0; i < list.length; i++) {
			const si = list[i]!;
			for (let j = i + 1; j < list.length; j++) {
				const sj = list[j]!;
				if (!boxesOverlap(si, sj, tol)) continue;
				for (const ta of si.tris) {
					const a = triOf(welded, ta);
					for (const tb of sj.tris)
						if (trianglesConflict(a, triOf(welded, tb), tol))
							return { status: 'refused', reason: 'overlapping-shells' };
				}
			}
		}
		// Exact winding-number parity for every shell: a pocket (volume < 0) must
		// lie in solid material (enclosing winding = +1); an outer shell (volume > 0)
		// must lie in air or inside a pocket (enclosing winding = 0).
		for (let i = 0; i < list.length; i++) {
			const si = list[i]!;
			const v0 = si.tris[0]![0];
			const probe: [number, number, number] = [
				welded[3 * v0]!,
				welded[3 * v0 + 1]!,
				welded[3 * v0 + 2]!,
			];
			let enclosing = 0;
			for (let j = 0; j < list.length; j++) {
				if (i === j) continue;
				const sj = list[j]!;
				if (
					probe[0] < sj.min[0]! - tol ||
					probe[0] > sj.max[0]! + tol ||
					probe[1] < sj.min[1]! - tol ||
					probe[1] > sj.max[1]! + tol ||
					probe[2] < sj.min[2]! - tol ||
					probe[2] > sj.max[2]! + tol
				)
					continue;
				enclosing += Math.round(windingNumber(probe, welded, sj.tris));
			}
			if (si.volume < 0) {
				if (enclosing !== 1) return { status: 'refused', reason: 'unenclosed-pocket' };
			} else if (enclosing !== 0) {
				return { status: 'refused', reason: 'overlapping-shells' };
			}
		}
	}
	return { status: 'qualified', volume: total, components: list.length };
}

/**
 * Whether two admitted solid boundaries cross, coincide or touch. `secondToFirst`
 * maps the second tree's local frame into the first's; `scale` is the first
 * frame's size, used for the relative contact tolerance.
 */
export function solidsCross(
	first: Tree,
	second: Tree,
	secondToFirst: Matrix4,
	scale: number,
): boolean {
	const tolerance = 1e-7 * Math.max(scale, 1e-6);
	return opticalTreePairs(first, second, secondToFirst, (a, b) =>
		trianglesConflict(a as Tri, b as Tri, tolerance),
	);
}
