/**
 * G2 · one secondary view for the primary camera.
 *
 * The reflected camera is the evaluated camera reflected about the receiver's
 * actual plane, using the renderer's own NDC and depth convention, and clipped at
 * the receiver with an oblique near plane (Lengyel). Material clip planes would
 * need a pipeline rebuild inside the frame and would apply to shared materials;
 * the projection change touches only this pass.
 *
 * Every pass target is half-float RGBA with a depth buffer: the passes draw
 * ordinary scene geometry, and without depth a farther opaque object drawn after
 * a nearer one would overwrite it.
 */
import {
	HalfFloatType,
	LinearFilter,
	Plane as ThreePlane,
	Quaternion,
	RGBAFormat,
	RenderTarget,
	Vector3,
	Vector4,
	type Camera,
	type PerspectiveCamera,
} from 'three';
import {
	mirrorCameraUsable,
	reflectCamera,
	type CameraPose,
	type Plane,
	type Vec3,
} from './mirror-geometry';

export type ProjectionConvention = {
	readonly coordinateSystem: PerspectiveCamera['coordinateSystem'];
	readonly reversedDepth: boolean;
};

export type Target = { readonly target: RenderTarget; readonly size: [number, number] };

/** Keeps the oblique near plane just behind the receiver, away from z-fighting. */
const CLIP_BIAS = 1e-5;

export function makeTarget(width: number, height: number): Target {
	const target = new RenderTarget(width, height, {
		type: HalfFloatType,
		format: RGBAFormat,
		depthBuffer: true,
		stencilBuffer: false,
		generateMipmaps: false,
		minFilter: LinearFilter,
		magFilter: LinearFilter,
	});
	return { target, size: [width, height] };
}

function poseOf(camera: Camera): CameraPose | null {
	const forward = camera.getWorldDirection(new Vector3());
	const up = camera.up.clone().applyQuaternion(camera.getWorldQuaternion(new Quaternion()));
	const forwardArray: Vec3 = [forward.x, forward.y, forward.z];
	const upArray: Vec3 = [up.x, up.y, up.z];
	const forwardLength = Math.hypot(...forwardArray);
	const upLength = Math.hypot(...upArray);
	if (!(forwardLength > 0) || !(upLength > 0)) return null;
	return {
		position: new Vector3().setFromMatrixPosition(camera.matrixWorld).toArray() as Vec3,
		forward: forwardArray.map((value) => value / forwardLength) as Vec3,
		up: upArray.map((value) => value / upLength) as Vec3,
	};
}

export function virtualCamera(
	camera: Camera,
	plane: Plane,
	convention: ProjectionConvention,
): Camera | null {
	const pose = poseOf(camera);
	if (!pose) return null;
	const reflected = reflectCamera(plane, pose);
	if (!reflected) return null;
	const near = 'near' in camera ? (camera as PerspectiveCamera).near : 0.1;
	if (!mirrorCameraUsable(plane, pose, near)) return null;
	const clone = camera.clone() as Camera;
	// A Stage camera is written as matrices; the reflected one is placed by its pose.
	clone.matrixAutoUpdate = true;
	clone.position.set(...reflected.position);
	clone.up.set(...reflected.up);
	clone.lookAt(
		reflected.position[0] + reflected.forward[0],
		reflected.position[1] + reflected.forward[1],
		reflected.position[2] + reflected.forward[2],
	);
	clone.matrixWorldAutoUpdate = true;
	// The secondary pass inherits the presenting camera's layers; the ink layer
	// is removed from the camera actually rendered in `renderView`.
	clone.layers.mask = camera.layers.mask;
	clone.updateMatrixWorld(true);
	// The pass must use the renderer's own NDC and depth convention. The real
	// camera's cached projection may still carry the previous one, because the
	// renderer updates it at the start of its next draw.
	const perspectiveClone = clone as PerspectiveCamera;
	perspectiveClone.coordinateSystem = convention.coordinateSystem;
	// `reversedDepth` is read-only; the renderer sets the backing flag itself.
	(perspectiveClone as unknown as { _reversedDepth: boolean })._reversedDepth =
		convention.reversedDepth;
	perspectiveClone.updateProjectionMatrix();
	if (perspectiveClone.isPerspectiveCamera) {
		// What is drawn is the presenting camera's own matrix, which the fields for the angle and
		// the shape of the picture need not repeat. Its picture is read back mirrored in x, so a
		// sideways shift of the centre changes sign.
		const drawn = camera.projectionMatrix.elements;
		const own = perspectiveClone.projectionMatrix.elements;
		own[0] = drawn[0]!;
		own[5] = drawn[5]!;
		own[8] = -drawn[8]!;
		own[9] = drawn[9]!;
		// Transform the plane as a plane, not as a point: a rigid transform moves
		// the constant when the plane does not pass through the origin.
		const viewPlane = new ThreePlane(
			new Vector3(plane.normal[0], plane.normal[1], plane.normal[2]),
			plane.constant,
		).applyMatrix4(clone.matrixWorldInverse);
		const clip = new Vector4(
			viewPlane.normal.x,
			viewPlane.normal.y,
			viewPlane.normal.z,
			viewPlane.constant,
		);
		const projection = perspectiveClone.projectionMatrix.clone();
		const elements = projection.elements;
		const nearPlane = perspectiveClone.near;
		const farPlane = perspectiveClone.far;
		// The derivation reads the projection's own near/far NDC values instead of
		// assuming the OpenGL convention, so it is exact on the WebGPU [0, 1]
		// range, the WebGL [-1, 1] range and reversed depth alike.
		const nearNdc = (elements[10]! * -nearPlane + elements[14]!) / nearPlane;
		const farNdc = (elements[10]! * -farPlane + elements[14]!) / farPlane;
		// C·p at the far-plane centre; the plane itself is C·p = 0.
		const farTerm = clip.z * -farPlane + clip.w;
		const scale = ((farNdc - nearNdc) * farPlane) / farTerm;
		if (!Number.isFinite(scale) || scale === 0) return null;
		elements[2] = clip.x * scale;
		elements[6] = clip.y * scale;
		elements[10] = clip.z * scale - nearNdc;
		elements[14] = clip.w * scale;
		// A hair behind the receiver, so the receiver itself does not z-fight.
		elements[10]! -= CLIP_BIAS;
		clone.projectionMatrix.copy(projection);
		clone.projectionMatrixInverse.copy(projection).invert();
	} else {
		clone.projectionMatrix.copy(perspectiveClone.projectionMatrix);
		clone.projectionMatrixInverse.copy(perspectiveClone.projectionMatrixInverse);
	}
	return clone;
}
