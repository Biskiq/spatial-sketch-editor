import {
	CubeTexture,
	DataTexture,
	DataUtils,
	EquirectangularReflectionMapping,
	HalfFloatType,
	LinearFilter,
	LinearSRGBColorSpace,
	SRGBColorSpace,
} from 'three';
import type { GeographicEnvironmentLook } from './geographic-environment';
import { srgbByte, type resolveSkyLook } from './sky-atmosphere';
import { skyDirection } from './sky-time';

export type SkyColors = Pick<ReturnType<typeof resolveSkyLook>, 'zenith' | 'horizon' | 'glow'>;

/** Sample the same accepted linear gradient and glow for sky and reflection. */
export function skyGradientSampler({ zenith, horizon, glow }: SkyColors) {
	const direction = glow && skyDirection(glow.bearing, 0);
	return (
		x: number,
		y: number,
		z: number,
		target: Uint8Array | Float32Array,
		offset: number,
		encode: (value: number) => number = (value) => value,
	): void => {
		const elevation = Math.max(0, y);
		const lobe =
			glow && direction ? glow.strength * Math.max(0, x * direction[0] + z * direction[2]) ** 8 : 0;
		for (let channel = 0; channel < 3; channel++) {
			const base = horizon[channel]! + (zenith[channel]! - horizon[channel]!) * elevation;
			target[offset + channel] = encode(base + ((glow?.color[channel] ?? base) - base) * lobe);
		}
	};
}

/**
 * The geographic field as a scene-linear HDR equirectangular background.
 *
 * The visible World, the local reflection capture and the inspector all read
 * the same disc-free field; the Sun and Moon are drawn as separate analytic
 * sprites so a capture cannot double-count a body that direct BRDF shading
 * already supplies. Three caches its equirect-to-cube conversion by texture
 * identity, so an edit installs a **new** texture rather than mutating one in
 * place and disposes the previous texture. Without that, a later instant would
 * keep the first source's sky.
 *
 * Below the local horizon the background is the open ground's outgoing radiance
 * (`groundRadiance`), the same lower hemisphere the exterior reflection, LF5
 * skylight quadrature, LF6 escape and their references read. The disc-free
 * field carries no Earth intersection, so sampling it below the horizon gives
 * near-zero radiance and a black ring beyond the ground disc. E1's field, once
 * it includes ground reflectance and Earth intersection, supersedes this rule.
 */
export const GEOGRAPHIC_SKY_WIDTH = 256;
export const GEOGRAPHIC_SKY_HEIGHT = 128;

export function createGeographicSkyBackground(look: GeographicEnvironmentLook) {
	let current: DataTexture | null = null;
	let lastKey: string | null = null;

	function update(next: GeographicEnvironmentLook): DataTexture {
		// Ground albedo is not part of the optical key; the ground radiance is.
		const key = `${next.opticalKey}|${next.groundRadiance.join(',')}`;
		if (current !== null && lastKey === key) return current;
		const storageScale = 2 ** next.storageExponent;
		const up = next.field.frame.up;
		const ground = next.groundRadiance;
		const data = new Uint16Array(GEOGRAPHIC_SKY_WIDTH * GEOGRAPHIC_SKY_HEIGHT * 4);
		for (let row = 0; row < GEOGRAPHIC_SKY_HEIGHT; row += 1) {
			const v = (row + 0.5) / GEOGRAPHIC_SKY_HEIGHT;
			const latitude = (v - 0.5) * Math.PI;
			const cosLatitude = Math.cos(latitude);
			const y = Math.sin(latitude);
			for (let column = 0; column < GEOGRAPHIC_SKY_WIDTH; column += 1) {
				const u = (column + 0.5) / GEOGRAPHIC_SKY_WIDTH;
				const longitude = (u - 0.5) * Math.PI * 2;
				const direction: [number, number, number] = [
					cosLatitude * Math.cos(longitude),
					y,
					cosLatitude * Math.sin(longitude),
				];
				const below = direction[0] * up[0] + direction[1] * up[1] + direction[2] * up[2] < 0;
				const radiance = below ? ground : next.field.sample(direction);
				const offset = (row * GEOGRAPHIC_SKY_WIDTH + column) * 4;
				data[offset] = DataUtils.toHalfFloat(radiance[0] * storageScale);
				data[offset + 1] = DataUtils.toHalfFloat(radiance[1] * storageScale);
				data[offset + 2] = DataUtils.toHalfFloat(radiance[2] * storageScale);
				data[offset + 3] = DataUtils.toHalfFloat(1);
			}
		}
		const texture = new DataTexture(data, GEOGRAPHIC_SKY_WIDTH, GEOGRAPHIC_SKY_HEIGHT);
		texture.type = HalfFloatType;
		texture.mapping = EquirectangularReflectionMapping;
		texture.colorSpace = LinearSRGBColorSpace;
		texture.magFilter = LinearFilter;
		texture.minFilter = LinearFilter;
		texture.generateMipmaps = false;
		texture.needsUpdate = true;
		if (current !== null) current.dispose();
		current = texture;
		lastKey = key;
		return texture;
	}

	const initial = update(look);
	return {
		get texture(): DataTexture {
			return current ?? initial;
		},
		update,
		dispose: () => {
			current?.dispose();
		},
	};
}

const SIZE = 64;

/** Three caches its equirectangular conversion by identity. Upload cube faces directly for live edits. */
export function createSkyBackground() {
	const faces = Array.from({ length: 6 }, () => {
		const data = new Uint8Array(SIZE * SIZE * 4);
		return { data, face: new DataTexture(data, SIZE, SIZE) };
	});
	const texture = new CubeTexture(faces.map(({ face }) => face));
	texture.colorSpace = SRGBColorSpace;

	function update(colors: SkyColors): void {
		const sample = skyGradientSampler(colors);
		for (const [face, { data }] of faces.entries()) {
			for (let row = 0; row < SIZE; row++) {
				for (let column = 0; column < SIZE; column++) {
					const u = (2 * (column + 0.5)) / SIZE - 1;
					const v = 1 - (2 * (row + 0.5)) / SIZE;
					// CubeTexture reflects X before sampling (Three's cube image convention).
					const [x, y, z] =
						face === 0
							? [-1, v, -u]
							: face === 1
								? [1, v, u]
								: face === 2
									? [-u, 1, -v]
									: face === 3
										? [-u, -1, v]
										: face === 4
											? [-u, v, 1]
											: [u, v, -1];
					const length = Math.hypot(x, y, z);
					const offset = (row * SIZE + column) * 4;
					sample(x / length, y / length, z / length, data, offset, srgbByte);
					data[offset + 3] = 255;
				}
			}
		}
		texture.needsUpdate = true;
	}
	return { texture, update };
}
