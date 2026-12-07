/**
 * LF3 capture basis and renderer state.
 *
 * Face order and orientation are the CubeCamera's, not merely the six axes.
 * WebGPU reverses PX/NX and flips every vertical axis, so a cube written with
 * the WebGL convention is sampled mirrored. The tables are explicit and tested
 * against Three's own CubeCamera for both coordinate systems.
 *
 * A capture is a capture draw, not a presented frame or a due shadow pass. Every
 * unit saves and restores the renderer state it mutates: target/face/mip, tone
 * mapping, exposure, clear colour and alpha, auto-clear and XR.
 */
import { Color, NoToneMapping, PerspectiveCamera } from 'three';
import { WebGPUCoordinateSystem, type WebGPURenderer } from 'three/webgpu';
import type { LocalVec3 } from '../reflection/local-reflection-geometry';
import { CAPTURE_RENDER_LAYER, LIFTED_RENDER_LAYER } from '../render-layers';

export type CaptureFace = {
	readonly direction: LocalVec3;
	readonly up: LocalVec3;
	/**
	 * `fromCubemap` consumes the PMREM face convention, whose two X faces are
	 * horizontal mirrors of `CubeCamera`'s. The cube itself keeps the camera
	 * convention; those two faces are reflected before filtering.
	 */
	readonly flipX?: boolean;
};

const WEBGL_FACES: readonly CaptureFace[] = [
	{ direction: [1, 0, 0], up: [0, 1, 0], flipX: true },
	{ direction: [-1, 0, 0], up: [0, 1, 0], flipX: true },
	{ direction: [0, 1, 0], up: [0, 0, -1] },
	{ direction: [0, -1, 0], up: [0, 0, 1] },
	{ direction: [0, 0, 1], up: [0, 1, 0] },
	{ direction: [0, 0, -1], up: [0, 1, 0] },
];

const WEBGPU_FACES: readonly CaptureFace[] = [
	{ direction: [-1, 0, 0], up: [0, -1, 0], flipX: true },
	{ direction: [1, 0, 0], up: [0, -1, 0], flipX: true },
	{ direction: [0, 1, 0], up: [0, 0, 1] },
	{ direction: [0, -1, 0], up: [0, 0, -1] },
	{ direction: [0, 0, 1], up: [0, -1, 0] },
	{ direction: [0, 0, -1], up: [0, -1, 0] },
];

export function localCaptureFace(face: number, coordinateSystem: number): CaptureFace {
	const table = coordinateSystem === WebGPUCoordinateSystem ? WEBGPU_FACES : WEBGL_FACES;
	return table[face]!;
}

export type SavedRenderer = {
	readonly target: ReturnType<WebGPURenderer['getRenderTarget']>;
	readonly cubeFace: number;
	readonly mipLevel: number;
	readonly toneMapping: WebGPURenderer['toneMapping'];
	readonly exposure: number;
	readonly clear: Color;
	readonly clearAlpha: number;
	readonly autoClear: boolean;
	readonly xrEnabled: boolean;
};

export function saveRenderer(renderer: WebGPURenderer): SavedRenderer {
	return {
		target: renderer.getRenderTarget(),
		cubeFace: renderer.getActiveCubeFace(),
		mipLevel: renderer.getActiveMipmapLevel(),
		toneMapping: renderer.toneMapping,
		exposure: renderer.toneMappingExposure,
		clear: renderer.getClearColor(new Color()),
		clearAlpha: renderer.getClearAlpha(),
		autoClear: renderer.autoClear,
		xrEnabled: renderer.xr.enabled,
	};
}

export function restoreRenderer(renderer: WebGPURenderer, saved: SavedRenderer): void {
	renderer.setRenderTarget(saved.target, saved.cubeFace, saved.mipLevel);
	renderer.toneMapping = saved.toneMapping;
	renderer.toneMappingExposure = saved.exposure;
	renderer.setClearColor(saved.clear, saved.clearAlpha);
	renderer.autoClear = saved.autoClear;
	renderer.xr.enabled = saved.xrEnabled;
}

/** A capture draw has no display response and no exposure. */
export function beginLinearCapture(renderer: WebGPURenderer): void {
	renderer.toneMapping = NoToneMapping;
	renderer.toneMappingExposure = 1;
	renderer.xr.enabled = false;
	renderer.autoClear = true;
}

export function captureCamera(
	near: number,
	far: number,
	face: number,
	origin: LocalVec3,
	coordinateSystem: number,
): PerspectiveCamera {
	const camera = new PerspectiveCamera(90, 1, near, far);
	camera.position.set(origin[0], origin[1], origin[2]);
	const basis = localCaptureFace(face, coordinateSystem);
	camera.up.set(basis.up[0], basis.up[1], basis.up[2]);
	const [x, y, z] = basis.direction;
	camera.lookAt(origin[0] + x, origin[1] + y, origin[2] + z);
	camera.updateMatrixWorld(true);
	camera.updateProjectionMatrix();
	// A cube face sees the World, lifted as-built content, and nothing that is
	// editor ink or staged session data.
	camera.layers.set(CAPTURE_RENDER_LAYER);
	camera.layers.enable(LIFTED_RENDER_LAYER);
	return camera;
}
