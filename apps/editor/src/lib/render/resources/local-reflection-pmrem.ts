/**
 * The local capture's PMREM filter and its two-target pool.
 *
 * PMREM generation allocates a render target per call. Destroying a retired one
 * while a submitted draw still samples it is a WebGPU validation error, and a
 * fresh target per capture grows without bound. The pool reuses targets only
 * after the queue has had a frame to stop sampling them; the generator itself is
 * kept for the capture owner's life.
 */
import type { CubeRenderTarget, WebGPURenderer } from 'three/webgpu';
import { PMREMGenerator } from 'three/webgpu';
import {
	beginLinearCapture,
	restoreRenderer,
	saveRenderer,
} from './local-reflection-capture-basis';

/** The PMREM's published mip chain (the generator's 256 minimum). */
function pmremBytes(): number {
	let total = 0;
	for (let level = 256; level >= 8; level >>= 1) total += level * level * 6 * 8;
	return total;
}

export const PMREM_BYTES = pmremBytes();

export function createLocalPmremFilter(renderer: WebGPURenderer) {
	let generator: PMREMGenerator | null = null;
	let disposed = false;
	const pool: CubeRenderTarget[] = [];
	function release(pmrem: CubeRenderTarget): void {
		setTimeout(() => {
			if (disposed || pool.length >= 2) pmrem.dispose();
			else pool.push(pmrem);
		}, 250);
	}
	function captureGenerator(): PMREMGenerator {
		if (generator !== null) return generator;
		const created = new PMREMGenerator(renderer);
		const allocate = (
			created as unknown as { _allocateTarget: () => CubeRenderTarget }
		)._allocateTarget.bind(created);
		(created as unknown as { _allocateTarget: () => CubeRenderTarget })._allocateTarget = () =>
			pool.pop() ?? allocate();
		generator = created;
		return created;
	}
	return {
		async filter(cube: CubeRenderTarget): Promise<CubeRenderTarget> {
			const active = captureGenerator();
			const saved = saveRenderer(renderer);
			try {
				beginLinearCapture(renderer);
				return active.fromCubemap(cube.texture);
			} finally {
				restoreRenderer(renderer, saved);
				// The filter's commands are submitted asynchronously; its internal
				// source target is named PMREM and must not be destroyed while that
				// submit still references it.
				const device = (
					renderer as unknown as {
						backend?: { device?: { queue?: { onSubmittedWorkDone?: () => Promise<void> } } };
					}
				).backend?.device;
				await device?.queue?.onSubmittedWorkDone?.();
			}
		},
		release,
		dispose(): void {
			disposed = true;
			for (const target of pool) target.dispose();
			pool.length = 0;
			const active = generator;
			generator = null;
			if (active === null) return;
			const device = (
				renderer as unknown as {
					backend?: { device?: { queue?: { onSubmittedWorkDone?: () => Promise<void> } } };
				}
			).backend?.device;
			if (device?.queue?.onSubmittedWorkDone !== undefined) {
				void device.queue.onSubmittedWorkDone().then(
					() => active.dispose(),
					() => active.dispose(),
				);
			} else {
				active.dispose();
			}
		},
	};
}
