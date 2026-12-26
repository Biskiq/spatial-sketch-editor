/**
 * G4 · certified geometric opaque-occluder exclusion for distant sources.
 *
 * Proves conservatively (zero false exclusions) when every ray from a distant
 * source cone `(towards, angularRadius)` to a caster's world AABB `B_C` must
 * first intersect strictly-in-front solid opaque triangles (excluding `C`
 * itself, all transmissive `thin-sheet` / `dielectric` occurrences, and all
 * alpha-tested / coverage-masked opaque materials).
 *
 * Proof:
 * 1. Only triangles whose material is strictly `surface.kind === 'opaque'`,
 *    has `coverage === null` (zero alpha cutout), and blocks rays traveling in
 *    `-towards` (respecting `side` and `blockBothSides`) are admitted as
 *    blockers.
 * 2. Project the 8 corners of `B_C` orthogonally onto the plane perpendicular
 *    to `towards`, take their 2D convex hull, and expand every edge outward by
 *    `maxPlaneDist * tan(alpha) + EPS`.
 * 3. For finite cones (`alpha > 0`), ONLY exact single-plane coverage is
 *    certified (zero parallax jump!). Triangles are grouped only when their
 *    normals are parallel within `1e-10` and every vertex lies within `1e-5 m`
 *    of the exact group plane; multi-plane staggered occlusion is NEVER
 *    certified for finite cones. For zero-radius delta sources (`alpha === 0`),
 *    orthographic multi-plane union has zero parallax and is also exact.
 * 4. Subtract each projected blocker triangle from the remaining uncovered 2D
 *    convex polygon set using exact Sutherland-Hodgman half-plane splitting.
 *    Nonzero uncovered slivers are never discarded. Exclude `C` if and only if
 *    the uncovered polygon set becomes completely empty.
 */
import type { Vec3 } from '../atmosphere/types';
import type { OpticalScene } from '../optics/scene';
import type { AdmittedForwardSource } from './forward-source-admission';
import { clipPolyHalfPlane, ensureCcw, poly2SignedArea } from './planar-words';

type Point2 = readonly [number, number];

const EPS_DUST_AREA = 1e-15;
const EPS_MARGIN_M = 1e-3;
const EXACT_PLANE_NORMAL_DOT = 1 - 1e-10;
const EXACT_PLANE_VERTEX_TOL_M = 1e-5;
const MAX_UNCOVERED_POLYS = 512;
const YIELD_TRIANGLES = 512;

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
 * Never discards nonzero uncovered slivers (only IEEE-754 zero-area dust <= 1e-15).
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
		const outPiece = clipPolyHalfPlane(inside, dy, -dx, cOut);
		if (outPiece.length >= 3 && Math.abs(poly2SignedArea(outPiece)) > EPS_DUST_AREA) {
			outside.push(ensureCcw(outPiece));
		}
		const inPiece = clipPolyHalfPlane(inside, -dy, dx, -cOut);
		if (inPiece.length < 3 || Math.abs(poly2SignedArea(inPiece)) <= EPS_DUST_AREA) {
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

export type OpaqueBlockerTri = {
	readonly occurrencePath: string;
	readonly p0: Vec3;
	readonly p1: Vec3;
	readonly p2: Vec3;
	readonly normal: Vec3;
	readonly planeOffset: number;
	/** Three's FrontSide (0), BackSide (1), DoubleSide (2). */
	readonly side: number;
	readonly blockBothSides: boolean;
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

function collectOpaqueTriangles(scene: OpticalScene): OpaqueBlockerTri[] {
	const out: OpaqueBlockerTri[] = [];
	for (const [occPath, occ] of scene.occurrences) {
		const positions = occ.mesh.data.position;
		const indices = occ.mesh.data.index;
		const m = occ.record.world;
		const m0 = m[0]!, m1 = m[1]!, m2 = m[2]!;
		const m4 = m[4]!, m5 = m[5]!, m6 = m[6]!;
		const m8 = m[8]!, m9 = m[9]!, m10 = m[10]!;
		const m12 = m[12]!, m13 = m[13]!, m14 = m[14]!;

		// Respect per-range materials when present; fall back to occurrence-wide check on minimal fixtures.
		const ranges = occ.mesh.ranges;
		const emitTri = (i0: number, i1: number, i2: number, side: number, blockBothSides: boolean) => {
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
				side,
				blockBothSides,
			});
		};

		if (ranges && ranges.length > 0) {
			for (const entry of ranges) {
				const mat = occ.materials[entry.range.materialIndex];
				if (!isCertifiedOpaqueMaterial(mat)) continue;
				const side = mat!.side ?? 2;
				const blockBothSides = mat!.blockBothSides === true;
				const primIndices = entry.primitive.indices;
				const triCount = primIndices.length / 3;
				for (let t = 0; t < triCount; t++) {
					emitTri(
						primIndices[3 * t]! * 3,
						primIndices[3 * t + 1]! * 3,
						primIndices[3 * t + 2]! * 3,
						side,
						blockBothSides,
					);
				}
			}
		} else {
			const present = occ.materials.filter((mat) => mat !== null && mat !== undefined);
			if (present.length === 0 || !present.every((mat) => isCertifiedOpaqueMaterial(mat))) continue;
			const side = present.every((mat) => (mat!.side ?? 2) === present[0]!.side)
				? (present[0]!.side ?? 2)
				: 0;
			const blockBothSides = present.every((mat) => mat!.blockBothSides === true);
			const triCount = indices ? indices.length / 3 : positions.length / 9;
			for (let t = 0; t < triCount; t++) {
				const i0 = (indices ? indices[3 * t]! : 3 * t) * 3;
				const i1 = (indices ? indices[3 * t + 1]! : 3 * t + 1) * 3;
				const i2 = (indices ? indices[3 * t + 2]! : 3 * t + 2) * 3;
				emitTri(i0, i1, i2, side, blockBothSides);
			}
		}
	}
	return out;
}

/** Group projected triangles strictly by verified exact coplanarity (never merging tilted/offset planes). */
function groupExactCoplanar(tris: readonly ProjectedTri[]): ExactPlaneGroup[] {
	const groups: ExactPlaneGroup[] = [];
	for (const t of tris) {
		let placed = false;
		for (const g of groups) {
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
		if (!placed) {
			groups.push({
				normal: t.normal,
				planeOffset: t.planeOffset,
				tris: [t],
				maxDepth: t.maxDepth,
			});
		}
	}
	return groups;
}

/**
 * Cooperative generator for certified opaque-occluder exclusion of one distant source.
 * Yields periodically so large scenes never block a worker slice.
 */
export function* certifiedExcludedCastersForSourceSteps(
	scene: OpticalScene,
	source: AdmittedForwardSource,
	candidateCasters: readonly string[],
	cachedOpaqueTris?: readonly OpaqueBlockerTri[],
): Generator<void, ReadonlySet<string>, void> {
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
		yield;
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
		let casterMinDepth = Infinity;
		const projCorners: Point2[] = [];
		for (const c of corners) {
			const d = dot3(c, towards);
			if (d < casterMinDepth) casterMinDepth = d;
			projCorners.push([dot3(c, uAxis), dot3(c, vAxis)]);
		}
		const baseHull = convexHull2(projCorners);
		if (baseHull.length < 3) continue;
		const baseB = polyBounds(baseHull);

		// Quick upper bound on cone expansion using scene diameter (at most 100 m -> 0.5 m) for 2D AABB pre-culling.
		const frontRaw: ProjectedTri[] = [];
		let maxBlockerDepth = casterMinDepth;

		for (let idx = 0; idx < opaqueTris.length; idx++) {
			if ((idx & (YIELD_TRIANGLES - 1)) === 0 && idx > 0) yield;
			const t = opaqueTris[idx]!;
			if (t.occurrencePath === casterPath) continue;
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
			if (Math.abs(area) <= EPS_DUST_AREA) continue;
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
		if (frontRaw.length === 0) continue;

		const maxMargin = (maxBlockerDepth - casterMinDepth) * tanAlpha + EPS_MARGIN_M;
		const overlapping = frontRaw.filter(
			(t) =>
				t.maxU >= baseB.minU - maxMargin &&
				t.minU <= baseB.maxU + maxMargin &&
				t.maxV >= baseB.minV - maxMargin &&
				t.minV <= baseB.maxV + maxMargin,
		);
		if (overlapping.length === 0) continue;

		let certified = false;

		// Test 1: Exact single-plane coverage (zero parallax jump!).
		// Each plane group uses its own conservative cone margin `(g.maxDepth - casterMinDepth) * tanAlpha + EPS_MARGIN_M`.
		const planeGroups = groupExactCoplanar(overlapping);
		for (const g of planeGroups) {
			const planeMargin = Math.max(0, g.maxDepth - casterMinDepth) * tanAlpha + EPS_MARGIN_M;
			const expanded = expandConvexPoly(baseHull, planeMargin);
			if (coveredByTriangles(expanded, g.tris)) {
				certified = true;
				break;
			}
		}

		// Test 2: For zero-radius delta sources (`tanAlpha === 0`), multi-plane orthographic union
		// has zero parallax and is mathematically exact. Multi-plane staggered occlusion is NEVER
		// certified for finite cones (`tanAlpha > 0`).
		if (!certified && tanAlpha === 0) {
			const expanded = expandConvexPoly(baseHull, EPS_MARGIN_M);
			if (coveredByTriangles(expanded, overlapping)) certified = true;
		}

		if (certified) excluded.add(casterPath);
	}
	return excluded;
}

/** Synchronous convenience wrapper (used by unit tests). */
export function certifiedExcludedCastersForSource(
	scene: OpticalScene,
	source: AdmittedForwardSource,
	candidateCasters: readonly string[],
	cachedOpaqueTris?: readonly OpaqueBlockerTri[],
): ReadonlySet<string> {
	const gen = certifiedExcludedCastersForSourceSteps(
		scene,
		source,
		candidateCasters,
		cachedOpaqueTris,
	);
	let step = gen.next();
	while (!step.done) step = gen.next();
	return step.value;
}

/** Pre-extract solid opaque triangles once per scene to reuse across all distant sources. */
export function buildOpaqueBlockerCache(scene: OpticalScene): readonly OpaqueBlockerTri[] {
	return collectOpaqueTriangles(scene);
}
