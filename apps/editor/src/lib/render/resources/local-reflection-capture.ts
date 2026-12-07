/**
 * The local reflection capture: bounded six-face HDR capture, one installed PMREM
 * filter, and the retained scene-linear cube an inspection transfer reads.
 *
 * Work is a sequence of explicitly yielded units — one face per idle chunk, then
 * one separately scheduled filter — so ordinary interaction and the Stage's
 * presented frame are never starved by an optical rebuild. Each unit checks the
 * accepted-content epoch before it runs and again before it publishes; a capture
 * built from two different worlds is never installed.
 *
 * Renderer state is saved and restored around every unit: the output target and
 * cube face, XR, auto-clear, clear colour and alpha, tone mapping and exposure,
 * and the shadow update policy. A capture is a *capture draw*, not a presented
 * frame or a due shadow pass; it refreshes the shadow maps once per session (the
 * settled direct lighting it inherits) and never presents.
 */
import {
	CubeReflectionMapping,
	HalfFloatType,
	LinearFilter,
	LinearSRGBColorSpace,
	Scene,
	type Object3D,
	type Texture,
} from 'three';
import { CubeRenderTarget, PMREMGenerator, type WebGPURenderer } from 'three/webgpu';
import { beginCaptureScope, type CaptureScopeOwner } from '../capture-scope';
import {
	boundsDistance,
	type LocalBounds3,
	type LocalReflectionBox,
	type LocalVec3,
} from '../reflection/local-reflection-geometry';
import { muteLocalReflectionForCapture } from './reflection-material';
import { CAPTURE_RENDER_LAYER } from '../render-layers';
import {
	beginLinearCapture,
	captureCamera,
	restoreRenderer,
	saveRenderer,
} from './local-reflection-capture-basis';

export { localCaptureFace } from './local-reflection-capture-basis';
import type {
	InstalledReflection,
	ReflectionPlacement,
	ReflectionTarget,
} from './reflection-store';

export const LOCAL_REFLECTION_FACE_SIZE = 128;
export const LOCAL_REFLECTION_NEAR = 0.02;
export const LOCAL_REFLECTION_FAR_MARGIN = 1;
/** The six faces in CubeRenderTarget order: +X, −X, +Y, −Y, +Z, −Z. */
export const LOCAL_REFLECTION_FACE_ORDER = ['px', 'nx', 'py', 'ny', 'pz', 'nz'] as const;
export type LocalReflectionFace = (typeof LOCAL_REFLECTION_FACE_ORDER)[number];

/** The in-memory transfer an inspection generation rebuilds its own PMREM from. */
export type LocalReflectionFaces = {
	readonly contentKey: string;
	readonly box: LocalReflectionBox;
	readonly origin: LocalVec3;
	readonly size: number;
	readonly faceOrder: readonly LocalReflectionFace[];
	/** Scene-linear RGBA floats, row-major, one array per face. */
	readonly faces: readonly Float32Array[];
	/** The backend that captured them, for diagnostics and byte expectations. */
	readonly backend: 'webgpu' | 'webgl2';
};

export type LocalCapturePlan = {
	readonly key: string;
	readonly contentKey: string;
	readonly box: LocalReflectionBox;
	readonly origin: LocalVec3;
	readonly far: number;
	readonly originChoice: string;
};

export type LocalCaptureStats = {
	readonly captures: number;
	readonly faces: number;
	readonly filterRuns: number;
	readonly filterMs: number;
	readonly cancelledFaces: number;
	readonly staleCaptures: number;
	readonly installs: number;
	readonly peakLiveBytes: number;
	readonly liveBytes: number;
	readonly liveTargets: number;
	readonly lastOriginChoice: string | null;
	readonly lastFar: number | null;
};

export type LocalCaptureDeps = {
	readonly renderer: () => WebGPURenderer | null;
	readonly backend: () => 'webgpu' | 'webgl2';
	readonly scene: () => Scene | null;
	/** Registered optical participants; only these are tagged for the capture. */
	readonly captureRoots: () => readonly Object3D[];
	/** The accepted-content epoch; a change between faces cancels the build. */
	readonly epoch: () => number;
	readonly captureScope: () => CaptureScopeOwner | null;
	readonly onStats?: (stats: LocalCaptureStats) => void;
};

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

function abortError(): Error {
	const error = new Error('local reflection capture superseded');
	error.name = 'AbortError';
	return error;
}

type MutableMaterial = {
	envMapIntensity?: number;
	emissive?: { getHex(): number; setHex(value: number): void };
	emissiveIntensity?: number;
};

type MutedMaterial = {
	readonly material: MutableMaterial;
	readonly envMapIntensity?: number;
	readonly emissive?: number;
	readonly emissiveIntensity?: number;
};

/**
 * Mute every analytic reflection input and every emission lobe in the capture.
 * The furnishing stays visible with its base colour and direct light; what is
 * removed is exactly the signal that would otherwise brighten itself or stand in
 * for the direct source that is already present.
 */
function muteReflectionInputs(scene: Scene): { mute: () => void; restore: () => void } {
	const saved: MutedMaterial[] = [];
	const seen = new Set<unknown>();
	scene.traverse((object) => {
		const mesh = object as Object3D & { material?: unknown };
		const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
		for (const candidate of materials) {
			if (candidate === undefined || candidate === null || seen.has(candidate)) continue;
			seen.add(candidate);
			const material = candidate as MutableMaterial;
			saved.push({
				material,
				envMapIntensity:
					typeof material.envMapIntensity === 'number' ? material.envMapIntensity : undefined,
				emissive: material.emissive === undefined ? undefined : material.emissive.getHex(),
				emissiveIntensity:
					typeof material.emissiveIntensity === 'number' ? material.emissiveIntensity : undefined,
			});
			if (typeof material.envMapIntensity === 'number') material.envMapIntensity = 0;
			material.emissive?.setHex(0x000000);
			if (typeof material.emissiveIntensity === 'number') material.emissiveIntensity = 0;
		}
	});
	const restore = (): void => {
		for (const record of saved) {
			if (record.envMapIntensity !== undefined)
				record.material.envMapIntensity = record.envMapIntensity;
			if (record.emissive !== undefined) record.material.emissive?.setHex(record.emissive);
			if (record.emissiveIntensity !== undefined)
				record.material.emissiveIntensity = record.emissiveIntensity;
		}
	};
	const mute = (): void => {
		for (const record of saved) {
			if (record.envMapIntensity !== undefined) record.material.envMapIntensity = 0;
			record.material.emissive?.setHex(0x000000);
			if (record.emissiveIntensity !== undefined) record.material.emissiveIntensity = 0;
		}
	};
	return { mute, restore };
}

/** Enable the capture layer on every participant of a registered root. */
function tagCaptureRoots(roots: readonly Object3D[]): void {
	for (const root of roots) {
		root.traverse((object) => {
			object.layers.enable(CAPTURE_RENDER_LAYER);
		});
	}
}

/**
 * Lights are selected by `light.layers.test(camera.layers)`, so a capture camera
 * that only sees the World would otherwise light nothing: the capture must
 * include the same accepted direct and sky illumination as the presented frame.
 * Enable the capture layer on the lights for the unit and restore every mask.
 */
function tagCaptureLights(scene: Scene): () => void {
	const saved: { object: Object3D; mask: number }[] = [];
	scene.traverse((object) => {
		if ((object as Object3D & { isLight?: boolean }).isLight !== true) return;
		saved.push({ object, mask: object.layers.mask });
		object.layers.enable(CAPTURE_RENDER_LAYER);
	});
	return () => {
		for (const record of saved) record.object.layers.mask = record.mask;
	};
}

/** Byte accounting for a half-float cube: six RGBA faces, no mip chain. */
function cubeBytes(size: number): number {
	return size * size * 6 * 4 * 2;
}

/** The PMREM's published mip chain (the generator's 256 minimum). */
function pmremBytes(): number {
	let total = 0;
	for (let level = 256; level >= 8; level >>= 1) total += level * level * 6 * 8;
	return total;
}

const PMREM_BYTES = pmremBytes();

/** Module-wide installed local products; a teardown check, not a budget input. */
let liveLocalProducts = 0;

export function localReflectionLiveProducts(): number {
	return liveLocalProducts;
}

function halfToFloat(value: number): number {
	const sign = (value & 0x8000) === 0 ? 1 : -1;
	const exponent = (value >> 10) & 0x1f;
	const fraction = value & 0x03ff;
	if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
	if (exponent === 0x1f) return fraction === 0 ? sign * Infinity : Number.NaN;
	return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

/**
 * One local product: the retained scene-linear cube, its installed PMREM, and an
 * on-demand readback for an inspection generation. Both GPU targets are owned
 * here and disposed exactly once.
 */
class LocalProduct implements ReflectionTarget {
	readonly texture: Texture;
	readonly local: ReflectionPlacement;
	readonly cube: CubeRenderTarget;
	readonly pmrem: CubeRenderTarget;
	readonly size = LOCAL_REFLECTION_FACE_SIZE;
	#renderer: WebGPURenderer;
	#backend: 'webgpu' | 'webgl2';
	#onDispose: () => void;
	#disposed = false;

	constructor(
		renderer: WebGPURenderer,
		backend: 'webgpu' | 'webgl2',
		cube: CubeRenderTarget,
		pmrem: CubeRenderTarget,
		local: ReflectionPlacement,
		onDispose: () => void,
	) {
		this.#renderer = renderer;
		this.#backend = backend;
		this.cube = cube;
		this.pmrem = pmrem;
		this.texture = pmrem.texture;
		this.local = local;
		this.#onDispose = onDispose;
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
		} catch {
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
		this.cube.dispose();
		this.pmrem.dispose();
		this.#onDispose();
	}
}

/**
 * The capture owner for one Canvas generation.
 *
 * `request` is the store's staging unit: it captures the cube face by face,
 * yields between faces, checks the accepted epoch again before filtering, and
 * installs one PMREM. A failure disposes everything it allocated and throws; the
 * store keeps the previous accepted product.
 */
export function createLocalReflectionCapture(deps: LocalCaptureDeps) {
	let stats: LocalCaptureStats = {
		captures: 0,
		faces: 0,
		filterRuns: 0,
		filterMs: 0,
		cancelledFaces: 0,
		staleCaptures: 0,
		installs: 0,
		peakLiveBytes: 0,
		liveBytes: 0,
		liveTargets: 0,
		lastOriginChoice: null,
		lastFar: null,
	};
	let peakLiveBytes = 0;

	function publish(): void {
		deps.onStats?.(stats);
	}

	function addLive(bytes: number): void {
		stats = { ...stats, liveBytes: stats.liveBytes + bytes, liveTargets: stats.liveTargets + 1 };
		peakLiveBytes = Math.max(peakLiveBytes, stats.liveBytes);
		stats = { ...stats, peakLiveBytes };
	}

	function removeLive(bytes: number): void {
		stats = {
			...stats,
			liveBytes: Math.max(0, stats.liveBytes - bytes),
			liveTargets: Math.max(0, stats.liveTargets - 1),
		};
	}

	return {
		request(plan: LocalCapturePlan) {
			return {
				key: plan.key,
				acceptedKey: plan.key,
				realize: async (signal: AbortSignal) => {
					const renderer = deps.renderer();
					const scene = deps.scene();
					if (renderer === null || scene === null) throw new Error('no local capture canvas');
					await renderer.init();
					if (signal.aborted) throw abortError();
					const expectedEpoch = deps.epoch();
					stats = {
						...stats,
						lastOriginChoice: plan.originChoice,
						lastFar: plan.far,
					};
					const cube = new CubeRenderTarget(LOCAL_REFLECTION_FACE_SIZE, {
						minFilter: LinearFilter,
						magFilter: LinearFilter,
						generateMipmaps: false,
						type: HalfFloatType,
						colorSpace: LinearSRGBColorSpace,
						depthBuffer: true,
						samples: 0,
					});
					cube.texture.mapping = CubeReflectionMapping;
					cube.texture.name = 'LocalReflectionCapture';
					addLive(cubeBytes(LOCAL_REFLECTION_FACE_SIZE));
					publish();
					const saved = saveRenderer(renderer);
					const scope = beginCaptureScope(deps.captureScope(), 'local-reflection-capture');
					const muted = muteReflectionInputs(scene);
					const untagLights = tagCaptureLights(scene);
					let pmrem: CubeRenderTarget | null = null;
					let pmremCounted = false;
					let installed: LocalProduct | null = null;
					try {
						for (let face = 0; face < 6; face += 1) {
							await idleChunk();
							if (signal.aborted || deps.epoch() !== expectedEpoch) {
								stats = { ...stats, cancelledFaces: stats.cancelledFaces + 1 };
								throw abortError();
							}
							tagCaptureRoots(deps.captureRoots());
							const camera = captureCamera(
								LOCAL_REFLECTION_NEAR,
								plan.far,
								face,
								plan.origin,
								renderer.coordinateSystem,
							);
							// Mute and restore around each face, not around the whole session: a
							// presented frame between faces must keep its display response and must
							// not render into the cube face the capture owns.
							const unmuteLocal = muteLocalReflectionForCapture();
							muted.mute();
							beginLinearCapture(renderer);
							try {
								renderer.setRenderTarget(cube, face);
								renderer.render(scene, camera);
							} finally {
								restoreRenderer(renderer, saved);
								muted.restore();
								unmuteLocal();
							}
							stats = { ...stats, faces: stats.faces + 1 };
						}
						stats = { ...stats, captures: stats.captures + 1 };
						// The filter is its own bounded unit: yield first so a gesture or a
						// due presented frame is not blocked by starting it.
						await idleChunk();
						if (signal.aborted || deps.epoch() !== expectedEpoch) throw abortError();
						const filterSaved = saveRenderer(renderer);
						const generator = new PMREMGenerator(renderer);
						const started = performance.now();
						try {
							beginLinearCapture(renderer);
							pmrem = generator.fromCubemap(cube.texture);
						} finally {
							restoreRenderer(renderer, filterSaved);
							generator.dispose();
						}
						const filterMs = performance.now() - started;
						stats = {
							...stats,
							filterRuns: stats.filterRuns + 1,
							filterMs: stats.filterMs + filterMs,
						};
						pmrem.texture.name = 'LocalReflectionPMREM';
						addLive(PMREM_BYTES);
						pmremCounted = true;
						if (signal.aborted || deps.epoch() !== expectedEpoch) {
							stats = { ...stats, staleCaptures: stats.staleCaptures + 1 };
							throw abortError();
						}
						installed = new LocalProduct(
							renderer,
							deps.backend(),
							cube,
							pmrem,
							{
								kind: 'local',
								box: plan.box,
								origin: plan.origin,
								contentKey: plan.contentKey,
							},
							() => {
								// One cube and one PMREM, counted as two allocations; each is a
								// separate live-target decrement even though both go together.
								removeLive(cubeBytes(LOCAL_REFLECTION_FACE_SIZE));
								removeLive(PMREM_BYTES);
								publish();
							},
						);
						stats = { ...stats, installs: stats.installs + 1 };
						peakLiveBytes = Math.max(peakLiveBytes, stats.liveBytes);
						stats = { ...stats, peakLiveBytes };
						publish();
						return installed satisfies InstalledReflection & ReflectionTarget;
					} catch (error) {
						// Anything not transferred to a product is released here, exactly
						// once; a late face or a late filter can never publish into a newer
						// accepted world.
						if (installed !== null) {
							installed.dispose();
						} else {
							pmrem?.dispose();
							cube.dispose();
							if (pmremCounted) removeLive(PMREM_BYTES);
							removeLive(cubeBytes(LOCAL_REFLECTION_FACE_SIZE));
							publish();
						}
						throw error;
					} finally {
						untagLights();
						scope();
						restoreRenderer(renderer, saved);
					}
				},
			};
		},
		stats(): LocalCaptureStats {
			return stats;
		},
		dispose(): void {
			publish();
		},
	};
}

export type LocalReflectionCapture = ReturnType<typeof createLocalReflectionCapture>;

/** The far plane: the farthest registered participant corner plus one metre. */
export function localCaptureFar(origin: LocalVec3, bounds: readonly LocalBounds3[]): number {
	let farthest = 2;
	for (const bound of bounds) farthest = Math.max(farthest, boundsDistance(origin, bound));
	return farthest + LOCAL_REFLECTION_FAR_MARGIN;
}
