import { Color, FloatType, PerspectiveCamera, RenderTarget, RGBAFormat, Vector3 } from 'three';
import { WebGPUCoordinateSystem, type WebGPURenderer } from 'three/webgpu';
import type { Vec3 } from '../atmosphere/types';
import { beginCaptureScope, type CaptureScopeOwner } from '../capture-scope';
import {
	beginLinearCapture,
	restoreRenderer,
	saveRenderer,
} from '../resources/local-reflection-capture-basis';
import { DIRECTION_COUNT, FACE_COUNT, FACE_FRAMES, FACE_SIZE } from './sampling';
import type { createVisibilityScene } from './visibility-scene';

const WIDTH = FACE_COUNT * FACE_SIZE;
const NEAR = 0.001;
const CLEAR = new Color(0);
export const VISIBILITY_TARGET_BYTES = DIRECTION_COUNT * (16 + 4);

type CaptureOptions = {
	readonly owner: CaptureScopeOwner | null;
	readonly visibility: ReturnType<typeof createVisibilityScene>;
	readonly yieldChunk: () => Promise<void>;
	readonly signal: AbortSignal;
	readonly onFace: (cpuMs: number) => void;
	/** Optional per-Canvas optical GPU group for each face draw and readback. */
	readonly schedule?: <T>(run: () => T | Promise<T>) => Promise<T>;
};

export type DirectionalVisibility = {
	/** Normalized radial depth. An escape carries the capture far distance. */
	readonly depth: Float32Array;
	/** Zero = escape, 1 = front face, 2 = back face. */
	readonly hit: Uint8Array;
};

export function createVisibilityCapture(renderer: WebGPURenderer) {
	const target = new RenderTarget(WIDTH, FACE_SIZE, {
		format: RGBAFormat,
		type: FloatType,
		depthBuffer: true,
	});
	const camera = new PerspectiveCamera(90, 1, NEAR, 1);
	const look = new Vector3();
	const native = renderer.coordinateSystem === WebGPUCoordinateSystem;

	async function capture(
		origin: Vec3,
		far: number,
		options: CaptureOptions,
	): Promise<DirectionalVisibility> {
		const { visibility, signal, owner } = options;
		camera.position.set(...origin);
		camera.far = far;
		camera.coordinateSystem = renderer.coordinateSystem;
		camera.updateProjectionMatrix();
		visibility.setRange(far);
		for (let face = 0; face < FACE_COUNT; face += 1) {
			if (face % 2 === 0) await options.yieldChunk();
			signal.throwIfAborted();
			let cpuMs = 0;
			const draw = () => {
				const start = performance.now();
				const basis = FACE_FRAMES[face]!;
				camera.up.set(basis.up[0], basis.up[1], basis.up[2]);
				camera.lookAt(look.set(basis.axis[0], basis.axis[1], basis.axis[2]).add(camera.position));
				camera.updateMatrixWorld(true);
				const saved = saveRenderer(renderer);
				const end = beginCaptureScope(owner, 'spatial-skylight-visibility');
				try {
					beginLinearCapture(renderer);
					renderer.autoClear = face === 0;
					renderer.setClearColor(CLEAR, 0);
					target.viewport.set(face * FACE_SIZE, 0, FACE_SIZE, FACE_SIZE);
					renderer.setRenderTarget(target);
					renderer.render(visibility.world, camera);
				} finally {
					restoreRenderer(renderer, saved);
					end();
				}
				cpuMs = performance.now() - start;
			};
			if (options.schedule) await options.schedule(draw);
			else draw();
			options.onFace(cpuMs);
			signal.throwIfAborted();
		}
		// One asynchronous transfer per site, outside the synchronous capture scope.
		const readback = () => renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, FACE_SIZE);
		const pixels = options.schedule ? await options.schedule(readback) : await readback();
		signal.throwIfAborted();
		if (!(pixels instanceof Float32Array) || pixels.length !== 4 * DIRECTION_COUNT) {
			throw new Error('Spatial skylight visibility attachment failed its float readback check');
		}
		const depth = new Float32Array(DIRECTION_COUNT);
		const hit = new Uint8Array(DIRECTION_COUNT);
		for (let face = 0; face < FACE_COUNT; face += 1) {
			for (let y = 0; y < FACE_SIZE; y += 1) {
				const readY = native ? FACE_SIZE - 1 - y : y;
				for (let x = 0; x < FACE_SIZE; x += 1) {
					const source = 4 * (readY * WIDTH + face * FACE_SIZE + x);
					const dest = (face * FACE_SIZE + y) * FACE_SIZE + x;
					if (pixels[source + 2]! > 0.5) {
						depth[dest] = pixels[source]!;
						hit[dest] = pixels[source + 1]! > 0.5 ? 1 : 2;
					} else {
						depth[dest] = 1;
					}
				}
			}
		}
		return { depth, hit };
	}
	return { capture, dispose: () => target.dispose() };
}
