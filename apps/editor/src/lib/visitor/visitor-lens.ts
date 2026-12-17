/**
 * X2 Preview Camera facts for the presentation lens and the neutral orbit
 * framing. The lens never solves a pose or touches optical products.
 */
import type { LayoutBounds3 } from '@portfolio/layout-core/geometry';
import type { LensCameraSample } from '$lib/render/presentation/optics/thin-lens';

type Point3 = { readonly x: number; readonly y: number; readonly z: number };
type Target3 = Point3 | readonly [number, number, number];

export type VisitorLensPublisher = {
	publish(position: Point3, target: Point3, fov: number, near: number, far: number): void;
	publishNeutral(
		position: Point3,
		target: readonly [number, number, number],
		fov: number,
		near: number,
		far: number,
	): void;
};

function targetComponents(target: Target3): readonly [number, number, number] {
	if (Array.isArray(target)) return target as readonly [number, number, number];
	const point = target as Point3;
	return [point.x, point.y, point.z];
}

export type VisitorCameraPose = {
	readonly position: { readonly x: number; readonly y: number; readonly z: number };
	readonly quaternion: {
		readonly x: number;
		readonly y: number;
		readonly z: number;
		readonly w: number;
	};
	readonly fov: number;
};

/** Request one frame only when the realized Camera pose or FOV moved. */
export function createCameraPoseTracker(
	invalidate: () => void,
): (camera: VisitorCameraPose | undefined) => void {
	const last = [
		Number.NaN,
		Number.NaN,
		Number.NaN,
		Number.NaN,
		Number.NaN,
		Number.NaN,
		Number.NaN,
		Number.NaN,
	];
	return (camera) => {
		if (camera === undefined) return;
		const { position, quaternion, fov } = camera;
		if (
			position.x === last[0] &&
			position.y === last[1] &&
			position.z === last[2] &&
			quaternion.x === last[3] &&
			quaternion.y === last[4] &&
			quaternion.z === last[5] &&
			quaternion.w === last[6] &&
			fov === last[7]
		) {
			return;
		}
		last[0] = position.x;
		last[1] = position.y;
		last[2] = position.z;
		last[3] = quaternion.x;
		last[4] = quaternion.y;
		last[5] = quaternion.z;
		last[6] = quaternion.w;
		last[7] = fov;
		invalidate();
	};
}

/** Apply the evaluated camera sample and publish its lens facts. */
export function writeVisitorCameraSample(
	camera:
		| {
				position: {
					copy(point: Point3): void;
					readonly x: number;
					readonly y: number;
					readonly z: number;
				};
				lookAt(target: Point3): void;
				fov: number;
				near: number;
				far: number;
				updateProjectionMatrix(): void;
				quaternion: {
					readonly x: number;
					readonly y: number;
					readonly z: number;
					readonly w: number;
				};
		  }
		| undefined,
	sample: { readonly position: Point3; readonly target: Point3; readonly fov: number },
	fovEpsilon: number,
	publisher: VisitorLensPublisher,
	requestFrame: (camera: VisitorCameraPose | undefined) => void,
): void {
	if (camera === undefined) return;
	camera.position.copy(sample.position);
	camera.lookAt(sample.target);
	if (Math.abs(camera.fov - sample.fov) > fovEpsilon) {
		camera.fov = sample.fov;
		camera.updateProjectionMatrix();
	}
	publisher.publish(sample.position, sample.target, sample.fov, camera.near, camera.far);
	requestFrame(camera);
}

export function createVisitorLensPublisher(
	onLens?: (lens: LensCameraSample | null) => void,
): VisitorLensPublisher {
	let lensKey = '';
	const emit = (
		position: Point3,
		target: Target3,
		fov: number,
		near: number,
		far: number,
	): void => {
		const [tx, ty, tz] = targetComponents(target);
		const focusDistanceMeters = Math.hypot(position.x - tx, position.y - ty, position.z - tz);
		const key = `${fov}|${focusDistanceMeters}|${near}|${far}`;
		if (key === lensKey) return;
		lensKey = key;
		onLens?.({
			projection: 'perspective',
			verticalFovDegrees: fov,
			focusDistanceMeters,
			nearMeters: near,
			farMeters: far,
		});
	};
	return {
		publish: emit,
		publishNeutral(position, target, fov, near, far) {
			emit(position, target, fov, near, far);
		},
	};
}

export function neutralCameraFrame(bounds: LayoutBounds3 | null): {
	position: [number, number, number];
	target: [number, number, number];
} {
	if (!bounds) {
		return {
			position: [0, 8, 12],
			target: [0, 1, 0],
		};
	}
	const center: [number, number, number] = [
		(bounds.min[0] + bounds.max[0]) / 2,
		(bounds.min[1] + bounds.max[1]) / 2,
		(bounds.min[2] + bounds.max[2]) / 2,
	];
	const size: [number, number, number] = [
		bounds.max[0] - bounds.min[0],
		bounds.max[1] - bounds.min[1],
		bounds.max[2] - bounds.min[2],
	];
	const radius = Math.max(size[0], size[1], size[2], 2);
	return {
		position: [center[0] + radius * 0.6, center[1] + radius * 0.7, center[2] + radius * 0.9],
		target: center,
	};
}
