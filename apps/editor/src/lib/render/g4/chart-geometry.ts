/**
 * G4 Stage 2b · planar chart geometry for conservative receiver measures.
 *
 * All operations are deterministic, pure and work on simple chart polygons
 * with positive or negative winding. Polygon intersections use ear-clipping
 * triangulation followed by convex clipping, so concave cells and clipped
 * boundaries keep exact finite areas instead of nearest-cell approximations.
 */
import { freezeContract } from './contract';

export type Point2 = readonly [number, number];
export type Polygon2 = readonly Point2[];
export type ChartRect2 = {
	readonly uMin: number;
	readonly uMax: number;
	readonly vMin: number;
	readonly vMax: number;
};
export type BoundaryFragment = {
	readonly lengthChart: number;
	readonly startChart: Point2;
	readonly endChart: Point2;
	readonly midpointChart: Point2;
};
export type Triangle2 = readonly [Point2, Point2, Point2];

const GEOM_EPS = 1e-12;

const sub = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: Point2, b: Point2): Point2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: Point2, s: number): Point2 => [a[0] * s, a[1] * s];
const dot2 = (a: Point2, b: Point2): number => a[0] * b[0] + a[1] * b[1];
const cross2 = (a: Point2, b: Point2): number => a[0] * b[1] - a[1] * b[0];
const orient = (a: Point2, b: Point2, c: Point2): number => cross2(sub(b, a), sub(c, a));
const length2 = (a: Point2): number => Math.hypot(a[0], a[1]);
const distance = (a: Point2, b: Point2): number => length2(sub(a, b));

export function chartRectPolygon(rect: ChartRect2): Point2[] {
	return [
		[rect.uMin, rect.vMin],
		[rect.uMax, rect.vMin],
		[rect.uMax, rect.vMax],
		[rect.uMin, rect.vMax],
	];
}

export function rectArea(rect: ChartRect2): number {
	return Math.max(0, rect.uMax - rect.uMin) * Math.max(0, rect.vMax - rect.vMin);
}

export function rectsOverlapPositive(a: ChartRect2, b: ChartRect2): boolean {
	return (
		Math.min(a.uMax, b.uMax) - Math.max(a.uMin, b.uMin) > GEOM_EPS &&
		Math.min(a.vMax, b.vMax) - Math.max(a.vMin, b.vMin) > GEOM_EPS
	);
}

function isInteriorCollinearVertex(previous: Point2, current: Point2, next: Point2): boolean {
	const incoming = sub(current, previous);
	const outgoing = sub(next, current);
	const scale = Math.max(1, length2(incoming) * length2(outgoing));
	if (Math.abs(cross2(incoming, outgoing)) > GEOM_EPS * scale) return false;
	return dot2(incoming, outgoing) >= 0;
}

function stripInteriorCollinear(points: Point2[]): Point2[] {
	let changed = true;
	while (changed && points.length > 3) {
		changed = false;
		for (let index = 0; index < points.length && points.length > 3; index++) {
			const previous = points[(index - 1 + points.length) % points.length]!;
			const current = points[index]!;
			const next = points[(index + 1) % points.length]!;
			if (!isInteriorCollinearVertex(previous, current, next)) continue;
			points.splice(index, 1);
			changed = true;
			index--;
		}
	}
	return points;
}

function cleanPolygon(polygon: Polygon2): Point2[] {
	const out: Point2[] = [];
	for (const point of polygon) {
		if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) return [];
		const previous = out[out.length - 1];
		if (previous && distance(previous, point) <= GEOM_EPS) continue;
		out.push([point[0], point[1]]);
	}
	if (out.length > 1 && distance(out[0]!, out[out.length - 1]!) <= GEOM_EPS) out.pop();
	return stripInteriorCollinear(out);
}

export function polygonSignedArea(polygon: Polygon2): number {
	const clean = cleanPolygon(polygon);
	if (clean.length < 3) return 0;
	let sum = 0;
	for (let i = 0; i < clean.length; i++) {
		const a = clean[i]!;
		const b = clean[(i + 1) % clean.length]!;
		sum += a[0] * b[1] - b[0] * a[1];
	}
	return sum / 2;
}

export function polygonArea(polygon: Polygon2): number {
	return Math.abs(polygonSignedArea(polygon));
}

export function polygonCentroid(polygon: Polygon2): Point2 {
	const clean = cleanPolygon(polygon);
	if (clean.length === 0) return [0, 0];
	let twiceArea = 0;
	let cx = 0;
	let cy = 0;
	for (let i = 0; i < clean.length; i++) {
		const a = clean[i]!;
		const b = clean[(i + 1) % clean.length]!;
		const cross = a[0] * b[1] - b[0] * a[1];
		twiceArea += cross;
		cx += (a[0] + b[0]) * cross;
		cy += (a[1] + b[1]) * cross;
	}
	if (Math.abs(twiceArea) <= GEOM_EPS) {
		let sx = 0;
		let sy = 0;
		for (const point of clean) {
			sx += point[0];
			sy += point[1];
		}
		return [sx / clean.length, sy / clean.length];
	}
	return [cx / (3 * twiceArea), cy / (3 * twiceArea)];
}

function ensureCounterClockwise(polygon: Polygon2): Point2[] {
	const clean = cleanPolygon(polygon);
	if (clean.length < 3) return [];
	if (polygonSignedArea(clean) < 0) clean.reverse();
	return clean;
}

function pointInTriangleInclusive(point: Point2, a: Point2, b: Point2, c: Point2): boolean {
	const o1 = orient(a, b, point);
	const o2 = orient(b, c, point);
	const o3 = orient(c, a, point);
	return o1 >= -GEOM_EPS && o2 >= -GEOM_EPS && o3 >= -GEOM_EPS;
}

function triangulateConvex(poly: Point2[]): Triangle2[] {
	const out: Triangle2[] = [];
	for (let i = 1; i + 1 < poly.length; i++) out.push([poly[0]!, poly[i]!, poly[i + 1]!]);
	return out;
}

function isConvexPolygon(poly: Point2[]): boolean {
	let sign = 0;
	for (let i = 0; i < poly.length; i++) {
		const turn = orient(poly[i]!, poly[(i + 1) % poly.length]!, poly[(i + 2) % poly.length]!);
		if (Math.abs(turn) <= GEOM_EPS) continue;
		const current = turn > 0 ? 1 : -1;
		if (sign === 0) sign = current;
		else if (sign !== current) return false;
	}
	return sign !== 0;
}

function pointOnSegment(point: Point2, a: Point2, b: Point2): boolean {
	return (
		point[0] >= Math.min(a[0], b[0]) - GEOM_EPS &&
		point[0] <= Math.max(a[0], b[0]) + GEOM_EPS &&
		point[1] >= Math.min(a[1], b[1]) - GEOM_EPS &&
		point[1] <= Math.max(a[1], b[1]) + GEOM_EPS
	);
}

function segmentsIntersect(a: Point2, b: Point2, c: Point2, d: Point2): boolean {
	const o1 = orient(a, b, c);
	const o2 = orient(a, b, d);
	const o3 = orient(c, d, a);
	const o4 = orient(c, d, b);
	if (
		((o1 > GEOM_EPS && o2 < -GEOM_EPS) || (o1 < -GEOM_EPS && o2 > GEOM_EPS)) &&
		((o3 > GEOM_EPS && o4 < -GEOM_EPS) || (o3 < -GEOM_EPS && o4 > GEOM_EPS))
	)
		return true;
	if (Math.abs(o1) <= GEOM_EPS && pointOnSegment(c, a, b)) return true;
	if (Math.abs(o2) <= GEOM_EPS && pointOnSegment(d, a, b)) return true;
	if (Math.abs(o3) <= GEOM_EPS && pointOnSegment(a, c, d)) return true;
	if (Math.abs(o4) <= GEOM_EPS && pointOnSegment(b, c, d)) return true;
	return false;
}

/**
 * The polygon moved to its first corner and scaled to unit size. `GEOM_EPS` compares areas, so on a
 * clipped piece a few micrometres across every corner looks like it touches every edge. At unit size
 * the same tests judge its shape alone.
 */
function atUnitSize(poly: readonly Point2[]): Point2[] {
	const [u, v] = poly[0]!;
	let size = 0;
	for (const point of poly) size = Math.max(size, Math.abs(point[0] - u), Math.abs(point[1] - v));
	return poly.map((point) => [(point[0] - u) / size, (point[1] - v) / size]);
}

function isSimplePolygonClean(poly: Point2[]): boolean {
	if (poly.length < 3) return false;
	return hasNoCrossing(poly) || hasNoCrossing(atUnitSize(poly));
}

function hasNoCrossing(poly: readonly Point2[]): boolean {
	const n = poly.length;
	for (let i = 0; i < n; i++) {
		const a = poly[i]!;
		const b = poly[(i + 1) % n]!;
		for (let j = i + 1; j < n; j++) {
			if (j === i + 1 || (i === 0 && j === n - 1)) continue;
			if (segmentsIntersect(a, b, poly[j]!, poly[(j + 1) % n]!)) return false;
		}
	}
	return true;
}

/** True when the cleaned polygon has no intersecting non-adjacent edges. */
export function isSimplePolygon(polygon: Polygon2): boolean {
	return isSimplePolygonClean(cleanPolygon(polygon));
}

/** Ear-clipping triangulation of a simple polygon. Non-simple input throws. */
export function triangulatePolygon(polygon: Polygon2): Triangle2[] {
	const poly = ensureCounterClockwise(polygon);
	if (poly.length < 3) return [];
	if (poly.length === 3) return [[poly[0]!, poly[1]!, poly[2]!]];
	if (hasNoCrossing(poly)) return triangulateSimple(poly);
	const unit = atUnitSize(poly);
	if (!hasNoCrossing(unit)) throw new Error('triangulatePolygon: polygon is not simple.');
	const corner = new Map(unit.map((point, index) => [point, poly[index]!]));
	return triangulateSimple(unit).map(([a, b, c]) => [
		corner.get(a)!,
		corner.get(b)!,
		corner.get(c)!,
	]);
}

function triangulateSimple(poly: Point2[]): Triangle2[] {
	if (isConvexPolygon(poly)) return triangulateConvex(poly);
	const remaining = poly.map((_, index) => index);
	const triangles: Triangle2[] = [];
	let guard = 0;
	while (remaining.length > 3 && guard < poly.length * poly.length + 16) {
		guard++;
		let found = false;
		for (let i = 0; i < remaining.length; i++) {
			const prev = remaining[(i - 1 + remaining.length) % remaining.length]!;
			const curr = remaining[i]!;
			const next = remaining[(i + 1) % remaining.length]!;
			const a = poly[prev]!;
			const b = poly[curr]!;
			const c = poly[next]!;
			if (orient(a, b, c) <= GEOM_EPS) continue;
			let contains = false;
			for (const index of remaining) {
				if (index === prev || index === curr || index === next) continue;
				if (pointInTriangleInclusive(poly[index]!, a, b, c)) {
					contains = true;
					break;
				}
			}
			if (contains) continue;
			triangles.push([a, b, c]);
			remaining.splice(i, 1);
			found = true;
			break;
		}
		if (!found) break;
	}
	if (remaining.length === 3) {
		const tri: Triangle2 = [poly[remaining[0]!]!, poly[remaining[1]!]!, poly[remaining[2]!]!];
		if (Math.abs(orient(tri[0], tri[1], tri[2])) > GEOM_EPS) triangles.push(tri);
	}
	if (remaining.length > 3 || triangles.length === 0)
		throw new Error('triangulatePolygon: polygon is not simple or could not be triangulated.');
	if (triangles.length !== poly.length - 2)
		throw new Error('triangulatePolygon: triangulation did not cover the full polygon.');
	const coveredArea = triangles.reduce(
		(sum, tri) => sum + Math.abs(orient(tri[0], tri[1], tri[2])) / 2,
		0,
	);
	const expectedArea = polygonArea(poly);
	if (Math.abs(coveredArea - expectedArea) > Math.max(1e-9, 1e-8 * expectedArea))
		throw new Error('triangulatePolygon: triangulation area disagrees with the polygon area.');
	return triangles;
}

/**
 * Keep the part of a convex polygon left of an edge. `orient` grows with the edge's length, so the
 * tolerance does too: it stays a distance of `GEOM_EPS`, and an edge a few micrometres long cannot
 * let in points as far away as itself.
 */
function clipConvexAgainstEdge(input: Point2[], edgeA: Point2, edgeB: Point2): Point2[] {
	if (input.length === 0) return [];
	const output: Point2[] = [];
	const tolerance = GEOM_EPS * Math.min(1, distance(edgeA, edgeB));
	let previous = input[input.length - 1]!;
	let dPrevious = orient(edgeA, edgeB, previous);
	for (const current of input) {
		const dCurrent = orient(edgeA, edgeB, current);
		const inside = dCurrent >= -tolerance;
		if (inside !== dPrevious >= -tolerance) {
			const t = Math.min(1, Math.max(0, dPrevious / (dPrevious - dCurrent)));
			output.push([
				previous[0] + (current[0] - previous[0]) * t,
				previous[1] + (current[1] - previous[1]) * t,
			]);
		}
		if (inside) output.push(current);
		previous = current;
		dPrevious = dCurrent;
	}
	return output;
}

/** Intersect a polygon with a convex counter-clockwise polygon. */
export function clipPolygonByConvex(subject: Polygon2, convexClip: Polygon2): Point2[] {
	const clip = ensureCounterClockwise(convexClip);
	if (clip.length < 3) return [];
	let output: Point2[] = cleanPolygon(subject);
	for (let i = 0; i < clip.length && output.length > 0; i++) {
		output = clipConvexAgainstEdge(output, clip[i]!, clip[(i + 1) % clip.length]!);
	}
	return output.length >= 3 ? output : [];
}

/** Clip a simple polygon to an axis-aligned rectangle using convex clipping. */
export function clipPolygonToRect(polygon: Polygon2, rect: ChartRect2): Point2[] {
	if (!(rect.uMax > rect.uMin) || !(rect.vMax > rect.vMin)) return [];
	return clipPolygonByConvex(polygon, chartRectPolygon(rect));
}

function convexIntersectionArea(a: Polygon2, b: Polygon2): number {
	const clipped = clipPolygonByConvex(a, b);
	return polygonArea(clipped);
}

/** Twice the signed area, measured from the first vertex so that distant charts keep precision. */
function twiceSignedArea(polygon: Polygon2): number {
	const [u, v] = polygon[0]!;
	let sum = 0;
	for (let i = 1; i + 1 < polygon.length; i++) {
		const b = polygon[i]!;
		const c = polygon[i + 1]!;
		sum += (b[0] - u) * (c[1] - v) - (b[1] - v) * (c[0] - u);
	}
	return sum;
}

/** Triangles and convex quads, the shapes nearly every overlap is between. */
function isSmallConvex(polygon: Polygon2): boolean {
	const n = polygon.length;
	if (n === 3) return true;
	if (n !== 4) return false;
	let sign = 0;
	for (let i = 0; i < 4; i++) {
		const turn = orient(polygon[i]!, polygon[(i + 1) % 4]!, polygon[(i + 2) % 4]!);
		if (turn === 0) continue;
		if (sign !== 0 && turn > 0 !== sign > 0) return false;
		sign = turn;
	}
	return sign !== 0;
}

/** Each clip edge adds at most one vertex to a convex subject. */
let clipIn = new Float64Array(32);
let clipOut = new Float64Array(32);

/** `convexIntersectionArea` for two small convex polygons of either winding, without allocating. */
function smallConvexOverlapArea(subject: Polygon2, clip: Polygon2, clipSign: number): number {
	let count = subject.length;
	for (let i = 0; i < count; i++) {
		clipIn[2 * i] = subject[i]![0];
		clipIn[2 * i + 1] = subject[i]![1];
	}
	for (let e = 0; e < clip.length; e++) {
		const a = clip[e]!;
		const b = clip[(e + 1) % clip.length]!;
		const du = (b[0] - a[0]) * clipSign;
		const dv = (b[1] - a[1]) * clipSign;
		let out = 0;
		let pu = clipIn[2 * count - 2]!;
		let pv = clipIn[2 * count - 1]!;
		let dPrevious = du * (pv - a[1]) - dv * (pu - a[0]);
		for (let i = 0; i < count; i++) {
			const cu = clipIn[2 * i]!;
			const cv = clipIn[2 * i + 1]!;
			const dCurrent = du * (cv - a[1]) - dv * (cu - a[0]);
			const inside = dCurrent >= -GEOM_EPS;
			if (inside !== dPrevious >= -GEOM_EPS) {
				const denom = dPrevious - dCurrent;
				if (Math.abs(denom) > GEOM_EPS) {
					const t = dPrevious / denom;
					clipOut[2 * out] = pu + (cu - pu) * t;
					clipOut[2 * out + 1] = pv + (cv - pv) * t;
					out++;
				}
			}
			if (inside) {
				clipOut[2 * out] = cu;
				clipOut[2 * out + 1] = cv;
				out++;
			}
			pu = cu;
			pv = cv;
			dPrevious = dCurrent;
		}
		if (out < 3) return 0;
		[clipIn, clipOut] = [clipOut, clipIn];
		count = out;
	}
	const u = clipIn[0]!;
	const v = clipIn[1]!;
	let twice = 0;
	for (let i = 1; i + 1 < count; i++)
		twice +=
			(clipIn[2 * i]! - u) * (clipIn[2 * i + 3]! - v) -
			(clipIn[2 * i + 1]! - v) * (clipIn[2 * i + 2]! - u);
	return Math.abs(twice) / 2;
}

/** Exact area of two simple polygons (concave subject and clip allowed). */
export function intersectPolygonsArea(a: Polygon2, b: Polygon2): number {
	if (isSmallConvex(a) && isSmallConvex(b)) {
		const twiceA = twiceSignedArea(a);
		const twiceB = twiceSignedArea(b);
		const least = Math.min(Math.abs(twiceA), Math.abs(twiceB)) / 2;
		if (Number.isFinite(twiceA) && Number.isFinite(twiceB)) {
			if (least <= GEOM_EPS) return 0;
			return Math.min(smallConvexOverlapArea(a, b, twiceB < 0 ? -1 : 1), least);
		}
	}
	const areaA = polygonArea(a);
	const areaB = polygonArea(b);
	if (areaA <= GEOM_EPS || areaB <= GEOM_EPS) return 0;
	const trisA = triangulatePolygon(a);
	const trisB = triangulatePolygon(b);
	let total = 0;
	for (const ta of trisA) {
		const polyA: Polygon2 = [ta[0], ta[1], ta[2]];
		for (const tb of trisB) {
			const polyB: Polygon2 = [tb[0], tb[1], tb[2]];
			total += convexIntersectionArea(polyA, polyB);
		}
	}
	return Math.min(total, Math.min(areaA, areaB));
}

export function intersectPolygonWithRectArea(polygon: Polygon2, rect: ChartRect2): number {
	if (!(rect.uMax > rect.uMin) || !(rect.vMax > rect.vMin)) return 0;
	return intersectPolygonsArea(polygon, chartRectPolygon(rect));
}

export function distancePointToSegment(point: Point2, a: Point2, b: Point2): number {
	const ab = sub(b, a);
	const denom = dot2(ab, ab);
	if (denom <= GEOM_EPS) return distance(point, a);
	const t = Math.max(0, Math.min(1, dot2(sub(point, a), ab) / denom));
	return distance(point, add(a, mul(ab, t)));
}

/** Start x and y, unit direction x and y, length. */
const OUTLINE_STRIDE = 5;
/** The edges of a simple polygon, prepared for comparing it with many others. */
export type PolygonOutline = Float64Array;

export function polygonOutline(polygon: Polygon2): PolygonOutline {
	const points = cleanPolygon(polygon);
	const edges = new Float64Array(points.length * OUTLINE_STRIDE);
	for (let i = 0; i < points.length; i++) {
		const from = points[i]!;
		const along = sub(points[(i + 1) % points.length]!, from);
		const length = length2(along);
		const real = length > GEOM_EPS;
		edges.set(
			[from[0], from[1], real ? along[0] / length : 0, real ? along[1] / length : 0, length],
			i * OUTLINE_STRIDE,
		);
	}
	return edges;
}

/** Collinear shared boundary fragments between two simple polygons. */
export const sharedBoundaryFragments = (a: Polygon2, b: Polygon2): BoundaryFragment[] =>
	sharedOutlineFragments(polygonOutline(a), polygonOutline(b));

/** The same from their outlines. */
export function sharedOutlineFragments(a: PolygonOutline, b: PolygonOutline): BoundaryFragment[] {
	const fragments: BoundaryFragment[] = [];
	if (a.length < 3 * OUTLINE_STRIDE || b.length < 3 * OUTLINE_STRIDE) return fragments;
	for (let i = 0; i < a.length; i += OUTLINE_STRIDE) {
		const x = a[i]!;
		const y = a[i + 1]!;
		const dx = a[i + 2]!;
		const dy = a[i + 3]!;
		if (dx === 0 && dy === 0) continue;
		const lengthA = a[i + 4]!;
		const next = i + OUTLINE_STRIDE < a.length ? i + OUTLINE_STRIDE : 0;
		const t0 = 0 * dx + 0 * dy;
		const t1 = (a[next]! - x) * dx + (a[next + 1]! - y) * dy;
		for (let j = 0; j < b.length; j += OUTLINE_STRIDE) {
			if (Math.abs(dx * b[j + 3]! - dy * b[j + 2]!) > 1e-9) continue;
			const x0 = b[j]! - x;
			const y0 = b[j + 1]! - y;
			if (Math.abs(dx * y0 - dy * x0) > 1e-8) continue;
			const end = j + OUTLINE_STRIDE < b.length ? j + OUTLINE_STRIDE : 0;
			const x1 = b[end]! - x;
			const y1 = b[end + 1]! - y;
			if (Math.abs(dx * y1 - dy * x1) > 1e-8) continue;
			const u0 = x0 * dx + y0 * dy;
			const u1 = x1 * dx + y1 * dy;
			const lo = Math.max(Math.min(t0, t1), Math.min(u0, u1));
			const hi = Math.min(Math.max(t0, t1), Math.max(u0, u1));
			const overlap = hi - lo;
			if (overlap <= 1e-9) continue;
			const at = (t: number): Point2 => [x + dx * t, y + dy * t];
			fragments.push({
				lengthChart: Math.min(overlap, lengthA),
				startChart: at(lo),
				endChart: at(hi),
				midpointChart: at((lo + hi) / 2),
			});
		}
	}
	if (fragments.length <= 1) return fragments;
	// Merge identical midpoint fragments caused by coincident duplicate edges.
	const unique: BoundaryFragment[] = [];
	for (const fragment of fragments) {
		const duplicate = unique.some(
			(existing) =>
				Math.abs(existing.lengthChart - fragment.lengthChart) <= 1e-9 &&
				distance(existing.midpointChart, fragment.midpointChart) <= 1e-8,
		);
		if (!duplicate) unique.push(fragment);
	}
	return unique;
}

export function sharedBoundaryLength(a: Polygon2, b: Polygon2): number {
	let total = 0;
	for (const fragment of sharedBoundaryFragments(a, b)) total += fragment.lengthChart;
	return total;
}

const BOUNDARY_PERTURBATION_DIRECTIONS: readonly Point2[] = [
	[1, 0.3819660112501051],
	[1, -0.6180339887498949],
	[-0.6180339887498949, 1],
	[0.3819660112501051, 1],
];

/**
 * Decide boundary ownership by evaluating the point shifted infinitesimally
 * along a generic direction: a point belongs to the polygon only when the
 * shift enters its interior. Adjacent polygons traversed counter-clockwise
 * see the shared edge in opposite directions, so exactly one owns it; at a
 * shared vertex the shift falls into one incident wedge. This matches the
 * upper/right-excluded half-open convention for axis-aligned rectangles.
 */
function boundaryInteriorSide(
	poly: Point2[],
	point: Point2,
	containingEdges: readonly number[],
	tolerance: number,
): boolean {
	const windingSign = polygonSignedArea(poly) >= 0 ? 1 : -1;
	for (const direction of BOUNDARY_PERTURBATION_DIRECTIONS) {
		let parallel = false;
		for (const edgeIndex of containingEdges) {
			const a = poly[edgeIndex]!;
			const b = poly[(edgeIndex + 1) % poly.length]!;
			const cross = cross2(sub(b, a), direction);
			const scale = Math.max(1, length2(sub(b, a)) * length2(direction));
			if (Math.abs(cross) <= 1e-12 * scale) {
				parallel = true;
				break;
			}
		}
		if (parallel) continue;
		if (containingEdges.length === 1) {
			const a = poly[containingEdges[0]!]!;
			const b = poly[(containingEdges[0]! + 1) % poly.length]!;
			return windingSign * cross2(sub(b, a), direction) > 0;
		}
		for (let index = 0; index < poly.length; index++) {
			const vertex = poly[index]!;
			if (Math.abs(vertex[0] - point[0]) > tolerance || Math.abs(vertex[1] - point[1]) > tolerance)
				continue;
			const previousEdge = (index - 1 + poly.length) % poly.length;
			const nextEdge = index;
			if (!containingEdges.includes(previousEdge) || !containingEdges.includes(nextEdge)) continue;
			const previous = poly[previousEdge]!;
			const next = poly[(index + 1) % poly.length]!;
			const incoming = sub(vertex, previous);
			const outgoing = sub(next, vertex);
			const sideIncoming = windingSign * cross2(incoming, direction);
			const sideOutgoing = windingSign * cross2(outgoing, direction);
			const turn = windingSign * orient(previous, vertex, next);
			return turn > 0 ? sideIncoming > 0 && sideOutgoing > 0 : sideIncoming > 0 || sideOutgoing > 0;
		}
		const firstEdge = containingEdges[0]!;
		const a = poly[firstEdge]!;
		const b = poly[(firstEdge + 1) % poly.length]!;
		return windingSign * cross2(sub(b, a), direction) > 0;
	}
	return false;
}

/** Point-in-polygon test with a half-open boundary rule on the upper/right edges. */
export function polygonContainsPointHalfOpen(
	polygon: Polygon2,
	point: Point2,
	tolerance = 1e-10,
): boolean {
	const poly = cleanPolygon(polygon);
	if (poly.length < 3) return false;
	const containingEdges: number[] = [];
	for (let index = 0; index < poly.length; index++) {
		const a = poly[index]!;
		const b = poly[(index + 1) % poly.length]!;
		const onEdge =
			Math.abs(orient(a, b, point)) <= tolerance &&
			point[0] >= Math.min(a[0], b[0]) - tolerance &&
			point[0] <= Math.max(a[0], b[0]) + tolerance &&
			point[1] >= Math.min(a[1], b[1]) - tolerance &&
			point[1] <= Math.max(a[1], b[1]) + tolerance;
		if (onEdge) containingEdges.push(index);
	}
	if (containingEdges.length > 0)
		return boundaryInteriorSide(poly, point, containingEdges, tolerance);
	let inside = false;
	for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
		const a = poly[j]!;
		const b = poly[i]!;
		const intersects =
			a[1] > point[1] !== b[1] > point[1] &&
			point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0];
		if (intersects) inside = !inside;
	}
	return inside;
}

/** The most that rounding can make of the shoelace sum of a polygon without area. */
export function roundingArea(polygon: Polygon2): number {
	let magnitude = 0;
	for (let i = 0; i < polygon.length; i++) {
		const a = polygon[i]!;
		const b = polygon[(i + 1) % polygon.length]!;
		magnitude += Math.abs(a[0] * b[1]) + Math.abs(b[0] * a[1]);
	}
	return 64 * Number.EPSILON * Math.max(1, magnitude);
}

export function freezePolygon(polygon: Polygon2): Polygon2 {
	const clean = cleanPolygon(polygon);
	return freezeContract(clean.map((point) => [point[0], point[1]] as const));
}

/** Axis-aligned chart box of a polygon (cached per polygon instance). */
export type ChartBox = {
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
};
const POLYGON_BOXES = new WeakMap<Polygon2, ChartBox>();

export function polygonBox(polygon: Polygon2): ChartBox {
	let box = POLYGON_BOXES.get(polygon);
	if (!box) {
		let minU = Number.POSITIVE_INFINITY;
		let maxU = Number.NEGATIVE_INFINITY;
		let minV = Number.POSITIVE_INFINITY;
		let maxV = Number.NEGATIVE_INFINITY;
		for (const [u, v] of polygon) {
			if (u < minU) minU = u;
			if (u > maxU) maxU = u;
			if (v < minV) minV = v;
			if (v > maxV) maxV = v;
		}
		box = { minU, maxU, minV, maxV };
		POLYGON_BOXES.set(polygon, box);
	}
	return box;
}

/**
 * Strictly separated boxes: any intersection of the two polygons is empty, so
 * every clipped overlap area between them is exactly zero.
 */
export const separatedBoxes = (a: ChartBox, b: ChartBox): boolean =>
	a.maxU < b.minU || b.maxU < a.minU || a.maxV < b.minV || b.maxV < a.minV;

/**
 * Where a point lies against triangles of six coordinates each: clear of every edge inside one
 * (1), clear outside them all (-1), or near an edge, where only an exact ownership test decides (0).
 */
export function trianglesSide(chart: ArrayLike<number>, pu: number, pv: number): 1 | 0 | -1 {
	const eps = 1e-10;
	let near = false;
	for (let at = 0; at < chart.length; at += 6) {
		const au = chart[at]!;
		const av = chart[at + 1]!;
		const bu = chart[at + 2]!;
		const bv = chart[at + 3]!;
		const cu = chart[at + 4]!;
		const cv = chart[at + 5]!;
		const o1 = (bu - au) * (pv - av) - (bv - av) * (pu - au);
		const o2 = (cu - bu) * (pv - bv) - (cv - bv) * (pu - bu);
		const o3 = (au - cu) * (pv - cv) - (av - cv) * (pu - cu);
		if ((o1 > eps && o2 > eps && o3 > eps) || (o1 < -eps && o2 < -eps && o3 < -eps)) return 1;
		near ||= (o1 >= -eps && o2 >= -eps && o3 >= -eps) || (o1 <= eps && o2 <= eps && o3 <= eps);
	}
	return near ? 0 : -1;
}
