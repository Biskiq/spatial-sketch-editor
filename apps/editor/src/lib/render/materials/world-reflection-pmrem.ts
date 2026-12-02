import { HalfFloatType, LinearMipmapLinearFilter, LinearSRGBColorSpace } from 'three';
import { CubeRenderTarget, PMREMGenerator, RendererUtils, type WebGPURenderer } from 'three/webgpu';
import type { WorldReflectionSource } from '../world-reflection';
import { worldReflectionTexture } from './world-reflection-source';

/** Stage, Visitor and inspection all use the same portable renderer and source dispatch. */
export function worldReflectionRequest(
	renderer: WebGPURenderer,
	source: WorldReflectionSource,
	acceptedKey?: string,
) {
	return {
		key: source.key,
		acceptedKey,
		async realize(signal: AbortSignal) {
			await renderer.init();
			signal.throwIfAborted();
			const state = RendererUtils.saveRendererState(renderer);
			const texture = worldReflectionTexture(source);
			let generator: PMREMGenerator | undefined;
			let target: CubeRenderTarget | undefined;
			try {
				generator = new PMREMGenerator(renderer);
				// r187's equirectangular cube and mip sizes. Supplying the output
				// gives this generation ownership even when a render pass throws.
				const size = texture.image.width / 4;
				target = new CubeRenderTarget(size, {
					minFilter: LinearMipmapLinearFilter,
					generateMipmaps: false,
					type: HalfFloatType,
					colorSpace: LinearSRGBColorSpace,
					depthBuffer: false,
				});
				for (let width = size; width >= 16; width /= 2) {
					(target.texture.mipmaps as { width: number; height: number }[]).push({
						width,
						height: width,
					});
				}
				target.texture.isPMREMTexture = true;
				try {
					generator.fromEquirectangular(texture, target);
				} finally {
					RendererUtils.restoreRendererState(renderer, state);
				}
				return target;
			} catch (error) {
				target?.dispose();
				throw error;
			} finally {
				generator?.dispose();
				texture.dispose();
			}
		},
	};
}
