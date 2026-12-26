/**
 * The area-mean appearance D1 reads from a surface whose colour, roughness or
 * metalness varies across it.
 *
 * D1 gives each surface one reflectance. The exact flux a textured surface
 * reflects under even light is its area-mean linear albedo, never its tint: a
 * walnut floor is an image under a white factor, and the factor alone would make
 * it reflect like snow. The means are measured from the pixels the surface draws,
 * so total reflected energy is right and only its distribution across the image
 * is averaged. A texture whose pixels cannot be read has no mean, and the caller
 * labels the surface instead of guessing.
 */
import {
	SRGBColorSpace,
	type BufferGeometry,
	type Material,
	type Texture,
	type TypedArray,
} from 'three';
import { finishSourceOf } from '../resources/finish-sampling';

export type MeanAppearance = {
	/** Multiplies the material's own factors; null when a texture cannot be read. */
	readonly color: readonly [number, number, number] | null;
	readonly roughness: number | null;
	readonly metalness: number | null;
	/** True when any factor came from an image. */
	readonly sampled: boolean;
};

/** Larger images are read on an evenly spaced grid of this many texels a side. */
const MAX_SIDE = 256;

const srgbToLinear = (value: number): number =>
	value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const SRGB_BYTES = Float64Array.from({ length: 256 }, (_, byte) => srgbToLinear(byte / 255));

type Pixels = {
	readonly data: ArrayLike<number>;
	readonly stride: number;
	/** The stored value of full intensity. */
	readonly one: number;
};

let canvas: OffscreenCanvas | null = null;

/** Texels as they are stored, without smoothing: averaging sRGB bytes would darken them. */
function pixelsOf(texture: Texture): Pixels | null {
	const image = texture.image as
		| (CanvasImageSource & { width: number; height: number; data?: TypedArray })
		| null
		| undefined;
	if (!image || !(image.width > 0) || !(image.height > 0)) return null;
	if (image.data) {
		const stride = image.data.length / (image.width * image.height);
		if (stride !== 4 && stride !== 3) return null;
		const { data } = image;
		if (data instanceof Uint8Array || data instanceof Uint8ClampedArray)
			return { data, stride, one: 255 };
		return data instanceof Float32Array ? { data, stride, one: 1 } : null;
	}
	if (typeof OffscreenCanvas === 'undefined') return null;
	const width = Math.min(MAX_SIDE, image.width);
	const height = Math.min(MAX_SIDE, image.height);
	try {
		canvas ??= new OffscreenCanvas(MAX_SIDE, MAX_SIDE);
		const context = canvas.getContext('2d', { willReadFrequently: true });
		if (!context) return null;
		context.imageSmoothingEnabled = false;
		context.clearRect(0, 0, width, height);
		context.drawImage(image, 0, 0, width, height);
		return { data: context.getImageData(0, 0, width, height).data, stride: 4, one: 255 };
	} catch {
		// A closed bitmap, a compressed image or one the page may not read.
		return null;
	}
}

type TexelMeans = readonly [number, number, number, number];
const MEANS = new WeakMap<object, Map<string, TexelMeans | null>>();

/** Mean of each channel over the texels a cut-out keeps, colour decoded to linear. */
function texelMeans(texture: Texture, alphaTest: number): TexelMeans | null {
	const srgb = texture.colorSpace === SRGBColorSpace;
	const known = MEANS.get(texture.source) ?? new Map<string, TexelMeans | null>();
	MEANS.set(texture.source, known);
	const key = `${texture.source.version}|${srgb}|${alphaTest}`;
	const cached = known.get(key);
	if (cached !== undefined) return cached;
	const pixels = pixelsOf(texture);
	// An image still loading has no pixels yet; ask again rather than remember that.
	if (!pixels) return null;
	const { data, stride, one } = pixels;
	const sum = [0, 0, 0, 0];
	let kept = 0;
	for (let i = 0; i + stride <= data.length; i += stride) {
		const alpha = stride === 4 ? data[i + 3]! / one : 1;
		if (alpha < alphaTest) continue;
		kept++;
		for (let c = 0; c < 3; c++) {
			const value = data[i + c]!;
			sum[c]! += !srgb ? value / one : one === 255 ? SRGB_BYTES[value]! : srgbToLinear(value);
		}
		sum[3]! += alpha;
	}
	const means: TexelMeans | null =
		kept > 0 ? [sum[0]! / kept, sum[1]! / kept, sum[2]! / kept, sum[3]! / kept] : null;
	known.set(key, means);
	return means;
}

type StockMaps = {
	readonly map?: Texture | null;
	readonly roughnessMap?: Texture | null;
	readonly metalnessMap?: Texture | null;
};

const CHANNEL = { r: 0, g: 1, b: 2, a: 3 } as const;

/** Mean factors of the images a material samples, through either material path. */
export function meanAppearance(material: Material): MeanAppearance {
	const alphaTest = material.alphaTest > 0 ? material.alphaTest : 0;
	const color = (texture: Texture): [number, number, number] | null => {
		const means = texelMeans(texture, alphaTest);
		return means && [means[0], means[1], means[2]];
	};
	const scalar = (texture: Texture, channel: number, invert: boolean): number | null => {
		const means = texelMeans(texture, 0);
		return means && (invert ? 1 - means[channel]! : means[channel]!);
	};
	const finish = finishSourceOf(material);
	if (finish) {
		const entry = (role: string) => finish.plan.entries.find((item) => item.role === role);
		const colorEntry = finish.plan.carrierAlphaOnly ? undefined : entry('color');
		const read = (role: 'roughness' | 'metalness'): number | null => {
			const item = entry(role);
			return item
				? scalar(finish.views[item.view]!, CHANNEL[item.component ?? 'r'], item.invert === true)
				: 1;
		};
		return {
			color: colorEntry ? color(finish.views[colorEntry.view]!) : [1, 1, 1],
			roughness: read('roughness'),
			metalness: read('metalness'),
			sampled: Boolean(colorEntry || entry('roughness') || entry('metalness')),
		};
	}
	const { map, roughnessMap, metalnessMap } = material as StockMaps;
	return {
		color: map ? color(map) : [1, 1, 1],
		roughness: roughnessMap ? scalar(roughnessMap, CHANNEL.g, false) : 1,
		metalness: metalnessMap ? scalar(metalnessMap, CHANNEL.b, false) : 1,
		sampled: Boolean(map || roughnessMap || metalnessMap),
	};
}

const VERTEX_MEANS = new WeakMap<
	BufferGeometry,
	{ readonly key: string; readonly mean: [number, number, number] | null }
>();

/** Area-mean vertex colour of a geometry (linear, as three.js stores it). */
export function meanVertexColor(geometry: BufferGeometry): [number, number, number] | null {
	const position = geometry.getAttribute('position');
	const colors = geometry.getAttribute('color');
	if (!position || !colors) return null;
	const version = (attribute: object) =>
		'version' in attribute
			? attribute.version
			: (attribute as { data: { version: number } }).data.version;
	const key = `${version(position)}|${version(colors)}|${geometry.index?.version}`;
	const known = VERTEX_MEANS.get(geometry);
	if (known?.key === key) return known.mean;
	const { index } = geometry;
	const count = index?.count ?? position.count;
	const sum = [0, 0, 0];
	let total = 0;
	for (let i = 0; i + 3 <= count; i += 3) {
		const [a, b, c] = [0, 1, 2].map((k) => (index ? index.getX(i + k) : i + k)) as [
			number,
			number,
			number,
		];
		const ux = position.getX(b) - position.getX(a);
		const uy = position.getY(b) - position.getY(a);
		const uz = position.getZ(b) - position.getZ(a);
		const vx = position.getX(c) - position.getX(a);
		const vy = position.getY(c) - position.getY(a);
		const vz = position.getZ(c) - position.getZ(a);
		const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
		total += area;
		for (const v of [a, b, c]) {
			sum[0]! += (area * colors.getX(v)) / 3;
			sum[1]! += (area * colors.getY(v)) / 3;
			sum[2]! += (area * colors.getZ(v)) / 3;
		}
	}
	const mean: [number, number, number] | null =
		total > 0 ? [sum[0]! / total, sum[1]! / total, sum[2]! / total] : null;
	VERTEX_MEANS.set(geometry, { key, mean });
	return mean;
}
