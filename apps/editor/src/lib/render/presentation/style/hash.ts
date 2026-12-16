/**
 * X1 · deterministic integer hashing for style recipes.
 *
 * A style layout must be identical on every device and after a cold reopen, so
 * it never uses `Math.random`, time or iteration order. Every decision a mark
 * makes (cell point, orientation, footprint, tone, LOD birth level) is a pure
 * function of the recipe seed, the S1 role identity and the chart cell.
 *
 * `mix32` is the finaliser of MurmurHash3; `hash32` is a stable fold over a
 * small integer tuple. Both return unsigned 32-bit integers.
 */

/** SplitMix32-style 32-bit avalanche. */
export function mix32(value: number): number {
	let x = value | 0;
	x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
	x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
	return (x ^ (x >>> 15)) >>> 0;
}

/** Stable 32-bit hash of an integer tuple. */
export function hash32(...parts: readonly number[]): number {
	let state = 0x9e3779b9;
	for (const part of parts) {
		state = mix32(state ^ (Math.imul(part | 0, 0x85ebca6b) >>> 0));
	}
	return mix32(state) >>> 0;
}

/** One hashed value in `[0, 1)`. */
export function unitOf(hash: number): number {
	return (hash >>> 0) / 4294967296;
}

/** One hashed value in `[-1, 1)`. */
export function signedUnitOf(hash: number): number {
	return unitOf(hash) * 2 - 1;
}

/**
 * A child seed under a parent: changing the parent changes every descendant,
 * while a sibling branch stays independent. This is the nested-seed hierarchy
 * X1 uses for LOD, so a coarse level never re-rolls a fine level's cells.
 */
export function nestedSeed(parent: number, level: number, index: number): number {
	return hash32(parent, level, index, 0x27d4eb2f);
}

/** The seed of one chart cell of one role at one recipe version. */
export function cellSeed(
	seed: number,
	roleKey: string,
	level: number,
	cellX: number,
	cellY: number,
): number {
	let role = 0x165667b1;
	for (let index = 0; index < roleKey.length; index += 1) {
		role = mix32(role ^ roleKey.charCodeAt(index));
	}
	return nestedSeed(
		hash32(seed, role, level),
		level,
		Math.imul(cellX, 73856093) ^ Math.imul(cellY, 19349663),
	);
}
