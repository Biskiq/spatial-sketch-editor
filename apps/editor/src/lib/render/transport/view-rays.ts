/** G3 · the camera of a view tile and its primary rays. */
import type { Vec3 } from '../atmosphere/types';

export type TraceView = {
	/** Identity of the camera pose, projection and size this tile is for. */
	key: string;
	width: number;
	height: number;
	/** Column-major `camera.projectionMatrixInverse`. */
	inverseProjection: readonly number[];
	/** Column-major `camera.matrixWorld`. */
	world: readonly number[];
};

function transformPoint(m: readonly number[], x: number, y: number, z: number): Vec3 {
	const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
	return [
		(m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w,
		(m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w,
		(m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) / w,
	];
}

/** The primary ray through normalized device coordinates (perspective views). */
export function primaryRay(view: TraceView, ndcX: number, ndcY: number) {
	// Two depths inside both [0, 1] and [−1, 1] clip conventions.
	const a = transformPoint(view.world, ...transformPoint(view.inverseProjection, ndcX, ndcY, 0.25));
	const b = transformPoint(view.world, ...transformPoint(view.inverseProjection, ndcX, ndcY, 0.75));
	const origin: Vec3 = [view.world[12]!, view.world[13]!, view.world[14]!];
	const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	const l = Math.hypot(d[0], d[1], d[2]);
	return { origin, direction: [d[0] / l, d[1] / l, d[2] / l] as Vec3 };
}
