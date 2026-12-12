/**
 * The horizon-aware layout of the disc-free World sky field (E1).
 *
 * Rows are spaced in elevation as `el = sign(s)·s²·90°` with `s = 2v − 1`, so
 * texel rows concentrate at the horizon where radiance changes fastest. No row
 * lies on the horizon and sampling never interpolates across it: a direction
 * above the observer's horizon reads only upper rows, one below reads only lower
 * rows. The lower hemisphere is Earth-intersected (ground radiance seen through
 * the atmosphere from the observer), never a constant fill.
 *
 * Values are linear Rec.709 RGB radiance in cd/m² before any view gain, written
 * once from the spectral evaluation.
 */

import type { LocalFrame, Rgb, Vec3 } from '../types';

export const SKY_FIELD_LAYOUT = 'e1-horizon/1' as const;

export type SkyRadianceMap = {
	readonly fog?: readonly import('@portfolio/project-model/units').FogVolume[];
	readonly weather?: import('../../weather/clouds').Weather & { clear: Float32Array };
	readonly layout: typeof SKY_FIELD_LAYOUT;
	readonly width: number;
	readonly height: number;
	/** Atmosphere identity; ground albedo is not part of this key. */
	readonly profileKey: string;
	readonly observerHeightMeters: number;
	readonly frame: LocalFrame;
	/** Effective body directions and above-atmosphere flux. */
	readonly sourcesKey: string;
	/** Recipe identity: atmosphere, ground, basis, layout and quadrature. */
	readonly recipeKey: string;
	/** RGB radiance, row-major by elevation row then azimuth. */
	readonly data: Float32Array;
	sample(direction: Vec3): Rgb;
};

export type SkyRadianceMapData = Omit<SkyRadianceMap, 'sample'>;

/** Elevation in radians of row coordinate `v ∈ [0, 1]`. */
export function fieldRowElevation(v: number): number {
	const s = 2 * v - 1;
	return Math.sign(s) * s * s * (Math.PI / 2);
}

/** Row coordinate `v ∈ [0, 1]` of elevation `el` (radians). */
export function fieldElevationRow(elevation: number): number {
	const e = Math.min(1, Math.max(-1, elevation / (Math.PI / 2)));
	return (Math.sign(e) * Math.sqrt(Math.abs(e)) + 1) / 2;
}

/** Elevation (radians) of the centre of row `y` in a field of `height` rows. */
export function fieldRowCenterElevation(y: number, height: number): number {
	return fieldRowElevation((y + 0.5) / height);
}

const TWO_PI = Math.PI * 2;

function localAngles(frame: LocalFrame, direction: Vec3): { azimuth: number; elevation: number } {
	const length = Math.hypot(direction[0], direction[1], direction[2]) || 1;
	const x =
		(direction[0] * frame.east[0] + direction[1] * frame.east[1] + direction[2] * frame.east[2]) /
		length;
	const y =
		(direction[0] * frame.up[0] + direction[1] * frame.up[1] + direction[2] * frame.up[2]) / length;
	const z =
		(direction[0] * frame.north[0] +
			direction[1] * frame.north[1] +
			direction[2] * frame.north[2]) /
		length;
	let azimuth = Math.atan2(x, z);
	if (azimuth < 0) azimuth += TWO_PI;
	return { azimuth, elevation: Math.asin(Math.min(1, Math.max(-1, y))) };
}

/**
 * Bilinear sample that wraps in azimuth and clamps rows to the hemisphere of
 * `elevation`: the rows `height/2 − 1` and `height/2` straddle the horizon and
 * are never blended.
 */
export function sampleFieldData(map: SkyRadianceMapData, azimuth: number, elevation: number): Rgb {
	const { width, height, data } = map;
	const u = (azimuth / TWO_PI) * width - 0.5;
	let v = fieldElevationRow(elevation) * height - 0.5;
	const half = height / 2;
	if (elevation >= 0) v = Math.max(half, v);
	else v = Math.min(half - 1, v);
	v = Math.min(height - 1, Math.max(0, v));
	const x0 = Math.floor(u);
	const y0 = Math.floor(v);
	const fx = u - x0;
	const fy = v - y0;
	const xa = ((x0 % width) + width) % width;
	const xb = (xa + 1) % width;
	const ya = y0;
	const yb = Math.min(height - 1, y0 + 1);
	const i00 = (ya * width + xa) * 3;
	const i10 = (ya * width + xb) * 3;
	const i01 = (yb * width + xa) * 3;
	const i11 = (yb * width + xb) * 3;
	const out: [number, number, number] = [0, 0, 0];
	for (let c = 0; c < 3; c += 1) {
		const a = data[i00 + c]! * (1 - fx) + data[i10 + c]! * fx;
		const b = data[i01 + c]! * (1 - fx) + data[i11 + c]! * fx;
		out[c] = a * (1 - fy) + b * fy;
	}
	return out;
}

export function sampleSkyField(map: SkyRadianceMapData, direction: Vec3): Rgb {
	const { azimuth, elevation } = localAngles(map.frame, direction);
	return sampleFieldData(map, azimuth, elevation);
}

/** Attach the sampler to plain field data (for example after a worker transfer). */
export function rehydrateSkyRadianceMap(input: SkyRadianceMapData): SkyRadianceMap {
	if (input.layout !== SKY_FIELD_LAYOUT)
		throw new Error(`unsupported sky field layout ${String(input.layout)}`);
	const map: SkyRadianceMap = {
		...input,
		sample(direction: Vec3): Rgb {
			return sampleSkyField(map, direction);
		},
	};
	return map;
}

/** Unit direction for local azimuth (clockwise from north) and elevation, radians. */
export function fieldDirection(frame: LocalFrame, azimuth: number, elevation: number): Vec3 {
	const c = Math.cos(elevation);
	const e = c * Math.sin(azimuth);
	const n = c * Math.cos(azimuth);
	const u = Math.sin(elevation);
	return [
		frame.east[0] * e + frame.north[0] * n + frame.up[0] * u,
		frame.east[1] * e + frame.north[1] * n + frame.up[1] * u,
		frame.east[2] * e + frame.north[2] * n + frame.up[2] * u,
	];
}

/**
 * Cosine-weighted integral of the field over the hemisphere around `normal`,
 * by the field's own texels (solid angle per texel times the clamped cosine).
 */
export function fieldIrradiance(map: SkyRadianceMapData, normal: Vec3): Rgb {
	const out: [number, number, number] = [0, 0, 0];
	const { width, height, data } = map;
	const dAz = TWO_PI / width;
	for (let y = 0; y < height; y += 1) {
		const lo = fieldRowElevation(y / height);
		const hi = fieldRowElevation((y + 1) / height);
		const solid = dAz * (Math.sin(hi) - Math.sin(lo));
		const elevation = fieldRowCenterElevation(y, height);
		for (let x = 0; x < width; x += 1) {
			const d = fieldDirection(map.frame, ((x + 0.5) / width) * TWO_PI, elevation);
			const cosine = d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2];
			if (cosine <= 0) continue;
			const w = cosine * solid;
			const i = (y * width + x) * 3;
			out[0] += data[i]! * w;
			out[1] += data[i + 1]! * w;
			out[2] += data[i + 2]! * w;
		}
	}
	return out;
}
