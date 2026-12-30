/** Where light from afar is sent from, and at how large a side of a body. See `towardSky` in `caustic-wgsl.ts`. */
import { type SkyRadianceMapData, sampleSkyField } from '../atmosphere/spectral/field';
import type { Vec3 } from '../atmosphere/types';
import { SKY_BANDS, SKY_TURNS } from './caustic-wgsl';

/** What light is aimed at. */
export type Ball = {
	readonly center: Vec3;
	readonly radius: number;
	/** Half the sides of the box around it, where that is a closer fit. */
	readonly half: Vec3 | null;
};
/** The area that a body shows to one side. */
export const sideToward = ({ radius, half }: Ball, way: ArrayLike<number>): number =>
	half
		? [0, 1, 2].reduce(
				(a, k) => a + 4 * Math.abs(way[k]!) * half[(k + 1) % 3]! * half[(k + 2) % 3]!,
				0,
			)
		: Math.PI * radius * radius;

export const PARTS = SKY_BANDS * SKY_TURNS;
/** A way to the sky; whole numbers are the corners of its parts, which are all of one size. */
export const wayOf = (band: number, turn: number): Vec3 => {
	const z = (2 * band) / SKY_BANDS - 1;
	const phi = (2 * Math.PI * turn) / SKY_TURNS;
	const s = Math.sqrt(Math.max(0, 1 - z * z));
	return [s * Math.cos(phi), z, s * Math.sin(phi)];
};
const partsOf = <T>(each: (band: number, turn: number) => T) =>
	Array.from({ length: PARTS }, (_, i) => each(Math.floor(i / SKY_TURNS), i % SKY_TURNS));
const middles = partsOf((band, turn) => wayOf(band + 0.5, turn + 0.5));
/** Places in each part that tell how bright it is. */
const spots = [1 / 6, 1 / 2, 5 / 6];
const within = partsOf((band, turn) =>
	spots.flatMap((v) => spots.map((h) => wayOf(band + v, turn + h))),
);

/** How bright each part of a sky is. */
export function skyParts(field: SkyRadianceMapData): Float64Array {
	return Float64Array.from(within, (ways) => {
		let sum = 0;
		for (const way of ways) {
			const [r, g, b] = sampleSkyField(field, way);
			sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
		}
		return sum / ways.length;
	});
}
/** Share of the photons that ask every part alike, because a part is known by a few places only. */
const EVENLY = 0.05;
/** How often a body is sent light from each part of the sky, summed up, and all the light it gets. */
export function skyTable(
	parts: Float64Array,
	ball: Ball,
): { readonly table: Float32Array; readonly power: number } {
	const light = parts.map((own, i) => own * sideToward(ball, middles[i]!));
	const all = light.reduce((a, b) => a + b, 0);
	const table = new Float32Array(PARTS);
	let sum = 0;
	for (const [i, own] of light.entries())
		table[i] = sum += ((1 - EVENLY) * own) / Math.max(1e-30, all) + EVENLY / PARTS;
	table[PARTS - 1] = 1;
	return { table, power: (4 * Math.PI * all) / PARTS };
}
