/**
 * Small chart-space helpers shared by the S1 surface correspondence readers.
 *
 * Everything is plain numbers: 2-D chart points, triangles and convex clipping.
 * Nothing here reconstructs identity; callers already know which role a chart
 * triangle belongs to and use these only to measure and locate within it.
 */
export type Chart2 = readonly [number, number];
export type Chart3 = readonly [number, number, number];

/** Twice the signed area of `abc`. */
export function orient(a: Chart2, b: Chart2, c: Chart2): number {
	return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/** A local evaluated position in metres. */
export type ChartVec3 = readonly [number, number, number];

/**
 * First derivatives of a linear chart triangle: positions `p` against chart
 * coordinates `c`, so `P(c) = p0 + J (c − c0)`. Null for a collapsed chart.
 *
 * The same routine serves every chart family, so an extrusion's
 * `(segment, height)` and a revolution's `(meridian, angle)` are measured by
 * exactly one implementation.
 */
export function chartJacobian(
	p: readonly [ChartVec3, ChartVec3, ChartVec3],
	c: readonly [Chart2, Chart2, Chart2],
): { dPda: ChartVec3; dPdb: ChartVec3 } | null {
	const e1: ChartVec3 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
	const e2: ChartVec3 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
	const da1 = c[1][0] - c[0][0];
	const db1 = c[1][1] - c[0][1];
	const da2 = c[2][0] - c[0][0];
	const db2 = c[2][1] - c[0][1];
	const det = da1 * db2 - da2 * db1;
	if (!(Math.abs(det) > 1e-300)) return null;
	const dPda: ChartVec3 = [
		(e1[0] * db2 - e2[0] * db1) / det,
		(e1[1] * db2 - e2[1] * db1) / det,
		(e1[2] * db2 - e2[2] * db1) / det,
	];
	const dPdb: ChartVec3 = [
		(e2[0] * da1 - e1[0] * da2) / det,
		(e2[1] * da1 - e1[1] * da2) / det,
		(e2[2] * da1 - e1[2] * da2) / det,
	];
	return { dPda, dPdb };
}

/**
 * Barycentric weights of `p` in the chart triangle `abc`, weighting `(a, b, c)`
 * in that order. Null for a degenerate triangle.
 */
export function chartBarycentric(
	p: Chart2,
	a: Chart2,
	b: Chart2,
	c: Chart2,
): [number, number, number] | null {
	const area = orient(a, b, c);
	if (!(Math.abs(area) > 1e-300) || !Number.isFinite(area)) return null;
	const wa = orient(p, b, c) / area;
	const wb = orient(a, p, c) / area;
	return [wa, wb, 1 - wa - wb];
}

/** Signed polygon area (positive counter-clockwise). */
export function polygonArea(ring: readonly Chart2[]): number {
	let total = 0;
	for (let index = 0; index < ring.length; index += 1) {
		const a = ring[index]!;
		const b = ring[(index + 1) % ring.length]!;
		total += a[0] * b[1] - b[0] * a[1];
	}
	return total / 2;
}

/**
 * Even–odd point containment with an explicit boundary band. A point within
 * `tolerance` of an edge counts as inside, so an unchanged boundary keeps its
 * edge limits; anything farther out is outside.
 */
export function ringContains(ring: readonly Chart2[], p: Chart2, tolerance: number): boolean {
	let inside = false;
	for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
		const a = ring[index]!;
		const b = ring[previous]!;
		if (segmentDistance(p, a, b) <= tolerance) return true;
		if (a[1] > p[1] !== b[1] > p[1]) {
			const x = ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0];
			if (p[0] < x) inside = !inside;
		}
	}
	return inside;
}

/** Strict interior with the same band: a point on or near the edge is not inside. */
export function ringStrictlyContains(
	ring: readonly Chart2[],
	p: Chart2,
	tolerance: number,
): boolean {
	for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
		if (segmentDistance(p, ring[index]!, ring[previous]!) <= tolerance) return false;
	}
	return ringContains(ring, p, 0);
}

export function segmentDistance(p: Chart2, a: Chart2, b: Chart2): number {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const length = dx * dx + dy * dy;
	const t =
		length > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length)) : 0;
	const ex = p[0] - a[0] - t * dx;
	const ey = p[1] - a[1] - t * dy;
	return Math.sqrt(ex * ex + ey * ey);
}

/** Sutherland–Hodgman clip of a convex polygon by a counter-clockwise convex clip. */
export function clipConvex(subject: readonly Chart2[], clip: readonly Chart2[]): Chart2[] {
	let output: Chart2[] = subject.slice();
	for (let index = 0; index < clip.length && output.length > 0; index += 1) {
		const a = clip[index]!;
		const b = clip[(index + 1) % clip.length]!;
		const input = output;
		output = [];
		for (let k = 0; k < input.length; k += 1) {
			const current = input[k]!;
			const previous = input[(k + input.length - 1) % input.length]!;
			const currentIn = orient(a, b, current) >= 0;
			const previousIn = orient(a, b, previous) >= 0;
			if (currentIn !== previousIn) output.push(intersect(previous, current, a, b));
			if (currentIn) output.push(current);
		}
	}
	return output;
}

function intersect(p: Chart2, q: Chart2, a: Chart2, b: Chart2): Chart2 {
	const op = orient(a, b, p);
	const oq = orient(a, b, q);
	const t = op / (op - oq);
	return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
}

/** Counter-clockwise copy of a triangle. */
export function ccw(triangle: readonly [Chart2, Chart2, Chart2]): [Chart2, Chart2, Chart2] {
	return orient(triangle[0], triangle[1], triangle[2]) >= 0
		? [triangle[0], triangle[1], triangle[2]]
		: [triangle[0], triangle[2], triangle[1]];
}

type Box = { minX: number; minY: number; maxX: number; maxY: number };

function boxOf(points: readonly Chart2[]): Box {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const [x, y] of points) {
		minX = Math.min(minX, x);
		minY = Math.min(minY, y);
		maxX = Math.max(maxX, x);
		maxY = Math.max(maxY, y);
	}
	return { minX, minY, maxX, maxY };
}

/**
 * Overlap area and pieces of two chart triangle sets. Each set is a disjoint
 * cover of one domain (holes are simply absent), so the clipped areas add up
 * to a conservative area of the intersection.
 */
export function triangleSetOverlap(
	left: readonly (readonly [Chart2, Chart2, Chart2])[],
	right: readonly (readonly [Chart2, Chart2, Chart2])[],
): { area: number; pieces: Chart2[][] } {
	const rightBoxes = right.map((triangle) => ({ triangle: ccw(triangle), box: boxOf(triangle) }));
	let area = 0;
	const pieces: Chart2[][] = [];
	for (const triangle of left) {
		const subject = ccw(triangle);
		const box = boxOf(subject);
		for (const other of rightBoxes) {
			if (
				other.box.minX > box.maxX ||
				other.box.maxX < box.minX ||
				other.box.minY > box.maxY ||
				other.box.maxY < box.minY
			)
				continue;
			const piece = clipConvex(subject, other.triangle);
			if (piece.length < 3) continue;
			const pieceArea = polygonArea(piece);
			if (!(pieceArea > 0)) continue;
			area += pieceArea;
			pieces.push(piece);
		}
	}
	return { area, pieces };
}
