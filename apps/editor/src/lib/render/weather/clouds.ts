import type { CloudLayer } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import { column } from './column';

export const triple = (f: (i: number) => number): Vec3 => [f(0), f(1), f(2)];
export const at = (o: Vec3, d: Vec3, s: number) => triple((i) => o[i]! + s * d[i]!);
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const hg = (g: number, u: number) =>
	(1 - g * g) / (4 * Math.PI * Math.max(1e-8, 1 + g * g - 2 * g * u) ** 1.5);
export type Body = { direction: Vec3; directNormalIlluminance: Vec3 };
export type Weather = { layer: CloudLayer; bodies: readonly Body[]; sky: Vec3; ground: Vec3 };

/** Periodic 4096 m footprint. Finite Fourier modes, with an exactly
 * uniform overcast endpoint and monotone density at every position. */
export function coverage(c: CloudLayer, x: number, z: number) {
	const k = (2 * Math.PI) / 4096;
	x = (x - c.originX - c.phaseX) * k;
	z = (z - c.originZ - c.phaseZ) * k;
	const s = cloudTurn(c);
	const noise =
		0.55 * Math.cos(3 * x + z + s) +
		0.3 * Math.sin(2 * x - 5 * z + 2 * s) +
		0.15 * Math.cos(9 * x + 7 * z - 3 * s);
	return c.coverage + Math.min(c.coverage, 1 - c.coverage) * noise;
}
export function density(c: CloudLayer, p: Vec3) {
	const h = c.top - c.base,
		u = (p[1] - c.base) / h;
	return u <= 0 || u >= 1
		? 0
		: (30 * u * u * (1 - u) * (1 - u) * coverage(c, p[0], p[2]) * c.opticalDepth) / h;
}
/** Samples across the layer. */
export const CLOUD_STEPS = 32;
/** The phase of the pattern that a seed stands for. */
export const cloudTurn = (c: CloudLayer) => (Math.imul(c.seed, 0x9e3779b1) * Math.PI) / 2147483648;
function span(c: CloudLayer, o: Vec3, d: Vec3) {
	if (!d[1]) return o[1] > c.base && o[1] < c.top ? ([0, 1e5] as const) : null;
	const a = (c.base - o[1]) / d[1],
		b = (c.top - o[1]) / d[1];
	return [Math.max(0, Math.min(a, b)), Math.max(0, a, b)] as const;
}
export function cloudDepth(c: CloudLayer, o: Vec3, d: Vec3, n = CLOUD_STEPS) {
	const range = span(c, o, d);
	if (!range) return 0;
	const [a, b] = range,
		ds = (b - a) / n;
	let sum = 0;
	for (let i = 0; i < n; i++) sum += density(c, at(o, d, a + (i + 0.5) * ds));
	return sum * ds;
}
/** Most that the cover changes in a metre, over its own range: the wave numbers of its three modes. */
const COVER_SLOPE =
	((0.55 * Math.hypot(3, 1) + 0.3 * Math.hypot(2, 5) + 0.15 * Math.hypot(9, 7)) * 2 * Math.PI) /
	4096;
/** Reach of the tile that a shadow is read from: the corners of a cell of 32 m. */
const TILE_REACH = 32 * Math.SQRT2;
/**
 * No less than `shadow` lets through to any place within `radius` of `o`, for directions up to
 * `angle` from `d`.
 */
export function shadowMost(c: CloudLayer, o: Vec3, d: Vec3, radius: number, angle: number): number {
	const elevation = Math.asin(Math.min(1, d[1]));
	const [low, high] = [elevation - angle, Math.min(Math.PI / 2, elevation + angle)];
	if (low <= 0.02 || o[1] + radius > c.base) return 1;
	// How far apart two of these rays can be anywhere in the layer.
	const rise = c.top - o[1] + radius;
	const spread = (rise / Math.sin(low)) * 2 * Math.tan(angle) + radius * (1 + 1 / Math.tan(low));
	const amplitude = Math.min(c.coverage, 1 - c.coverage);
	const slack = amplitude * COVER_SLOPE * (spread + TILE_REACH);
	// The samples of the layer weigh as much as its depth, to a ten-thousandth.
	const cover = (cloudDepth(c, o, d) * d[1]) / Math.max(1e-9, c.opticalDepth);
	return Math.exp(-0.999 * c.opticalDepth * (Math.max(0, cover - slack) / Math.sin(high)));
}
// Lazy directional optical-depth tiles, shared by all receivers below base.
const tiles = new Map<string, Float64Array>();
export function shadow(c: CloudLayer, o: Vec3, d: Vec3) {
	if (d[1] <= 0 || o[1] > c.base) return Math.exp(-cloudDepth(c, o, d));
	const key = JSON.stringify([c, d]),
		size = 128;
	let tile = tiles.get(key);
	if (!tile) {
		if (tiles.size >= 4) tiles.delete(tiles.keys().next().value!);
		tile = new Float64Array(size * size).fill(NaN);
		tiles.set(key, tile);
	}
	const p = at(o, d, (c.base - o[1]) / d[1]);
	const x = p[0] / 32,
		z = p[2] / 32,
		i = Math.floor(x),
		j = Math.floor(z);
	const read = (a: number, b: number) => {
		const idx = (a & 127) + size * (b & 127);
		if (Number.isNaN(tile[idx])) tile[idx] = cloudDepth(c, [a * 32, c.base, b * 32], d);
		return tile[idx]!;
	};
	return Math.exp(
		-(
			(1 - z + j) * ((1 - x + i) * read(i, j) + (x - i) * read(i + 1, j)) +
			(z - j) * ((1 - x + i) * read(i, j + 1) + (x - i) * read(i + 1, j + 1))
		),
	);
}

/** Scalar weights of each cloud-miss component per unit input, so the
 * radiance is a fixed linear map and every component is qualified alone. */
export function cloudMissParts(w: Weather, o: Vec3, d: Vec3, n = 16) {
	const { layer: c, bodies } = w;
	const range = span(c, o, d);
	if (!range || range[1] <= range[0] || !c.coverage || !c.opticalDepth) return null;
	const [a, b] = range,
		ds = (b - a) / n;
	let T = 1,
		tau = 0;
	const first = bodies.map(() => 0);
	for (let i = 0; i < n; i++) {
		const p = at(o, d, a + (i + 0.5) * ds),
			dt = density(c, p) * ds;
		const weight = T * -Math.expm1(-dt) * 0.999;
		bodies.forEach(({ direction }, j) => {
			if (direction[1] > 0)
				first[j] +=
					weight * hg(0.82, dot(d, direction)) * Math.exp(-cloudDepth(c, p, direction, n / 2));
		});
		tau += dt;
		T *= Math.exp(-dt);
		// Even an opaque view still needs the full vertical depth for the column solve.
	}
	const vertical = tau * Math.abs(d[1]);
	const diffuse = column(vertical, 1, 0, 1, 0, n);
	return {
		transmitted: T,
		sky: (diffuse.firstDown + diffuse.multipleDown) / Math.PI,
		ground: column(vertical, 1, 0, 0, 1, n).down / Math.PI,
		first,
		multiple: bodies.map(({ direction }) =>
			direction[1] > 0
				? column(vertical, direction[1], direction[1], 0, 0, n).multipleDown / Math.PI
				: 0,
		),
	};
}
export function cloudMiss(w: Weather, o: Vec3, d: Vec3, clear: Vec3, n = 16) {
	const parts = cloudMissParts(w, o, d, n);
	if (!parts) return clear;
	return triple((k) => {
		let L = clear[k]! * parts.transmitted + w.sky[k]! * parts.sky + w.ground[k]! * parts.ground;
		w.bodies.forEach((body, j) => {
			L += body.directNormalIlluminance[k]! * (parts.first[j]! + parts.multiple[j]!);
		});
		return L;
	});
}
