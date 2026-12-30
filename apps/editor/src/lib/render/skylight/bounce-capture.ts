/**
 * LF6 site radiance: what each LF5 settled site sees after one diffuse
 * reflection, in the LF5 visibility pass's exact direction layout.
 *
 * Each unit renders the accepted World scene through the LF3 capture
 * participation (capture layer, unit-scoped shadow refresh, no emission) with
 * every participant drawn by its capture variant. Ambient and hemisphere fills
 * are not physical sources and leave the unit; LF5 direct sky enters through the
 * variant's direct-bank read. All state is restored before the next yield.
 */
import { Color, FloatType, PerspectiveCamera, RenderTarget, RGBAFormat, Vector3 } from 'three';
import type { Material, Mesh, Object3D, Scene } from 'three';
import { WebGPUCoordinateSystem, type WebGPURenderer } from 'three/webgpu';
import type { Vec3 } from '../atmosphere/types';
import { beginCaptureScope, type CaptureScopeOwner } from '../capture-scope';
import { CAPTURE_RENDER_LAYER, LIFTED_RENDER_LAYER } from '../render-layers';
import {
	beginLinearCapture,
	restoreRenderer,
	saveRenderer,
} from '../resources/local-reflection-capture-basis';
import { beginCaptureScene } from '../resources/local-reflection-capture-scene';
import { DIRECTION_COUNT, FACE_COUNT, FACE_FRAMES, FACE_SIZE } from './sampling';

const WIDTH = FACE_COUNT * FACE_SIZE;
const NEAR = 0.001;
const CLEAR = new Color(0);
/** Float attachment plus depth; the readback is transient. */
export const BOUNCE_TARGET_BYTES = DIRECTION_COUNT * (16 + 4);
/** Faces per synchronous unit; a presented frame may run between units. */
const FACES_PER_UNIT = 2;

export type BounceParticipant = {
	readonly mesh: Mesh;
	/** Capture material per display material slot. */
	readonly variants: readonly Material[];
};

export type BounceCaptureOptions = {
	readonly owner: CaptureScopeOwner | null;
	readonly scene: Scene;
	readonly roots: readonly Object3D[];
	readonly participants: readonly BounceParticipant[];
	readonly yieldChunk: () => Promise<void>;
	readonly signal: AbortSignal;
	readonly onFace: (cpuMs: number) => void;
};

type Unfill = {
	isAmbientLight?: boolean;
	isHemisphereLight?: boolean;
	isLightProbe?: boolean;
	isLight?: boolean;
};

/**
 * World-space receiver offset for capture shadows, the Stage Sun's own value.
 * Walls at least this thick stay opaque to the capture.
 */
export const CAPTURE_NORMAL_BIAS = 0.02;

/** Swap participants to their variants and reveal presentation-hidden walls. */
export function beginBounceScene(options: BounceCaptureOptions): () => void {
	const restoreScene = beginCaptureScene(options.scene, options.roots, { shadowless: true });
	const materials: [Mesh, Mesh['material']][] = [];
	const shown: Object3D[] = [];
	const fills: [Object3D, number][] = [];
	const biases: [{ normalBias: number }, number][] = [];
	for (const { mesh, variants } of options.participants) {
		materials.push([mesh, mesh.material]);
		mesh.material = Array.isArray(mesh.material) ? [...variants] : variants[0]!;
		for (let node: Object3D | null = mesh; node !== null; node = node.parent) {
			// Participants are optically visible, so a hidden ancestor is a
			// presentation-only hide of physical World content.
			if (!node.visible) {
				node.visible = true;
				shown.push(node);
			}
		}
	}
	options.scene.traverse((object) => {
		const light = object as Object3D & Unfill;
		if (light.isAmbientLight || light.isHemisphereLight || light.isLightProbe) {
			fills.push([object, object.layers.mask]);
			object.layers.disable(CAPTURE_RENDER_LAYER);
		}
		// Capture casters draw both faces (see captureVariant), so a lit face
		// also stores its own depth; a normal offset keeps it from shadowing itself.
		const { shadow } = object as Object3D & { shadow?: { normalBias: number } };
		if (light.isLight && shadow && shadow.normalBias < CAPTURE_NORMAL_BIAS) {
			biases.push([shadow, shadow.normalBias]);
			shadow.normalBias = CAPTURE_NORMAL_BIAS;
		}
	});
	return () => {
		for (const [shadow, normalBias] of biases) shadow.normalBias = normalBias;
		for (const [object, mask] of fills) object.layers.mask = mask;
		for (const node of shown) node.visible = false;
		for (const [mesh, material] of materials) mesh.material = material;
		restoreScene();
		// The unit's shadow maps hold two-sided capture casters, revealed walls
		// and black stand-ins; the display must redraw its own before sampling.
		refreshShadows(options.scene);
	};
}

function refreshShadows(scene: Scene) {
	scene.traverse((object) => {
		const { shadow } = object as Object3D & { shadow?: { needsUpdate: boolean } };
		if ((object as { isLight?: boolean }).isLight && shadow) shadow.needsUpdate = true;
	});
}

export function createBounceCapture(renderer: WebGPURenderer) {
	const target = new RenderTarget(WIDTH, FACE_SIZE, {
		format: RGBAFormat,
		type: FloatType,
		depthBuffer: true,
	});
	const camera = new PerspectiveCamera(90, 1, NEAR, 1);
	camera.layers.set(CAPTURE_RENDER_LAYER);
	camera.layers.enable(LIFTED_RENDER_LAYER);
	const look = new Vector3();
	const native = renderer.coordinateSystem === WebGPUCoordinateSystem;

	function drawUnit(first: number, options: BounceCaptureOptions) {
		const saved = saveRenderer(renderer);
		const end = beginCaptureScope(options.owner, 'spatial-skylight-bounce');
		const restore = beginBounceScene(options);
		try {
			beginLinearCapture(renderer);
			renderer.setClearColor(CLEAR, 0);
			renderer.setRenderTarget(target);
			for (let face = first; face < Math.min(FACE_COUNT, first + FACES_PER_UNIT); face++) {
				const start = performance.now();
				const basis = FACE_FRAMES[face]!;
				camera.up.set(basis.up[0], basis.up[1], basis.up[2]);
				camera.lookAt(look.set(basis.axis[0], basis.axis[1], basis.axis[2]).add(camera.position));
				camera.updateMatrixWorld(true);
				renderer.autoClear = face === 0;
				target.viewport.set(face * FACE_SIZE, 0, FACE_SIZE, FACE_SIZE);
				renderer.render(options.scene, camera);
				options.onFace(performance.now() - start);
			}
		} finally {
			restore();
			restoreRenderer(renderer, saved);
			end();
		}
	}

	/** Linear RGB radiance per LF5 direction index. */
	async function capture(origin: Vec3, far: number, options: BounceCaptureOptions) {
		const { signal } = options;
		camera.position.set(...origin);
		camera.far = far;
		camera.coordinateSystem = renderer.coordinateSystem;
		camera.updateProjectionMatrix();
		for (let face = 0; face < FACE_COUNT; face += FACES_PER_UNIT) {
			await options.yieldChunk();
			signal.throwIfAborted();
			drawUnit(face, options);
		}
		const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, FACE_SIZE);
		signal.throwIfAborted();
		if (!(pixels instanceof Float32Array) || pixels.length !== 4 * DIRECTION_COUNT) {
			throw new Error('Spatial skylight bounce attachment failed its float readback check');
		}
		const radiance = new Float32Array(3 * DIRECTION_COUNT);
		for (let face = 0; face < FACE_COUNT; face += 1) {
			for (let y = 0; y < FACE_SIZE; y += 1) {
				const readY = native ? FACE_SIZE - 1 - y : y;
				for (let x = 0; x < FACE_SIZE; x += 1) {
					const source = 4 * (readY * WIDTH + face * FACE_SIZE + x);
					const dest = 3 * ((face * FACE_SIZE + y) * FACE_SIZE + x);
					radiance[dest] = Math.max(0, pixels[source]!);
					radiance[dest + 1] = Math.max(0, pixels[source + 1]!);
					radiance[dest + 2] = Math.max(0, pixels[source + 2]!);
				}
			}
		}
		return radiance;
	}
	return { capture, dispose: () => target.dispose() };
}
