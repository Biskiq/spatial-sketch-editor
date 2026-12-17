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
	const dirs = new Array<number>(32);
	if (dimension === 0) {
		for (let k = 0; k < 32; k += 1) dirs[k] = (1 << (31 - k)) >>> 0;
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
		for (let k = 1; k <= s; k += 1) {
			dirs[k - 1] = (initial[k - 1]! * 2 ** (32 - k)) >>> 0;
		}
		for (let k = s + 1; k <= 32; k += 1) {
			const base = dirs[k - 1 - s]!;
			let value = (base ^ (base >>> s)) >>> 0;
			for (let i = 1; i < s; i += 1) {
				// Polynomial coefficient a_i multiplies x^(s - i).
				if ((polynomial >>> (s - i)) & 1) value ^= dirs[k - 1 - i]!;
			}
			dirs[k - 1] = value >>> 0;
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
	let state = seed >>> 0;
	let out = 0;
	for (let bitIndex = 31; bitIndex >= 0; bitIndex -= 1) {
		const bit = (raw >>> bitIndex) & 1;
		const swap = (state >>> 31) & 1;
		out = ((out << 1) | (bit ^ swap)) >>> 0;
		// The next-level permutation depends only on the original higher prefix.
		state = Math.imul(state ^ (bit ? 0x9e3779b9 : 0x85ebca6b), 1664525) >>> 0;
		state = (state + 1013904223) >>> 0;
		state ^= state >>> 16;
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

function intervalFirstOrdinal(
	plan: SamplingPlan,
	replicateId: string,
	ordinal: number,
	sequenceId: string,
): number {
	const spec = plan.getSpec();
	const interval = spec.plannedIntervals.find(
		(entry) =>
			entry.replicateId === replicateId &&
			entry.sequenceId === sequenceId &&
			ordinal >= entry.firstOrdinal &&
			ordinal < entry.firstOrdinal + entry.count,
	);
	if (!interval)
		throw new Error(`No planned interval contains ordinal ${ordinal} for ${replicateId}.`);
	return interval.firstOrdinal;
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
 * The local net index is `ordinal - interval.firstOrdinal`; extending the
 * interval therefore preserves every earlier sample value exactly.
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
	const firstOrdinal = intervalFirstOrdinal(plan, replicateId, ordinal, draw.sequenceId);
	const localIndex = ordinal - firstOrdinal;
	const spec = plan.getSpec();
	const rootKey = encodeCanonicalTuple([
		'g4-rqmc-root-stream/v1',
		plan.planKey,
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
