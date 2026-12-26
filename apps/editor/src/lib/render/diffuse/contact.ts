/**
 * Contact cuts: receiver domains are the exposed surface, measured exactly.
 *
 * A face that runs under or through another closed front-sided solid (a floor under a
 * wall, a wall end inside a neighbouring wall, a card through a box) is continuous
 * geometry, but the part inside the solid is not a receiver, and the exposed parts on
 * either side of the contact face different rooms. A patch whose bounds meet such a
 * solid is clipped against it:
 * - a convex solid (every vertex inside every face plane) by exact half-space
 *   clipping; the buried part is the intersection of the solid's half-spaces, and
 *   the exposed remainder is the union of the convex pieces cut off on the way;
 * - any other closed solid by adaptive subdivision, classified by the generalized
 *   winding number of a point just off the receiving side. A cell is uniform only when
 *   no solid face's bounds meet it; cells still mixed at the finest level are dropped
 *   (never bridged) and their area is reported as the contact uncertainty.
 * Points within the coordinate tolerance of a solid face count as inside unless the
 * patch faces outward on that very face (a flush coplanar face stays exposed).
 * The exposed pieces split into edge-connected components; each becomes its own
 * patch with exactly its clipped triangles, so area, sampling and hits share one
 * measure. A decision depends only on solids meeting the patch bounds.
 */
import type { Vec3 } from '../atmosphere/types';
import type { SliceClock } from '../optics/cooperative';
import type { PatchGeometry, SolidFaces } from './patches';
import { vec3 } from './random';
import type { Box } from './retention';

const PAD = 1e-4;
/** More outline segments than this in one part are divided before they are cut along. */
const DENSE_OUTLINE = 16;
/** Hits farther than this from every exposed piece of a cut patch land on removed area. */
export const SNAP = 1e-3;

export type Solid = Box & {
	path: string;
	faces: SolidFaces;
	/** Face planes (nx, ny, nz, d) when the solid is convex. */
	planes: Float64Array | null;
	tolerance: number;
};

export type ContactSplit = {
	patches: PatchGeometry[];
	/** Exposed fraction of the parent's clipped area. */
	exposed: number;
};

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) =>
	a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const sub = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [
	a[0]! - b[0]!,
	a[1]! - b[1]!,
	a[2]! - b[2]!,
];
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [
	a[1]! * b[2]! - a[2]! * b[1]!,
	a[2]! * b[0]! - a[0]! * b[2]!,
	a[0]! * b[1]! - a[1]! * b[0]!,
];
const norm = (a: ArrayLike<number>) => Math.hypot(a[0]!, a[1]!, a[2]!);

export function patchBounds(patch: PatchGeometry): Box {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < patch.triangles.length; i += 3)
		for (let k = 0; k < 3; k++) {
			min[k] = Math.min(min[k]!, patch.triangles[i + k]!);
			max[k] = Math.max(max[k]!, patch.triangles[i + k]!);
		}
	return { min: min as unknown as Vec3, max: max as unknown as Vec3 };
}

const solids = new WeakMap<SolidFaces, Omit<Solid, 'path'>>();

/** Bounds, convexity and tolerance of a closed front-sided surface (cached per face buffer). */
export function solidOf(path: string, faces: SolidFaces): Solid {
	let cached = solids.get(faces);
	if (!cached) {
		const min = [Infinity, Infinity, Infinity];
		const max = [-Infinity, -Infinity, -Infinity];
		for (let f = 0; f < faces.length; f += 12)
			for (let v = 0; v < 9; v += 3)
				for (let k = 0; k < 3; k++) {
					min[k] = Math.min(min[k]!, faces[f + v + k]!);
					max[k] = Math.max(max[k]!, faces[f + v + k]!);
				}
		const extent = Math.max(1, ...min.map(Math.abs), ...max.map(Math.abs));
		const tolerance = 1e-6 * extent;
		const planes: number[] = [];
		let convex = true;
		// Each new plane is tested at once, so a non-convex solid stops at its first proof.
		for (let f = 0; f < faces.length && convex; f += 12) {
			const n = faces.subarray(f + 9, f + 12);
			const d = dot(n, faces.subarray(f, f + 3));
			let known = false;
			for (let p = 0; p < planes.length && !known; p += 4)
				known =
					planes[p]! * n[0]! + planes[p + 1]! * n[1]! + planes[p + 2]! * n[2]! > 1 - 1e-9 &&
					Math.abs(planes[p + 3]! - d) <= tolerance;
			if (known) continue;
			planes.push(n[0]!, n[1]!, n[2]!, d);
			for (let g = 0; g < faces.length && convex; g += 12)
				for (let v = g; v < g + 9; v += 3)
					if (n[0]! * faces[v]! + n[1]! * faces[v + 1]! + n[2]! * faces[v + 2]! - d > tolerance)
						convex = false;
		}
		cached = {
			min: min as unknown as Vec3,
			max: max as unknown as Vec3,
			faces,
			planes: convex ? Float64Array.from(planes) : null,
			tolerance,
		};
		solids.set(faces, cached);
	}
	return { path, ...cached };
}

/**
 * Cooperative variant of `solidOf` (WS5/C18) that eliminates inner `.slice()`/
 * `.subarray()` allocations and yields across `clock` budgets so high-poly
 * solids never stall >16 ms in one synchronous unit.
 */
export async function solidOfCooperative(
	path: string,
	faces: SolidFaces,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<Solid | null> {
	let cached = solids.get(faces);
	if (!cached) {
		const min = [Infinity, Infinity, Infinity];
		const max = [-Infinity, -Infinity, -Infinity];
		for (let f = 0; f < faces.length; f += 12) {
			if (f > 0 && f % 6144 === 0 && clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
				return null;
			for (let v = 0; v < 9; v += 3)
				for (let k = 0; k < 3; k++) {
					min[k] = Math.min(min[k]!, faces[f + v + k]!);
					max[k] = Math.max(max[k]!, faces[f + v + k]!);
				}
		}
		const extent = Math.max(1, ...min.map(Math.abs), ...max.map(Math.abs));
		const tolerance = 1e-6 * extent;
		const planes: number[] = [];
		let convex = true;
		let work = 0;
		for (let f = 0; f < faces.length && convex; f += 12) {
			const nx = faces[f + 9]!;
			const ny = faces[f + 10]!;
			const nz = faces[f + 11]!;
			const d = nx * faces[f]! + ny * faces[f + 1]! + nz * faces[f + 2]!;
			let known = false;
			for (let p = 0; p < planes.length && !known; p += 4) {
				const dn = planes[p]! * nx + planes[p + 1]! * ny + planes[p + 2]! * nz;
				known = dn > 1 - 1e-9 && Math.abs(planes[p + 3]! - d) <= tolerance;
			}
			work += planes.length;
			if (!known) {
				planes.push(nx, ny, nz, d);
				for (let g = 0; g < faces.length && convex; g += 12)
					for (let v = g; v < g + 9; v += 3)
						if (nx * faces[v]! + ny * faces[v + 1]! + nz * faces[v + 2]! - d > tolerance)
							convex = false;
				work += faces.length;
			}
			if (work >= 65_536) {
				work = 0;
				if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
			}
		}
		cached = {
			min: min as unknown as Vec3,
			max: max as unknown as Vec3,
			faces,
			planes: convex ? Float64Array.from(planes) : null,
			tolerance,
		};
		solids.set(faces, cached);
	}
	return { path, ...cached };
}

/** Solids whose bounds overlap the patch over an area (not only along an edge). */
export function touchingSolids(patch: PatchGeometry, all: readonly Solid[]) {
	const { min, max } = patchBounds(patch);
	return all.filter((solid) => {
		if (solid.path === patch.path) return false;
		let wide = 0;
		for (let k = 0; k < 3; k++) {
			const extent =
				Math.min(max[k]! + PAD, solid.max[k]!) - Math.max(min[k]! - PAD, solid.min[k]!);
			if (extent < 0) return false;
			if (extent > 3 * PAD) wide++;
		}
		return wide >= 2;
	});
}

type Piece = { triangle: number; points: Vec3[] };

function polygonArea3(points: readonly Vec3[]) {
	let s: Vec3 = [0, 0, 0];
	for (let i = 1; i + 1 < points.length; i++) {
		const c = cross(sub(points[i]!, points[0]!), sub(points[i + 1]!, points[0]!));
		s = [s[0] + c[0], s[1] + c[1], s[2] + c[2]];
	}
	return norm(s) / 2;
}

/** Split a convex polygon by n·p = d into (n·p ≤ d, n·p ≥ d). */
function split(points: readonly Vec3[], n: ArrayLike<number>, d: number): [Vec3[], Vec3[]] {
	const below: Vec3[] = [];
	const above: Vec3[] = [];
	for (let i = 0; i < points.length; i++) {
		const a = points[i]!;
		const b = points[(i + 1) % points.length]!;
		const da = dot(n, a) - d;
		const db = dot(n, b) - d;
		if (da <= 0) below.push(a);
		if (da >= 0) above.push(a);
		if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
			const t = da / (da - db);
			const p = vec3((k) => a[k]! + t * (b[k]! - a[k]!));
			below.push(p);
			above.push(p);
		}
	}
	return [below, above];
}

/** Pieces of one cut: what stays exposed and what the solid buries. */
type Cut = { exposed: Piece[]; buried: Piece[] };

function cutConvex(piece: Piece, normal: Vec3, solid: Solid, minArea: number): Cut {
	const planes = solid.planes!;
	const tol = solid.tolerance;
	// Flush on a face and facing outward through it: outside this solid.
	for (let p = 0; p < planes.length; p += 4) {
		const n = planes.subarray(p, p + 3);
		if (
			dot(n, normal) > 1 - 1e-6 &&
			piece.points.every((q) => Math.abs(dot(n, q) - planes[p + 3]!) <= tol)
		)
			return { exposed: [piece], buried: [] };
	}
	const out: Piece[] = [];
	let rest = piece.points;
	for (let p = 0; p < planes.length && rest.length >= 3; p += 4) {
		const [inside, outside] = split(rest, planes.subarray(p, p + 3), planes[p + 3]! + tol);
		if (outside.length >= 3 && polygonArea3(outside) > minArea)
			out.push({ triangle: piece.triangle, points: outside });
		rest = inside;
	}
	const buried = rest.length >= 3 && polygonArea3(rest) > minArea;
	return { exposed: out, buried: buried ? [{ triangle: piece.triangle, points: rest }] : [] };
}

type Segment = readonly [Vec3, Vec3];

/**
 * Where a solid's surface crosses the plane `lift` above a piece, dropped back onto
 * the piece, each segment running with the solid on its left as seen against
 * `normal`. A vertex on that plane counts as above it, so neighbouring faces agree
 * and the outline closes.
 */
function outlineOn(piece: Piece, normal: Vec3, solid: Solid, lift: number): Segment[] {
	const { faces } = solid;
	const level = dot(normal, piece.points[0]!) + lift;
	const out: Segment[] = [];
	for (let f = 0; f < faces.length; f += 12) {
		const height = [0, 3, 6].map((v) => dot(normal, faces.subarray(f + v, f + v + 3)) - level);
		const ends: Vec3[] = [];
		for (let i = 0; i < 3; i++) {
			const j = (i + 1) % 3;
			if (height[i]! >= 0 === height[j]! >= 0) continue;
			const t = height[i]! / (height[i]! - height[j]!);
			ends.push(
				vec3((k) => {
					const p = faces[f + i * 3 + k]!;
					return p + t * (faces[f + j * 3 + k]! - p) - normal[k]! * lift;
				}),
			);
		}
		if (ends.length !== 2) continue;
		// Oriented by the stored outward normal: mirrored instances flip face order, not normals.
		const [a, b] = [ends[0]!, ends[1]!];
		const ordered = dot(cross(sub(b, a), normal), faces.subarray(f + 9, f + 12)) >= 0;
		out.push(ordered ? [a, b] : [b, a]);
	}
	return out;
}

/** Turns the outline makes around a point of its plane: 1 inside the solid, 0 outside. */
function turnsAround(outline: readonly Segment[], p: Vec3, normal: Vec3) {
	let angle = 0;
	for (const [from, to] of outline) {
		const a = sub(from, p);
		const b = sub(to, p);
		angle += Math.atan2(dot(cross(a, b), normal), dot(a, b));
	}
	return angle / (2 * Math.PI);
}

/** Whether a segment runs through the interior of a convex polygon, beyond `tol` of its edges. */
function entersPolygon([a, b]: Segment, points: readonly Vec3[], normal: Vec3, tol: number) {
	let t0 = 0;
	let t1 = 1;
	const length = norm(sub(b, a));
	if (!(length > tol)) return false;
	const centre = vec3((k) => points.reduce((sum, p) => sum + p[k]!, 0) / points.length);
	for (let i = 0; i < points.length; i++) {
		const edge = sub(points[(i + 1) % points.length]!, points[i]!);
		const size = norm(edge);
		if (!(size > tol)) continue;
		let inward = cross(normal, edge).map((v) => v / size) as unknown as Vec3;
		if (dot(inward, sub(centre, points[i]!)) < 0) inward = vec3((k) => -inward[k]!);
		const da = dot(inward, sub(a, points[i]!)) - tol;
		const db = dot(inward, sub(b, points[i]!)) - tol;
		if (da <= 0 && db <= 0) return false;
		if (da < 0) t0 = Math.max(t0, da / (da - db));
		else if (db < 0) t1 = Math.min(t1, da / (da - db));
	}
	return (t1 - t0) * length > tol;
}

/** The plane across a part's longest axis with half of its outline on each side. */
function halve(points: readonly Vec3[], segments: readonly Segment[]) {
	const extent = (k: number) => {
		const values = points.map((p) => p[k]!);
		return Math.max(...values) - Math.min(...values);
	};
	const axis = [0, 1, 2].reduce((best, k) => (extent(k) > extent(best) ? k : best));
	const middles = segments.map(([a, b]) => (a[axis]! + b[axis]!) / 2).sort((a, b) => a - b);
	return { n: vec3((k) => (k === axis ? 1 : 0)), d: middles[middles.length >> 1]! };
}

/**
 * Cut a flat piece by a faceted non-convex solid: split it along the outline the
 * solid leaves on it, then sort the parts into outside and inside the solid.
 */
function cutOutline(piece: Piece, normal: Vec3, solid: Solid, minArea: number): Cut {
	const lift = 10 * solid.tolerance + 1e-6;
	const tol = solid.tolerance;
	const outline = outlineOn(piece, normal, solid, lift);
	const out: Cut = { exposed: [], buried: [] };
	const pending: [Vec3[], readonly Segment[]][] = [[piece.points, outline]];
	for (let next = pending.pop(); next; next = pending.pop()) {
		const [points, segments] = next;
		if (points.length < 3 || !(polygonArea3(points) > minArea)) continue;
		const inside = segments.filter((segment) => entersPolygon(segment, points, normal, tol));
		// A smooth outline's own segments barely divide it, so halve a dense part first.
		if (inside.length > DENSE_OUTLINE) {
			const middle = halve(points, inside);
			const parts = split(points, middle.n, middle.d).map(
				(part) =>
					[part, inside.filter((s) => entersPolygon(s, part, normal, tol))] as [Vec3[], Segment[]],
			);
			if (parts.every(([, held]) => held.length <= 0.75 * inside.length)) {
				pending.push(...parts);
				continue;
			}
		}
		const cut = inside[0];
		if (!cut) {
			const centre = vec3((k) => points.reduce((sum, p) => sum + p[k]!, 0) / points.length);
			const side = turnsAround(outline, centre, normal) <= 0.5 ? out.exposed : out.buried;
			side.push({ triangle: piece.triangle, points });
			continue;
		}
		const across = cross(normal, sub(cut[1], cut[0]));
		const size = norm(across);
		const n = vec3((k) => across[k]! / size);
		const rest = inside.filter((segment) => segment !== cut);
		for (const part of split(points, n, dot(n, cut[0]))) pending.push([part, rest]);
	}
	return out;
}

/**
 * Candidate pairs whose padded bounds share a cell of a uniform grid: adaptive
 * refinement leaves thousands of pieces, and only bound-overlapping pairs can share
 * an edge.
 */
function* neighbourPairs(pieces: readonly Piece[], pad: number): Generator<[number, number]> {
	const lo = [Infinity, Infinity, Infinity];
	const hi = [-Infinity, -Infinity, -Infinity];
	const bounds = pieces.map((piece) => {
		const min = vec3((k) => Math.min(...piece.points.map((q) => q[k]!)) - pad);
		const max = vec3((k) => Math.max(...piece.points.map((q) => q[k]!)) + pad);
		for (let k = 0; k < 3; k++) {
			lo[k] = Math.min(lo[k]!, min[k]!);
			hi[k] = Math.max(hi[k]!, max[k]!);
		}
		return { min, max };
	});
	const cell = Math.max(...[0, 1, 2].map((k) => hi[k]! - lo[k]!)) / 64 || 1;
	const buckets = new Map<string, number[]>();
	bounds.forEach(({ min, max }, i) => {
		const a = min.map((v, k) => Math.floor((v - lo[k]!) / cell));
		const b = max.map((v, k) => Math.floor((v - lo[k]!) / cell));
		for (let x = a[0]!; x <= b[0]!; x++)
			for (let y = a[1]!; y <= b[1]!; y++)
				for (let z = a[2]!; z <= b[2]!; z++) {
					const key = `${x},${y},${z}`;
					const bucket = buckets.get(key);
					if (bucket) bucket.push(i);
					else buckets.set(key, [i]);
				}
	});
	const seen = new Set<number>();
	for (const bucket of buckets.values())
		for (let u = 0; u < bucket.length; u++)
			for (let v = u + 1; v < bucket.length; v++) {
				const [i, j] = [bucket[u]!, bucket[v]!];
				const pair = i * pieces.length + j;
				if (seen.has(pair)) continue;
				seen.add(pair);
				const [p, q] = [bounds[i]!, bounds[j]!];
				if ([0, 1, 2].every((k) => p.min[k]! <= q.max[k]! && q.min[k]! <= p.max[k]!)) yield [i, j];
			}
}

/** Two pieces share an edge segment of positive length. */
function shareEdge(a: Piece, b: Piece, tol: number) {
	for (let i = 0; i < a.points.length; i++) {
		const p = a.points[i]!;
		const q = a.points[(i + 1) % a.points.length]!;
		const e = sub(q, p);
		const length = norm(e);
		if (!(length > tol)) continue;
		const u = vec3((k) => e[k]! / length);
		for (let j = 0; j < b.points.length; j++) {
			const r = b.points[j]!;
			const s = b.points[(j + 1) % b.points.length]!;
			const off = (x: Vec3) => norm(cross(sub(x, p), u));
			if (off(r) > tol || off(s) > tol) continue;
			const t0 = dot(sub(r, p), u);
			const t1 = dot(sub(s, p), u);
			if (Math.min(length, Math.max(t0, t1)) - Math.max(0, Math.min(t0, t1)) > tol) return true;
		}
	}
	return false;
}

function subPatch(parent: PatchGeometry, key: string, pieces: readonly Piece[]): PatchGeometry {
	const triangles: number[] = [];
	const normals: number[] = [];
	const faces: number[] = [];
	const areas: number[] = [];
	let centroid: Vec3 = [0, 0, 0];
	let total = 0;
	for (const piece of pieces)
		for (let i = 1; i + 1 < piece.points.length; i++) {
			const [a, b, c] = [piece.points[0]!, piece.points[i]!, piece.points[i + 1]!];
			const area = norm(cross(sub(b, a), sub(c, a))) / 2;
			if (!(area > 0)) continue;
			triangles.push(...a, ...b, ...c);
			normals.push(...parent.normals.subarray(piece.triangle * 3, piece.triangle * 3 + 3));
			faces.push(parent.faces[piece.triangle]!);
			areas.push(area);
			centroid = vec3((k) => centroid[k]! + ((a[k]! + b[k]! + c[k]!) / 3) * area);
			total += area;
		}
	let running = 0;
	const clipped = Float64Array.from(triangles);
	return {
		...parent,
		key,
		domain: domainDigest(clipped),
		area: total,
		centroid: vec3((k) => centroid[k]! / total),
		triangles: clipped,
		normals: Float64Array.from(normals),
		faces: Int32Array.from(faces),
		cdf: Float64Array.from(areas, (a) => (running += a) / total),
	};
}

/** Exact digest of clipped world triangles (bitwise, two FNV-style passes over the 32-bit words). */
export function domainDigest(triangles: Float64Array): string {
	const words = new Uint32Array(triangles.buffer, triangles.byteOffset, triangles.length * 2);
	let a = 0x811c9dc5;
	let b = 0x01000193 ^ words.length;
	for (let i = 0; i < words.length; i++) {
		a = Math.imul(a ^ words[i]!, 0x01000193);
		b = Math.imul(b ^ words[words.length - 1 - i]!, 0x85ebca6b);
	}
	return `${words.length / 18}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`;
}

/**
 * Clip a patch against the solids touching it. `null` keeps it whole (nothing
 * buried); otherwise its exposed components, possibly none.
 */
export function contactSplit(
	patch: PatchGeometry,
	touching: readonly Solid[],
): ContactSplit | null {
	if (!touching.length) return null;
	const tol = Math.max(...touching.map((s) => s.tolerance));
	const minArea = tol * tol;
	let pieces = wholePieces(patch);
	for (const solid of touching) pieces = cutBy(pieces, patch, solid, minArea).exposed;
	let exposedArea = 0;
	for (const piece of pieces) exposedArea += polygonArea3(piece.points);
	if (Math.abs(exposedArea - patch.area) <= 1e-9 * Math.max(1, patch.area)) return null;
	return {
		patches: components(patch, pieces, tol, (corner) => `${patch.key}~${corner}`),
		exposed: patch.area > 0 ? exposedArea / patch.area : 0,
	};
}

/**
 * The parts of a patch that only transparent solids cover. D1 gives them no patch, because its
 * chords cannot start inside a medium, but light still reaches them through the solid and the eye
 * still sees them. `opaque` and `dielectric` are the solids touching the patch.
 */
export function contactUnderDielectric(
	patch: PatchGeometry,
	opaque: readonly Solid[],
	dielectric: readonly Solid[],
): PatchGeometry[] {
	if (!dielectric.length) return [];
	const tol = Math.max(...opaque.map((s) => s.tolerance), ...dielectric.map((s) => s.tolerance));
	const minArea = tol * tol;
	let pieces = wholePieces(patch);
	for (const solid of opaque) pieces = cutBy(pieces, patch, solid, minArea).exposed;
	const under: Piece[] = [];
	for (const solid of dielectric) {
		const cut = cutBy(pieces, patch, solid, minArea);
		for (const piece of cut.buried) under.push(piece);
		pieces = cut.exposed;
	}
	// A corner cut across a triangle's diagonal can leave a crumb too small to join its neighbour.
	const crumb = (10 * tol) ** 2;
	return components(patch, under, tol, (corner) => `${patch.key}~glass~${corner}`).filter(
		(part) => part.area > crumb,
	);
}

const wholePieces = (patch: PatchGeometry): Piece[] =>
	Array.from({ length: patch.triangles.length / 9 }, (_, t) => ({
		triangle: t,
		points: [0, 1, 2].map(
			(c) =>
				Array.from(patch.triangles.subarray(t * 9 + c * 3, t * 9 + c * 3 + 3)) as unknown as Vec3,
		),
	}));

function cutBy(pieces: readonly Piece[], patch: PatchGeometry, solid: Solid, minArea: number): Cut {
	const all: Cut = { exposed: [], buried: [] };
	const cut = solid.planes ? cutConvex : cutOutline;
	for (const piece of pieces) {
		const normal = Array.from(
			patch.normals.subarray(piece.triangle * 3, piece.triangle * 3 + 3),
		) as unknown as Vec3;
		const part = cut(piece, normal, solid, minArea);
		for (const p of part.exposed) all.exposed.push(p);
		for (const p of part.buried) all.buried.push(p);
	}
	return all;
}

/** Edge-connected components as patches, keyed by their lowest rounded vertex. */
function components(
	patch: PatchGeometry,
	pieces: readonly Piece[],
	tol: number,
	keyOf: (corner: string) => string,
): PatchGeometry[] {
	if (!pieces.length) return [];
	const parent = pieces.map((_, i) => i);
	const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
	for (const [i, j] of neighbourPairs(pieces, 10 * tol))
		if (find(i) !== find(j) && shareEdge(pieces[i]!, pieces[j]!, 10 * tol))
			parent[find(j)] = find(i);
	const groups = new Map<number, Piece[]>();
	pieces.forEach((piece, i) => {
		const root = find(i);
		const group = groups.get(root);
		if (group) group.push(piece);
		else groups.set(root, [piece]);
	});
	return [...groups.values()]
		.map((group) => {
			const corner = group
				.flatMap((p) => p.points)
				.map((q) => q.map((v) => Math.round(v * 1e5)))
				.sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!)[0]!;
			return { group, corner: corner.join(',') };
		})
		.sort((a, b) => (a.corner < b.corner ? -1 : a.corner > b.corner ? 1 : 0))
		.map(({ group, corner }) => subPatch(patch, keyOf(corner), group))
		.filter((p) => p.area > tol * tol);
}

function distanceToTriangle(p: Vec3, t: Float64Array, at: number) {
	const a = t.subarray(at, at + 3);
	const b = t.subarray(at + 3, at + 6);
	const c = t.subarray(at + 6, at + 9);
	const ab = sub(b, a);
	const ac = sub(c, a);
	const ap = sub(p, a);
	const d1 = dot(ab, ap);
	const d2 = dot(ac, ap);
	if (d1 <= 0 && d2 <= 0) return norm(ap);
	const bp = sub(p, b);
	const d3 = dot(ab, bp);
	const d4 = dot(ac, bp);
	if (d3 >= 0 && d4 <= d3) return norm(bp);
	const vc = d1 * d4 - d3 * d2;
	if (vc <= 0 && d1 >= 0 && d3 <= 0) {
		const v = d1 / (d1 - d3);
		return norm(
			sub(
				ap,
				vec3((k) => v * ab[k]!),
			),
		);
	}
	const cp = sub(p, c);
	const d5 = dot(ab, cp);
	const d6 = dot(ac, cp);
	if (d6 >= 0 && d5 <= d6) return norm(cp);
	const vb = d5 * d2 - d1 * d6;
	if (vb <= 0 && d2 >= 0 && d6 <= 0) {
		const w = d2 / (d2 - d6);
		return norm(
			sub(
				ap,
				vec3((k) => w * ac[k]!),
			),
		);
	}
	const va = d3 * d6 - d5 * d4;
	if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
		const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
		return norm(
			sub(
				bp,
				vec3((k) => w * (c[k]! - b[k]!)),
			),
		);
	}
	const denom = 1 / (va + vb + vc);
	const v = vb * denom;
	const w = vc * denom;
	return norm(
		sub(
			ap,
			vec3((k) => ab[k]! * v + ac[k]! * w),
		),
	);
}

/**
 * The component whose clipped triangles contain (or lie within SNAP of) a hit, or −1
 * when the hit lies on removed (buried) area.
 */
export function componentAt(split: ContactSplit, position: Vec3): number {
	let best = -1;
	let distance = SNAP;
	split.patches.forEach((patch, c) => {
		for (let t = 0; t < patch.triangles.length; t += 9) {
			const d = distanceToTriangle(position, patch.triangles, t);
			if (d < distance) {
				distance = d;
				best = c;
			}
		}
	});
	return best;
}
