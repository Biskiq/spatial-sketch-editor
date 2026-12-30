/**
 * The product's one Three renderer factory: r187 `WebGPURenderer`.
 *
 * Every Biskiq 3D surface — the Stage, Visitor Preview and the published visit —
 * constructs its renderer here. Three selects the native WebGPU backend first and
 * its WebGL2 compatibility backend when WebGPU is unavailable; a recovery retry
 * can ask for the compatibility backend explicitly. The *observed* backend is
 * always read back from the initialized renderer, never inferred from the
 * request, so a measurement or diagnostic cannot silently mislabel a fallback.
 *
 * ## One Three resolution
 *
 * Pure shared objects (Vector3, Texture, ColorManagement) are the ones re-exported
 * from `three`; renderer and node types come from `three/webgpu`, and TSL from
 * `three/tsl`. Three's two entry points share one core, which PR 1 verified for
 * constructor identity and colour management on both backends.
 *
 * ## The accepted pipeline
 *
 * T2 S0 Gate A accepted `NoToneMapping` at exposure 1.0, sRGB output and an
 * `srgb-linear` working space. The factory names the parts it owns; the Canvas
 * names tone mapping through `CANVAS_TONE_MAPPING` because Threlte assigns its own
 * `AgXToneMapping` default to whatever factory it is given.
 *
 * ## Depth and viewport conventions
 *
 * The common renderer draws with its backend's coordinate system (WebGPU clip Z
 * in `[0, w]`, WebGL in `[-w, w]`). Evaluated Camera matrices stay authored in the
 * WebGL convention; `realizeEvaluatedCamera` converts them at the renderer
 * boundary. Viewport and scissor rectangles are CSS pixels with a **top-left**
 * origin on both backends — Three's WebGL2 backend converts Y internally.
 */
import {
	NoToneMapping,
	SRGBColorSpace,
	WebGLCoordinateSystem,
	WebGPUCoordinateSystem,
} from 'three';
import type { Camera, Matrix4, Object3D, WebGPURenderer } from 'three/webgpu';
import { RectAreaLightNode, WebGPURenderer as ThreeWebGPURenderer } from 'three/webgpu';
import { RectAreaLightTexturesLib } from 'three/examples/jsm/lights/RectAreaLightTexturesLib.js';
import { countWork } from '@portfolio/layout-core/kernel';
import { perfRenderer } from '$lib/platform/perf-marks';
import { registerSpatialToneMapping } from './presentation/spatial-shoulder';

let areaLightTables = false;

/**
 * Install three's LTC tables for `RectAreaLight` (G1 Area lights) once per page.
 * Both node backends read the same tables; a renderer that may draw an Area light
 * calls this before its first frame. Idempotent.
 */
export function installAreaLightTables(): void {
	if (areaLightTables) return;
	RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());
	areaLightTables = true;
}

/** An observed, initialized backend. */
export type RendererBackend = 'webgpu' | 'webgl2';

/** What a generation asked for. `auto` is Three's WebGPU-first request. */
export type RendererAttempt = 'auto' | 'webgl2';

/** Why one generation stopped before or after it was usable. */
export type GenerationFailure = 'init-rejected' | 'init-timeout' | 'device-lost';

/** Which Canvas owns a renderer; the work counter is named for its surface. */
export type RendererSurface = 'stage' | 'preview';

/**
 * The accepted tone mapping, named once for the product Canvases.
 *
 * Gate A rejected ACES, AgX and Neutral on artwork fidelity (see
 * `broad-research/t2-s0-rendering-gate/pipeline.md`). Threlte's
 * `<Canvas>` assigns `AgXToneMapping` unless a Canvas names this value.
 */
export const CANVAS_TONE_MAPPING = NoToneMapping;

type RawRender = (scene: Object3D, camera: Camera) => void;
const RAW_RENDER = new WeakMap<object, RawRender>();

/** The renderer's own draw, before any counting or observing wrapper. */
export function rawRenderOf(renderer: WebGPURenderer): RawRender {
	const raw = RAW_RENDER.get(renderer);
	if (raw === undefined) throw new Error('renderer was not created by the product factory');
	return raw;
}

/** The evaluated camera convention every authored matrix uses. */
export const AUTHORED_COORDINATE_SYSTEM = 'webgl' as const;

type ThreeRenderer = WebGPURenderer & {
	readonly backend: {
		readonly isWebGPUBackend?: boolean;
		readonly isWebGLBackend?: boolean;
	};
};

function asThree(renderer: WebGPURenderer): ThreeRenderer {
	return renderer as ThreeRenderer;
}

/**
 * Construct one renderer on the host's own canvas, synchronously.
 *
 * The options are the Stage's accepted request on both surfaces: antialiased,
 * alpha, high-performance, stencil (the Stage's outline probe and its picking
 * pass), and the builder's default half-float internal colour buffer.
 */
export function createProductRenderer(
	canvas: HTMLCanvasElement,
	attempt: RendererAttempt,
	surface: RendererSurface,
): WebGPURenderer {
	const renderer = new ThreeWebGPURenderer({
		canvas,
		antialias: true,
		alpha: true,
		stencil: true,
		powerPreference: 'high-performance',
		// `false` is Three's automatic WebGPU-first request. A recovery retry may
		// name the compatibility backend; the observed backend still decides what
		// the generation reports.
		forceWebGL: attempt === 'webgl2',
	});
	renderer.outputColorSpace = SRGBColorSpace;
	renderer.toneMapping = NoToneMapping;
	renderer.toneMappingExposure = 1;
	// The named `spatial-v1` shoulder, registered once on this generation's real
	// renderer. Calibrated frames never select it, so the default is unchanged.
	registerSpatialToneMapping(renderer);
	installAreaLightTables();
	// Whoever initializes first (the generation, a PMREM or capture helper), the
	// device is requested with this adapter's per-stage limits.
	const init = renderer.init.bind(renderer);
	let initializing: ReturnType<typeof init> | null = null;
	renderer.init = () => (initializing ??= requestAdapterLimits(renderer).then(init));
	// Internal presentation passes (grade, write-back, ink, present) must not be
	// counted as frames or seen as enclosing renders: keep the unwrapped draw.
	RAW_RENDER.set(renderer, renderer.render.bind(renderer) as RawRender);
	// Threlte still owns the `shadows` prop; the factory does not pre-enable it,
	// so a dev bench that disables shadows keeps its existing policy.
	return countSurfaceFrames(perfRenderer(renderer, surface), surface);
}

/**
 * Count one rendered frame under this surface's production counter.
 *
 * The old managed renderer owned this; the common renderer's `render` is the one
 * call that presents a frame on both backends, so the wrapper moved here rather
 * than multiplying renderer ports. The shadow controller wraps the same method
 * later; nesting is order-independent because each wrapper only observes.
 */
export function countSurfaceFrames<T extends object>(renderer: T, surface: RendererSurface): T {
	const target = renderer as unknown as { render: (...args: unknown[]) => unknown };
	const original = target.render.bind(target);
	const name = surface === 'stage' ? 'render:stage-frame' : 'render:preview-frame';
	target.render = (...args: unknown[]): unknown => {
		countWork(name);
		return original(...args);
	};
	return renderer;
}

/** Per-stage binding limits the device requests at what the adapter supports. */
const STAGE_BINDING_LIMITS = [
	'maxSampledTexturesPerShaderStage',
	'maxSamplersPerShaderStage',
	// The light of a World is solved and kept on this device too.
	'maxBufferSize',
	'maxStorageBufferBindingSize',
] as const;

type AdapterRequest = {
	requestAdapter(options: object): Promise<{ limits: Record<string, number> } | null>;
};

/**
 * Request the adapter's own per-stage texture and sampler limits for the device.
 *
 * WebGPU grants a device only its default limits (16 sampled textures per stage)
 * unless more are required. A lit, shadowed, textured receiver under the sky
 * field, D1 and reflections binds more than that on one fragment stage, and the
 * pipeline is then invalid. The limits come from the adapter that serves this
 * request, never from a vendor or tier guess; an adapter that supports only the
 * default keeps it, and the request is unchanged when WebGPU is not attempted.
 */
async function requestAdapterLimits(renderer: WebGPURenderer): Promise<void> {
	const backend = asThree(renderer).backend as ThreeRenderer['backend'] & {
		readonly parameters?: { powerPreference?: string; requiredLimits?: Record<string, number> };
	};
	const gpu = (globalThis.navigator as { gpu?: AdapterRequest } | undefined)?.gpu;
	const required = backend.parameters?.requiredLimits;
	if (backend.isWebGPUBackend !== true || gpu === undefined || required === undefined) return;
	// The same request the backend makes, so the limits are this adapter's.
	const adapter = await gpu
		.requestAdapter({
			powerPreference: backend.parameters?.powerPreference,
			featureLevel: 'compatibility',
		})
		.catch(() => null);
	if (adapter === null) return;
	for (const name of STAGE_BINDING_LIMITS) {
		const supported = adapter.limits[name];
		if (typeof supported === 'number' && supported > 0) required[name] = supported;
	}
}

/** The device of an initialized WebGPU renderer, for compute work that shares its textures. */
export function webgpuDevice(renderer: WebGPURenderer): object | null {
	const backend = asThree(renderer).backend as { isWebGPUBackend?: boolean; device?: object };
	return backend.isWebGPUBackend === true ? (backend.device ?? null) : null;
}

/** The largest 2D texture side the initialized device admits. */
export function maxTextureSide(renderer: WebGPURenderer): number {
	const backend = asThree(renderer).backend as unknown as {
		readonly isWebGPUBackend?: boolean;
		readonly device?: { readonly limits: { readonly maxTextureDimension2D: number } };
		readonly gl?: WebGL2RenderingContext;
	};
	if (backend.isWebGPUBackend === true) return backend.device?.limits.maxTextureDimension2D ?? 8192;
	return backend.gl?.getParameter(backend.gl.MAX_TEXTURE_SIZE) ?? 4096;
}

/** Resolve once the backend and its coordinate system are usable. */
export function initProductRenderer(renderer: WebGPURenderer): Promise<void> {
	return renderer.init().then(() => undefined);
}

/** The backend the initialized renderer actually obtained. */
export function rendererBackendOf(renderer: WebGPURenderer): RendererBackend {
	const backend = asThree(renderer).backend;
	return backend.isWebGPUBackend === true ? 'webgpu' : 'webgl2';
}

/** Dispose one generation's renderer. Three's own async teardown. */
export function disposeProductRenderer(renderer: WebGPURenderer): Promise<void> {
	return renderer.dispose() as Promise<void>;
}

/**
 * Observe device loss for one generation.
 *
 * Registered **before** `init`: a device can be lost during startup. Three
 * filters a `destroyed` reason from its own WebGPU callback, which is why the
 * documented `onDeviceLost` hook is the one place the owner learns about a lost
 * device; the WebGL2 backend relies on the canvas's `webglcontextlost` event.
 * The returned function removes the observer and is safe to call twice.
 */
export function observeRendererDeviceLoss(
	renderer: WebGPURenderer,
	listener: () => void,
): () => void {
	const three = asThree(renderer);
	if (three.backend.isWebGLBackend === true) {
		const canvas = three.domElement;
		const onLost = (event: Event): void => {
			// Let the browser know the application intends to recover it; the owner
			// replaces the canvas rather than restoring this context.
			event.preventDefault();
			listener();
		};
		canvas.addEventListener('webglcontextlost', onLost);
		let removed = false;
		return () => {
			if (removed) return;
			removed = true;
			canvas.removeEventListener('webglcontextlost', onLost);
		};
	}
	const previous = three.onDeviceLost;
	three.onDeviceLost = (info): void => {
		previous.call(three, info);
		listener();
	};
	let restored = false;
	return () => {
		if (restored) return;
		restored = true;
		three.onDeviceLost = previous;
	};
}

/** The camera coordinate system the observed backend uses. */
export function rendererCoordinateSystem(backend: RendererBackend): number {
	return backend === 'webgpu' ? WebGPUCoordinateSystem : WebGLCoordinateSystem;
}

/**
 * Convert an authored (WebGL) projection matrix to the backend's clip-space Z.
 *
 * Evaluated Camera matrices keep the `[-w, w]` convention the whole product
 * shares. WebGPU's clip space is `[0, w]`, so the third row becomes
 * `(row3 + row4) / 2` — `z' = (z + w) / 2`. X and Y are untouched; the caller
 * recomputes the inverse from the converted matrix, so the physical camera
 * inverse stays consistent with what is drawn.
 */
export function convertProjectionForBackend(
	projection: Matrix4,
	backend: RendererBackend,
): Matrix4 {
	if (backend === 'webgl2') return projection;
	const elements = projection.elements;
	for (let column = 0; column < 4; column += 1) {
		const index = column * 4;
		elements[index + 2] = (elements[index + 2]! + elements[index + 3]!) * 0.5;
	}
	return projection;
}

/** A camera that exposes the renderer's coordinate convention. */
export type RealizableCamera = Camera & { coordinateSystem?: number };
