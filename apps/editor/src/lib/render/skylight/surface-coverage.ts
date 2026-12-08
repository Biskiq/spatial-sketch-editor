import {
	ClampToEdgeWrapping,
	Matrix3,
	MirroredRepeatWrapping,
	NearestFilter,
	NearestMipmapLinearFilter,
	NearestMipmapNearestFilter,
	RepeatWrapping,
	type Texture,
} from 'three';
import type { SourceMaterial } from './participants';

export const MAX_COVERAGE_PIXELS = 1_048_576;
type Wrap = 0 | 1 | 2;
type CoverageTexture = {
	width: number;
	height: number;
	channel: number;
	pixels: Uint8Array;
	matrix: number[];
	wrapS: Wrap;
	wrapT: Wrap;
	flipY: boolean;
	nearest: boolean;
};

export type Coverage = {
	cutoff: number;
	opacity: number;
	vertex: boolean;
	map: CoverageTexture | null;
	alpha: CoverageTexture | null;
};

function wrap(value: number): Wrap {
	if (value === RepeatWrapping) return 1;
	if (value === MirroredRepeatWrapping) return 2;
	return 0;
}

export function createCoverageReader() {
	const planes = new Map<string, CoverageTexture | null>();
	let remaining = MAX_COVERAGE_PIXELS;

	function texture(source: Texture | null, component: number): CoverageTexture | null {
		if (!source) return null;
		const key = source.uuid + ':' + component;
		if (planes.has(key)) return planes.get(key) ?? null;
		planes.set(key, null);
		const image = source.image as
			| (CanvasImageSource & { width: number; height: number; data?: unknown })
			| null;
		const width = image?.width;
		const height = image?.height;
		if (!width || !height || width * height > remaining || image?.data !== undefined) return null;
		let rgba: Uint8ClampedArray;
		try {
			const canvas = new OffscreenCanvas(width, height);
			const context = canvas.getContext('2d', { willReadFrequently: true });
			if (!context) return null;
			context.drawImage(image!, 0, 0);
			rgba = context.getImageData(0, 0, width, height).data;
		} catch {
			return null;
		}
		remaining -= width * height;
		const pixels = new Uint8Array(width * height);
		for (let i = 0; i < pixels.length; i++) pixels[i] = rgba[4 * i + component]!;
		const matrix = source.matrixAutoUpdate
			? new Matrix3().setUvTransform(
					source.offset.x,
					source.offset.y,
					source.repeat.x,
					source.repeat.y,
					source.rotation,
					source.center.x,
					source.center.y,
				)
			: source.matrix;
		const result = {
			width,
			height,
			pixels,
			matrix: matrix.toArray(),
			channel: source.channel,
			wrapS: wrap(source.wrapS ?? ClampToEdgeWrapping),
			wrapT: wrap(source.wrapT ?? ClampToEdgeWrapping),
			// ImageBitmap is baked with the loader's orientation; WebGL and WebGPU
			// ignore Texture.flipY for that source type.
			flipY: source.flipY && !(image instanceof ImageBitmap),
			nearest:
				source.magFilter === NearestFilter &&
				(source.minFilter === NearestFilter ||
					source.minFilter === NearestMipmapNearestFilter ||
					source.minFilter === NearestMipmapLinearFilter),
		};
		planes.set(key, result);
		return result;
	}

	return (material: SourceMaterial) => {
		const mask = material.alphaTest > 0;
		if (!mask && !material.alphaTestNode) return { coverage: null, provisional: false };
		const map = texture(material.map, 3);
		const alpha = texture(material.alphaMap, 1);
		if (
			material.colorNode ||
			material.opacityNode ||
			material.alphaTestNode ||
			(material.map && !map) ||
			(material.alphaMap && !alpha)
		) {
			return { coverage: null, provisional: true };
		}
		return {
			coverage: {
				cutoff: material.alphaTest,
				opacity: material.opacity,
				vertex: material.vertexColors,
				map,
				alpha,
			},
			provisional: false,
		};
	};
}

function index(value: number, size: number, wrap: Wrap) {
	if (wrap === 0) return Math.min(size - 1, Math.max(0, value));
	const period = wrap === 1 ? size : 2 * size;
	const index = ((value % period) + period) % period;
	return index < size ? index : period - 1 - index;
}

export function readCoverage(texture: CoverageTexture, u: number, v: number) {
	const { width, height, matrix, pixels, wrapS, wrapT, nearest } = texture;
	const x = (matrix[0]! * u + matrix[3]! * v + matrix[6]!) * width;
	const t = matrix[1]! * u + matrix[4]! * v + matrix[7]!;
	const y = (texture.flipY ? 1 - t : t) * height;
	const tap = (c: number, r: number) =>
		pixels[index(r, height, wrapT) * width + index(c, width, wrapS)]!;
	if (nearest) return tap(Math.floor(x), Math.floor(y)) / 255;
	const c = Math.floor(x - 0.5);
	const r = Math.floor(y - 0.5);
	const a = x - 0.5 - c;
	const b = y - 0.5 - r;
	return (
		((tap(c, r) * (1 - a) + tap(c + 1, r) * a) * (1 - b) +
			(tap(c, r + 1) * (1 - a) + tap(c + 1, r + 1) * a) * b) /
		255
	);
}
