/// <reference path="./earcut.d.ts" />
/** The one earcut acceptance rule for an outer ring. */
import earcut from 'earcut';
import { orient2dExact } from './predicates';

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
