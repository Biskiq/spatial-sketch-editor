/**
 * G4 Stage 6b WS8 · what each pixel looks at, for the display denoiser.
 *
 * Colour and normal of the first surface a path bounces on broadly. Behind a pane, or in a sharp
 * reflection, that is the surface seen there, so its edges are kept as well. They hold no light.
 */
import type { EyeBounce } from './bounce-filter';
import type { SurfaceShading } from '../optics/types';

/** Colour, then normal. */
export const GUIDE_CHANNELS = 6;

export function createGuideImages(
	width: number,
	height: number,
	shading: ReadonlyMap<string, SurfaceShading>,
) {
	const sums = new Float32Array(width * height * GUIDE_CHANNELS);
	return {
		bytes: 2 * sums.byteLength,
		sums,
		/** Add sums made elsewhere for these pixels. */
		merge(part: Float32Array, pixels: ArrayLike<number>) {
			for (let i = 0; i < pixels.length; i++)
				for (let c = 0; c < GUIDE_CHANNELS; c++)
					sums[pixels[i]! * GUIDE_CHANNELS + c]! += part[i * GUIDE_CHANNELS + c]!;
		},
		/** One sample. Without a broad bounce nothing tells the surfaces apart: plain white. */
		add(pixel: number, bounce: EyeBounce | null) {
			const at = pixel * GUIDE_CHANNELS;
			const surface = bounce ? shading.get(bounce.surface.split('|')[1]!) : undefined;
			for (let c = 0; c < 3; c++) {
				sums[at + c]! += surface
					? Math.min(1, surface.rho[c]! * (1 - surface.metalness) + surface.f0[c]!)
					: 1;
				if (bounce) sums[at + 3 + c]! += bounce.normal[c]!;
			}
		},
		/** Means so far; pixels without samples stay zero. */
		read(counts: Uint32Array): Float32Array {
			const means = new Float32Array(sums.length);
			for (let i = 0; i < sums.length; i++)
				means[i] = sums[i]! / Math.max(1, counts[Math.floor(i / GUIDE_CHANNELS)]!);
			return means;
		},
	};
}
