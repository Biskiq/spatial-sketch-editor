import { Box3, Ray, Vector3 } from 'three';

/** Conservative slab interval. Zero direction components never divide zero by zero. */
export function boxEntry(box: Box3, ray: Ray, near: number, far: number): number {
	const { origin, direction } = ray;
	const { min, max } = box;
	for (let axis = 0; axis < 3; axis++) {
		const o = axis === 0 ? origin.x : axis === 1 ? origin.y : origin.z;
		const d = axis === 0 ? direction.x : axis === 1 ? direction.y : direction.z;
		const lo = axis === 0 ? min.x : axis === 1 ? min.y : min.z;
		const hi = axis === 0 ? max.x : axis === 1 ? max.y : max.z;
		const pad = 16 * Number.EPSILON * Math.max(1, Math.abs(lo), Math.abs(hi), Math.abs(o));
		if (d === 0) {
			if (o < lo - pad || o > hi + pad) return Infinity;
			continue;
		}
		const a = (lo - pad - o) / d;
		const b = (hi + pad - o) / d;
		near = Math.max(near, Math.min(a, b));
		far = Math.min(far, Math.max(a, b));
		if (near > far) return Infinity;
	}
	return near;
}

/**
 * What a walk over many boxes, kept as six numbers each, needs of `boxEntry`: a margin that covers
 * any box within `reach` of the origin, and divisors that are never zero. The slabs are then
 * `(min - margin - o) * inverse` and `(max + margin - o) * inverse`.
 */
export const slabMargin = (reach: number, o: number) =>
	16 * Number.EPSILON * Math.max(1, reach, Math.abs(o));
/** Along an axis the ray does not move on, a slab holds all of it or nothing. */
export const slabInverse = (d: number) => (d === 0 ? 1e300 : 1 / d);

/** Largest distance from zero of any coordinate. */
export function slabReach(boxes: Float32Array | Float64Array, stride: number): number {
	let reach = 0;
	for (let at = 0; at < boxes.length; at += stride)
		for (let i = at; i < at + 6; i++) reach = Math.max(reach, Math.abs(boxes[i]!));
	return reach;
}

export function boxArea({ min, max }: Box3): number {
	if (max.x < min.x) return 0;
	const x = max.x - min.x;
	const y = max.y - min.y;
	const z = max.z - min.z;
	return x * y + y * z + z * x;
}

export function finiteBounds(box: Box3) {
	return !box.isEmpty() && [...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite);
}

/** `v.toArray()` fills an empty array one number after another, which costs more than a ray's walk. */
export const tuple = ({ x, y, z }: Vector3): [number, number, number] => [x, y, z];

export function normalized(v: Vector3): Vector3 | null {
	const length = Math.hypot(v.x, v.y, v.z);
	return length > 0 && Number.isFinite(length) ? v.divideScalar(length) : null;
}
