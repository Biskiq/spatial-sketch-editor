/**
 * The local capture's PMREM filter and its bounded target pool.
 *
 * The pool owns the render targets it hands to products; allocation is public
 * (`fromCubemap(cube, target)`) and no generator internals are patched. A
 * product's filtered target stays active until retirement, then waits for the
 * submitted queue in `createGpuRetirement`; only after that may it return to the
 * pool or be destroyed. The generator's own source target is registered as
 * scratch for its lifetime.
 */
import type { CubeRenderTarget, WebGPURenderer } from 'three/webgpu';
import { CubeRenderTarget as CubeTarget, PMREMGenerator } from 'three/webgpu';
import {
	HalfFloatType,
	LinearMipmapLinearFilter,
	LinearSRGBColorSpace,
} from 'three';
import { beginLinearCapture, restoreRenderer, saveRenderer } from './local-reflection-capture-basis';
import { createGpuRetirement } from './reflection-retirement';
import type {
	ReflectionResourceLedger,
	ReflectionResourceToken,
} from './reflection-resource-ledger';

const PMREM_SIZE = 256;
const PMREM_MAX_LOD = 5;

/** The published mip chain: 256² through 8², six faces, RGBA half. */
function pmremBytes(): number {
	let total = 0;
	for (let level = PMREM_SIZE; level >= 8; level >>= 1) total += level * level * 6 * 8;
	return total;
}

/** The generator's internal 256² source cube, with its depth buffer. */
export const PMREM_SCRATCH_BYTES = PMREM_SIZE * PMREM_SIZE * 6 * 8 * 2;
export const PMREM_BYTES = pmremBytes();
const POOL_LIMIT = 2;

type Pooled = { target: CubeRenderTarget; token: ReflectionResourceToken };

export type FilteredPmrem = {
	readonly target: CubeRenderTarget;
	readonly token: ReflectionResourceToken;
};

export function createLocalPmremFilter(
	renderer: WebGPURenderer,
	ledger: ReflectionResourceLedger,
	beginScope: () => () => void,
) {
	let generator: PMREMGenerator | null = null;
	let scratch: ReflectionResourceToken | null = null;
	let disposed = false;
	const pool: Pooled[] = [];
	const retirement = createGpuRetirement(renderer);

	function createTarget(): CubeRenderTarget {
		const target = new CubeTarget(PMREM_SIZE, {
			minFilter: LinearMipmapLinearFilter,
			generateMipmaps: false,
			type: HalfFloatType,
			colorSpace: LinearSRGBColorSpace,
			depthBuffer: false,
		});
		for (let lod = 0; lod <= PMREM_MAX_LOD; lod += 1) {
			const size = PMREM_SIZE >> lod;
			(target.texture as unknown as { mipmaps: { width: number; height: number }[] }).mipmaps.push({
				width: size,
				height: size,
			});
		}
		target.texture.name = 'LocalReflectionPMREM';
		target.texture.isPMREMTexture = true;
		return target;
	}

	function ensureGenerator(): PMREMGenerator {
		if (generator !== null) return generator;
		generator = new PMREMGenerator(renderer);
		scratch = ledger.track(PMREM_SCRATCH_BYTES, 'scratch', 'PMREM generator source');
		return generator;
	}

	function acquire(): FilteredPmrem {
		const recycled = pool.pop();
		if (recycled !== undefined) {
			recycled.token.transition('staging');
			return recycled;
		}
		const target = createTarget();
		return { target, token: ledger.track(PMREM_BYTES, 'staging', 'PMREM filter target') };
	}

	function release(filtered: FilteredPmrem): void {
		filtered.token.transition('pending-retirement');
		retirement.retire(() => {
			if (!disposed && pool.length < POOL_LIMIT) {
				pool.push({ target: filtered.target, token: filtered.token });
				filtered.token.transition('pooled');
				return;
			}
			filtered.target.dispose();
			filtered.token.release();
		});
	}

	return {
		/** One synchronous filter unit: no renderer state survives this call. */
		filter(cube: CubeRenderTarget): FilteredPmrem {
			if (disposed) throw new Error('local PMREM filter is disposed');
			const filtered = acquire();
			const saved = saveRenderer(renderer);
			const endScope = beginScope();
			try {
				const active = ensureGenerator();
				beginLinearCapture(renderer);
				active.fromCubemap(cube.texture, filtered.target);
				filtered.target.texture.name = 'LocalReflectionPMREM';
				filtered.target.texture.isPMREMTexture = true;
				return filtered;
			} catch (error) {
				// A failed filter may already have submitted partial work. Retire
				// its target through the queue rather than destroying it here.
				filtered.token.transition('pending-retirement');
				retirement.retire(() => {
					filtered.target.dispose();
					filtered.token.release();
				});
				throw error;
			} finally {
				endScope();
				restoreRenderer(renderer, saved);
			}
		},
		release,
		pendingRetirements(): number {
			return retirement.pending();
		},
		dispose(): void {
			if (disposed) return;
			disposed = true;
			// Pool entries are no longer bound to a material, but a render that
			// submitted before the replacement binding may still reference one.
			// Retire them through the submitted queue like an active target.
			for (const entry of pool.splice(0)) {
				entry.token.transition('pending-retirement');
				retirement.retire(() => {
					entry.target.dispose();
					entry.token.release();
				});
			}
			const active = generator;
			const source = scratch;
			generator = null;
			scratch = null;
			if (active !== null || source !== null) {
				source?.transition('pending-retirement');
				retirement.retire(() => {
					active?.dispose();
					source?.release();
				});
			}
		},
	};
}
