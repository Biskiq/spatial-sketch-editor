/**
 * E3 receiver geometry and the forward aperture-beam test.
 *
 * The inverse operation asks where the Sun's centre must be so that the beam
 * through one selected covered point `a` of an architectural opening reaches an
 * authored receiver point `p`. Once a candidate Sun direction `s` exists, this
 * module answers the forward question: does the ray from `a` along `−s` meet
 * the intended finite receiver, and where?
 *
 * Directions use the LF4 convention: `s` points toward the Sun, so light travels
 * along `−s`. A receiver plane's `normal` is the outward normal of its receiving
 * side (toward the incoming light), matching the side the caller declares.
 *
 * Two finite receiver kinds are admitted:
 * - ordered rectangular planes, tested in order; a ray that meets a plane
 *   outside its extent passes on to the next;
 * - explicit triangles, for a nonplanar receiver, using the actual triangle
 *   intersection and its nearest positive hit.
 *
 * The module is pure: it has no Three, Scene, UI or cache. V1 supplies the
 * as-built triangles and visibility; this is only the authored receiver
 * projection.
 */

import type { Vec3 } from '../atmosphere/types';

/** A finite rectangular receiving plane. `u` and `v` are unit half-axes. */
export type ReceiverPlane = {
	/** A point on the plane, normally the authored receiver point. */
	readonly point: Vec3;
	/** Unit outward normal of the receiving side. */
	readonly normal: Vec3;
	/** Unit half-width axis; orthogonal to `normal` and `v`. */
	readonly u: Vec3;
	/** Unit half-height axis. */
	readonly v: Vec3;
	readonly halfWidth: number;
	readonly halfHeight: number;
	readonly label?: string;
};

export type Receiver =
	| { readonly kind: 'plane'; readonly plane: ReceiverPlane }
	| { readonly kind: 'planes'; readonly planes: readonly ReceiverPlane[] }
	| {
			readonly kind: 'triangles';
			readonly triangles: readonly (readonly [Vec3, Vec3, Vec3])[];
			/** Unit normal of the receiving side. */
			readonly normal: Vec3;
			readonly label?: string;
	  };

export type ProjectionMiss =
	| 'parallel-ray'
	| 'behind-plane'
	| 'outside-receiver'
	| 'behind-triangles'
	| 'no-triangle-hit';

export type Projection =
	| {
			readonly status: 'hit';
			/** Plane index for a plane receiver; null for triangles. */
			readonly planeIndex: number | null;
			/** World point reached by the beam from the aperture. */
			readonly point: Vec3;
			/** Aperture-to-hit distance, metres. */
			readonly distance: number;
			/** Distance from the authored receiver point, metres. */
			readonly missMeters: number;
			/** Unit plane or triangle normal at the hit. */
			readonly normal: Vec3;
			/** |dot(s, normal)|: the receiving-side incidence cosine. */
			readonly incidence: number;
	  }
	| {
			readonly status: 'miss';
			readonly reason: ProjectionMiss;
			/** A tested point where a plane was met outside its extent. */
			readonly nearest?: { readonly point: Vec3; readonly missMeters: number };
	  };

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const finite = (a: Vec3) => a.length === 3 && a.every(Number.isFinite);
const unit = (a: Vec3) => Math.abs(length(a) - 1) <= 1e-6;

function normalize(a: Vec3): Vec3 | null {
	const l = length(a);
	return l > 0 && Number.isFinite(l) ? scale(a, 1 / l) : null;
}

/** The receiver's declared receiving-side normal. */
export function receiverNormal(receiver: Receiver): Vec3 {
	return receiver.kind === 'triangles'
		? receiver.normal
		: receiver.kind === 'plane'
			? receiver.plane.normal
			: receiver.planes[0]!.normal;
}

/** The authored receiver point the inverse target uses. */
export function receiverPoint(receiver: Receiver): Vec3 {
	if (receiver.kind === 'triangles') {
		const triangle = receiver.triangles[0]!;
		return [
			(triangle[0][0] + triangle[1][0] + triangle[2][0]) / 3,
			(triangle[0][1] + triangle[1][1] + triangle[2][1]) / 3,
			(triangle[0][2] + triangle[1][2] + triangle[2][2]) / 3,
		];
	}
	return receiver.kind === 'plane' ? receiver.plane.point : receiver.planes[0]!.point;
}

/** Structural admission for a receiver; null when it is usable. */
export function receiverIssue(receiver: Receiver): string | null {
	if (receiver.kind === 'triangles') {
		if (!finite(receiver.normal) || !unit(receiver.normal)) return 'non-unit-receiver-normal';
		if (receiver.triangles.length === 0) return 'empty-triangle-receiver';
		if (receiver.triangles.length > 20_000) return 'triangle-receiver-too-large';
		for (const triangle of receiver.triangles) {
			for (const vertex of triangle) if (!finite(vertex)) return 'non-finite-receiver-vertex';
		}
		return null;
	}
	const planes = receiver.kind === 'plane' ? [receiver.plane] : receiver.planes;
	if (planes.length === 0) return 'empty-plane-receiver';
	if (planes.length > 32) return 'too-many-receiver-planes';
	for (const plane of planes) {
		if (!finite(plane.point) || !finite(plane.normal) || !finite(plane.u) || !finite(plane.v))
			return 'non-finite-receiver-plane';
		if (!unit(plane.normal)) return 'non-unit-receiver-normal';
		if (!unit(plane.u) || !unit(plane.v)) return 'non-unit-receiver-axis';
		if (Math.abs(dot(plane.u, plane.v)) > 1e-6) return 'non-orthogonal-receiver-axes';
		if (!(plane.halfWidth > 0) || !(plane.halfHeight > 0)) return 'degenerate-receiver-extent';
	}
	return null;
}

function insidePlane(plane: ReceiverPlane, hit: Vec3): boolean {
	const local = sub(hit, plane.point);
	return (
		Math.abs(dot(local, plane.u)) <= plane.halfWidth + 1e-9 &&
		Math.abs(dot(local, plane.v)) <= plane.halfHeight + 1e-9
	);
}

/** Möller–Trumbore, two-sided; returns the positive ray parameter or null. */
function triangleDistance(
	origin: Vec3,
	direction: Vec3,
	triangle: readonly [Vec3, Vec3, Vec3],
): number | null {
	const [a, b, c] = triangle;
	const edge1 = sub(b, a);
	const edge2 = sub(c, a);
	const p = cross(direction, edge2);
	const determinant = dot(edge1, p);
	if (Math.abs(determinant) <= 1e-14) return null;
	const inverse = 1 / determinant;
	const t = sub(origin, a);
	const u = dot(t, p) * inverse;
	if (u < -1e-9 || u > 1 + 1e-9) return null;
	const q = cross(t, edge1);
	const v = dot(direction, q) * inverse;
	if (v < -1e-9 || u + v > 1 + 1e-9) return null;
	const distance = dot(edge2, q) * inverse;
	return distance > 1e-9 ? distance : null;
}

/**
 * Project the aperture beam at Sun direction `s` from `a` along `−s` onto the
 * finite receiver. `target` is the authored receiver point used for the miss
 * distance; it normally equals the plane point.
 *
 * `s` must be a unit vector pointing toward the Sun. A plane is only met from
 * its receiving side (`dot(s, normal) > 0`); a negative or parallel ray is
 * refused with its distinct cause.
 */
export function projectApertureBeam(
	receiver: Receiver,
	aperture: Vec3,
	sunDirection: Vec3,
	target: Vec3,
): Projection {
	const s = normalize(sunDirection);
	if (!s) return { status: 'miss', reason: 'parallel-ray' };
	if (receiver.kind !== 'triangles') {
		const planes = receiver.kind === 'plane' ? [receiver.plane] : receiver.planes;
		let outside: { point: Vec3; missMeters: number } | undefined;
		let behind = false;
		let parallel = false;
		for (let index = 0; index < planes.length; index++) {
			const plane = planes[index]!;
			const denominator = dot(s, plane.normal);
			if (Math.abs(denominator) <= 1e-12) {
				parallel = true;
				continue;
			}
			// Light arrives on the receiving side: s and the outward normal agree.
			if (denominator <= 0) {
				behind = true;
				continue;
			}
			const tau = dot(sub(aperture, plane.point), plane.normal) / denominator;
			if (!(tau > 0)) {
				behind = true;
				continue;
			}
			const hit = sub(aperture, scale(s, tau));
			if (!insidePlane(plane, hit)) {
				const missMeters = length(sub(hit, target));
				if (!outside || missMeters < outside.missMeters) outside = { point: hit, missMeters };
				continue;
			}
			return {
				status: 'hit',
				planeIndex: index,
				point: hit,
				distance: tau,
				missMeters: length(sub(hit, target)),
				normal: plane.normal,
				incidence: denominator,
			};
		}
		if (outside) return { status: 'miss', reason: 'outside-receiver', nearest: outside };
		return {
			status: 'miss',
			reason: parallel ? 'parallel-ray' : behind ? 'behind-plane' : 'no-triangle-hit',
		};
	}
	const normal = receiver.normal;
	const incidence = dot(s, normal);
	if (incidence <= 0) return { status: 'miss', reason: 'behind-triangles' };
	let best: { distance: number; point: Vec3 } | null = null;
	for (const triangle of receiver.triangles) {
		const distance = triangleDistance(aperture, scale(s, -1), triangle);
		if (distance === null) continue;
		if (!best || distance < best.distance)
			best = { distance, point: sub(aperture, scale(s, distance)) };
	}
	if (!best) return { status: 'miss', reason: 'no-triangle-hit' };
	return {
		status: 'hit',
		planeIndex: null,
		point: best.point,
		distance: best.distance,
		missMeters: length(sub(best.point, target)),
		normal,
		incidence,
	};
}

/**
 * Diameter of the projected solar disc on the receiver, metres: `2 L tan α`
 * enlarged by the receiving-side incidence. This is the declared patch
 * tolerance E3 accepts within, beside the 1 cm floor.
 */
export function projectedDiscFootprint(
	distance: number,
	angularRadiusRadians: number,
	incidence: number,
): number {
	const tangent = Math.tan(Math.max(0, angularRadiusRadians));
	return (2 * distance * tangent) / Math.max(0.1, Math.abs(incidence));
}
