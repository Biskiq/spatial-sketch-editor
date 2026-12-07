/**
 * The retained local product and the PMREM-facing face transfer.
 *
 * A product owns its scene-linear cube and its filtered PMREM. Retiring it is a
 * queue turn, not an immediate texture destroy: WebGPU command buffers submitted
 * before the swap may still sample either target. The filter reuses pooled
 * targets, so capture churn neither destroys an in-flight texture nor grows a
 * pool of retired ones.
 */
import {
	ClampToEdgeWrapping,
	Mesh,
	MeshBasicMaterial,
	OrthographicCamera,
	PlaneGeometry,
	RenderTarget,
	Scene,
	type Texture,
} from 'three';
import { CubeRenderTarget, type WebGPURenderer } from 'three/webgpu';
import type { ReflectionPlacement, ReflectionTarget } from './reflection-store';
import {
	LOCAL_REFLECTION_FACE_ORDER,
	LOCAL_REFLECTION_FACE_SIZE,
	type LocalReflectionFaces,
} from './local-reflection-capture-constants';

export const FLIP_FACE_BYTES = LOCAL_REFLECTION_FACE_SIZE * LOCAL_REFLECTION_FACE_SIZE * 4 * 2;

/** Byte accounting for a half-float cube: six RGBA faces, no mip chain. */
export function cubeBytes(size: number): number {
	return size * size * 6 * 4 * 2;
}

export function localReflectionLiveProducts(): number {
	return liveLocalProducts;
}

let liveLocalProducts = 0;

function halfToFloat(value: number): number {
	const sign = (value & 0x8000) === 0 ? 1 : -1;
	const exponent = (value >> 10) & 0x1f;
	const fraction = value & 0x3ff;
	if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
	if (exponent === 0x1f) return fraction === 0 ? sign * Infinity : Number.NaN;
	return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

/**
 * Both X faces are the ones PMREM's cube-UV convention reads as horizontal
 * mirrors of `CubeCamera`'s render. Keep the cube itself in the camera
 * convention, and reflect those faces through one full-screen draw before
 * filtering. A 180° camera roll would also invert the vertical axis, which
 * would put floor and ceiling on the wrong side of every X reflection.
 */
export function flipFaceHorizontal(
	renderer: WebGPURenderer,
	source: RenderTarget,
	target: CubeRenderTarget,
	face: number,
): void {
	source.texture.wrapS = source.texture.wrapT = ClampToEdgeWrapping;
	source.texture.repeat.set(-1, 1);
	source.texture.offset.set(1, 0);
	const scene = new Scene();
	const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
	camera.position.z = 1;
	const geometry = new PlaneGeometry(2, 2);
	const material = new MeshBasicMaterial({
		map: source.texture,
		depthTest: false,
		depthWrite: false,
		toneMapped: false,
	});
	scene.add(new Mesh(geometry, material));
	try {
		renderer.setRenderTarget(target, face);
		renderer.render(scene, camera);
	} finally {
		geometry.dispose();
		material.dispose();
	}
}

/**
 * One local product: the retained scene-linear cube, its installed PMREM, and an
 * on-demand readback for an inspection generation. Both GPU targets are owned
 * here and disposed exactly once.
 */
export class LocalProduct implements ReflectionTarget {
	readonly texture: Texture;
	readonly local: ReflectionPlacement;
	readonly cube: CubeRenderTarget;
	readonly pmrem: CubeRenderTarget;
	readonly size = LOCAL_REFLECTION_FACE_SIZE;
	#renderer: WebGPURenderer;
	#backend: 'webgpu' | 'webgl2';
	#onDispose: () => void;
	#onPmremRelease: (pmrem: CubeRenderTarget) => void;
	#disposed = false;

	constructor(
		renderer: WebGPURenderer,
		backend: 'webgpu' | 'webgl2',
		cube: CubeRenderTarget,
		pmrem: CubeRenderTarget,
		local: ReflectionPlacement,
		onDispose: () => void,
		onPmremRelease: (pmrem: CubeRenderTarget) => void,
	) {
		this.#renderer = renderer;
		this.#backend = backend;
		this.cube = cube;
		this.pmrem = pmrem;
		this.texture = pmrem.texture;
		this.local = local;
		this.#onDispose = onDispose;
		this.#onPmremRelease = onPmremRelease;
		liveLocalProducts += 1;
	}

	/** The six completed faces, in CubeRenderTarget order, scene-linear. */
	async readFaces(signal: AbortSignal): Promise<LocalReflectionFaces | null> {
		if (this.#disposed) return null;
		const buffers: Float32Array[] = [];
		const half = new Uint16Array(this.size * this.size * 4);
		try {
			for (let face = 0; face < 6; face += 1) {
				if (signal.aborted) return null;
				// `readRenderTargetPixelsAsync` returns the face's bytes; a half-float
				// target comes back as uint16, which this loop widens to scene-linear float.
				const pixels = (await this.#renderer.readRenderTargetPixelsAsync(
					this.cube,
					0,
					0,
					this.size,
					this.size,
					0,
					face,
				)) as Uint16Array | Float32Array;
				if (signal.aborted || this.#disposed) return null;
				const floats = new Float32Array(half.length);
				for (let index = 0; index < half.length; index += 1) {
					const value = pixels[index]!;
					floats[index] = pixels instanceof Uint16Array ? halfToFloat(value) : Number(value);
				}
				buffers.push(floats);
			}
		} catch (error) {
			// A readback that cannot complete is not a pixel source. Keep the
			// reason visible in DEV evidence rather than turning every failure
			// into the same null payload.
			if (import.meta.env.DEV) console.error('local reflection face read failed', error);
			return null;
		}
		return {
			contentKey: this.local.contentKey,
			box: this.local.box,
			origin: this.local.origin,
			size: this.size,
			faceOrder: LOCAL_REFLECTION_FACE_ORDER,
			faces: buffers,
			backend: this.#backend,
		};
	}

	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		liveLocalProducts = Math.max(0, liveLocalProducts - 1);
		const cube = this.cube;
		const pmrem = this.pmrem;
		const release = (): void => {
			cube.dispose();
			this.#onPmremRelease(pmrem);
			this.#onDispose();
		};
		// A product can be retired between frames. WebGPU submits asynchronously,
		// so destroying either target while a command buffer still samples it is
		// a validation error, not merely a late free. Wait for the submitted queue
		// before releasing; WebGL has no queue and disposes immediately.
		const device = (
			this.#renderer as unknown as {
				backend?: { device?: { queue?: { onSubmittedWorkDone?: () => Promise<void> } } };
			}
		).backend?.device;
		if (device?.queue?.onSubmittedWorkDone !== undefined) {
			// Let the presented frame that may still hold the retired binding be
			// submitted, then drain it. Without this turn a product retired between
			// two frames can be destroyed while the next submit still samples it.
			setTimeout(() => {
				void device.queue!.onSubmittedWorkDone!().then(release, release);
			}, 64);
		} else {
			release();
		}
	}
}
