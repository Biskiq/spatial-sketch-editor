/**
 * One six-face capture, as six independent synchronous units.
 *
 * Each face yields first, re-checks the accepted epoch, then saves renderer,
 * material, light, shadow and layer state, draws, and restores all of it before
 * returning to the event loop. No renderer or scene state is held across an
 * idle yield, so a presented frame can interleave between faces unchanged.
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
import { beginCaptureScope, type CaptureScopeOwner } from '../capture-scope';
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
import { beginCaptureScene } from './local-reflection-capture-scene';
import { FLIP_FACE_BYTES, flipFaceHorizontal } from './local-reflection-product';
import type { ReflectionResourceLedger } from './reflection-resource-ledger';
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

export type LocalCaptureFaceOptions = {
	readonly renderer: WebGPURenderer;
	readonly scene: Scene;
	readonly plan: LocalCapturePlan;
	readonly cube: CubeRenderTarget;
	readonly signal: AbortSignal;
	readonly expectedEpoch: number;
	readonly epoch: () => number;
	readonly captureRoots: () => readonly Object3D[];
	readonly captureScope: () => CaptureScopeOwner | null;
	readonly ledger: ReflectionResourceLedger;
	readonly onFace: () => void;
	readonly onCancelledFace: () => void;
	/** Queue-ordered destruction for per-face GPU scratch. */
	readonly retire?: (release: () => void) => void;
	/** Test/qualification seam: the next face starts after this resolves. */
	readonly yieldUnit?: () => Promise<void>;
};

function drawFace(
	options: LocalCaptureFaceOptions,
	face: number,
	camera: ReturnType<typeof captureCamera>,
): void {
	const { renderer, scene, cube } = options;
	const saved = saveRenderer(renderer);
	const restoreScene = beginCaptureScene(scene, options.captureRoots());
	const unmuteLocal = muteLocalReflectionForCapture();
	const endScope = beginCaptureScope(options.captureScope(), 'local-reflection-capture');
	const mirrorX = localCaptureFace(face, renderer.coordinateSystem).flipX === true;
	let scratch: RenderTarget | null = null;
	let scratchResource: ReturnType<ReflectionResourceLedger['track']> | null = null;
	try {
		beginLinearCapture(renderer);
		if (mirrorX) {
			scratch = new RenderTarget(LOCAL_REFLECTION_FACE_SIZE, LOCAL_REFLECTION_FACE_SIZE, {
				type: HalfFloatType,
				depthBuffer: true,
				format: RGBAFormat,
				colorSpace: LinearSRGBColorSpace,
			});
			scratchResource = options.ledger.track(FLIP_FACE_BYTES, 'scratch', 'X-face transfer');
			renderer.setRenderTarget(scratch);
			renderer.render(scene, camera);
			flipFaceHorizontal(renderer, scratch, cube, face);
		} else {
			renderer.setRenderTarget(cube, face);
			renderer.render(scene, camera);
		}
	} finally {
		if (scratch !== null) {
			const target = scratch;
			const resource = scratchResource;
			if (options.retire === undefined) {
				target.dispose();
				resource?.release();
			} else {
				options.retire(() => {
					target.dispose();
					resource?.release();
				});
			}
		}
		endScope();
		unmuteLocal();
		restoreScene();
		restoreRenderer(renderer, saved);
	}
}

export async function captureLocalFaces(options: LocalCaptureFaceOptions): Promise<void> {
	const { renderer, plan } = options;
	const yieldUnit = options.yieldUnit ?? idleChunk;
	for (let face = 0; face < 6; face += 1) {
		await yieldUnit();
		if (options.signal.aborted || options.epoch() !== options.expectedEpoch) {
			options.onCancelledFace();
			throw abortError();
		}
		const camera = captureCamera(
			LOCAL_REFLECTION_NEAR,
			plan.far,
			face,
			plan.origin,
			renderer.coordinateSystem,
		);
		drawFace(options, face, camera);
		options.onFace();
	}
}
