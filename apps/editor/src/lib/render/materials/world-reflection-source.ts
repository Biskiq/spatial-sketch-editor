import type { DataTexture } from 'three';
import { skyGradientSampler } from '../sky-background';
import type { WorldReflectionSource } from '../world-reflection';
import {
	directionFor,
	environmentTexture,
	libraryStudioEnvironmentPixels,
	STUDIO_ENVIRONMENT_HEIGHT as HEIGHT,
	STUDIO_ENVIRONMENT_WIDTH as WIDTH,
} from './analytic-environment';

export function worldReflectionTexture(source: WorldReflectionSource): DataTexture {
	if (source.recipe === 'gallery-light/1') {
		const pixels = libraryStudioEnvironmentPixels();
		const [r, g, b] = source.tint;
		// Every Studio input texel is neutral, so this ratio normalizes the complete field.
		const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
		for (let offset = 0; offset < pixels.length; offset += 4) {
			pixels[offset] = (pixels[offset]! * r) / luminance;
			pixels[offset + 1] = (pixels[offset + 1]! * g) / luminance;
			pixels[offset + 2] = (pixels[offset + 2]! * b) / luminance;
		}
		return environmentTexture(pixels);
	}
	const pixels = new Float32Array(WIDTH * HEIGHT * 4);
	if (source.recipe === 'exterior-sky/2') {
		for (let row = 0; row < HEIGHT; row++) {
			for (let column = 0; column < WIDTH; column++) {
				const { x, y, z } = directionFor((column + 0.5) / WIDTH, (row + 0.5) / HEIGHT);
				const offset = (row * WIDTH + column) * 4;
				if (y < 0) {
					pixels[offset] = source.ground[0];
					pixels[offset + 1] = source.ground[1];
					pixels[offset + 2] = source.ground[2];
				} else {
					const radiance = source.field.sample([x, y, z]);
					pixels[offset] = radiance[0] * source.gain;
					pixels[offset + 1] = radiance[1] * source.gain;
					pixels[offset + 2] = radiance[2] * source.gain;
				}
				pixels[offset + 3] = 1;
			}
		}
		return environmentTexture(pixels);
	}
	const sample = skyGradientSampler(source);
	for (let row = 0; row < HEIGHT; row++) {
		for (let column = 0; column < WIDTH; column++) {
			const { x, y, z } = directionFor((column + 0.5) / WIDTH, (row + 0.5) / HEIGHT);
			const offset = (row * WIDTH + column) * 4;
			if (y < 0) pixels.set(source.ground, offset);
			else sample(x, y, z, pixels, offset);
			pixels[offset + 3] = 1;
		}
	}
	return environmentTexture(pixels);
}
