/**
 * G4 Stage 5a · Owen-scrambled Sobol RQMC sequences, typed-coordinate stream
 * separation and nested-prefix root streams (D1, D2, D3).
 *
 * The digital net uses fixed bounce-indexed dimensions from `DIMENSION_MAP`.
 * Unused coordinates are skipped without shifting any later coordinate. Child
 * split/rejection streams use separate scramble keys with the same fixed
 * dimension slots; they never wrap or allocate exhausted dimensions.
 */
import {
	encodeCanonicalTuple,
	isNonEmptyString,
	isNonNegativeInteger,
	issue,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import {
	bounceDimension,
	launchDimension,
	type BounceDimensionSlot,
	type LaunchDimensionSlot,
	type RandomRole,
	type SamplingPlan,
} from './sampling-plan';

const MAX_SOBOL_DIMENSIONS = 512;
const MAX_RQMC_INDEX = 0xffffffff;

/**
 * Joe–Kuo direction-number table `new-joe-kuo-6.21201` (S. Joe and F. Y. Kuo,
 * SIAM J. Sci. Comput. 30, 2635–2654, 2008). Index `i` is zero-based dimension
 * `i + 1`; dimension 0 is the van der Corput sequence. Each row stores
 * `[s, a, m_1..m_s]` for `x^s + a_1 x^(s-1) + ... + a_(s-1) x + 1`.
 * The table covers dimensions 1..128; higher dimensions use a deterministic
 * primitive-polynomial extension.
 */
type JoeKuoDirectionRow = readonly [s: number, a: number, m: readonly number[]];
const JOE_KUO_DIRECTIONS: readonly JoeKuoDirectionRow[] = Object.freeze([
	// d=2
	[1, 0, [1]],
	// d=3
	[2, 1, [1, 3]],
	// d=4
	[3, 1, [1, 3, 1]],
	// d=5
	[3, 2, [1, 1, 1]],
	// d=6
	[4, 1, [1, 1, 3, 3]],
	// d=7
	[4, 4, [1, 3, 5, 13]],
	// d=8
	[5, 2, [1, 1, 5, 5, 17]],
	// d=9
	[5, 4, [1, 1, 5, 5, 5]],
	// d=10
	[5, 7, [1, 1, 7, 11, 19]],
	// d=11
	[5, 11, [1, 1, 5, 1, 1]],
	// d=12
	[5, 13, [1, 1, 1, 3, 11]],
	// d=13
	[5, 14, [1, 3, 5, 5, 31]],
	// d=14
	[6, 1, [1, 3, 3, 9, 7, 49]],
	// d=15
	[6, 13, [1, 1, 1, 15, 21, 21]],
	// d=16
	[6, 16, [1, 3, 1, 13, 27, 49]],
	// d=17
	[6, 19, [1, 1, 1, 15, 7, 5]],
	// d=18
	[6, 22, [1, 3, 1, 15, 13, 25]],
	// d=19
	[6, 25, [1, 1, 5, 5, 19, 61]],
	// d=20
	[7, 1, [1, 3, 7, 11, 23, 15, 103]],
	// d=21
	[7, 4, [1, 3, 7, 13, 13, 15, 69]],
	// d=22
	[7, 7, [1, 1, 3, 13, 7, 35, 63]],
	// d=23
	[7, 8, [1, 3, 5, 9, 1, 25, 53]],
	// d=24
	[7, 14, [1, 3, 1, 13, 9, 35, 107]],
	// d=25
	[7, 19, [1, 3, 1, 5, 27, 61, 31]],
	// d=26
	[7, 21, [1, 1, 5, 11, 19, 41, 61]],
	// d=27
	[7, 28, [1, 3, 5, 3, 3, 13, 69]],
	// d=28
	[7, 31, [1, 1, 7, 13, 1, 19, 1]],
	// d=29
	[7, 32, [1, 3, 7, 5, 13, 19, 59]],
	// d=30
	[7, 37, [1, 1, 3, 9, 25, 29, 41]],
	// d=31
	[7, 41, [1, 3, 5, 13, 23, 1, 55]],
	// d=32
	[7, 42, [1, 3, 7, 3, 13, 59, 17]],
	// d=33
	[7, 50, [1, 3, 1, 3, 5, 53, 69]],
	// d=34
	[7, 55, [1, 1, 5, 5, 23, 33, 13]],
	// d=35
	[7, 56, [1, 1, 7, 7, 1, 61, 123]],
	// d=36
	[7, 59, [1, 1, 7, 9, 13, 61, 49]],
	// d=37
	[7, 62, [1, 3, 3, 5, 3, 55, 33]],
	// d=38
	[8, 14, [1, 3, 1, 15, 31, 13, 49, 245]],
	// d=39
	[8, 21, [1, 3, 5, 15, 31, 59, 63, 97]],
	// d=40
	[8, 22, [1, 3, 1, 11, 11, 11, 77, 249]],
	// d=41
	[8, 38, [1, 3, 1, 11, 27, 43, 71, 9]],
	// d=42
	[8, 47, [1, 1, 7, 15, 21, 11, 81, 45]],
	// d=43
	[8, 49, [1, 3, 7, 3, 25, 31, 65, 79]],
	// d=44
	[8, 50, [1, 3, 1, 1, 19, 11, 3, 205]],
	// d=45
	[8, 52, [1, 1, 5, 9, 19, 21, 29, 157]],
	// d=46
	[8, 56, [1, 3, 7, 11, 1, 33, 89, 185]],
	// d=47
	[8, 67, [1, 3, 3, 3, 15, 9, 79, 71]],
	// d=48
	[8, 70, [1, 3, 7, 11, 15, 39, 119, 27]],
	// d=49
	[8, 84, [1, 1, 3, 1, 11, 31, 97, 225]],
	// d=50
	[8, 97, [1, 1, 1, 3, 23, 43, 57, 177]],
	// d=51
	[8, 103, [1, 3, 7, 7, 17, 17, 37, 71]],
	// d=52
	[8, 115, [1, 3, 1, 5, 27, 63, 123, 213]],
	// d=53
	[8, 122, [1, 1, 3, 5, 11, 43, 53, 133]],
	// d=54
	[9, 8, [1, 3, 5, 5, 29, 17, 47, 173, 479]],
	// d=55
	[9, 13, [1, 3, 3, 11, 3, 1, 109, 9, 69]],
	// d=56
	[9, 16, [1, 1, 1, 5, 17, 39, 23, 5, 343]],
	// d=57
	[9, 22, [1, 3, 1, 5, 25, 15, 31, 103, 499]],
	// d=58
	[9, 25, [1, 1, 1, 11, 11, 17, 63, 105, 183]],
	// d=59
	[9, 44, [1, 1, 5, 11, 9, 29, 97, 231, 363]],
	// d=60
	[9, 47, [1, 1, 5, 15, 19, 45, 41, 7, 383]],
	// d=61
	[9, 52, [1, 3, 7, 7, 31, 19, 83, 137, 221]],
	// d=62
	[9, 55, [1, 1, 1, 3, 23, 15, 111, 223, 83]],
	// d=63
	[9, 59, [1, 1, 5, 13, 31, 15, 55, 25, 161]],
	// d=64
	[9, 62, [1, 1, 3, 13, 25, 47, 39, 87, 257]],
	// d=65
	[9, 67, [1, 1, 1, 11, 21, 53, 125, 249, 293]],
	// d=66
	[9, 74, [1, 1, 7, 11, 11, 7, 57, 79, 323]],
	// d=67
	[9, 81, [1, 1, 5, 5, 17, 13, 81, 3, 131]],
	// d=68
	[9, 82, [1, 1, 7, 13, 23, 7, 65, 251, 475]],
	// d=69
	[9, 87, [1, 3, 5, 1, 9, 43, 3, 149, 11]],
	// d=70
	[9, 91, [1, 1, 3, 13, 31, 13, 13, 255, 487]],
	// d=71
	[9, 94, [1, 3, 3, 1, 5, 63, 89, 91, 127]],
	// d=72
	[9, 103, [1, 1, 3, 3, 1, 19, 123, 127, 237]],
	// d=73
	[9, 104, [1, 1, 5, 7, 23, 31, 37, 243, 289]],
	// d=74
	[9, 109, [1, 1, 5, 11, 17, 53, 117, 183, 491]],
	// d=75
	[9, 122, [1, 1, 1, 5, 1, 13, 13, 209, 345]],
	// d=76
	[9, 124, [1, 1, 3, 15, 1, 57, 115, 7, 33]],
	// d=77
	[9, 137, [1, 3, 1, 11, 7, 43, 81, 207, 175]],
	// d=78
	[9, 138, [1, 3, 1, 1, 15, 27, 63, 255, 49]],
	// d=79
	[9, 143, [1, 3, 5, 3, 27, 61, 105, 171, 305]],
	// d=80
	[9, 145, [1, 1, 5, 3, 1, 3, 57, 249, 149]],
	// d=81
	[9, 152, [1, 1, 3, 5, 5, 57, 15, 13, 159]],
	// d=82
	[9, 157, [1, 1, 1, 11, 7, 11, 105, 141, 225]],
	// d=83
	[9, 167, [1, 3, 3, 5, 27, 59, 121, 101, 271]],
	// d=84
	[9, 173, [1, 3, 5, 9, 11, 49, 51, 59, 115]],
	// d=85
	[9, 176, [1, 1, 7, 1, 23, 45, 125, 71, 419]],
	// d=86
	[9, 181, [1, 1, 3, 5, 23, 5, 105, 109, 75]],
	// d=87
	[9, 182, [1, 1, 7, 15, 7, 11, 67, 121, 453]],
	// d=88
	[9, 185, [1, 3, 7, 3, 9, 13, 31, 27, 449]],
	// d=89
	[9, 191, [1, 3, 1, 15, 19, 39, 39, 89, 15]],
	// d=90
	[9, 194, [1, 1, 1, 1, 1, 33, 73, 145, 379]],
	// d=91
	[9, 199, [1, 3, 1, 15, 15, 43, 29, 13, 483]],
	// d=92
	[9, 218, [1, 1, 7, 3, 19, 27, 85, 131, 431]],
	// d=93
	[9, 220, [1, 3, 3, 3, 5, 35, 23, 195, 349]],
	// d=94
	[9, 227, [1, 3, 3, 7, 9, 27, 39, 59, 297]],
	// d=95
	[9, 229, [1, 1, 3, 9, 11, 17, 13, 241, 157]],
	// d=96
	[9, 230, [1, 3, 7, 15, 25, 57, 33, 189, 213]],
	// d=97
	[9, 234, [1, 1, 7, 1, 9, 55, 73, 83, 217]],
	// d=98
	[9, 236, [1, 3, 3, 13, 19, 27, 23, 113, 249]],
	// d=99
	[9, 241, [1, 3, 5, 3, 23, 43, 3, 253, 479]],
	// d=100
	[9, 244, [1, 1, 5, 5, 11, 5, 45, 117, 217]],
	// d=101
	[9, 253, [1, 3, 3, 7, 29, 37, 33, 123, 147]],
	// d=102
	[10, 4, [1, 3, 1, 15, 5, 5, 37, 227, 223, 459]],
	// d=103
	[10, 13, [1, 1, 7, 5, 5, 39, 63, 255, 135, 487]],
	// d=104
	[10, 19, [1, 3, 1, 7, 9, 7, 87, 249, 217, 599]],
	// d=105
	[10, 22, [1, 1, 3, 13, 9, 47, 7, 225, 363, 247]],
	// d=106
	[10, 50, [1, 3, 7, 13, 19, 13, 9, 67, 9, 737]],
	// d=107
	[10, 55, [1, 3, 5, 5, 19, 59, 7, 41, 319, 677]],
	// d=108
	[10, 64, [1, 1, 5, 3, 31, 63, 15, 43, 207, 789]],
	// d=109
	[10, 69, [1, 1, 7, 9, 13, 39, 3, 47, 497, 169]],
	// d=110
	[10, 98, [1, 3, 1, 7, 21, 17, 97, 19, 415, 905]],
	// d=111
	[10, 107, [1, 3, 7, 1, 3, 31, 71, 111, 165, 127]],
	// d=112
	[10, 115, [1, 1, 5, 11, 1, 61, 83, 119, 203, 847]],
	// d=113
	[10, 121, [1, 3, 3, 13, 9, 61, 19, 97, 47, 35]],
	// d=114
	[10, 127, [1, 1, 7, 7, 15, 29, 63, 95, 417, 469]],
	// d=115
	[10, 134, [1, 3, 1, 9, 25, 9, 71, 57, 213, 385]],
	// d=116
	[10, 140, [1, 3, 5, 13, 31, 47, 101, 57, 39, 341]],
	// d=117
	[10, 145, [1, 1, 3, 3, 31, 57, 125, 173, 365, 551]],
	// d=118
	[10, 152, [1, 3, 7, 1, 13, 57, 67, 157, 451, 707]],
	// d=119
	[10, 158, [1, 1, 1, 7, 21, 13, 105, 89, 429, 965]],
	// d=120
	[10, 161, [1, 1, 5, 9, 17, 51, 45, 119, 157, 141]],
	// d=121
	[10, 171, [1, 3, 7, 7, 13, 45, 91, 9, 129, 741]],
	// d=122
	[10, 181, [1, 3, 7, 1, 23, 57, 67, 141, 151, 571]],
	// d=123
	[10, 194, [1, 1, 3, 11, 17, 47, 93, 107, 375, 157]],
	// d=124
	[10, 199, [1, 3, 3, 5, 11, 21, 43, 51, 169, 915]],
	// d=125
	[10, 203, [1, 1, 5, 3, 15, 55, 101, 67, 455, 625]],
	// d=126
	[10, 208, [1, 3, 5, 9, 1, 23, 29, 47, 345, 595]],
	// d=127
	[10, 227, [1, 3, 7, 7, 5, 49, 29, 155, 323, 589]],
	// d=128
	[10, 242, [1, 3, 3, 7, 5, 41, 127, 61, 261, 717]],
	// d=129
	[10, 251, [1, 3, 7, 7, 17, 23, 117, 67, 129, 1009]],
]);

function buildRecurrenceDirections(
	s: number,
	initial: readonly number[],
	coefficientSet: (i: number) => boolean,
): readonly number[] {
	const dirs = new Array<number>(32);
	for (let k = 1; k <= s; k += 1) dirs[k - 1] = (initial[k - 1]! << (32 - k)) >>> 0;
	for (let k = s + 1; k <= 32; k += 1) {
		const base = dirs[k - 1 - s]!;
		let value = (base ^ (base >>> s)) >>> 0;
		for (let i = 1; i < s; i += 1) {
			// Polynomial coefficient a_i multiplies x^(s - i).
			if (coefficientSet(i)) value ^= dirs[k - 1 - i]!;
		}
		dirs[k - 1] = value >>> 0;
	}
	return dirs;
}

type PrimitivePolynomialCache = {
	readonly polys: readonly number[];
};

let primitiveCache: PrimitivePolynomialCache | null = null;

function polynomialDegree(p: number): number {
	return 31 - Math.clz32(p);
}

function polynomialRemainder(a: number, b: number): number {
	let result = a;
	const degreeB = polynomialDegree(b);
	while (result !== 0 && polynomialDegree(result) >= degreeB) {
		result ^= b << (polynomialDegree(result) - degreeB);
	}
	return result;
}

function polynomialGcd(a: number, b: number): number {
	let x = a;
	let y = b;
	while (y !== 0) {
		const r = polynomialRemainder(x, y);
		x = y;
		y = r;
	}
	return x;
}

function polynomialMultiplyMod(a: number, b: number, mod: number, degree: number): number {
	let result = 0;
	let x = a;
	let y = b;
	const highBit = 1 << degree;
	const lowMask = highBit - 1;
	while (y !== 0) {
		if (y & 1) result ^= x;
		y >>>= 1;
		x <<= 1;
		if (x & highBit) x ^= mod;
		x &= lowMask;
	}
	return result & lowMask;
}

function polynomialPowerMod(base: number, exponent: number, mod: number, degree: number): number {
	let result = 1;
	let x = polynomialRemainder(base, mod);
	let exp = exponent;
	while (exp > 0) {
		if (exp & 1) result = polynomialMultiplyMod(result, x, mod, degree);
		x = polynomialMultiplyMod(x, x, mod, degree);
		exp >>>= 1;
	}
	return result;
}

function primeFactors(value: number): number[] {
	const factors: number[] = [];
	let n = value;
	for (let p = 2; p * p <= n; p += 1) {
		if (n % p === 0) {
			factors.push(p);
			while (n % p === 0) n /= p;
		}
	}
	if (n > 1) factors.push(n);
	return factors;
}

function isPrimitivePolynomial(polynomial: number, degree: number): boolean {
	if (degree < 1) return false;
	const x = polynomialRemainder(2, polynomial);
	// Irreducibility: x^(2^degree) == x and gcd(x^(2^(degree/q)) - x, p) == 1.
	let xPow = x;
	for (let i = 0; i < degree; i += 1) {
		xPow = polynomialMultiplyMod(xPow, xPow, polynomial, degree);
	}
	if (xPow !== x) return false;
	for (const q of primeFactors(degree)) {
		let sub = x;
		for (let i = 0; i < degree / q; i += 1) {
			sub = polynomialMultiplyMod(sub, sub, polynomial, degree);
		}
		if (polynomialGcd(sub ^ x, polynomial) !== 1) return false;
	}
	// Primitivity: x has multiplicative order 2^degree - 1.
	const order = (1 << degree) - 1;
	for (const q of primeFactors(order)) {
		if (polynomialPowerMod(x, order / q, polynomial, degree) === 1) return false;
	}
	return true;
}

function primitivePolynomials(): readonly number[] {
	if (primitiveCache) return primitiveCache.polys;
	const polys: number[] = [];
	for (let degree = 1; degree <= 14 && polys.length < MAX_SOBOL_DIMENSIONS; degree += 1) {
		const variableCount = 1 << (degree - 1);
		for (let bits = 0; bits < variableCount; bits += 1) {
			const candidate = (1 << degree) | (bits << 1) | 1;
			if (isPrimitivePolynomial(candidate, degree)) polys.push(candidate);
		}
	}
	primitiveCache = { polys };
	return polys;
}

const directionCache = new Map<number, readonly number[]>();

function mix32(value: number): number {
	let x = value >>> 0;
	x ^= x >>> 16;
	x = Math.imul(x, 0x7feb352d) >>> 0;
	x ^= x >>> 15;
	x = Math.imul(x, 0x846ca68b) >>> 0;
	x ^= x >>> 16;
	return x >>> 0;
}

function hashString(value: string): number {
	let h = 0x811c9dc5 >>> 0;
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i);
		h = Math.imul(h ^ (code & 0xff), 0x01000193) >>> 0;
		h = Math.imul(h ^ (code >>> 8), 0x01000193) >>> 0;
	}
	return h >>> 0;
}

function directionNumbers(dimension: number): readonly number[] {
	const cached = directionCache.get(dimension);
	if (cached) return cached;
	if (!isNonNegativeInteger(dimension) || dimension >= MAX_SOBOL_DIMENSIONS) {
		throw new Error(
			`RQMC dimension ${String(dimension)} must be an integer in [0, ${MAX_SOBOL_DIMENSIONS}).`,
		);
	}
	let dirs: number[];
	if (dimension === 0) {
		dirs = new Array<number>(32);
		for (let k = 0; k < 32; k += 1) dirs[k] = (1 << (31 - k)) >>> 0;
	} else {
		const joeKuo = JOE_KUO_DIRECTIONS[dimension - 1];
		if (joeKuo) {
			const [s, a, initial] = joeKuo;
			dirs = [...buildRecurrenceDirections(s, initial, (i) => ((a >>> (s - 1 - i)) & 1) === 1)];
		} else {
			const polynomials = primitivePolynomials();
			const polynomial = polynomials[dimension - 1];
			if (polynomial === undefined) throw new Error('RQMC primitive polynomial table exhausted.');
			const s = polynomialDegree(polynomial);
			const initial: number[] = [];
			for (let k = 1; k <= s; k += 1) {
				const limit = 1 << (k - 1);
				const odd = (mix32(dimension * 0x9e3779b9 + k * 0x85ebca6b) % Math.max(1, limit)) * 2 + 1;
				initial.push(odd);
			}
			dirs = [
				...buildRecurrenceDirections(s, initial, (i) => ((polynomial >>> (s - i)) & 1) === 1),
			];
		}
	}
	const frozen = Object.freeze(dirs);
	directionCache.set(dimension, frozen);
	return frozen;
}

function sobolRawPoint(index: number, dimension: number): number {
	if (index > MAX_RQMC_INDEX)
		throw new Error(`RQMC index ${index} exceeds the 32-bit digital-net range.`);
	const dirs = directionNumbers(dimension);
	let value = 0;
	let n = index;
	let bit = 0;
	while (n !== 0) {
		if ((n & 1) === 1) value ^= dirs[bit]!;
		n = Math.floor(n / 2);
		bit += 1;
	}
	return value >>> 0;
}

function owenSeedFor(seedKey: string, dimension: number): number {
	return mix32(hashString(seedKey) ^ Math.imul(dimension + 1, 0x9e3779b9));
}

function owenScramble(raw: number, seed: number): number {
	let out = 0;
	let prefix = 1;
	for (let bitIndex = 31; bitIndex >= 0; bitIndex -= 1) {
		const bit = (raw >>> bitIndex) & 1;
		// Hash the full higher-bit prefix so every level gets an independent
		// full-width permutation bit while preserving nested dyadic intervals.
		const hash = mix32((seed ^ Math.imul(prefix, 0x9e3779b9)) >>> 0);
		const swap = (hash >>> 31) & 1;
		out = ((out << 1) | (bit ^ swap)) >>> 0;
		prefix = ((prefix << 1) | bit) >>> 0;
	}
	return out >>> 0;
}

const INV_2_POW_32 = 1 / 4294967296;

export type RqmcSamplerOptions = {
	readonly seedKey: string;
	readonly scrambleKind?: string;
};

export type RqmcSampler = {
	readonly kind: 'rqmc-prefix';
	readonly scrambleKind: 'owen';
	readonly seedKey: string;
	/** Sample one digital-net coordinate in `[0, 1)`. */
	sample(index: number, dimension: number): number;
};

const samplerCache = new Map<string, RqmcSampler>();

export function createSobolOwenSampler(options: RqmcSamplerOptions): RqmcSampler {
	if (!isNonEmptyString(options.seedKey))
		throw new Error('RQMC sampler requires a nonempty seedKey.');
	const scrambleKind = options.scrambleKind ?? 'owen';
	if (scrambleKind !== 'owen') {
		throw new Error(
			`Unsupported RQMC scramble kind "${scrambleKind}"; Stage 5a implements Owen scrambling only.`,
		);
	}
	const seedKey = options.seedKey;
	const sampler: RqmcSampler = Object.freeze({
		kind: 'rqmc-prefix',
		scrambleKind: 'owen',
		seedKey,
		sample(index: number, dimension: number): number {
			if (!isNonNegativeInteger(index) || index > MAX_RQMC_INDEX)
				throw new Error('RQMC index must be a 32-bit nonnegative integer.');
			if (!isNonNegativeInteger(dimension) || dimension >= MAX_SOBOL_DIMENSIONS)
				throw new Error(`RQMC dimension must lie in [0, ${MAX_SOBOL_DIMENSIONS}).`);
			const raw = sobolRawPoint(index, dimension);
			const scrambled = owenScramble(raw, owenSeedFor(seedKey, dimension));
			return scrambled * INV_2_POW_32;
		},
	});
	return sampler;
}

function cachedSampler(seedKey: string): RqmcSampler {
	const cached = samplerCache.get(seedKey);
	if (cached) return cached;
	const sampler = createSobolOwenSampler({ seedKey, scrambleKind: 'owen' });
	if (samplerCache.size >= 256) {
		const firstKey = samplerCache.keys().next().value;
		if (firstKey !== undefined) samplerCache.delete(firstKey);
	}
	samplerCache.set(seedKey, sampler);
	return sampler;
}

export type RqmcStreamInfo = {
	readonly rootKey: string;
	readonly sequenceKey: string;
	readonly localIndex: number;
	readonly firstOrdinal: number;
};

export type RqmcRootRandomStream = {
	readonly replicateId: string;
	readonly ordinal: number;
	readonly info: RqmcStreamInfo;
	launch(slot: LaunchDimensionSlot, lane?: number, rejectionAttempt?: number): number;
	bounce(
		bounceIndex: number,
		slot: BounceDimensionSlot,
		options?: {
			readonly role?: RandomRole;
			readonly lane?: number;
			readonly splitAncestry?: readonly number[];
			readonly rejectionAttempt?: number;
		},
	): number;
};

function sequenceFirstOrdinal(
	plan: SamplingPlan,
	replicateId: string,
	ordinal: number,
	sequenceId: string,
): number {
	const spec = plan.getSpec();
	let firstOrdinal: number | null = null;
	let containsOrdinal = false;
	for (const entry of spec.plannedIntervals) {
		if (entry.replicateId !== replicateId || entry.sequenceId !== sequenceId) continue;
		if (ordinal >= entry.firstOrdinal && ordinal < entry.firstOrdinal + entry.count)
			containsOrdinal = true;
		if (firstOrdinal === null || entry.firstOrdinal < firstOrdinal)
			firstOrdinal = entry.firstOrdinal;
	}
	if (!containsOrdinal || firstOrdinal === null)
		throw new Error(`No planned interval contains ordinal ${ordinal} for ${replicateId}.`);
	return firstOrdinal;
}

function childStreamSeedKey(
	rootKey: string,
	lane: number,
	splitAncestry: readonly number[],
	rejectionAttempt: number,
): string {
	if (lane === 0 && splitAncestry.length === 0 && rejectionAttempt === 0) return rootKey;
	return encodeCanonicalTuple([
		'g4-rqmc-child-stream/v1',
		rootKey,
		lane,
		splitAncestry,
		rejectionAttempt,
	]);
}

function checkStreamCoordinate(
	plan: SamplingPlan,
	base: {
		readonly replicateId: string;
		readonly ordinal: number;
		readonly lane: number;
		readonly splitAncestry: readonly number[];
		readonly rejectionAttempt: number;
	},
	role: RandomRole,
	bounce: number,
	eventDimension: number,
): void {
	const result = plan.deriveCoordinate({
		replicateId: base.replicateId,
		ordinal: base.ordinal,
		role,
		lane: base.lane,
		splitAncestry: base.splitAncestry,
		bounce,
		eventDimension,
		rejectionAttempt: base.rejectionAttempt,
	});
	if (!result.ok) {
		const detail = result.issues.map((entry) => `${entry.code}:${entry.message}`).join('; ');
		throw new Error(`Failed to derive RQMC coordinate: ${detail}`);
	}
}

/** Stable coordinate-to-dimension skip map: unused coordinates never shift later slots. */
export function rqmcDimensionForSlot(
	slot:
		| { readonly launch: LaunchDimensionSlot; readonly bounce?: never }
		| {
				readonly bounce: number;
				readonly slot: BounceDimensionSlot;
				readonly launch?: never;
		  },
): number {
	return slot.launch !== undefined
		? launchDimension(slot.launch)
		: bounceDimension(slot.bounce, slot.slot);
}

/**
 * Create a nested-prefix RQMC random stream for one planned root.
 * The local net index is anchored to the start of `(replicateId, sequenceId)`
 * across all planned intervals, and the root key binds only immutable draw
 * identity (never the interval count or plan key). Extending an interval or
 * appending a later planned interval therefore preserves earlier samples.
 */
export function createRqmcRootStream(
	plan: SamplingPlan,
	replicateId: string,
	ordinal: number,
): RqmcRootRandomStream {
	const drawResult = plan.resolveDraw(replicateId, ordinal);
	if (!drawResult.ok) {
		const detail = drawResult.issues.map((entry) => `${entry.code}:${entry.message}`).join('; ');
		throw new Error(`Cannot create RQMC stream for unplanned root: ${detail}`);
	}
	const draw = drawResult.value;
	if (draw.samplingLaw.kind !== 'rqmc-prefix') {
		throw new Error(
			`createRqmcRootStream requires an rqmc-prefix sampling law; got "${draw.samplingLaw.kind}".`,
		);
	}
	if (draw.samplingLaw.scrambleKind !== 'owen') {
		throw new Error(
			`Unsupported RQMC scramble kind "${draw.samplingLaw.scrambleKind}"; expected "owen".`,
		);
	}
	const firstOrdinal = sequenceFirstOrdinal(plan, replicateId, ordinal, draw.sequenceId);
	const localIndex = ordinal - firstOrdinal;
	const spec = plan.getSpec();
	const rootKey = encodeCanonicalTuple([
		'g4-rqmc-root-stream/v1',
		spec.snapshotKey,
		draw.identity.measurementEpoch,
		draw.sourceId,
		draw.randomizationId,
		draw.sequenceId,
		draw.samplingLaw.lawKey,
		draw.samplingLaw.scrambleKind,
	]);
	const streamInfo: RqmcStreamInfo = Object.freeze({
		rootKey,
		sequenceKey: encodeCanonicalTuple([
			'g4-rqmc-sequence/v1',
			draw.randomizationId,
			draw.sequenceId,
			draw.samplingLaw.lawKey,
		]),
		localIndex,
		firstOrdinal,
	});

	const resolveCoordinate = (
		role: RandomRole,
		bounce: number,
		eventDimension: number,
		lane: number,
		splitAncestry: readonly number[],
		rejectionAttempt: number,
	): number => {
		checkStreamCoordinate(
			plan,
			{ replicateId, ordinal, lane, splitAncestry, rejectionAttempt },
			role,
			bounce,
			eventDimension,
		);
		const seedKey = childStreamSeedKey(rootKey, lane, splitAncestry, rejectionAttempt);
		return cachedSampler(seedKey).sample(localIndex, eventDimension);
	};

	return Object.freeze({
		replicateId,
		ordinal,
		info: streamInfo,
		launch(slot: LaunchDimensionSlot, lane = 0, rejectionAttempt = 0): number {
			const role: RandomRole = slot === 'proposal-choice' ? 'proposal' : 'source-sample';
			return resolveCoordinate(role, 0, launchDimension(slot), lane, [], rejectionAttempt);
		},
		bounce(
			bounceIndex: number,
			slot: BounceDimensionSlot,
			options: {
				readonly role?: RandomRole;
				readonly lane?: number;
				readonly splitAncestry?: readonly number[];
				readonly rejectionAttempt?: number;
			} = {},
		): number {
			const role: RandomRole =
				options.role ??
				(slot === 'roulette' ? 'roulette' : slot === 'split-branch' ? 'split' : 'bounce');
			return resolveCoordinate(
				role,
				bounceIndex,
				bounceDimension(bounceIndex, slot),
				options.lane ?? 0,
				options.splitAncestry ?? [],
				options.rejectionAttempt ?? 0,
			);
		},
	});
}

export type RqmcValidationOptions = {
	readonly replicateId: string;
	readonly ordinal: number;
	readonly samplingLaw: unknown;
};

export function validateRqmcSamplingLaw(
	options: RqmcValidationOptions,
): ValidationResult<{ readonly scrambleKind: 'owen' }> {
	const issues: ValidationIssue[] = [];
	if (!isNonNegativeInteger(options.ordinal))
		issues.push(issue('$.ordinal', 'invalid-ordinal', 'Ordinal must be nonnegative safe integer.'));
	const law = options.samplingLaw;
	if (typeof law !== 'object' || law === null || Array.isArray(law)) {
		issues.push(issue('$.samplingLaw', 'missing-sampling-law', 'Sampling law is required.'));
	} else {
		const record = law as Record<string, unknown>;
		if (record.kind !== 'rqmc-prefix')
			issues.push(issue('$.samplingLaw.kind', 'not-rqmc-law', 'Sampling law must be rqmc-prefix.'));
		if (record.scrambleKind !== 'owen')
			issues.push(
				issue(
					'$.samplingLaw.scrambleKind',
					'unsupported-scramble-kind',
					'Only owen scrambling is implemented.',
				),
			);
	}
	if (!isNonEmptyString(options.replicateId))
		issues.push(issue('$.replicateId', 'invalid-replicate', 'Replicate id is required.'));
	return issues.length
		? { ok: false, issues }
		: { ok: true, value: Object.freeze({ scrambleKind: 'owen' }) };
}

export { MAX_SOBOL_DIMENSIONS };
