/**
 * G4 Stage 6b WS8 · evenly spread random numbers for the paths from the eye.
 *
 * Independent draws leave gaps and clumps, inside a pixel and between neighbours. Here all pixels
 * share one scrambled Sobol sequence (Owen 1995), dealt out along a Z-curve (Ahmed and Wonka
 * 2020): the samples of a pixel are spread evenly over what it can see, and so are those of every
 * square tile together, which is what the average over neighbours needs. Every four dimensions
 * shuffle the sequence again (Burley 2020), so long paths do not run out of good ones.
 *
 * Each value is even over [0, 1) by itself, so estimates keep their mean. It is a pure function of
 * (seed, pixel, sample, dimension).
 */
import type { Sampler } from './random';

const GROUP = 4;
const BITS = 32;

/** Direction numbers of the first four Sobol dimensions: degree, coefficients and first values. */
const directions = (() => {
	const table = new Uint32Array(GROUP * BITS);
	for (let i = 0; i < BITS; i++) table[i] = 2 ** (31 - i);
	const primitive: readonly (readonly [number, readonly number[]])[] = [
		[0, [1]],
		[1, [1, 3]],
		[1, [1, 3, 1]],
	];
	primitive.forEach(([a, first], d) => {
		const at = (d + 1) * BITS;
		const degree = first.length;
		for (let i = 0; i < BITS; i++) {
			if (i < degree) {
				table[at + i] = first[i]! * 2 ** (31 - i);
				continue;
			}
			let v = table[at + i - degree]! ^ (table[at + i - degree]! >>> degree);
			for (let k = 1; k < degree; k++) if ((a >> (degree - 1 - k)) & 1) v ^= table[at + i - k]!;
			table[at + i] = v >>> 0;
		}
	});
	return table;
})();

/** The same for whole bytes of an index: one table of 256 for each byte of each dimension. */
export const byteDirections = (() => {
	const table = new Uint32Array(GROUP * 4 * 256);
	for (let d = 0; d < GROUP; d++)
		for (let byte = 0; byte < 4; byte++)
			for (let value = 0; value < 256; value++)
				for (let bit = 0; bit < 8; bit++)
					if ((value >> bit) & 1)
						table[((4 * d + byte) << 8) + value]! ^= directions[d * BITS + 8 * byte + bit]!;
	return table;
})();

function reversed(x: number): number {
	x = ((x >>> 1) & 0x55555555) | ((x & 0x55555555) << 1);
	x = ((x >>> 2) & 0x33333333) | ((x & 0x33333333) << 2);
	x = ((x >>> 4) & 0x0f0f0f0f) | ((x & 0x0f0f0f0f) << 4);
	x = ((x >>> 8) & 0x00ff00ff) | ((x & 0x00ff00ff) << 8);
	return ((x >>> 16) | (x << 16)) >>> 0;
}

function hashed(x: number): number {
	x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
	x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
	return (x ^ (x >>> 16)) >>> 0;
}

/** Owen's scramble: each binary digit flips by a hash of those before it (Laine and Karras 2011). */
function scrambled(x: number, seed: number): number {
	x = (reversed(x) + seed) | 0;
	x ^= Math.imul(x, 0x6c50b47c);
	x ^= Math.imul(x, 0xb82f1e52);
	x ^= Math.imul(x, 0xc7afe638);
	x ^= Math.imul(x, 0x8d22f6e6);
	return reversed(x);
}

function sobol(index: number, dimension: number): number {
	const at = dimension << 10;
	return (
		(byteDirections[at + (index & 255)]! ^
			byteDirections[at + 256 + ((index >>> 8) & 255)]! ^
			byteDirections[at + 512 + ((index >>> 16) & 255)]! ^
			byteDirections[at + 768 + (index >>> 24)]!) >>>
		0
	);
}

/** Every second bit of a number below 2^16. */
function spreadBits(x: number): number {
	x = (x | (x << 8)) & 0x00ff00ff;
	x = (x | (x << 4)) & 0x0f0f0f0f;
	x = (x | (x << 2)) & 0x33333333;
	return (x | (x << 1)) & 0x55555555;
}

/** `samples`: how many a pixel will take. Any power of two among the first of them is even too. */
export function createPixelSampler(
	seed: number,
	width: number,
	samples: number,
): (pixel: number, sample: number) => Sampler {
	const block = 2 ** Math.ceil(Math.log2(Math.max(1, samples)));
	return (pixel, sample) => {
		const z = spreadBits(pixel % width) + 2 * spreadBits(Math.floor(pixel / width));
		const index = (z * block + sample) >>> 0;
		let dimension = 0;
		let shuffled = 0;
		return {
			next() {
				const within = dimension % GROUP;
				if (within === 0) shuffled = scrambled(index, hashed(seed ^ hashed(dimension + 1)));
				const value = scrambled(sobol(shuffled, within), hashed(seed ^ hashed(~dimension)));
				dimension++;
				return value / 4294967296;
			},
			get dimension() {
				return dimension;
			},
		};
	};
}
