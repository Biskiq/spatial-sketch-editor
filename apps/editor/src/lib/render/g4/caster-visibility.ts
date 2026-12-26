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
 * Coverage & scheduling guarantees:
 * - For finite cones (`alpha > 0`), ONLY exact single-plane coverage is
 *   certified (zero parallax jump). Coplanarity requires `|dot(n, n0)| >= 1 - 1e-14`
 *   and every vertex within `1e-12 m` of the exact plane (never merging
 *   nearly-coplanar offset panels such as `z=1.999996` vs `z=2.000004`).
 * - Exact Sutherland-Hodgman subtraction uses `eps = 0` for `outPiece` and
 *   NEVER discards any positive-area uncovered polygon (`area > 0`).
 * - Hash-bucketed O(N) coplanar grouping + cooperative yielding across cache
 *   build, grouping, and polygon subtraction guarantees bounded per-step work
 *   even on high-triangle curved meshes (e.g. 16,128-triangle spheres).
 */
import type { Vec3 } from '../atmosphere/types';
import type { OpticalScene } from '../optics/scene';
import type { SurfaceShading } from '../optics/types';
import { hasSpecularLobe } from '../transport/surface';
import type { AdmittedForwardSource } from './forward-source-admission';
import { clipPolyHalfPlane, ensureCcw, poly2SignedArea } from './planar-words';

type Point2 = readonly [number, number];

const EPS_MARGIN_M = 1e-3;
const EXACT_PLANE_NORMAL_DOT = 1 - 1e-14;
const EXACT_PLANE_VERTEX_TOL_M = 1e-12;
const MAX_UNCOVERED_POLYS = 256;
const MAX_SUBTRACT_OPS = 4096;
const MAX_BUCKET_GROUPS = 8;
const YIELD_TRIANGLES = 256;
const YIELD_SUBTRACT_OPS = 32;

function dot3(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
	return [
		a[1] * b[2] - a[2] * b[1],
		a[2] * b[0] - a[0] * b[2],
		a[0] * b[1] - a[1] * b[0],
	];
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
	return out.length >= 3 ? ensureCcw(out) : [...poly];
}

/**
 * Exact subtraction of a CCW convex triangle `tri` from a CCW convex polygon `poly`.
 * Uses `eps = 0` for `outPiece` and keeps EVERY positive-area uncovered polygon (`area > 0`).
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
		const cOut = -(dy * a[0] - dx * a[1]);
		// Keep `outPiece` conservatively (`eps = 0`): never shrink away a real uncovered sliver.
		const outPiece = clipPolyHalfPlane(inside, dy, -dx, cOut, 0);
		if (outPiece.length >= 3 && Math.abs(poly2SignedArea(outPiece)) > 0) {
			outside.push(ensureCcw(outPiece));
		}
		const inPiece = clipPolyHalfPlane(inside, -dy, dx, -cOut, 0);
		if (inPiece.length < 3 || Math.abs(poly2SignedArea(inPiece)) <= 0) {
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
	readonly maxDepth: number;
	readonly normal: Vec3;
	readonly planeOffset: number;
	readonly p0: Vec3;
	readonly p1: Vec3;
	readonly p2: Vec3;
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

/** Cooperative, work-bounded coverage check. Conservatively returns `false` if work cap is reached. */
function* coveredByTrianglesSteps(
	subject: readonly Point2[],
	tris: readonly ProjectedTri[],
): Generator<void, boolean, void> {
	if (tris.length === 0) return false;
	let uncovered: Point2[][] = [ensureCcw(subject)];
	let ops = 0;
	for (const t of tris) {
		const next: Point2[][] = [];
		for (const poly of uncovered) {
			const b = polyBounds(poly);
			if (b.maxU < t.minU || b.minU > t.maxU || b.maxV < t.minV || b.minV > t.maxV) {
				next.push(poly);
				continue;
			}
			ops += 1;
			if (ops > MAX_SUBTRACT_OPS) return false;
			if ((ops & (YIELD_SUBTRACT_OPS - 1)) === 0) yield;
			const rem = subtractTriangleFromConvex(poly, t.tri);
			for (const piece of rem) {
				next.push(piece);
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
	readonly planeOffset: number;
	readonly tris: ProjectedTri[];
	maxDepth: number;
};

function isCertifiedOpaqueMaterial(
	m: { readonly surface: { readonly kind: string }; readonly coverage?: unknown } | null | undefined,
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
		const m0 = m[0]!, m1 = m[1]!, m2 = m[2]!;
		const m4 = m[4]!, m5 = m[5]!, m6 = m[6]!;
		const m8 = m[8]!, m9 = m[9]!, m10 = m[10]!;
		const m12 = m[12]!, m13 = m[13]!, m14 = m[14]!;

		const emitTri = (i0: number, i1: number, i2: number) => {
			const x0 = positions[i0]!, y0 = positions[i0 + 1]!, z0 = positions[i0 + 2]!;
			const x1 = positions[i1]!, y1 = positions[i1 + 1]!, z1 = positions[i1 + 2]!;
			const x2 = positions[i2]!, y2 = positions[i2 + 1]!, z2 = positions[i2 + 2]!;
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
			if (!(nLen > 1e-12)) return;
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
function planeBucketKey(normal: Vec3, planeOffset: number): string {
	let nx = normal[0], ny = normal[1], nz = normal[2], po = planeOffset;
	if (
		nx < -1e-6 ||
		(Math.abs(nx) <= 1e-6 && (ny < -1e-6 || (Math.abs(ny) <= 1e-6 && nz < 0)))
	) {
		nx = -nx;
		ny = -ny;
		nz = -nz;
		po = -po;
	}
	return `${Math.round(nx * 1e3)},${Math.round(ny * 1e3)},${Math.round(nz * 1e3)},${Math.round(po * 1e2)}`;
}

/**
 * O(N) hash-bucketed, cooperative exact-coplanar grouping.
 * Only merges triangles satisfying `|dot(n, n0)| >= 1 - 1e-14` and vertex deviation `<= 1e-12 m`.
 */
function* groupExactCoplanarSteps(
	tris: readonly ProjectedTri[],
): Generator<void, ExactPlaneGroup[], void> {
	const buckets = new Map<string, ExactPlaneGroup[]>();
	const allGroups: ExactPlaneGroup[] = [];
	for (let i = 0; i < tris.length; i++) {
		if ((i & (YIELD_TRIANGLES - 1)) === 0 && i > 0) yield;
		const t = tris[i]!;
		const key = planeBucketKey(t.normal, t.planeOffset);
		let bucket = buckets.get(key);
		if (!bucket) {
			bucket = [];
			buckets.set(key, bucket);
		}
		let placed = false;
		for (const g of bucket) {
			if (Math.abs(dot3(t.normal, g.normal)) < EXACT_PLANE_NORMAL_DOT) continue;
			if (
				Math.abs(dot3(t.p0, g.normal) - g.planeOffset) <= EXACT_PLANE_VERTEX_TOL_M &&
				Math.abs(dot3(t.p1, g.normal) - g.planeOffset) <= EXACT_PLANE_VERTEX_TOL_M &&
				Math.abs(dot3(t.p2, g.normal) - g.planeOffset) <= EXACT_PLANE_VERTEX_TOL_M
			) {
				g.tris.push(t);
				if (t.maxDepth > g.maxDepth) g.maxDepth = t.maxDepth;
				placed = true;
				break;
			}
		}
		if (!placed && bucket.length < MAX_BUCKET_GROUPS) {
			const group: ExactPlaneGroup = {
				normal: t.normal,
				planeOffset: t.planeOffset,
				tris: [t],
				maxDepth: t.maxDepth,
			};
			bucket.push(group);
			allGroups.push(group);
		}
	}
	return allGroups;
}

/** Whether an occurrence can redirect light via reflection, refraction, or glossy specular bounce. */
function occurrenceCanRedirectLight(
	occ: { readonly materials: readonly ({ readonly id?: string; readonly surface: { readonly kind: string } } | null)[] },
	shading?: ReadonlyMap<string, SurfaceShading> | null,
): boolean {
	for (const mat of occ.materials) {
		if (!mat) continue;
		if (mat.surface.kind === 'thin-sheet' || mat.surface.kind === 'dielectric') return true;
		if (mat.surface.kind === 'opaque') {
			// If shading is absent or has any specular/clearcoat/sheen lobe, conservatively assume it can redirect.
			if (!shading || !mat.id) return true;
			const s = shading.get(mat.id);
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

	const opaqueTris =
		options?.cachedOpaqueTris ?? (yield* buildOpaqueBlockerCacheSteps(scene));
	if (opaqueTris.length === 0) return { directOccluded, unreachable };

	function* isDirectOccluded(targetPath: string): Generator<void, boolean, void> {
		const occ = scene.occurrences.get(targetPath);
		if (!occ) return false;
		const { min, max } = occ.bounds;
		const minX = min.x, minY = min.y, minZ = min.z;
		const maxX = max.x, maxY = max.y, maxZ = max.z;
		const corners: Vec3[] = [
			[minX, minY, minZ],
			[minX, minY, maxZ],
			[minX, maxY, minZ],
			[minX, maxY, maxZ],
			[maxX, minY, minZ],
			[maxX, minY, maxZ],
			[maxX, maxY, minZ],
			[maxX, maxY, maxZ],
		];
		let casterMinDepth = Infinity;
		const projCorners: Point2[] = [];
		for (const c of corners) {
			const d = dot3(c, towards);
			if (d < casterMinDepth) casterMinDepth = d;
			projCorners.push([dot3(c, uAxis), dot3(c, vAxis)]);
		}
		const baseHull = convexHull2(projCorners);
		if (baseHull.length < 3) return false;
		const baseB = polyBounds(baseHull);

		const frontRaw: ProjectedTri[] = [];
		let maxBlockerDepth = casterMinDepth;

		for (let idx = 0; idx < opaqueTris.length; idx++) {
			if ((idx & (YIELD_TRIANGLES - 1)) === 0 && idx > 0) yield;
			const t = opaqueTris[idx]!;
			if (t.occurrencePath === targetPath) continue;
			if (!blocksRayFrom(t, towards)) continue;
			const denom = dot3(towards, t.normal);
			let minRayDist = Infinity;
			for (const c of corners) {
				const dist = (t.planeOffset - dot3(c, t.normal)) / denom;
				if (dist < minRayDist) minRayDist = dist;
			}
			if (!(minRayDist > 1e-4)) continue;
			const maxD = Math.max(dot3(t.p0, towards), dot3(t.p1, towards), dot3(t.p2, towards));
			if (maxD > maxBlockerDepth) maxBlockerDepth = maxD;
			const q0: Point2 = [dot3(t.p0, uAxis), dot3(t.p0, vAxis)];
			const q1: Point2 = [dot3(t.p1, uAxis), dot3(t.p1, vAxis)];
			const q2: Point2 = [dot3(t.p2, uAxis), dot3(t.p2, vAxis)];
			const area = poly2SignedArea([q0, q1, q2]);
			if (Math.abs(area) <= 0) continue;
			const tri: readonly [Point2, Point2, Point2] = area > 0 ? [q0, q1, q2] : [q0, q2, q1];
			frontRaw.push({
				tri,
				minU: Math.min(q0[0], q1[0], q2[0]),
				maxU: Math.max(q0[0], q1[0], q2[0]),
				minV: Math.min(q0[1], q1[1], q2[1]),
				maxV: Math.max(q0[1], q1[1], q2[1]),
				maxDepth: maxD,
				normal: t.normal,
				planeOffset: t.planeOffset,
				p0: t.p0,
				p1: t.p1,
				p2: t.p2,
			});
		}
		if (frontRaw.length === 0) return false;

		const maxMargin = (maxBlockerDepth - casterMinDepth) * tanAlpha + EPS_MARGIN_M;
		const overlapping = frontRaw.filter(
			(t) =>
				t.maxU >= baseB.minU - maxMargin &&
				t.minU <= baseB.maxU + maxMargin &&
				t.maxV >= baseB.minV - maxMargin &&
				t.minV <= baseB.maxV + maxMargin,
		);
		if (overlapping.length === 0) return false;

		// Test 1: Exact single-plane coverage (zero parallax jump!).
		const planeGroups = yield* groupExactCoplanarSteps(overlapping);
		for (const g of planeGroups) {
			const planeMargin = Math.max(0, g.maxDepth - casterMinDepth) * tanAlpha + EPS_MARGIN_M;
			const expanded = expandConvexPoly(baseHull, planeMargin);
			if (yield* coveredByTrianglesSteps(expanded, g.tris)) return true;
		}

		// Test 2: Zero-radius delta sources (`tanAlpha === 0`) have zero parallax across planes.
		if (tanAlpha === 0) {
			const expanded = expandConvexPoly(baseHull, EPS_MARGIN_M);
			if (yield* coveredByTrianglesSteps(expanded, overlapping)) return true;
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
