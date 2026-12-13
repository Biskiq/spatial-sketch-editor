import { fogDepth } from '../weather/bounds';
import { localSky } from '../weather/field';
import { DataUtils } from 'three';
import { rehydrateSkyRadianceMap, type SkyRadianceMapData } from '../atmosphere/spectral/field';
import type { Vec3 } from '../atmosphere/types';
import {
	ATLAS_COLUMNS,
	directions,
	dot,
	DIRECTION_COUNT,
	FACE_SIZE,
	IRRADIANCE_SIZE,
	MOMENT_SIZE,
	paddedOctTile,
	type SiteGrid,
} from './sampling';

const toHalf = DataUtils.toHalfFloat;
const irradianceDirections = paddedOctTile(IRRADIANCE_SIZE);
const momentDirections = paddedOctTile(MOMENT_SIZE);

export type Site = {
	readonly origin: Vec3;
	readonly active: boolean;
	readonly depth: Float32Array;
	readonly hit: Uint8Array;
};

/** LF4's accepted light field, with no presentation state or body discs. */
/** The World's Earth-intersected field: every quadrature direction reads it, below the horizon too. */
export type SkyInput = {
	readonly field: SkyRadianceMapData;
};

export type AtlasRequest = {
	readonly grid: SiteGrid;
	readonly sites: readonly Site[];
	readonly sky: SkyInput;
};

export type AtlasResult = {
	readonly irradiance: Uint16Array;
	readonly moments: Uint16Array;
	readonly depth: Float32Array;
	readonly sites: Float32Array;
	readonly exponent: number;
};

export const cosineWeights = irradianceDirections.map((normal) =>
	Float32Array.from(
		directions,
		({ direction, omega }) => Math.max(0, dot(normal, direction)) * omega,
	),
);

export function tileOffset(index: number, texel: number, stride: number): number {
	const x = (index % ATLAS_COLUMNS) * stride + (texel % stride);
	const y = Math.floor(index / ATLAS_COLUMNS) * stride + Math.floor(texel / stride);
	return y * ATLAS_COLUMNS * stride + x;
}

/** Direction to face and continuous texel coordinates (edge = -0.5). */
export function cubeTexel([x, y, z]: Vec3): [face: number, column: number, row: number] {
	const [ax, ay, az] = [Math.abs(x), Math.abs(y), Math.abs(z)];
	const face =
		ax >= ay && ax >= az ? (x >= 0 ? 0 : 1) : ay >= az ? (y >= 0 ? 2 : 3) : z >= 0 ? 4 : 5;
	const major = Math.max(ax, ay, az);
	const u = face === 0 ? z : face === 1 ? -z : face < 4 ? -x : face === 4 ? -x : x;
	const v = face === 2 ? -z : face === 3 ? z : y;
	return [face, ((u / major + 1) * FACE_SIZE) / 2 - 0.5, ((v / major + 1) * FACE_SIZE) / 2 - 0.5];
}

const momentKernel = momentDirections.map((normal) => {
	const [face, x, y] = cubeTexel(normal);
	const cx = Math.min(FACE_SIZE - 1, Math.max(0, x));
	const cy = Math.min(FACE_SIZE - 1, Math.max(0, y));
	const ix = Math.floor(cx);
	const iy = Math.floor(cy);
	const x2 = Math.min(ix + 1, FACE_SIZE - 1);
	const y2 = Math.min(iy + 1, FACE_SIZE - 1);
	const tx = cx - ix;
	const ty = cy - iy;
	const base = face * FACE_SIZE ** 2;
	return {
		indices: [
			base + iy * FACE_SIZE + ix,
			base + iy * FACE_SIZE + x2,
			base + y2 * FACE_SIZE + ix,
			base + y2 * FACE_SIZE + x2,
		],
		weights: [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty],
	};
});

function writeMoments(array: Uint16Array, index: number, depth: Float32Array): void {
	for (const [texel, kernel] of momentKernel.entries()) {
		let mean = 0;
		let second = 0;
		for (const [tap, sample] of kernel.indices.entries()) {
			const distance = depth[sample]!;
			const weight = kernel.weights[tap]!;
			mean += distance * weight;
			second += distance * distance * weight;
		}
		const offset = 2 * tileOffset(index, texel, MOMENT_SIZE + 2);
		array[offset] = toHalf(mean);
		array[offset + 1] = toHalf(second);
	}
}

export function prepareSkyQuadrature(sky: SkyInput) {
	const field = rehydrateSkyRadianceMap(sky.field);
	const samples = directions.map(({ direction }) => field.sample(direction));
	let peak = 0;
	for (const rgb of samples) peak = Math.max(peak, ...rgb);
	const at =
		field.weather || field.fog?.length
			? (origin: Vec3, i: number) => {
					const d = directions[i]!.direction;
					const L = field.weather ? localSky(sky.field, d, origin) : samples[i]!;
					const t = field.fog?.length ? Math.exp(-fogDepth(field.fog, origin, d)) : 1;
					return [L[0] * t, L[1] * t, L[2] * t] as const;
				}
			: undefined;
	return { samples, ...(at ? { at } : {}), exponent: radianceExponent(peak) };
}

/** Reserve a factor of four for the cosine integral and half-float headroom.
 * The inverse power of two is applied after lookup, including night reads. */
export function radianceExponent(peak: number): number {
	return peak > 0 ? Math.max(-64, Math.min(64, Math.floor(Math.log2(8192 / peak)))) : 0;
}

export function integrateAtlas(
	{ grid, sites, sky }: AtlasRequest,
	{ samples, at, exponent } = prepareSkyQuadrature(sky),
): AtlasResult {
	const is = IRRADIANCE_SIZE + 2;
	const ms = MOMENT_SIZE + 2;
	const rows = Math.ceil(grid.count / ATLAS_COLUMNS);
	const irradiance = new Uint16Array(4 * ATLAS_COLUMNS * rows * is ** 2);
	const moments = new Uint16Array(2 * ATLAS_COLUMNS * rows * ms ** 2);
	const depth = new Float32Array(grid.count * DIRECTION_COUNT);
	const meta = new Float32Array(4 * grid.count);
	const scale = 2 ** exponent;
	for (const [index, site] of sites.entries()) {
		if (!site.active) continue;
		meta.set([...site.origin, 1], index * 4);
		depth.set(site.depth, index * DIRECTION_COUNT);
		writeMoments(moments, index, site.depth);
		const local = at ? directions.map((_, i) => at(site.origin, i)) : samples;
		const escapes: number[] = [];
		for (let j = 0; j < DIRECTION_COUNT; j += 1) {
			if (site.hit[j] === 0) escapes.push(j);
		}
		for (const [texel, weights] of cosineWeights.entries()) {
			let red = 0;
			let green = 0;
			let blue = 0;
			for (const j of escapes) {
				const weight = weights[j]!;
				const rgb = local[j]!;
				red += rgb[0] * weight;
				green += rgb[1] * weight;
				blue += rgb[2] * weight;
			}
			const offset = 4 * tileOffset(index, texel, is);
			irradiance[offset] = toHalf(red * scale);
			irradiance[offset + 1] = toHalf(green * scale);
			irradiance[offset + 2] = toHalf(blue * scale);
			irradiance[offset + 3] = toHalf(1);
		}
	}
	return { irradiance, moments, depth, sites: meta, exponent };
}
