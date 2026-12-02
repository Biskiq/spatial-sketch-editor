import { CubeTexture, DataTexture, SRGBColorSpace } from 'three';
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
