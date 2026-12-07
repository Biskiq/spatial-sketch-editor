/**
 * One six-face capture unit. Each face is an idle chunk, re-checks the accepted
 * epoch, saves and restores renderer state, and mutes analytic/emissive input
 * only around its own draw. The X faces take one extra full-screen transfer to
 * the PMREM cube convention.
 */
import {
	HalfFloatType,
	LinearSRGBColorSpace,
	RGBAFormat,
	RenderTarget,
	Scene,
	type Object3D,
} from 'three';
import { CubeRenderTarget, type WebGPURenderer } from 'three/webgpu';
import {
	beginLinearCapture,
	captureCamera,
	restoreRenderer,
	saveRenderer,
} from './local-reflection-capture-basis';
import { localCaptureFace } from './local-reflection-capture-basis';
import {
	LOCAL_REFLECTION_FACE_SIZE,
	LOCAL_REFLECTION_NEAR,
	type LocalCapturePlan,
} from './local-reflection-capture-constants';
import { FLIP_FACE_BYTES, flipFaceHorizontal } from './local-reflection-product';
import {
	muteReflectionInputs,
	tagCaptureLights,
	tagCaptureRoots,
} from './local-reflection-capture-scene';
import { muteLocalReflectionForCapture } from './reflection-material';

function abortError(): Error {
	const error = new Error('local reflection capture superseded');
	error.name = 'AbortError';
	return error;
}

function idleChunk(): Promise<void> {
	return new Promise((resolve) => {
		const idle = typeof requestIdleCallback === 'function' ? requestIdleCallback : null;
		if (idle !== null) {
			idle(() => resolve(), { timeout: 250 });
			return;
		}
		setTimeout(resolve, 0);
	});
}

export function captureAbortError(): Error {
	return abortError();
}

export async function captureLocalFaces(options: {
	readonly renderer: WebGPURenderer;
	readonly scene: Scene;
	readonly plan: LocalCapturePlan;
	readonly cube: CubeRenderTarget;
	readonly signal: AbortSignal;
	readonly expectedEpoch: number;
	readonly epoch: () => number;
	readonly captureRoots: () => readonly Object3D[];
	readonly addLive: (bytes: number) => void;
	readonly removeLive: (bytes: number) => void;
	readonly onFace: () => void;
	readonly onCancelledFace: () => void;
}): Promise<void> {
	const { renderer, scene, plan, cube } = options;
	const muted = muteReflectionInputs(scene);
	const untagLights = tagCaptureLights(scene);
	try {
		for (let face = 0; face < 6; face += 1) {
			await idleChunk();
			if (options.signal.aborted || options.epoch() !== options.expectedEpoch) {
				options.onCancelledFace();
				throw abortError();
			}
			tagCaptureRoots(options.captureRoots());
			const camera = captureCamera(
				LOCAL_REFLECTION_NEAR,
				plan.far,
				face,
				plan.origin,
				renderer.coordinateSystem,
			);
			const mirrorX = localCaptureFace(face, renderer.coordinateSystem).flipX === true;
			// Mute and restore around each face, not around the whole session: a
			// presented frame between faces must keep its display response and must
			// not render into the cube face the capture owns.
			const unmuteLocal = muteLocalReflectionForCapture();
			const saved = saveRenderer(renderer);
			muted.mute();
			beginLinearCapture(renderer);
			try {
				if (mirrorX) {
					const scratch = new RenderTarget(LOCAL_REFLECTION_FACE_SIZE, LOCAL_REFLECTION_FACE_SIZE, {
						type: HalfFloatType,
						depthBuffer: true,
						format: RGBAFormat,
						colorSpace: LinearSRGBColorSpace,
					});
					options.addLive(FLIP_FACE_BYTES);
					try {
						renderer.setRenderTarget(scratch);
						renderer.render(scene, camera);
						flipFaceHorizontal(renderer, scratch, cube, face);
					} finally {
						scratch.dispose();
						options.removeLive(FLIP_FACE_BYTES);
					}
				} else {
					renderer.setRenderTarget(cube, face);
					renderer.render(scene, camera);
				}
			} finally {
				restoreRenderer(renderer, saved);
				muted.restore();
				unmuteLocal();
			}
			options.onFace();
		}
	} finally {
		untagLights();
	}
}
