import {
	DataTexture,
	EquirectangularReflectionMapping,
	FloatType,
	LinearFilter,
	LinearSRGBColorSpace,
	RGBAFormat,
	Vector3,
} from 'three';

export const STUDIO_ENVIRONMENT_WIDTH = 128;
export const STUDIO_ENVIRONMENT_HEIGHT = 64;
export const LIBRARY_STUDIO_FLOOR_RADIANCE = 0.22;
export const LIBRARY_STUDIO_CEILING_RADIANCE = 0.55;
export const LIBRARY_STUDIO_KEY_RADIANCE = 2.2;
export const LIBRARY_STUDIO_KEY_DEGREES = 34;
export const LIBRARY_STUDIO_FILL_RADIANCE = 0.9;
export const LIBRARY_STUDIO_FILL_DEGREES = 42;
export const LIBRARY_STUDIO_RIM_RADIANCE = 1.2;
export const LIBRARY_STUDIO_RIM_DEGREES = 18;
export const LIBRARY_STUDIO_KEY_DIRECTION: readonly [number, number, number] = [-0.7, 0.75, 0.9];
export const LIBRARY_STUDIO_FILL_DIRECTION: readonly [number, number, number] = [1, 0.2, 0.6];
export const LIBRARY_STUDIO_RIM_DIRECTION: readonly [number, number, number] = [0.2, 0.5, -1];

type Patch = {
	readonly direction: readonly [number, number, number];
	readonly radiance: number;
	readonly degrees: number;
};

/**
 * The inverse of Three r187's `equirectUV(direction)`:
 *
 * `u = atan2(z, x) / 2π + 1/2`, `v = asin(y) / π + 1/2`.
 *
 * The old formulation used `u` as longitude directly and `+cos` for latitude,
 * which baked every patch at the antipode of the direction it named. Sampling
 * through the renderer's mapping must round-trip to the authored direction.
 */
export function directionFor(u: number, v: number): Vector3 {
	const longitude = (u - 0.5) * Math.PI * 2;
	const latitude = (v - 0.5) * Math.PI;
	const cosLatitude = Math.cos(latitude);
	return new Vector3(
		cosLatitude * Math.cos(longitude),
		Math.sin(latitude),
		cosLatitude * Math.sin(longitude),
	);
}

/** A floor-to-ceiling gradient with soft-edged light patches, as linear RGBA floats. */
export function patchedEnvironmentPixels(
	width: number,
	height: number,
	floor: number,
	ceiling: number,
	patches: readonly Patch[],
): Float32Array {
	const pixels = new Float32Array(width * height * 4);
	const direction = new Vector3();
	const lights = patches.map((patch) => ({
		axis: new Vector3(...patch.direction).normalize(),
		edge: Math.cos((patch.degrees * Math.PI) / 180),
		radiance: patch.radiance,
	}));
	// A soft edge (smoothstep over the outer quarter of each patch's cosine span).
	const soft = (dot: number, edge: number): number => {
		const t = Math.min(Math.max((dot - edge) / ((1 - edge) * 0.25), 0), 1);
		return t * t * (3 - 2 * t);
	};
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			direction.copy(directionFor((x + 0.5) / width, (y + 0.5) / height));
			let radiance = floor + (ceiling - floor) * ((direction.y + 1) / 2);
			for (const light of lights)
				radiance += light.radiance * soft(direction.dot(light.axis), light.edge);
			const offset = (y * width + x) * 4;
			pixels[offset] = radiance;
			pixels[offset + 1] = radiance;
			pixels[offset + 2] = radiance;
			pixels[offset + 3] = 1;
		}
	}
	return pixels;
}

/** The library-studio field as linear RGBA floats, row-major equirectangular. */
export function libraryStudioEnvironmentPixels(
	width = STUDIO_ENVIRONMENT_WIDTH,
	height = STUDIO_ENVIRONMENT_HEIGHT,
): Float32Array {
	return patchedEnvironmentPixels(
		width,
		height,
		LIBRARY_STUDIO_FLOOR_RADIANCE,
		LIBRARY_STUDIO_CEILING_RADIANCE,
		[
			{
				direction: LIBRARY_STUDIO_KEY_DIRECTION,
				radiance: LIBRARY_STUDIO_KEY_RADIANCE,
				degrees: LIBRARY_STUDIO_KEY_DEGREES,
			},
			{
				direction: LIBRARY_STUDIO_FILL_DIRECTION,
				radiance: LIBRARY_STUDIO_FILL_RADIANCE,
				degrees: LIBRARY_STUDIO_FILL_DEGREES,
			},
			{
				direction: LIBRARY_STUDIO_RIM_DIRECTION,
				radiance: LIBRARY_STUDIO_RIM_RADIANCE,
				degrees: LIBRARY_STUDIO_RIM_DEGREES,
			},
		],
	);
}

export function environmentTexture(pixels: Float32Array): DataTexture {
	const texture = new DataTexture(
		pixels,
		STUDIO_ENVIRONMENT_WIDTH,
		STUDIO_ENVIRONMENT_HEIGHT,
		RGBAFormat,
		FloatType,
	);
	texture.mapping = EquirectangularReflectionMapping;
	texture.colorSpace = LinearSRGBColorSpace;
	texture.minFilter = LinearFilter;
	texture.magFilter = LinearFilter;
	texture.generateMipmaps = false;
	texture.needsUpdate = true;
	return texture;
}
