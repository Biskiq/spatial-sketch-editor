/// <reference path="./earcut.d.ts" />
/**
 * The one earcut acceptance rule for an outer ring, and the conforming cap
 * triangulation used once a profile carries holes.
 *
 * `earcut` triangulates a ring with holes; it is not a mesh generator. It may
 * drop a collinear boundary vertex, and it may leave a cap edge passing through
 * a retained vertex of another loop. Either would leave a T-junction where the
 * cap meets a side run. This module therefore accepts the triangulator's
 * triangles only after explicitly subdividing every edge at the retained
 * vertices that lie on it. The source loops remain the boundary reference, so
 * the cap's boundary chain and each loop's own side run use the identical
 * vertex sequence.
 */
import earcut from 'earcut';
import { orient2dExact } from './predicates';

/** One contiguous evaluated ring: the outer outline or one hole. */
export type CapLoop = {
	readonly pointStart: number;
	readonly pointCount: number;
};

/** The one earcut acceptance rule for an outer ring. */
export function triangulate(points: Float64Array): Uint32Array | null {
	const count = points.length / 2;
	let raw: number[];
	try {
		raw = earcut(points, undefined, 2);
	} catch {
		return null;
	}
	if (raw.length !== (count - 2) * 3) return null;
	const triangles = new Uint32Array(raw.length);
	for (let index = 0; index < raw.length; index += 3) {
		const a = raw[index]!;
		const b = raw[index + 1]!;
		const c = raw[index + 2]!;
		if (
			!Number.isInteger(a) ||
			!Number.isInteger(b) ||
			!Number.isInteger(c) ||
			a < 0 ||
			b < 0 ||
			c < 0 ||
			a >= count ||
			b >= count ||
			c >= count ||
			a === b ||
			b === c ||
			a === c
		) {
			return null;
		}
		const orientation = orient2dExact(
			points[a * 2]!,
			points[a * 2 + 1]!,
			points[b * 2]!,
			points[b * 2 + 1]!,
			points[c * 2]!,
			points[c * 2 + 1]!,
		);
		// Earcut must return the ring's own counter-clockwise orientation. A
		// negative or zero triangle is not repaired here: the profile refuses as
		// self-intersecting, so every accepted body has one canonical triangulation.
		if (orientation <= 0) return null;
		triangles[index] = a;
		triangles[index + 1] = b;
		triangles[index + 2] = c;
	}
	return triangles;
}

/**
 * Triangulate the combined rings and conform the cap to every retained vertex.
 *
 * The triangulator's triangle count is not a validity claim: a collinear
 * boundary vertex may be missing entirely, and an interior diagonal may pass
 * through another loop's vertex. Both are repaired here by splitting the
 * triangle at that retained point, using the point's source-plane position.
 * A point that is not on any triangle edge cannot be reinserted without
 * changing the region, so it is reported instead of repaired.
 */
export type PiercedCapResult =
	| { readonly kind: 'cap'; readonly triangles: Uint32Array }
	/** Earcut output was malformed, empty or clockwise: the rings are invalid. */
	| { readonly kind: 'degenerate' }
	/** A retained vertex could not be placed on the cap; `-1` means unknown. */
	| { readonly kind: 'unconformed'; readonly pointIndex: number };

export function triangulatePiercedCap(
	points: Float64Array,
	loops: readonly CapLoop[],
): PiercedCapResult {
	const count = points.length / 2;
	const holeIndices = loops.slice(1).map((loop) => loop.pointStart);
	let raw: number[];
	try {
		raw = earcut(points, holeIndices, 2);
	} catch {
		return { kind: 'degenerate' };
	}
	if (raw.length === 0 || raw.length % 3 !== 0) return { kind: 'degenerate' };
	let triangles: (readonly [number, number, number])[] = [];
	for (let index = 0; index < raw.length; index += 3) {
		const triangle = checkedTriangle(points, raw[index]!, raw[index + 1]!, raw[index + 2]!);
		if (triangle === null) return { kind: 'degenerate' };
		triangles.push(triangle);
	}

	const edgeCache = new EdgeInteriorPoints(points);
	const passLimit = Math.max(8, count * 2);
	let converged = false;
	for (let pass = 0; pass < passLimit; pass += 1) {
		let changed = false;
		const next: (readonly [number, number, number])[] = [];
		for (const triangle of triangles) {
			const split = splitFirstConformingEdge(points, triangle, edgeCache);
			if (split === null) {
				return { kind: 'unconformed', pointIndex: edgeCache.failedPoint(triangle) };
			}
			if (split.length === 0) {
				next.push(triangle);
				continue;
			}
			changed = true;
			next.push(...split);
		}
		triangles = next;
		if (triangles.length > count * 3) return { kind: 'unconformed', pointIndex: -1 };
		if (!changed) {
			converged = true;
			break;
		}
	}
	if (!converged) return { kind: 'unconformed', pointIndex: -1 };

	const used = new Uint8Array(count);
	for (const triangle of triangles) {
		used[triangle[0]] = 1;
		used[triangle[1]] = 1;
		used[triangle[2]] = 1;
	}
	for (let index = 0; index < count; index += 1) {
		// A retained vertex that is not a cap vertex is a cap gap: the region it
		// bounds was never triangulated.
		if (used[index] === 0) return { kind: 'unconformed', pointIndex: index };
	}

	const result = new Uint32Array(triangles.length * 3);
	for (let index = 0; index < triangles.length; index += 1) {
		const triangle = triangles[index]!;
		result[index * 3] = triangle[0];
		result[index * 3 + 1] = triangle[1];
		result[index * 3 + 2] = triangle[2];
	}
	return { kind: 'cap', triangles: result };
}

function checkedTriangle(
	points: Float64Array,
	a: number,
	b: number,
	c: number,
): readonly [number, number, number] | null {
	const count = points.length / 2;
	if (
		!Number.isInteger(a) ||
		!Number.isInteger(b) ||
		!Number.isInteger(c) ||
		a < 0 ||
		b < 0 ||
		c < 0 ||
		a >= count ||
		b >= count ||
		c >= count ||
		a === b ||
		b === c ||
		a === c
	) {
		return null;
	}
	const orientation = orient2dExact(
		points[a * 2]!,
		points[a * 2 + 1]!,
		points[b * 2]!,
		points[b * 2 + 1]!,
		points[c * 2]!,
		points[c * 2 + 1]!,
	);
	if (orientation <= 0) return null;
	return [a, b, c];
}

/**
 * Split one triangle at every retained vertex on its first subdivided edge.
 *
 * The fan is taken from the opposite vertex, which is strictly off the edge's
 * line, so every sub-triangle is non-degenerate even when several retained
 * points are collinear on that edge. Points on the triangle's other two edges
 * stay in the fan's end triangles and are split on a later pass.
 */
function splitFirstConformingEdge(
	points: Float64Array,
	triangle: readonly [number, number, number],
	edgeCache: EdgeInteriorPoints,
): (readonly [number, number, number])[] | null {
	for (let edge = 0; edge < 3; edge += 1) {
		const a = triangle[edge]!;
		const b = triangle[(edge + 1) % 3]!;
		const opposite = triangle[(edge + 2) % 3]!;
		const interior = edgeCache.pointsOn(a, b);
		if (interior.length === 0) continue;
		const fan: (readonly [number, number, number])[] = [];
		let start = a;
		for (const point of interior) {
			const part = checkedTriangle(points, start, point, opposite);
			if (part === null) return null;
			fan.push(part);
			start = point;
		}
		const last = checkedTriangle(points, start, b, opposite);
		if (last === null) return null;
		fan.push(last);
		return fan;
	}
	return [];
}

/**
 * Retained vertices lying strictly inside one triangle edge.
 *
 * Points are indexed by u once; each edge only tests the points inside its
 * coordinate range. The exact predicate decides the line and the coordinate
 * interval decides the open segment, so no tolerance enters the rule.
 */
class EdgeInteriorPoints {
	private readonly count: number;
	private readonly order: Int32Array;
	private readonly cache = new Map<string, readonly number[]>();

	constructor(private readonly points: Float64Array) {
		this.count = points.length / 2;
		const order = Array.from({ length: this.count }, (_, index) => index);
		order.sort((left, right) => this.u(left) - this.u(right) || this.v(left) - this.v(right));
		this.order = Int32Array.from(order);
	}

	failedPoint(triangle: readonly [number, number, number]): number {
		for (let edge = 0; edge < 3; edge += 1) {
			const interior = this.pointsOn(triangle[edge]!, triangle[(edge + 1) % 3]!);
			if (interior.length > 0) return interior[0]!;
		}
		return -1;
	}

	pointsOn(a: number, b: number): readonly number[] {
		const canonical = a < b ? [a, b] : [b, a];
		const key = `${canonical[0]}:${canonical[1]}`;
		let list = this.cache.get(key);
		if (list === undefined) {
			list = this.collect(canonical[0]!, canonical[1]!);
			this.cache.set(key, list);
		}
		return a < b ? list : [...list].reverse();
	}

	private collect(a: number, b: number): readonly number[] {
		const aU = this.u(a);
		const bU = this.u(b);
		const aV = this.v(a);
		const bV = this.v(b);
		const minU = Math.min(aU, bU);
		const maxU = Math.max(aU, bU);
		const minV = Math.min(aV, bV);
		const maxV = Math.max(aV, bV);
		const start = this.lowerBound(minU);
		const interior: number[] = [];
		for (let position = start; position < this.count; position += 1) {
			const index = this.order[position]!;
			const u = this.u(index);
			if (u > maxU) break;
			if (index === a || index === b) continue;
			const v = this.v(index);
			if (v < minV || v > maxV) continue;
			if (orient2dExact(aU, aV, bU, bV, u, v) !== 0) continue;
			interior.push(index);
		}
		const useU = aU !== bU;
		interior.sort((left, right) =>
			useU ? this.u(left) - this.u(right) : this.v(left) - this.v(right),
		);
		return interior;
	}

	private lowerBound(value: number): number {
		let low = 0;
		let high = this.count;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (this.u(this.order[middle]!) < value) low = middle + 1;
			else high = middle;
		}
		return low;
	}

	private u(index: number): number {
		return this.points[index * 2]!;
	}

	private v(index: number): number {
		return this.points[index * 2 + 1]!;
	}
}
