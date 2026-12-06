import { reproduceSrgb8 } from './reproduction';

/** One IEEE half-float code as a number. */
export function halfToFloat(code: number): number {
	const sign = code & 0x8000 ? -1 : 1;
	const exponent = (code >> 10) & 0x1f;
	const fraction = code & 0x3ff;
	if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
	if (exponent === 31) return fraction === 0 ? sign * Infinity : Number.NaN;
	return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

/**
 * PNG-ready pixels for a **Spatial** snapshot: scene-linear half-float RGBA read
 * back top-down, shouldered by the same `spatial-v1` reference the Stage's shader
 * is held to, then sRGB encoded. This is the one writer for the HDR path too;
 * alpha is forced opaque exactly as in the calibrated path. Non-finite channels
 * read as zero rather than poisoning the image.
 */
export function encodeSpatialSnapshotPixels(
	halfPixels: Uint16Array,
	width: number,
	height: number,
	exposureEV: number,
): Uint8Array {
	if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
		throw new Error(`snapshot size ${width}×${height} is not a positive integer grid`);
	}
	if (halfPixels.length !== width * height * 4) {
		throw new Error(
			`snapshot readback is ${halfPixels.length} half-floats, expected ${width * height * 4} for ${width}×${height}`,
		);
	}
	const out = new Uint8Array(halfPixels.length);
	for (let index = 0; index < halfPixels.length; index += 4) {
		const r = halfToFloat(halfPixels[index]!);
		const g = halfToFloat(halfPixels[index + 1]!);
		const b = halfToFloat(halfPixels[index + 2]!);
		const [sr, sg, sb] = reproduceSrgb8(
			[Number.isFinite(r) ? r : 0, Number.isFinite(g) ? g : 0, Number.isFinite(b) ? b : 0],
			{ kind: 'spatial-v1', exposureEV },
		);
		out[index] = sr;
		out[index + 1] = sg;
		out[index + 2] = sb;
		out[index + 3] = 255;
	}
	return out;
}
