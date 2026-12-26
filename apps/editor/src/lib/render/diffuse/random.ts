/**
 * Reproducible stratified sampling: a Halton prefix sequence with a
 * Cranley–Patterson rotation hashed from (seed, stream key, dimension). A ray is
 * addressed by its stream and index alone, so a retained record can be recast
 * bit-for-bit and a stream extended without disturbing its prefix.
 */
import type { Vec3 } from '../atmosphere/types';

/** A Vec3 from a per-component function. */
export const vec3 = (f: (k: number) => number): Vec3 => [f(0), f(1), f(2)];

/** Dimensions 0–7 are the D1 contract; 8–15 are D3 proposals and later streams. */
const PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53];

/** A hash that goes on from that of what comes before `text`, letter by letter. */
export function hashString(text: string, before = 0x811c9dc5): number {
	let h = before;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

function mix(a: number, b: number): number {
	let h = (a ^ Math.imul(b, 0x9e3779b1)) >>> 0;
	h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
	h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
	return (h ^ (h >>> 16)) >>> 0;
}

function radicalInverse(index: number, base: number): number {
	let result = 0;
	let f = 1 / base;
	let i = index;
	while (i > 0) {
		result += f * (i % base);
		i = Math.floor(i / base);
		f /= base;
	}
	return result;
}

/** One stream: `sample(index, dimension)` ∈ [0, 1). */
export const stream = (seed: number, key: string) => streamOf(seed, hashString(key));

/** The same by the hash of its key. */
export function streamOf(seed: number, hash: number) {
	const base = mix(hash, seed >>> 0);
	const shifts = PRIMES.map((_, d) => mix(base, d + 1) / 4294967296);
	return (index: number, dimension: number): number => {
		const value = radicalInverse(index + 1, PRIMES[dimension]!) + shifts[dimension]!;
		return value - Math.floor(value);
	};
}

/**
 * A stream under a named sampling domain. Area/proposal rows keep `domain = ''`
 * (the original D1 key). Adaptive histogram batches use an epoch domain so
 * training rays and the proposal's measurement rays use distinct CP shifts.
 */
export function streamForKey(seed: number, key: string, domain: string) {
	return stream(seed, domain ? `${key}|${domain}` : key);
}

/** Orthonormal tangent frame (t, b) about unit `n`. */
export function basis(n: Vec3): [Vec3, Vec3] {
	const a: Vec3 = Math.abs(n[0]) > 0.5 ? [0, 1, 0] : [1, 0, 0];
	const c = [a[1] * n[2] - a[2] * n[1], a[2] * n[0] - a[0] * n[2], a[0] * n[1] - a[1] * n[0]];
	const l = Math.hypot(c[0]!, c[1]!, c[2]!);
	const t: Vec3 = [c[0]! / l, c[1]! / l, c[2]! / l];
	return [t, [n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]]];
}

/** Cosine-weighted hemisphere direction about `n` (concentric-free polar map). */
export function cosineDirection(n: Vec3, frame: [Vec3, Vec3], u: number, v: number): Vec3 {
	const r = Math.sqrt(u);
	const phi = 2 * Math.PI * v;
	const x = r * Math.cos(phi);
	const y = r * Math.sin(phi);
	const z = Math.sqrt(Math.max(0, 1 - u));
	const [t, b] = frame;
	return [
		x * t[0] + y * b[0] + z * n[0],
		x * t[1] + y * b[1] + z * n[1],
		x * t[2] + y * b[2] + z * n[2],
	];
}

/** Uniform sphere direction. */
export function sphereDirection(u: number, v: number): Vec3 {
	const z = 1 - 2 * u;
	const r = Math.sqrt(Math.max(0, 1 - z * z));
	const phi = 2 * Math.PI * v;
	return [r * Math.cos(phi), r * Math.sin(phi), z];
}
