/**
 * X1 · a pure pinhole projection for mark measurements.
 *
 * Qualification needs the **actual** screen error of a surviving mark, not a
 * claim about chart coordinates. This is a perspective camera with the repo's
 * Camera convention: vertical field of view in degrees, eye/target/up, a
 * top-left pixel origin and `+y` down. The style spec test cross-checks it
 * against `THREE.PerspectiveCamera`, so a residual in pixels is comparable with
 * what the renderer draws.
 */
export type StyleVec3 = readonly [number, number, number];

export type StyleCamera = {
	readonly eye: StyleVec3;
	readonly target: StyleVec3;
	readonly up: StyleVec3;
	readonly fovDegrees: number;
	readonly width: number;
	readonly height: number;
};

export type StyleProjection = {
	readonly x: number;
	readonly y: number;
	/** Distance along the view axis, in metres. Positive in front. */
	readonly depth: number;
	readonly insideFrame: boolean;
};

const dot = (a: StyleVec3, b: StyleVec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const cross = (a: StyleVec3, b: StyleVec3): StyleVec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];

function normalize(v: StyleVec3): StyleVec3 | null {
	const length = Math.hypot(v[0], v[1], v[2]);
	return length > 1e-12 && Number.isFinite(length)
		? [v[0] / length, v[1] / length, v[2] / length]
		: null;
}

/** Project one world point; null when it is at or behind the view plane. */
export function projectStylePoint(camera: StyleCamera, point: StyleVec3): StyleProjection | null {
	const forward = normalize([
		camera.target[0] - camera.eye[0],
		camera.target[1] - camera.eye[1],
		camera.target[2] - camera.eye[2],
	]);
	if (forward === null) return null;
	const right = normalize(cross(forward, camera.up));
	if (right === null) return null;
	const up = cross(right, forward);
	const relative: StyleVec3 = [
		point[0] - camera.eye[0],
		point[1] - camera.eye[1],
		point[2] - camera.eye[2],
	];
	const depth = dot(relative, forward);
	if (!(depth > 1e-4)) return null;
	const tan = Math.tan((camera.fovDegrees * Math.PI) / 360);
	const aspect = camera.width / camera.height;
	const ndcX = dot(relative, right) / (depth * tan * aspect);
	const ndcY = dot(relative, up) / (depth * tan);
	const x = (ndcX * 0.5 + 0.5) * camera.width;
	const y = (1 - (ndcY * 0.5 + 0.5)) * camera.height;
	return {
		x,
		y,
		depth,
		insideFrame: ndcX >= -1 && ndcX <= 1 && ndcY >= -1 && ndcY <= 1,
	};
}

export function pixelDistance(
	a: StyleProjection | null,
	b: StyleProjection | null,
): number | null {
	if (a === null || b === null) return null;
	return Math.hypot(a.x - b.x, a.y - b.y);
}
