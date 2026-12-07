/**
 * The retained local product and the PMREM-facing face transfer.
 *
 * A product owns its scene-linear cube and its filtered PMREM. Retirement is
 * explicit: no wall-clock delay is assumed. The store installs a replacement
 * synchronously, then the product waits for the renderer's submitted queue and
 * for any active face-read lease before destroying either target. The ledger
 * records the target as pending-retirement throughout that interval.
 */
import type { Texture } from 'three';
import { CubeRenderTarget, type WebGPURenderer } from 'three/webgpu';
import type {
	ReflectionResourceLedger,
	ReflectionResourceToken,
} from './reflection-resource-ledger';
import type { ReflectionPlacement, ReflectionTarget } from './reflection-store';
import {
	LOCAL_REFLECTION_FACE_ORDER,
	LOCAL_REFLECTION_FACE_SIZE,
	type LocalReflectionFaces,
} from './local-reflection-capture-constants';

/** Byte accounting for a half-float cube with a 32-bit depth buffer: six faces, no mip chain. */
export function cubeBytes(size: number): number {
	return size * size * 6 * (8 + 4);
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

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
		signal.addEventListener('abort', onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener('abort', onAbort);
				resolve(value);
			},
			(error) => {
				signal.removeEventListener('abort', onAbort);
				reject(error);
			},
		);
	});
}

export type LocalProductResources = {
	readonly ledger: ReflectionResourceLedger;
	readonly cube: ReflectionResourceToken;
	readonly pmrem: ReflectionResourceToken;
	readonly releasePmrem: (target: CubeRenderTarget, resource: ReflectionResourceToken) => void;
	readonly retire: (release: () => void) => void;
	readonly onReleased: () => void;
};

/**
 * One local product: the retained scene-linear cube, its installed PMREM, and an
 * on-demand readback for an inspection generation. Both GPU targets are owned
 * here and disposed exactly once, after their last reader and submitted draw.
 */
export class LocalProduct implements ReflectionTarget {
	readonly texture: Texture;
	readonly local: ReflectionPlacement;
	readonly key: string;
	readonly cube: CubeRenderTarget;
	readonly pmrem: CubeRenderTarget;
	readonly size = LOCAL_REFLECTION_FACE_SIZE;
	#renderer: WebGPURenderer;
	#backend: 'webgpu' | 'webgl2';
	#resources: LocalProductResources;
	#disposeRequested = false;
	#released = false;
	#leases = 0;
	readonly #lifetime = new AbortController();
	readonly #reads = new Set<Promise<unknown>>();

	constructor(
		renderer: WebGPURenderer,
		backend: 'webgpu' | 'webgl2',
		cube: CubeRenderTarget,
		pmrem: CubeRenderTarget,
		local: ReflectionPlacement,
		resources: LocalProductResources,
	) {
		this.#renderer = renderer;
		this.#backend = backend;
		this.cube = cube;
		this.pmrem = pmrem;
		this.texture = pmrem.texture;
		this.local = local;
		this.key = `local:${local.contentKey}`;
		this.#resources = resources;
		resources.cube.transition('active');
		resources.pmrem.transition('active');
		liveLocalProducts += 1;
	}

	/** The six completed faces, in CubeRenderTarget order, scene-linear. */
	async readFaces(signal: AbortSignal): Promise<LocalReflectionFaces | null> {
		if (
			this.#released ||
			this.#disposeRequested ||
			signal.aborted ||
			this.#lifetime.signal.aborted
		) {
			return null;
		}
		const readSignal = AbortSignal.any([signal, this.#lifetime.signal]);
		this.#leases += 1;
		const run = (async () => {
			const buffers: Float32Array[] = [];
			const pixelCount = this.size * this.size * 4;
			try {
				for (let face = 0; face < 6; face += 1) {
					if (readSignal.aborted || this.#released || this.#disposeRequested) return null;
					// `readRenderTargetPixelsAsync` returns the face's bytes; a half-float
					// target comes back as uint16, which this loop widens to scene-linear float.
					const pixels = (await raceAbort(
						this.#renderer.readRenderTargetPixelsAsync(
							this.cube,
							0,
							0,
							this.size,
							this.size,
							0,
							face,
						),
						readSignal,
					)) as Uint16Array | Float32Array;
					if (readSignal.aborted || this.#released || this.#disposeRequested) return null;
					const floats = new Float32Array(pixelCount);
					for (let index = 0; index < pixelCount; index += 1) {
						const value = pixels[index]!;
						floats[index] = pixels instanceof Uint16Array ? halfToFloat(value) : Number(value);
					}
					buffers.push(floats);
				}
			} catch (error) {
				if (readSignal.aborted) return null;
				// A readback that cannot complete is not a pixel source. Keep the
				// reason visible in DEV evidence rather than turning every failure
				// into the same null payload.
				if (import.meta.env.DEV) console.error('local reflection face read failed', error);
				return null;
			} finally {
				this.#leases -= 1;
				if (this.#disposeRequested && this.#leases === 0) this.#releaseWhenSafe();
			}
			if (readSignal.aborted || this.#released || this.#disposeRequested) return null;
			return {
				key: this.key,
				contentKey: this.local.contentKey,
				box: this.local.box,
				origin: this.local.origin,
				size: this.size,
				faceOrder: LOCAL_REFLECTION_FACE_ORDER,
				faces: buffers,
				backend: this.#backend,
			};
		})();
		this.#reads.add(run);
		try {
			return await run;
		} finally {
			this.#reads.delete(run);
		}
	}

	async drain(): Promise<void> {
		this.#lifetime.abort();
		this.dispose();
		await Promise.allSettled(this.#reads);
	}

	dispose(): void {
		if (this.#disposeRequested) return;
		this.#disposeRequested = true;
		this.#resources.cube.transition('pending-retirement');
		this.#resources.pmrem.transition('pending-retirement');
		if (this.#leases === 0) this.#releaseWhenSafe();
	}

	#releaseWhenSafe(): void {
		if (this.#released) return;
		this.#released = true;
		this.#resources.cube.transition('pending-retirement');
		this.#resources.pmrem.transition('pending-retirement');
		this.#resources.releasePmrem(this.pmrem, this.#resources.pmrem);
		this.#resources.retire(() => {
			this.cube.dispose();
			this.#resources.cube.release();
			this.#resources.onReleased();
			liveLocalProducts = Math.max(0, liveLocalProducts - 1);
		});
	}
}
