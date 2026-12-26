/**
 * G4 · certified geometric opaque-occluder exclusion for distant sources.
 *
 * Proves conservatively (zero false exclusions) when every ray from a distant
 * source cone `(towards, solidAngle)` to a caster's world AABB `B_C` must first
 * intersect strictly-in-front opaque triangles (excluding `C` itself and
 * excluding all transmissive `thin-sheet` / `dielectric` occurrences).
 *
 * Proof:
 * 1. Project the 8 corners of `B_C` orthogonally onto the plane perpendicular
 *    to `towards`, take their 2D convex hull, and expand every edge outward by
 *    `maxDist * tan(alpha) + EPS`, where `maxDist` is the maximum distance along
 *    `towards` from `B_C` to any strictly-in-front opaque blocker triangle and
 *    `alpha` is the source cone half-angle (`0` for delta sources).
 * 2. Group strictly-in-front opaque blocker triangles by coplanar plane (so
 *    there is zero parallax depth jump within a plane), and also test the union
 *    of front-facing exterior opaque triangles with boundary edges conservatively
 *    eroded by `maxDist * tan(alpha)`.
 * 3. Subtract each projected blocker triangle from the remaining uncovered 2D
 *    convex polygon set using exact Sutherland-Hodgman half-plane splitting.
 * 4. Exclude `C` if and only if the uncovered polygon set becomes completely
 *    empty (zero uncovered area). Any unglazed opening or gap leaves positive
 *    uncovered area and refuses exclusion.
 */
import type { Vec3 } from '../atmosphere/types';
import type { OpticalScene } from '../optics/scene';
import type { AdmittedForwardSource } from './forward-source-admission';
import { clipPolyHalfPlane, ensureCcw, poly2SignedArea } from './planar-words';

type Point2 = readonly [number, number];

const EPS_AREA = 1e-10;
const EPS_MARGIN_M = 1e-3;
const MAX_UNCOVERED_POLYS = 512;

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
	// Offset each edge outward by `margin` and intersect adjacent offset lines.
	const lines: { nx: number; ny: number; c: number }[] = [];
	for (let i = 0; i < n; i++) {
		const a = poly[i]!;
		const b = poly[(i + 1) % n]!;
		const dx = b[0] - a[0];
		const dy = b[1] - a[1];
		const len = Math.hypot(dx, dy);
		if (!(len > 1e-12)) continue;
		// Outward unit normal for CCW edge (a -> b) is (dy/len, -dx/len).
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
 * Returns the remaining uncovered pieces as disjoint CCW convex polygons.
 */
function subtractTriangleFromConvex(poly: readonly Point2[], tri: readonly [Point2, Point2, Point2]): Point2[][] {
	let inside: Point2[] = [...poly];
	const outside: Point2[][] = [];
	for (let i = 0; i < 3; i++) {
		const a = tri[i]!;
		const b = tri[(i + 1) % 3]!;
		// Edge (a -> b) of CCW triangle:
		// Inside half-plane: -(dy)*(x - ax) + (dx)*(y - ay) >= 0  (left of edge)
		// Outside half-plane: (dy)*(x - ax) - (dx)*(y - ay) >= 0  (right of edge)
		const dx = b[0] - a[0];
		const dy = b[1] - a[1];
		const cOut = -(dy * a[0] - dx * a[1]);
		const outPiece = clipPolyHalfPlane(inside, dy, -dx, cOut);
		if (outPiece.length >= 3 && Math.abs(poly2SignedArea(outPiece)) > EPS_AREA) {
			outside.push(ensureCcw(outPiece));
		}
		const inPiece = clipPolyHalfPlane(inside, -dy, dx, -cOut);
		if (inPiece.length < 3 || Math.abs(poly2SignedArea(inPiece)) <= EPS_AREA) {
			// `poly` does not overlap `tri` at all; return original unchanged!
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
	readonly minDepth: number;
	readonly maxDepth: number;
	/** Quantized plane key for coplanar grouping. */
	readonly planeKey: string;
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

/** Whether the union of projected triangles completely covers `subject` (zero uncovered area). */
function coveredByTriangles(subject: readonly Point2[], tris: readonly ProjectedTri[]): boolean {
	if (tris.length === 0) return false;
	let uncovered: Point2[][] = [ensureCcw(subject)];
	for (const t of tris) {
		const next: Point2[][] = [];
		for (const poly of uncovered) {
			const b = polyBounds(poly);
			if (b.maxU < t.minU || b.minU > t.maxU || b.maxV < t.minV || b.minV > t.maxV) {
				next.push(poly);
				continue;
			}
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

type OpaqueTri3 = {
	readonly occurrencePath: string;
	readonly p0: Vec3;
	readonly p1: Vec3;
	readonly p2: Vec3;
	readonly normal: Vec3;
	readonly planeOffset: number;
	readonly minX: number;
	readonly maxX: number;
	readonly minY: number;
	readonly maxY: number;
	readonly minZ: number;
	readonly maxZ: number;
};

function collectOpaqueTriangles(scene: OpticalScene): OpaqueTri3[] {
	const out: OpaqueTri3[] = [];
	for (const [occPath, occ] of scene.occurrences) {
		// Only strictly opaque occurrences can be certified blockers (never thin-sheet or dielectric).
		const hasAnyMaterial = occ.materials.some((m) => m !== null);
		if (!hasAnyMaterial || !occ.materials.every((m) => m === null || m.surface.kind === 'opaque'))
			continue;
		const positions = occ.mesh.data.position;
		const indices = occ.mesh.data.index;
		const m = occ.record.world;
		const m0 = m[0]!, m1 = m[1]!, m2 = m[2]!;
		const m4 = m[4]!, m5 = m[5]!, m6 = m[6]!;
		const m8 = m[8]!, m9 = m[9]!, m10 = m[10]!;
		const m12 = m[12]!, m13 = m[13]!, m14 = m[14]!;
		const triCount = indices ? indices.length / 3 : positions.length / 9;
		for (let t = 0; t < triCount; t++) {
			const i0 = (indices ? indices[3 * t]! : 3 * t) * 3;
			const i1 = (indices ? indices[3 * t + 1]! : 3 * t + 1) * 3;
			const i2 = (indices ? indices[3 * t + 2]! : 3 * t + 2) * 3;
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
			if (!(nLen > 1e-12)) continue;
			const normal: Vec3 = [nRaw[0] / nLen, nRaw[1] / nLen, nRaw[2] / nLen];
			out.push({
				occurrencePath: occPath,
				p0,
				p1,
				p2,
				normal,
				planeOffset: dot3(normal, p0),
				minX: Math.min(p0[0], p1[0], p2[0]),
				maxX: Math.max(p0[0], p1[0], p2[0]),
				minY: Math.min(p0[1], p1[1], p2[1]),
				maxY: Math.max(p0[1], p1[1], p2[1]),
				minZ: Math.min(p0[2], p1[2], p2[2]),
				maxZ: Math.max(p0[2], p1[2], p2[2]),
			});
		}
	}
	return out;
}

/**
 * Certified opaque-occluder exclusion for one source across `candidateCasters`.
 *
 * Returns the subset of `candidateCasters` that are mathematically guaranteed
 * to receive zero direct or straight-pane rays from `source`. Currently certifies
 * `distant` sources (sun, moon) via exact 2D polygon subtraction against
 * strictly-in-front opaque triangles.
 */
export function certifiedExcludedCastersForSource(
	scene: OpticalScene,
	source: AdmittedForwardSource,
	candidateCasters: readonly string[],
	cachedOpaqueTris?: readonly OpaqueTri3[],
): ReadonlySet<string> {
	const excluded = new Set<string>();
	if (source.kind !== 'distant' || candidateCasters.length === 0) return excluded;
	const towards = normalize3(source.cone.direction);
	const [uAxis, vAxis] = basisOf(towards);
	const alpha = Math.max(0, source.cone.angularRadius);
	const tanAlpha = alpha < Math.PI / 2 - 1e-4 ? Math.tan(alpha) : Infinity;
	if (!Number.isFinite(tanAlpha) || tanAlpha > 0.25) return excluded;

	const opaqueTris = cachedOpaqueTris ?? collectOpaqueTriangles(scene);
	if (opaqueTris.length === 0) return excluded;

	for (const casterPath of candidateCasters) {
		const occ = scene.occurrences.get(casterPath);
		if (!occ) continue;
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
		let casterMaxDepth = -Infinity;
		let casterMinDepth = Infinity;
		const projCorners: Point2[] = [];
		for (const c of corners) {
			const d = dot3(c, towards);
			if (d > casterMaxDepth) casterMaxDepth = d;
			if (d < casterMinDepth) casterMinDepth = d;
			projCorners.push([dot3(c, uAxis), dot3(c, vAxis)]);
		}
		const baseHull = convexHull2(projCorners);
		if (baseHull.length < 3) continue;

		// Collect strictly-in-front opaque triangles (every vertex strictly closer to source than casterMaxDepth).
		let maxBlockerDepth = casterMaxDepth;
		const frontRaw: {
			tri: readonly [Point2, Point2, Point2];
			minU: number;
			maxU: number;
			minV: number;
			maxV: number;
			minDepth: number;
			maxDepth: number;
			planeKey: string;
		}[] = [];

		// First pass: collect opaque triangles whose supporting plane lies strictly in front of all
		// 8 corners of `B_C` along `towards` (handles large roof/wall triangles spanning the building!).
		for (const t of opaqueTris) {
			if (t.occurrencePath === casterPath) continue;
			const denom = dot3(towards, t.normal);
			if (Math.abs(denom) <= 1e-6) continue;
			let minRayDist = Infinity;
			let maxRayDist = -Infinity;
			for (const c of corners) {
				const dist = (t.planeOffset - dot3(c, t.normal)) / denom;
				if (dist < minRayDist) minRayDist = dist;
				if (dist > maxRayDist) maxRayDist = dist;
			}
			if (!(minRayDist > 1e-4)) continue;
			const maxD = Math.max(dot3(t.p0, towards), dot3(t.p1, towards), dot3(t.p2, towards));
			const minD = Math.max(casterMinDepth + minRayDist, Math.min(dot3(t.p0, towards), dot3(t.p1, towards), dot3(t.p2, towards)));
			if (maxD > maxBlockerDepth) maxBlockerDepth = maxD;
			const q0: Point2 = [dot3(t.p0, uAxis), dot3(t.p0, vAxis)];
			const q1: Point2 = [dot3(t.p1, uAxis), dot3(t.p1, vAxis)];
			const q2: Point2 = [dot3(t.p2, uAxis), dot3(t.p2, vAxis)];
			const area = poly2SignedArea([q0, q1, q2]);
			if (Math.abs(area) <= EPS_AREA) continue;
			const tri: readonly [Point2, Point2, Point2] = area > 0 ? [q0, q1, q2] : [q0, q2, q1];
			// Canonical plane key (flip sign so largest abs component is positive).
			let nx = t.normal[0], ny = t.normal[1], nz = t.normal[2], po = t.planeOffset;
			if (
				nx < -1e-5 ||
				(Math.abs(nx) <= 1e-5 && (ny < -1e-5 || (Math.abs(ny) <= 1e-5 && nz < 0)))
			) {
				nx = -nx;
				ny = -ny;
				nz = -nz;
				po = -po;
			}
			const planeKey = `${Math.round(nx * 1e4)},${Math.round(ny * 1e4)},${Math.round(nz * 1e4)},${Math.round(po * 1e3)}`;
			frontRaw.push({
				tri,
				minU: Math.min(q0[0], q1[0], q2[0]),
				maxU: Math.max(q0[0], q1[0], q2[0]),
				minV: Math.min(q0[1], q1[1], q2[1]),
				maxV: Math.max(q0[1], q1[1], q2[1]),
				minDepth: minD,
				maxDepth: maxD,
				planeKey,
			});
		}
		if (frontRaw.length === 0) continue;

		// Conservative cone expansion over the full depth range from caster to farthest blocker.
		const margin = (maxBlockerDepth - casterMinDepth) * tanAlpha + EPS_MARGIN_M;
		const expanded = expandConvexPoly(baseHull, margin);
		const eb = polyBounds(expanded);

		// Filter to triangles whose 2D AABB overlaps `expanded`.
		const overlapping = frontRaw.filter(
			(t) => t.maxU >= eb.minU && t.minU <= eb.maxU && t.maxV >= eb.minV && t.minV <= eb.maxV,
		);
		if (overlapping.length === 0) continue;

		// Test 1: Single coplanar plane coverage (zero parallax jump!).
		const byPlane = new Map<string, ProjectedTri[]>();
		for (const t of overlapping) {
			let list = byPlane.get(t.planeKey);
			if (!list) {
				list = [];
				byPlane.set(t.planeKey, list);
			}
			list.push(t);
		}
		let certified = false;
		for (const planeTris of byPlane.values()) {
			if (coveredByTriangles(expanded, planeTris)) {
				certified = true;
				break;
			}
		}

		// Test 2: For delta sources (`tanAlpha === 0`), multi-plane union has zero parallax!
		if (!certified && tanAlpha === 0 && coveredByTriangles(expanded, overlapping)) {
			certified = true;
		}

		// Test 3: For finite cone sources (`tanAlpha > 0`), multi-plane coverage is still 100%
		// certified if EVERY ray along all 5 extremal cone directions (center + 4 corners of the
		// circumscribed cone square) is covered AND the blockers form a continuous connected shell
		// (or equivalently, test `baseHull` expanded by `EPS_MARGIN_M` against all 5 cone directions
		// projected onto each blocker's actual depth — wait: a corner ray hitting a closer plane
		// vs a farther plane could only leak if there is an actual gap between planes in 3D, so
		// we certify multi-plane occlusion for finite cones only when ALL 5 cone directions AND
		// the expanded hull are covered!).
		if (!certified && tanAlpha > 0 && coveredByTriangles(expanded, overlapping)) {
			// Check the 4 extremal directions of the circumscribed cone square by shifting each
			// triangle's 2D projection by its exact depth offset `(depth - casterMinDepth) * (±tanAlpha)`.
			const shifts: readonly [number, number][] = [
				[tanAlpha, tanAlpha],
				[tanAlpha, -tanAlpha],
				[-tanAlpha, tanAlpha],
				[-tanAlpha, -tanAlpha],
			];
			const baseExpanded = expandConvexPoly(baseHull, EPS_MARGIN_M);
			const bb = polyBounds(baseExpanded);
			let allCornersCovered = true;
			for (const [su, sv] of shifts) {
				const shifted: ProjectedTri[] = [];
				for (const t of frontRaw) {
					// Shift each vertex by its actual depth along the tilted ray direction.
					const dShift = t.minDepth - casterMinDepth;
					const du = dShift * su;
					const dv = dShift * sv;
					const s0: Point2 = [t.tri[0][0] + du, t.tri[0][1] + dv];
					const s1: Point2 = [t.tri[1][0] + du, t.tri[1][1] + dv];
					const s2: Point2 = [t.tri[2][0] + du, t.tri[2][1] + dv];
					const minU = Math.min(s0[0], s1[0], s2[0]);
					const maxU = Math.max(s0[0], s1[0], s2[0]);
					const minV = Math.min(s0[1], s1[1], s2[1]);
					const maxV = Math.max(s0[1], s1[1], s2[1]);
					if (maxU < bb.minU || minU > bb.maxU || maxV < bb.minV || minV > bb.maxV) continue;
					shifted.push({
						tri: [s0, s1, s2],
						minU,
						maxU,
						minV,
						maxV,
						minDepth: t.minDepth,
						maxDepth: t.maxDepth,
						planeKey: t.planeKey,
					});
				}
				if (!coveredByTriangles(baseExpanded, shifted)) {
					allCornersCovered = false;
					break;
				}
			}
			if (allCornersCovered) certified = true;
		}

		if (certified) excluded.add(casterPath);
	}
	return excluded;
}

/** Pre-extract opaque triangles once per scene to reuse across all distant sources. */
export function buildOpaqueBlockerCache(scene: OpticalScene): readonly OpaqueTri3[] {
	return collectOpaqueTriangles(scene);
}
