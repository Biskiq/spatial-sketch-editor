/**
 * G3 · counter-based deterministic random numbers.
 *
 * Every value is a pure function of (seed, pixel, sample, dimension), so a
 * pass can resume in any worker chunk and repeat bit for bit: no state is
 * carried between samples.
 */
export function hashed(x: number): number {
	x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
	x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
	return (x ^ (x >>> 16)) >>> 0;
}

/** A 32-bit hash of a string key (FNV-1a then mixed). */
export function hashKey(key: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
	return hashed(h >>> 0);
}

export type Sampler = { next(): number; readonly dimension: number };

/** The sample stream of one (seed, pixel, sample). */
export function sampler(seed: number, pixel: number, sample: number): Sampler {
	const base = hashed(seed ^ hashed(pixel ^ hashed(sample + 0x9e3779b9)));
	let dimension = 0;
	return {
		next() {
			const v = hashed(base ^ hashed(dimension++ * 0x632be5ab + 0x2545f491));
			return v / 4294967296;
		},
		get dimension() {
			return dimension;
		},
	};
}
