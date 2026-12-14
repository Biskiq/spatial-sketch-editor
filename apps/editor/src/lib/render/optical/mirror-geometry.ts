/**
 * G2 · planar mirror geometry, independent of the renderer.
 *
 * A mirror pass is a second view reflected about the **actual evaluated plane**:
 * the plane is fitted to the receiver's world triangles, the virtual camera is
 * the evaluated camera reflected about that plane, and only the half-space the
 * real world occupies is drawn. The module keeps the mathematics free of Three
 * so the shader twin, the worker and the qualification probe can share it.
 *
 * Plane convention: `normal · x + constant = 0`. The normal is unit length and
 * points toward the side the real camera occupies, so `signedDistance > 0` is
 * "in front of the mirror" and is exactly the half-space a mirror draw keeps.
 */

export type Vec3 = [number, number, number];
export type Plane = { readonly normal: Vec3; readonly constant: number };

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

export function unit(a: Vec3): Vec3 | null {
	const l = length(a);
	return l > 0 && Number.isFinite(l) ? [a[0] / l, a[1] / l, a[2] / l] : null;
}

/** A plane through `point` with outward `normal`. */
export function planeThrough(point: Vec3, normal: Vec3): Plane | null {
	const n = unit(normal);
	if (!n) return null;
	return { normal: n, constant: -dot(n, point) };
}

/** The plane through three non-collinear points, oriented by their winding. */
export function planeFromTriangle(a: Vec3, b: Vec3, c: Vec3): Plane | null {
	const n = unit(cross(sub(b, a), sub(c, a)));
	return n ? planeThrough(a, n) : null;
}

/** Flip a plane's side, keeping the same set of points on it. */
export function flipPlane(plane: Plane): Plane {
	return { normal: mul(plane.normal, -1), constant: -plane.constant };
}

/** Oriented distance; positive is the side `plane.normal` points toward. */
export const signedDistance = (plane: Plane, point: Vec3): number =>
	dot(plane.normal, point) + plane.constant;

/** Reflect a point about the plane. */
export function reflectPoint(plane: Plane, point: Vec3): Vec3 {
	return sub(point, mul(plane.normal, 2 * signedDistance(plane, point)));
}

/** Reflect a direction (no translation). */
export function reflectDirection(plane: Plane, direction: Vec3): Vec3 {
	return sub(direction, mul(plane.normal, 2 * dot(plane.normal, direction)));
}

/**
 * The reflected view ray for a viewer and a surface point.
 *
 * This is the physical definition the mirror draw must reproduce: the pixel of
 * a mirror point shows the world along `reflect(view, normal)`. It is the
 * independent reference for the reflected camera and the probe, not the
 * implementation the draw uses.
 */
export function reflectedRay(plane: Plane, view: Vec3, point: Vec3): Vec3 | null {
	const direction = unit(sub(point, view));
	if (!direction) return null;
	const hit = dot(direction, plane.normal);
	if (hit >= 0) return null; // the viewer is not on the reflective side
	return reflectDirection(plane, direction);
}

/**
 * A camera pose reflected about a plane.
 *
 * The virtual camera looks along the reflected forward direction and uses the
 * reflected up vector. Building it from position, target and up (rather than
 * mirroring a matrix) keeps the basis right-handed, so front/back face tests and
 * the projection are the ordinary ones and no winding flip is needed. The image
 * is the mirror image a viewer sees, which is what a mirror is.
 */
export type CameraPose = {
	readonly position: Vec3;
	/** Unit view direction. */
	readonly forward: Vec3;
	/** Unit up vector. */
	readonly up: Vec3;
};

export function reflectCamera(plane: Plane, pose: CameraPose): CameraPose | null {
	const forward = unit(reflectDirection(plane, pose.forward));
	const up = unit(reflectDirection(plane, pose.up));
	if (!forward || !up) return null;
	return {
		position: reflectPoint(plane, pose.position),
		forward,
		up,
	};
}

/**
 * A mirror camera is usable only when it is on the far side of the plane and its
 * near plane does not cross the mirror: otherwise the clipped world would be
 * behind the virtual near plane. `near` is the evaluated camera's near distance.
 */
export function mirrorCameraUsable(plane: Plane, pose: CameraPose, near: number): boolean {
	const reflected = reflectCamera(plane, pose);
	if (!reflected) return false;
	if (!(near > 0) || !Number.isFinite(near)) return false;
	// The real camera must be in front of the mirror, and its reflection behind.
	if (!(signedDistance(plane, pose.position) > near)) return false;
	return signedDistance(plane, reflected.position) < -near;
}

/** The half-space a mirror draw keeps: the world in front of the plane. */
export function mirrorClipPlane(plane: Plane): Plane {
	return plane;
}

/** A coplanarity report for one world triangle. */
export type PlaneFit = {
	readonly plane: Plane;
	/** Total world area of every accepted triangle, m². */
	readonly area: number;
	/** Largest distance of any vertex from the fitted plane, m. */
	readonly deviation: number;
	/** Largest angle between a triangle normal and the plane normal, radians. */
	readonly normalDeviation: number;
};

/** The single dominant planar mirror's qualification floors. */
export const MIRROR_MAX_ROUGHNESS = 0.05;
export const MIRROR_MIN_METALNESS = 0.5;
export const MIRROR_COPLANARITY_METRES = 1e-3;
export const MIRROR_NORMAL_TOLERANCE = 1e-4;
export const MIRROR_MIN_AREA = 1e-6;

/**
 * Fit the plane of one evaluated mesh and verify it is a single planar sheet.
 *
 * `positions` are world-space XYZ triples. `triangles` are vertex indices, three
 * per triangle. A mesh that is bent, folded, degenerate or too small returns
 * `null`: it is never approximated by its first triangle, because a mirror draw
 * about the wrong plane is a wrong image, not a cheaper one.
 */
export function fitPlanarMirror(
	positions: readonly number[],
	triangles: readonly number[],
	tolerance = MIRROR_COPLANARITY_METRES,
	normalTolerance = MIRROR_NORMAL_TOLERANCE,
): PlaneFit | null {
	if (triangles.length < 3 || triangles.length % 3 !== 0) return null;
	const pointAt = (index: number): Vec3 | null => {
		const o = index * 3;
		const p: Vec3 = [positions[o] ?? NaN, positions[o + 1] ?? NaN, positions[o + 2] ?? NaN];
		return p.every(Number.isFinite) ? p : null;
	};
	let plane: Plane | null = null;
	let area = 0;
	let deviation = 0;
	let normalDeviation = 0;
	for (let t = 0; t < triangles.length; t += 3) {
		const a = pointAt(triangles[t]!);
		const b = pointAt(triangles[t + 1]!);
		const c = pointAt(triangles[t + 2]!);
		if (!a || !b || !c) return null;
		const triangleNormal = unit(cross(sub(b, a), sub(c, a)));
		if (!triangleNormal) return null;
		const triangleArea = length(cross(sub(b, a), sub(c, a))) / 2;
		if (!(triangleArea > 0)) return null;
		const candidate = planeThrough(a, triangleNormal);
		if (!candidate) return null;
		if (plane === null) {
			plane = candidate;
		} else {
			const agreement = Math.abs(dot(plane.normal, candidate.normal));
			normalDeviation = Math.max(normalDeviation, Math.acos(Math.min(1, agreement)));
		}
		area += triangleArea;
		for (const point of [a, b, c])
			deviation = Math.max(deviation, Math.abs(signedDistance(plane, point)));
	}
	if (plane === null || !(area >= MIRROR_MIN_AREA)) return null;
	if (deviation > tolerance || normalDeviation > normalTolerance) return null;
	return { plane, area, deviation, normalDeviation };
}

/** Oriented plane with its normal toward `viewer`; `null` if the viewer is on it. */
export function orientToward(plane: Plane, viewer: Vec3): Plane | null {
	const distance = signedDistance(plane, viewer);
	if (Math.abs(distance) < 1e-9) return null;
	return distance > 0 ? plane : flipPlane(plane);
}

/**
 * The screen displacement between a mirror point's own projection and the
 * projection of its independently reflected world hit, in pixels.
 *
 * This is the mirror depth/parallax witness: on a planar mirror a point and the
 * reflected image of anything along its reflected ray project to the same pixel,
 * so the deterministic secondary view must agree with the physical ray. The
 * caller supplies both projections (NDC) and the drawing-buffer size.
 */
export function mirrorPixelDisplacement(
	ndc: readonly [number, number],
	ndcReference: readonly [number, number],
	size: readonly [number, number],
): number {
	const dx = ((ndc[0] - ndcReference[0]) * size[0]) / 2;
	const dy = ((ndc[1] - ndcReference[1]) * size[1]) / 2;
	return Math.hypot(dx, dy);
}
