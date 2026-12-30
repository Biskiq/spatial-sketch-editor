/**
 * G4 · certified geometric opaque-occluder exclusion for distant sources.
 *
 * Distinguishes two strictly different proofs:
 * 1. `directOccluded`: proves conservatively that every straight ray in the
 *    distant source cone `(towards, angularRadius)` to a caster's world AABB
 *    `B_C` intersects strictly-in-front solid opaque triangles (excluding `C`
 *    itself, all `thin-sheet`/`dielectric` occurrences, and all alpha-tested
 *    `coverage !== null` materials). Safe ONLY for deprioritizing direct-aimed
 *    proposals (while keeping a positive full-support MIS floor).
 * 2. `unreachable`: proves that `C` is BOTH `directOccluded` AND no unoccluded
 *    reflective/transmissive/specular redirector (`thin-sheet`, `dielectric`,
 *    or opaque `hasSpecularLobe(shading)`) exists in the scene that can bounce
 *    light from `source` to `C`. Only `unreachable` casters may be excluded
 *    from required terminal strata; reachable reflected histories stay screened.
 *
 * Translation-invariance, coverage & watchdog guarantees:
 * - All 2D projections and plane evaluations are recentered around the caster's
 *   AABB center `casterOrigin`, and all half-plane clips and polygon areas are
 *   computed in edge-/vertex-local coordinates so translating a scene (e.g. by
 *   100 m) never introduces floating-point cancellation or false occlusion.
 * - For finite cones (`alpha > 0`), ONLY exact single-plane coverage is
 *   certified (zero parallax jump). Coplanarity requires `|dot(n, n0)| >= 1 - 1e-14`
 *   and every vertex within `1e-12 m` of the exact plane.
 * - Exact Sutherland-Hodgman subtraction uses `eps = 0` for `outPiece` and
 *   NEVER discards any positive-area uncovered polygon (`localPolyArea > 0`).
 * - A shared cooperative step budget bounds uninterrupted work across cache
 *   build, projection, hash-bucketed O(N) grouping, plane-group transitions,
 *   and polygon subtraction — guaranteeing sub-16 ms steps even on 100k+
 *   triangle curved meshes.
 */
import type { Vec3 } from '../atmosphere/types';
import type { OpticalScene } from '../optics/scene';
import type { SurfaceShading } from '../optics/types';
import { hasSpecularLobe } from '../transport/surface';
import type { AdmittedForwardSource } from './forward-source-admission';

type Point2 = readonly [number, number];

const EPS_MARGIN_M = 1e-3;
const EXACT_PLANE_NORMAL_DOT = 1 - 1e-14;
const EXACT_PLANE_VERTEX_TOL_M = 1e-12;
const MAX_UNCOVERED_POLYS = 256;
const MAX_SUBTRACT_OPS = 4096;
const MAX_PAIR_CHECKS = 32_768;
const MAX_BUCKET_GROUPS = 8;
const YIELD_TRIANGLES = 256;
const YIELD_WORK_UNITS = 64;

function dot3(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize3(v: Vec3): Vec3 {
	const len = Math.hypot(v[0], v[1], v[2]);
	return len > 0 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 1, 0];
}

function basisOf(towards: Vec3): readonly [Vec3, Vec3] {
	const up: Vec3 = Math.abs(towards[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
	const u = normalize3(cross3(up, towards));
	const v = cross3(towards, u);
	return [u, v];
}

/**
 * Translation-invariant signed polygon area anchored at `poly[0]`.
 * Eliminates catastrophic cancellation for small polygons far from the origin.
 */
function localPolySignedArea(poly: readonly Point2[]): number {
	const n = poly.length;
	if (n < 3) return 0;
	const x0 = poly[0]![0];
	const y0 = poly[0]![1];
	let sum = 0;
	for (let i = 1; i + 1 < n; i++) {
		const ax = poly[i]![0] - x0;
		const ay = poly[i]![1] - y0;
		const bx = poly[i + 1]![0] - x0;
		const by = poly[i + 1]![1] - y0;
		sum += ax * by - ay * bx;
	}
	return 0.5 * sum;
}

function ensureLocalCcw(poly: readonly Point2[]): Point2[] {
	return localPolySignedArea(poly) < 0 ? [...poly].reverse() : [...poly];
}

/**
 * Translation-invariant Sutherland-Hodgman half-plane clip anchored at edge origin `(ax, ay)`:
 * keeps points satisfying `nx * (x - ax) + ny * (y - ay) >= 0` (exact `eps = 0`).
 */
function clipPolyEdgeHalfPlane(
	poly: readonly Point2[],
	ax: number,
	ay: number,
	nx: number,
	ny: number,
): Point2[] {
	const n = poly.length;
	if (n < 3) return [];
	const out: Point2[] = [];
	let prev = poly[n - 1]!;
	let prevD = nx * (prev[0] - ax) + ny * (prev[1] - ay);
	let prevIn = prevD >= 0;
	for (let i = 0; i < n; i++) {
		const curr = poly[i]!;
		const currD = nx * (curr[0] - ax) + ny * (curr[1] - ay);
		const currIn = currD >= 0;
		if (currIn !== prevIn) {
			const denom = prevD - currD;
			if (Math.abs(denom) > 0) {
				const t = Math.min(1, Math.max(0, prevD / denom));
				out.push([prev[0] + t * (curr[0] - prev[0]), prev[1] + t * (curr[1] - prev[1])]);
			}
		}
		if (currIn) out.push(curr);
		prev = curr;
		prevD = currD;
		prevIn = currIn;
	}
	return out.length >= 3 ? out : [];
}

/** 2D Andrew's monotone chain convex hull (CCW). */
function convexHull2(points: readonly Point2[]): Point2[] {
	if (points.length <= 2) return [...points];
	const sorted = [...points].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
	const cross = (o: Point2, a: Point2, b: Point2) =>
		(a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
	const lower: Point2[] = [];
	for (const p of sorted) {
		while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0)
			lower.pop();
		lower.push(p);
	}
	const upper: Point2[] = [];
	for (let i = sorted.length - 1; i >= 0; i--) {
		const p = sorted[i]!;
		while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0)
			upper.pop();
		upper.push(p);
	}
	lower.pop();
	upper.pop();
	return lower.concat(upper);
}

/** Outward Minkowski expansion of a CCW convex polygon by `margin` (exact edge offset). */
function expandConvexPoly(poly: readonly Point2[], margin: number): Point2[] {
	if (poly.length < 3 || !(margin > 0)) return [...poly];
	const n = poly.length;
	const lines: { nx: number; ny: number; c: number }[] = [];
	for (let i = 0; i < n; i++) {
		const a = poly[i]!;
		const b = poly[(i + 1) % n]!;
		const dx = b[0] - a[0];
		const dy = b[1] - a[1];
		const len = Math.hypot(dx, dy);
		if (!(len > 1e-12)) continue;
		const nx = dy / len;
		const ny = -dx / len;
		const c = nx * a[0] + ny * a[1] + margin;
		lines.push({ nx, ny, c });
	}
	if (lines.length < 3) return [...poly];
	const out: Point2[] = [];
	for (let i = 0; i < lines.length; i++) {
		const l1 = lines[i]!;
		const l2 = lines[(i + 1) % lines.length]!;
		const det = l1.nx * l2.ny - l1.ny * l2.nx;
		if (Math.abs(det) < 1e-12) continue;
		const x = (l1.c * l2.ny - l1.ny * l2.c) / det;
		const y = (l1.nx * l2.c - l1.c * l2.nx) / det;
		out.push([x, y]);
	}
	return out.length >= 3 ? ensureLocalCcw(out) : [...poly];
}

/**
 * Exact translation-invariant subtraction of a CCW convex triangle `tri` from a CCW convex polygon `poly`.
 * Retains EVERY positive-area uncovered polygon (`localPolySignedArea > 0`).
 */
function subtractTriangleFromConvex(
	poly: readonly Point2[],
	tri: readonly [Point2, Point2, Point2],
): Point2[][] {
	let inside: Point2[] = [...poly];
	const outside: Point2[][] = [];
	for (let i = 0; i < 3; i++) {
		const a = tri[i]!;
		const b = tri[(i + 1) % 3]!;
		const dx = b[0] - a[0];
		const dy = b[1] - a[1];
		// Outside half-plane (right of CCW edge a -> b): dy*(x - ax) - dx*(y - ay) >= 0
		const outPiece = clipPolyEdgeHalfPlane(inside, a[0], a[1], dy, -dx);
		if (outPiece.length >= 3 && Math.abs(localPolySignedArea(outPiece)) > 0) {
			outside.push(ensureLocalCcw(outPiece));
		}
		// Inside half-plane (left of CCW edge a -> b): -dy*(x - ax) + dx*(y - ay) >= 0
		const inPiece = clipPolyEdgeHalfPlane(inside, a[0], a[1], -dy, dx);
		if (inPiece.length < 3 || Math.abs(localPolySignedArea(inPiece)) <= 0) {
			return [[...poly]];
		}
		inside = inPiece;
	}
	return outside;
}

type ProjectedTri = {
	readonly tri: readonly [Point2, Point2, Point2];
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
	readonly area: number;
	readonly maxDepth: number;
	readonly normal: Vec3;
	/** Local plane offset relative to `casterOrigin`. */
	readonly localPlaneOffset: number;
	/** Vertices relative to `casterOrigin`. */
	readonly lp0: Vec3;
	readonly lp1: Vec3;
	readonly lp2: Vec3;
};

function polyBounds(poly: readonly Point2[]): {
	minU: number;
	maxU: number;
	minV: number;
	maxV: number;
} {
	let minU = Infinity;
	let maxU = -Infinity;
	let minV = Infinity;
	let maxV = -Infinity;
	for (const [u, v] of poly) {
		if (u < minU) minU = u;
		if (u > maxU) maxU = u;
		if (v < minV) minV = v;
		if (v > maxV) maxV = v;
	}
	return { minU, maxU, minV, maxV };
}

/** Shared cooperative step budget across plane-group traversal and polygon subtraction. */
type StepBudget = { units: number };

type BoundedPoly = {
	readonly poly: Point2[];
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
};

function makeBoundedPoly(poly: readonly Point2[]): BoundedPoly {
	const ccw = ensureLocalCcw(poly);
	const b = polyBounds(ccw);
	return { poly: ccw, ...b };
}

/** Cooperative, work-bounded coverage check. Charges BOTH candidate rejection and subtraction work. */
function* coveredByTrianglesSteps(
	subject: readonly Point2[],
	tris: readonly ProjectedTri[],
	budget: StepBudget,
): Generator<void, boolean, void> {
	if (tris.length === 0) return false;
	let uncovered: BoundedPoly[] = [makeBoundedPoly(subject)];
	let ops = 0;
	let pairChecks = 0;
	for (const t of tris) {
		const next: BoundedPoly[] = [];
		for (const item of uncovered) {
			pairChecks += 1;
			budget.units += 1;
			if (pairChecks > MAX_PAIR_CHECKS) return false;
			if (budget.units >= YIELD_WORK_UNITS) {
				budget.units = 0;
				yield;
			}
			if (item.maxU < t.minU || item.minU > t.maxU || item.maxV < t.minV || item.minV > t.maxV) {
				next.push(item);
				continue;
			}
			ops += 1;
			budget.units += 3;
			if (ops > MAX_SUBTRACT_OPS) return false;
			const rem = subtractTriangleFromConvex(item.poly, t.tri);
			for (const piece of rem) {
				next.push(makeBoundedPoly(piece));
				if (next.length > MAX_UNCOVERED_POLYS) return false;
			}
		}
		uncovered = next;
		if (uncovered.length === 0) return true;
	}
	return uncovered.length === 0;
}

export type OpaqueBlockerTri = {
	readonly occurrencePath: string;
	readonly p0: Vec3;
	readonly p1: Vec3;
	readonly p2: Vec3;
	readonly normal: Vec3;
	readonly planeOffset: number;
};

type ExactPlaneGroup = {
	readonly normal: Vec3;
	readonly localPlaneOffset: number;
	readonly tris: ProjectedTri[];
	maxDepth: number;
	minU: number;
	maxU: number;
	minV: number;
	maxV: number;
	areaSum: number;
};

function isCertifiedOpaqueMaterial(
	m:
		| { readonly surface: { readonly kind: string }; readonly coverage?: unknown }
		| null
		| undefined,
): boolean {
	return m !== null && m !== undefined && m.surface.kind === 'opaque' && !m.coverage;
}

/** Whether a triangle blocks a forward ray traveling from the distant source (`blockBackfaces: true` in forward-transport.ts). */
function blocksRayFrom(tri: OpaqueBlockerTri, towards: Vec3): boolean {
	return Math.abs(dot3(towards, tri.normal)) > 1e-6;
}

/** Cooperative opaque blocker cache extraction (yields every `YIELD_TRIANGLES` triangles). */
export function* buildOpaqueBlockerCacheSteps(
	scene: OpticalScene,
): Generator<void, readonly OpaqueBlockerTri[], void> {
	const out: OpaqueBlockerTri[] = [];
	let processed = 0;
	for (const [occPath, occ] of scene.occurrences) {
		const positions = occ.mesh.data.position;
		const indices = occ.mesh.data.index;
		const m = occ.record.world;
		const m0 = m[0]!,
			m1 = m[1]!,
			m2 = m[2]!;
		const m4 = m[4]!,
			m5 = m[5]!,
			m6 = m[6]!;
		const m8 = m[8]!,
			m9 = m[9]!,
			m10 = m[10]!;
		const m12 = m[12]!,
			m13 = m[13]!,
			m14 = m[14]!;

		const emitTri = (i0: number, i1: number, i2: number) => {
			const x0 = positions[i0]!,
				y0 = positions[i0 + 1]!,
				z0 = positions[i0 + 2]!;
			const x1 = positions[i1]!,
				y1 = positions[i1 + 1]!,
				z1 = positions[i1 + 2]!;
			const x2 = positions[i2]!,
				y2 = positions[i2 + 1]!,
				z2 = positions[i2 + 2]!;
			const p0: Vec3 = [
				m0 * x0 + m4 * y0 + m8 * z0 + m12,
				m1 * x0 + m5 * y0 + m9 * z0 + m13,
				m2 * x0 + m6 * y0 + m10 * z0 + m14,
			];
			const p1: Vec3 = [
				m0 * x1 + m4 * y1 + m8 * z1 + m12,
				m1 * x1 + m5 * y1 + m9 * z1 + m13,
				m2 * x1 + m6 * y1 + m10 * z1 + m14,
			];
			const p2: Vec3 = [
				m0 * x2 + m4 * y2 + m8 * z2 + m12,
				m1 * x2 + m5 * y2 + m9 * z2 + m13,
				m2 * x2 + m6 * y2 + m10 * z2 + m14,
			];
			const e1: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
			const e2: Vec3 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
			const nRaw = cross3(e1, e2);
			const nLen = Math.hypot(nRaw[0], nRaw[1], nRaw[2]);
			if (!(nLen > 0)) return;
			const normal: Vec3 = [nRaw[0] / nLen, nRaw[1] / nLen, nRaw[2] / nLen];
			out.push({
				occurrencePath: occPath,
				p0,
				p1,
				p2,
				normal,
				planeOffset: dot3(normal, p0),
			});
		};

		const ranges = occ.mesh.ranges;
		if (ranges && ranges.length > 0) {
			for (const entry of ranges) {
				const mat = occ.materials[entry.range.materialIndex];
				if (!isCertifiedOpaqueMaterial(mat)) continue;
				const primIndices = entry.primitive.indices;
				const triCount = primIndices.length / 3;
				for (let t = 0; t < triCount; t++) {
					if ((++processed & (YIELD_TRIANGLES - 1)) === 0) yield;
					emitTri(
						primIndices[3 * t]! * 3,
						primIndices[3 * t + 1]! * 3,
						primIndices[3 * t + 2]! * 3,
					);
				}
			}
		} else {
			const present = occ.materials.filter((mat) => mat !== null && mat !== undefined);
			if (present.length === 0 || !present.every((mat) => isCertifiedOpaqueMaterial(mat))) continue;
			const triCount = indices ? indices.length / 3 : positions.length / 9;
			for (let t = 0; t < triCount; t++) {
				if ((++processed & (YIELD_TRIANGLES - 1)) === 0) yield;
				const i0 = (indices ? indices[3 * t]! : 3 * t) * 3;
				const i1 = (indices ? indices[3 * t + 1]! : 3 * t + 1) * 3;
				const i2 = (indices ? indices[3 * t + 2]! : 3 * t + 2) * 3;
				emitTri(i0, i1, i2);
			}
		}
	}
	return out;
}

/** Coarse hash bucket ONLY for O(1) lookup (never used for coplanarity acceptance!). */
function planeBucketKey(normal: Vec3, localPlaneOffset: number): string {
	let nx = normal[0],
		ny = normal[1],
		nz = normal[2],
		po = localPlaneOffset;
	if (nx < -1e-6 || (Math.abs(nx) <= 1e-6 && (ny < -1e-6 || (Math.abs(ny) <= 1e-6 && nz < 0)))) {
		nx = -nx;
		ny = -ny;
		nz = -nz;
		po = -po;
	}
	return `${Math.round(nx * 1e3)},${Math.round(ny * 1e3)},${Math.round(nz * 1e3)},${Math.round(po * 1e2)}`;
}

/**
 * O(N) hash-bucketed, cooperative exact-coplanar grouping in caster-local coordinates.
 * Only merges triangles satisfying `|dot(n, n0)| >= 1 - 1e-14` and local vertex deviation `<= 1e-12 m`.
 */
function* groupExactCoplanarSteps(
	tris: readonly ProjectedTri[],
): Generator<void, ExactPlaneGroup[], void> {
	const buckets = new Map<string, ExactPlaneGroup[]>();
	const allGroups: ExactPlaneGroup[] = [];
	for (let i = 0; i < tris.length; i++) {
		if ((i & (YIELD_TRIANGLES - 1)) === 0 && i > 0) yield;
		const t = tris[i]!;
		const key = planeBucketKey(t.normal, t.localPlaneOffset);
		let bucket = buckets.get(key);
		if (!bucket) {
			bucket = [];
			buckets.set(key, bucket);
		}
		let placed = false;
		for (const g of bucket) {
			if (Math.abs(dot3(t.normal, g.normal)) < EXACT_PLANE_NORMAL_DOT) continue;
			if (
				Math.abs(dot3(t.lp0, g.normal) - g.localPlaneOffset) <= EXACT_PLANE_VERTEX_TOL_M &&
				Math.abs(dot3(t.lp1, g.normal) - g.localPlaneOffset) <= EXACT_PLANE_VERTEX_TOL_M &&
				Math.abs(dot3(t.lp2, g.normal) - g.localPlaneOffset) <= EXACT_PLANE_VERTEX_TOL_M
			) {
				g.tris.push(t);
				if (t.maxDepth > g.maxDepth) g.maxDepth = t.maxDepth;
				if (t.minU < g.minU) g.minU = t.minU;
				if (t.maxU > g.maxU) g.maxU = t.maxU;
				if (t.minV < g.minV) g.minV = t.minV;
				if (t.maxV > g.maxV) g.maxV = t.maxV;
				g.areaSum += t.area;
				placed = true;
				break;
			}
		}
		if (!placed && bucket.length < MAX_BUCKET_GROUPS) {
			const group: ExactPlaneGroup = {
				normal: t.normal,
				localPlaneOffset: t.localPlaneOffset,
				tris: [t],
				maxDepth: t.maxDepth,
				minU: t.minU,
				maxU: t.maxU,
				minV: t.minV,
				maxV: t.maxV,
				areaSum: t.area,
			};
			bucket.push(group);
			allGroups.push(group);
		}
	}
	return allGroups;
}

/**
 * Whether an occurrence can redirect light via reflection, refraction, or glossy specular bounce.
 * Production shading is keyed by `mat.drawableId` (falling back to `mat.id` for minimal fixtures).
 */
function occurrenceCanRedirectLight(
	occ: {
		readonly materials: readonly ({
			readonly id?: string;
			readonly drawableId?: string;
			readonly surface: { readonly kind: string };
		} | null)[];
	},
	shading?: ReadonlyMap<string, SurfaceShading> | null,
): boolean {
	for (const mat of occ.materials) {
		if (!mat) continue;
		if (mat.surface.kind === 'thin-sheet' || mat.surface.kind === 'dielectric') return true;
		if (mat.surface.kind === 'opaque') {
			if (!shading) return true;
			const shadingKey = mat.drawableId ?? mat.id;
			if (!shadingKey) return true;
			const s = shading.get(shadingKey) ?? (mat.id ? shading.get(mat.id) : undefined);
			// Conservatively treat unknown shading as potentially redirecting.
			if (!s || hasSpecularLobe(s)) return true;
		}
	}
	return false;
}

export type DistantOcclusionCertificate = {
	/** Casters whose straight-line / straight-pane direct path from `source` is proven blocked. */
	readonly directOccluded: ReadonlySet<string>;
	/**
	 * Casters proven unreachable across ALL transport histories (both direct-occluded AND no
	 * unoccluded reflective/transmissive/specular redirector exists in the scene). Safe to omit
	 * from required terminal strata.
	 */
	readonly unreachable: ReadonlySet<string>;
};

/**
 * Cooperative generator for certified distant-source occlusion.
 * Separates `directOccluded` (safe for proposal deprioritization with >0 MIS floor) from
 * `unreachable` (safe for excluding from required terminal strata only when no lit redirector exists).
 */
export function* certifiedDistantOcclusionSteps(
	scene: OpticalScene,
	source: AdmittedForwardSource,
	candidateCasters: readonly string[],
	options?: {
		readonly cachedOpaqueTris?: readonly OpaqueBlockerTri[];
		readonly shading?: ReadonlyMap<string, SurfaceShading> | null;
	},
): Generator<void, DistantOcclusionCertificate, void> {
	const directOccluded = new Set<string>();
	const unreachable = new Set<string>();
	if (source.kind !== 'distant' || candidateCasters.length === 0) {
		return { directOccluded, unreachable };
	}
	const towards = normalize3(source.cone.direction);
	const [uAxis, vAxis] = basisOf(towards);
	const alpha = Math.max(0, source.cone.angularRadius);
	const tanAlpha = alpha < Math.PI / 2 - 1e-4 ? Math.tan(alpha) : Infinity;
	if (!Number.isFinite(tanAlpha) || tanAlpha > 0.25) {
		return { directOccluded, unreachable };
	}

	const opaqueTris = options?.cachedOpaqueTris ?? (yield* buildOpaqueBlockerCacheSteps(scene));
	if (opaqueTris.length === 0) return { directOccluded, unreachable };

	function* isDirectOccluded(targetPath: string): Generator<void, boolean, void> {
		const occ = scene.occurrences.get(targetPath);
		if (!occ) return false;
		const { min, max } = occ.bounds;
		const minX = min.x,
			minY = min.y,
			minZ = min.z;
		const maxX = max.x,
			maxY = max.y,
			maxZ = max.z;
		// Recenter all geometry at the caster's AABB center for strict translation invariance!
		const ox = 0.5 * (minX + maxX);
		const oy = 0.5 * (minY + maxY);
		const oz = 0.5 * (minZ + maxZ);
		const hx = 0.5 * (maxX - minX);
		const hy = 0.5 * (maxY - minY);
		const hz = 0.5 * (maxZ - minZ);
		const localCorners: Vec3[] = [
			[-hx, -hy, -hz],
			[-hx, -hy, hz],
			[-hx, hy, -hz],
			[-hx, hy, hz],
			[hx, -hy, -hz],
			[hx, -hy, hz],
			[hx, hy, -hz],
			[hx, hy, hz],
		];
		let casterMinDepth = Infinity;
		const projCorners: Point2[] = [];
		for (const c of localCorners) {
			const d = dot3(c, towards);
			if (d < casterMinDepth) casterMinDepth = d;
			projCorners.push([dot3(c, uAxis), dot3(c, vAxis)]);
		}
		const baseHull = convexHull2(projCorners);
		if (baseHull.length < 3) return false;
		const baseB = polyBounds(baseHull);
		const baseHullArea = Math.abs(localPolySignedArea(baseHull));

		const frontRaw: ProjectedTri[] = [];
		let maxBlockerDepth = casterMinDepth;

		for (let idx = 0; idx < opaqueTris.length; idx++) {
			if ((idx & (YIELD_TRIANGLES - 1)) === 0 && idx > 0) yield;
			const t = opaqueTris[idx]!;
			if (t.occurrencePath === targetPath) continue;
			if (!blocksRayFrom(t, towards)) continue;
			const lp0: Vec3 = [t.p0[0] - ox, t.p0[1] - oy, t.p0[2] - oz];
			const lp1: Vec3 = [t.p1[0] - ox, t.p1[1] - oy, t.p1[2] - oz];
			const lp2: Vec3 = [t.p2[0] - ox, t.p2[1] - oy, t.p2[2] - oz];
			const localPlaneOffset = dot3(t.normal, lp0);
			const denom = dot3(towards, t.normal);
			let minRayDist = Infinity;
			for (const c of localCorners) {
				const dist = (localPlaneOffset - dot3(c, t.normal)) / denom;
				if (dist < minRayDist) minRayDist = dist;
			}
			if (!(minRayDist > 1e-4)) continue;
			const maxD = Math.max(dot3(lp0, towards), dot3(lp1, towards), dot3(lp2, towards));
			if (maxD > maxBlockerDepth) maxBlockerDepth = maxD;
			const q0: Point2 = [dot3(lp0, uAxis), dot3(lp0, vAxis)];
			const q1: Point2 = [dot3(lp1, uAxis), dot3(lp1, vAxis)];
			const q2: Point2 = [dot3(lp2, uAxis), dot3(lp2, vAxis)];
			const area = localPolySignedArea([q0, q1, q2]);
			if (Math.abs(area) <= 0) continue;
			const tri: readonly [Point2, Point2, Point2] = area > 0 ? [q0, q1, q2] : [q0, q2, q1];
			frontRaw.push({
				tri,
				minU: Math.min(q0[0], q1[0], q2[0]),
				maxU: Math.max(q0[0], q1[0], q2[0]),
				minV: Math.min(q0[1], q1[1], q2[1]),
				maxV: Math.max(q0[1], q1[1], q2[1]),
				area: Math.abs(area),
				maxDepth: maxD,
				normal: t.normal,
				localPlaneOffset,
				lp0,
				lp1,
				lp2,
			});
		}
		if (frontRaw.length === 0) return false;

		const maxMargin = (maxBlockerDepth - casterMinDepth) * tanAlpha + EPS_MARGIN_M;
		const overlapping: ProjectedTri[] = [];
		for (let i = 0; i < frontRaw.length; i++) {
			if ((i & (YIELD_TRIANGLES - 1)) === 0 && i > 0) yield;
			const t = frontRaw[i]!;
			if (
				t.maxU >= baseB.minU - maxMargin &&
				t.minU <= baseB.maxU + maxMargin &&
				t.maxV >= baseB.minV - maxMargin &&
				t.minV <= baseB.maxV + maxMargin
			) {
				overlapping.push(t);
			}
		}
		if (overlapping.length === 0) return false;

		// Test 1: Exact single-plane coverage (zero parallax jump!) with shared cooperative yield budget.
		const planeGroups = yield* groupExactCoplanarSteps(overlapping);
		const budget: StepBudget = { units: 0 };
		for (let gi = 0; gi < planeGroups.length; gi++) {
			budget.units += 1;
			if (budget.units >= YIELD_WORK_UNITS) {
				budget.units = 0;
				yield;
			}
			const g = planeGroups[gi]!;
			// O(1) conservative necessary conditions before expanding or clipping:
			// group's union AABB and total projected triangle area must at least cover `baseHull`.
			if (
				g.areaSum < baseHullArea ||
				g.minU > baseB.minU ||
				g.maxU < baseB.maxU ||
				g.minV > baseB.minV ||
				g.maxV < baseB.maxV
			) {
				continue;
			}
			const planeMargin = Math.max(0, g.maxDepth - casterMinDepth) * tanAlpha + EPS_MARGIN_M;
			const expanded = expandConvexPoly(baseHull, planeMargin);
			if (yield* coveredByTrianglesSteps(expanded, g.tris, budget)) return true;
		}

		// Test 2: Zero-radius delta sources (`tanAlpha === 0`) have zero parallax across planes.
		if (tanAlpha === 0) {
			const expanded = expandConvexPoly(baseHull, EPS_MARGIN_M);
			if (yield* coveredByTrianglesSteps(expanded, overlapping, budget)) return true;
		}
		return false;
	}

	for (const casterPath of candidateCasters) {
		yield;
		if (yield* isDirectOccluded(casterPath)) directOccluded.add(casterPath);
	}

	if (directOccluded.size === 0) return { directOccluded, unreachable };

	// Determine whether ANY occurrence in the scene capable of redirecting light (thin-sheet,
	// dielectric, or specular/glossy opaque surface) is NOT itself direct-occluded from `source`.
	// If any such redirector can be lit by `source`, complementary reflected histories remain
	// reachable and MUST stay in required terminal strata!
	let hasUnoccludedRedirector = false;
	const redirectorCache = new Map<string, boolean>();
	for (const [occPath, occ] of scene.occurrences) {
		if (!occurrenceCanRedirectLight(occ, options?.shading)) continue;
		if (directOccluded.has(occPath)) continue;
		yield;
		let occBlocked = redirectorCache.get(occPath);
		if (occBlocked === undefined) {
			occBlocked = yield* isDirectOccluded(occPath);
			redirectorCache.set(occPath, occBlocked);
		}
		if (!occBlocked) {
			hasUnoccludedRedirector = true;
			break;
		}
	}

	if (!hasUnoccludedRedirector) {
		for (const path of directOccluded) unreachable.add(path);
	}

	return { directOccluded, unreachable };
}

/** Synchronous convenience wrapper (used by unit tests). */
export function certifiedDistantOcclusion(
	scene: OpticalScene,
	source: AdmittedForwardSource,
	candidateCasters: readonly string[],
	options?: {
		readonly cachedOpaqueTris?: readonly OpaqueBlockerTri[];
		readonly shading?: ReadonlyMap<string, SurfaceShading> | null;
	},
): DistantOcclusionCertificate {
	const gen = certifiedDistantOcclusionSteps(scene, source, candidateCasters, options);
	let step = gen.next();
	while (!step.done) step = gen.next();
	return step.value;
}

/** Synchronous convenience wrapper returning `directOccluded` (used by unit tests). */
export function certifiedExcludedCastersForSource(
	scene: OpticalScene,
	source: AdmittedForwardSource,
	candidateCasters: readonly string[],
	cachedOpaqueTris?: readonly OpaqueBlockerTri[],
): ReadonlySet<string> {
	return certifiedDistantOcclusion(scene, source, candidateCasters, {
		...(cachedOpaqueTris ? { cachedOpaqueTris } : {}),
	}).directOccluded;
}

/** Synchronous convenience wrapper for opaque blocker cache (used by unit tests). */
export function buildOpaqueBlockerCache(scene: OpticalScene): readonly OpaqueBlockerTri[] {
	const gen = buildOpaqueBlockerCacheSteps(scene);
	let step = gen.next();
	while (!step.done) step = gen.next();
	return step.value;
}
