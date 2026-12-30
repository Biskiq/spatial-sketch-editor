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
/**
 * Sites that one picture holds. Each wait for the GPU also waits for what the display draws, so
 * a site that waits for itself takes a third of a second while the camera moves.
 */
export const SITES_AT_ONCE = 16;
/** Faces are drawn for this long before the display gets its turn. */
const DRAW_MS = 4;
export const VISIBILITY_TARGET_BYTES = SITES_AT_ONCE * DIRECTION_COUNT * (16 + 4);

type CaptureOptions = {
	readonly owner: CaptureScopeOwner | null;
	readonly visibility: ReturnType<typeof createVisibilityScene>;
	readonly yieldChunk: () => Promise<void>;
	readonly signal: AbortSignal;
	readonly onFace: (cpuMs: number) => void;
	/** Optional per-Canvas optical GPU group for each run of draws and readback. */
	readonly schedule?: <T>(run: () => T | Promise<T>) => Promise<T>;
};

export type DirectionalVisibility = {
	/** Normalized radial depth. An escape carries the capture far distance. */
	readonly depth: Float32Array;
	/** Zero = escape, 1 = front face, 2 = back face. */
	readonly hit: Uint8Array;
};

export function createVisibilityCapture(renderer: WebGPURenderer) {
	const target = new RenderTarget(WIDTH, SITES_AT_ONCE * FACE_SIZE, {
		format: RGBAFormat,
		type: FloatType,
		depthBuffer: true,
	});
	const camera = new PerspectiveCamera(90, 1, NEAR, 1);
	const look = new Vector3();
	const native = renderer.coordinateSystem === WebGPUCoordinateSystem;

	function drawFace(
		site: number,
		face: number,
		origin: Vec3,
		{ owner, visibility }: Pick<CaptureOptions, 'owner' | 'visibility'>,
	): void {
		const basis = FACE_FRAMES[face]!;
		camera.position.set(...origin);
		camera.up.set(basis.up[0], basis.up[1], basis.up[2]);
		camera.lookAt(look.set(basis.axis[0], basis.axis[1], basis.axis[2]).add(camera.position));
		camera.updateMatrixWorld(true);
		const saved = saveRenderer(renderer);
		const end = beginCaptureScope(owner, 'spatial-skylight-visibility');
		try {
			beginLinearCapture(renderer);
			renderer.autoClear = site === 0 && face === 0;
			renderer.setClearColor(CLEAR, 0);
			// WebGL counts the rows of a target from below, and reads them back in the same order.
			const row = native ? site : SITES_AT_ONCE - 1 - site;
			target.viewport.set(face * FACE_SIZE, row * FACE_SIZE, FACE_SIZE, FACE_SIZE);
			renderer.setRenderTarget(target);
			renderer.render(visibility.world, camera);
		} finally {
			restoreRenderer(renderer, saved);
			end();
		}
	}

	function unpack(pixels: Float32Array, site: number): DirectionalVisibility {
		const depth = new Float32Array(DIRECTION_COUNT);
		const hit = new Uint8Array(DIRECTION_COUNT);
		for (let face = 0; face < FACE_COUNT; face += 1) {
			for (let y = 0; y < FACE_SIZE; y += 1) {
				const readY = site * FACE_SIZE + (native ? FACE_SIZE - 1 - y : y);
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

	/** What is seen from each of up to `SITES_AT_ONCE` places. */
	async function capture(
		origins: readonly Vec3[],
		far: number,
		options: CaptureOptions,
	): Promise<DirectionalVisibility[]> {
		if (origins.length > SITES_AT_ONCE) throw new RangeError('Too many sites for one capture');
		const { visibility, signal } = options;
		const schedule = options.schedule ?? (async (run) => run());
		const faces = origins.length * FACE_COUNT;
		if (faces === 0) return [];
		for (let next = 0; next < faces; ) {
			await options.yieldChunk();
			signal.throwIfAborted();
			await schedule(() => {
				camera.far = far;
				camera.coordinateSystem = renderer.coordinateSystem;
				camera.updateProjectionMatrix();
				visibility.setRange(far);
				const from = performance.now();
				for (let at = from; next < faces && at - from < DRAW_MS; next += 1) {
					const site = Math.floor(next / FACE_COUNT);
					drawFace(site, next % FACE_COUNT, origins[site]!, options);
					const end = performance.now();
					options.onFace(end - at);
					at = end;
				}
			});
			signal.throwIfAborted();
		}
		// One asynchronous transfer for all of them, outside the synchronous capture scope.
		const height = origins.length * FACE_SIZE;
		const pixels = await schedule(() =>
			renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, height),
		);
		signal.throwIfAborted();
		if (!(pixels instanceof Float32Array) || pixels.length !== 4 * WIDTH * height) {
			throw new Error('Spatial skylight visibility attachment failed its float readback check');
		}
		return origins.map((_, site) => unpack(pixels, site));
	}
	return { capture, dispose: () => target.dispose() };
}
