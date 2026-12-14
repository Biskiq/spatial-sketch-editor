/**
 * D2 · the mass-normalized Galerkin coarse operator and its exact factor cache.
 *
 * `(R A P)_JK = δ_JK m_J − Σ_{i∈J,j∈K} a_i ρ_i F_ij`; the exchange stays directed, so
 * `(J,K)` and `(K,J)` are different blocks on unequal albedo and are never merged.
 * A cached factorization is reused only under the exact operator, the complete final
 * partition and the albedo; the digest is a bucket key, never proof of equality.
 */
import { MAX_COARSE, type Level } from './hierarchy';
import type { Operator } from './operator';

/* ------------------------------------------------------------------ coarse solve */

export type CoarseOperator = {
	count: number;
	/** Aggregate mass Σ a_i: the restriction weight and the row normalization. */
	mass: Float64Array;
	/** CSR of directed off-diagonal blocks (J,K), J ≠ K, row-normalized. */
	ptr: Int32Array;
	col: Int32Array;
	value: Float64Array;
	/** (I − M)_{JJ} per channel: 1 − Σ_{i,j∈J} a_i ρ_i F_ij / m_J. */
	diagonal: Float64Array;
	/** Dense row-major (I − M) per channel, the comparable assembled system. */
	dense: Float64Array[];
	/** Pivoted LU factors and row pivots per channel; null on a poor pivot. */
	lu: { factors: Float64Array; pivot: Int32Array }[] | null;
	/** Smallest |pivot| of the LU, or 0 when skipped. */
	pivot: number;
	/** Eigenvalue-free identity of the basis the operator was assembled on. */
	basis: string;
	/** Directed CSR entries, without the diagonal. */
	entries: number;
	/** The factors came from the cache under an exact identity. */
	fromCache: boolean;
	/** This build computed and retained a factorization. */
	factored: boolean;
	bytes: number;
	ms: number;
};

function luFactor(matrix: Float64Array, n: number) {
	const a = Float64Array.from(matrix);
	const pivot = new Int32Array(n);
	let scale = 0;
	for (let i = 0; i < a.length; i++) scale = Math.max(scale, Math.abs(a[i]!));
	const epsilon = 1e-12 * Math.max(1, scale);
	let smallest = Infinity;
	for (let k = 0; k < n; k++) {
		let best = k;
		let bestValue = Math.abs(a[k * n + k]!);
		for (let i = k + 1; i < n; i++) {
			const value = Math.abs(a[i * n + k]!);
			if (value > bestValue) {
				best = i;
				bestValue = value;
			}
		}
		smallest = Math.min(smallest, bestValue);
		if (!(bestValue > epsilon)) return null;
		if (best !== k)
			for (let j = 0; j < n; j++) {
				const t = a[k * n + j]!;
				a[k * n + j] = a[best * n + j]!;
				a[best * n + j] = t;
			}
		pivot[k] = best;
		const diagonal = a[k * n + k]!;
		for (let i = k + 1; i < n; i++) {
			const factor = (a[i * n + k]! /= diagonal);
			if (factor === 0) continue;
			for (let j = k + 1; j < n; j++) a[i * n + j]! -= factor * a[k * n + j]!;
		}
	}
	return { factors: a, pivot, smallest };
}

/**
 * A_c = R A P from the current per-patch albedo and fine edges, per channel. The
 * normalized dense system is (I − M)u = R r / mass, where every row of M sums to at
 * most the largest ρ in the aggregate. A poor pivot skips the whole correction.
 */
/**
 * Exact identity of a factored coarse system: the caller's operator/basis prefix,
 * the final refined basis (count and pool, so a residual dipole split changes the
 * key) and the albedo. The cache also compares every albedo bit, so a digest
 * collision cannot reuse a factor.
 */
export function factorKey(base: string, bottom: Level, rho: Float64Array) {
	return `${base}|${bottom.count}|${digest(bottom.finePool)}|${digest(rho)}`;
}

/**
 * Assemble `A_c = R A P` from the frozen fine rows and normalize its rows by the
 * aggregate mass. Row i ∈ J contributes `a_i ρ_i F_ij` to block (J, K) and, when
 * j ∈ J, to the diagonal of J. Both contributions are kept: the internal block is
 * part of the Galerkin product, and dropping it changes the diagonal by exactly
 * the energy the aggregate recirculates. Rows are directed, so unequal albedo
 * makes (J,K) and (K,J) distinct.
 */
export function buildCoarseOperator(
	op: Operator,
	rho: Float64Array,
	bottom: Level,
	cache?: FactorCache,
	cacheKey?: string,
): CoarseOperator {
	const start = performance.now();
	const count = bottom.count;
	const mass = Float64Array.from(bottom.area);
	const basis = digest(bottom.finePool);
	const refused = (): CoarseOperator => ({
		count,
		mass,
		ptr: new Int32Array(count + 1),
		col: new Int32Array(0),
		value: new Float64Array(0),
		diagonal: new Float64Array(3 * count),
		dense: [],
		lu: null,
		pivot: 0,
		basis,
		entries: 0,
		fromCache: false,
		factored: false,
		bytes: mass.byteLength + 4 * count + 3 * 8,
		ms: performance.now() - start,
	});
	if (count > MAX_COARSE) return refused();
	const pool = bottom.finePool;
	const blocks = new Map<number, Float64Array>();
	const internal = new Float64Array(3 * count);
	let finite = true;
	for (let i = 0; i < op.n && finite; i++) {
		const a = pool[i]!;
		for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++) {
			const b = pool[op.col[e]!]!;
			const w = op.area[i]! * op.value[e]!;
			if (
				!Number.isFinite(w) ||
				!Number.isFinite(rho[i * 3]!) ||
				!Number.isFinite(rho[i * 3 + 1]!) ||
				!Number.isFinite(rho[i * 3 + 2]!)
			) {
				finite = false;
				break;
			}
			if (a === b) {
				internal[a * 3] += w * rho[i * 3]!;
				internal[a * 3 + 1] += w * rho[i * 3 + 1]!;
				internal[a * 3 + 2] += w * rho[i * 3 + 2]!;
				continue;
			}
			const key = a * count + b;
			let block = blocks.get(key);
			if (!block) {
				block = new Float64Array(3);
				blocks.set(key, block);
			}
			block[0] += w * rho[i * 3]!;
			block[1] += w * rho[i * 3 + 1]!;
			block[2] += w * rho[i * 3 + 2]!;
		}
	}
	if (!finite) return refused();
	const pairs = [...blocks.entries()].sort((x, y) => x[0] - y[0]);
	const ptr = new Int32Array(count + 1);
	const col = new Int32Array(pairs.length);
	const value = new Float64Array(pairs.length * 3);
	const diagonal = new Float64Array(3 * count);
	for (let g = 0; g < count; g++) {
		const scale = mass[g]! > 0 ? mass[g]! : 0;
		for (let c = 0; c < 3; c++)
			diagonal[g * 3 + c] = mass[g]! > 0 ? 1 - internal[g * 3 + c]! / scale : 1;
	}
	pairs.forEach(([key, block], e) => {
		const i = Math.floor(key / count);
		const j = key - i * count;
		const scale = mass[i]! > 0 ? 1 / mass[i]! : 0;
		col[e] = j;
		value[e * 3] = block[0]! * scale;
		value[e * 3 + 1] = block[1]! * scale;
		value[e * 3 + 2] = block[2]! * scale;
		ptr[i + 1]!++;
	});
	for (let i = 0; i < count; i++) ptr[i + 1]! += ptr[i]!;
	const hit = cacheKey ? cache?.get(cacheKey, rho, bottom.finePool) : undefined;
	if (hit)
		return {
			count,
			mass,
			ptr,
			col,
			value,
			diagonal,
			dense: hit.dense,
			lu: hit.lu,
			pivot: hit.pivot,
			basis,
			entries: pairs.length,
			fromCache: true,
			factored: false,
			bytes: hit.bytes,
			ms: performance.now() - start,
		};
	const dense: Float64Array[] = [];
	let lu: CoarseOperator['lu'] = null;
	let pivot = 0;
	for (let c = 0; c < 3; c++) {
		const matrix = new Float64Array(count * count);
		for (let j = 0; j < count; j++) matrix[j * count + j] = diagonal[j * 3 + c]!;
		for (let entry = 0; entry < ptr[count]!; entry++) {
			const row = rowOf(ptr, entry);
			matrix[row * count + col[entry]!] = -value[entry * 3 + c]!;
		}
		dense.push(matrix);
		const factored = luFactor(matrix, count);
		if (!factored) {
			lu = null;
			pivot = 0;
			break;
		}
		pivot = c === 0 ? factored.smallest : Math.min(pivot, factored.smallest);
		const entry = { factors: factored.factors, pivot: factored.pivot };
		if (c === 0) lu = [entry];
		else if (lu) lu.push(entry);
	}
	const bytes =
		mass.byteLength +
		ptr.byteLength +
		col.byteLength +
		value.byteLength +
		diagonal.byteLength +
		dense.reduce((sum, m) => sum + m.byteLength, 0) +
		(lu ? lu.reduce((sum, f) => sum + f.factors.byteLength + f.pivot.byteLength, 0) : 0);
	if (cacheKey && cache && lu)
		cache.set(cacheKey, {
			dense,
			lu,
			pivot,
			bytes,
			albedo: Float64Array.from(rho),
			basis: Int32Array.from(bottom.finePool),
		});
	return {
		count,
		mass,
		ptr,
		col,
		value,
		diagonal,
		dense,
		lu,
		pivot,
		basis,
		entries: pairs.length,
		fromCache: false,
		factored: lu !== null,
		bytes,
		ms: performance.now() - start,
	};
}

/** Row index of a CSR entry by binary search on `ptr` (only used at assembly). */
function rowOf(ptr: Int32Array, entry: number) {
	let lo = 0;
	let hi = ptr.length - 2;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (ptr[mid]! <= entry) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

/** Solve the normalized bottom system for all channels. Returns false on refusal. */
export function solveCoarse(coarse: CoarseOperator, rhs: Float64Array[], out: Float64Array[]) {
	const lu = coarse.lu;
	if (!lu) return false;
	const n = coarse.count;
	for (let c = 0; c < 3; c++) {
		const factors = lu[c]!.factors;
		const pivot = lu[c]!.pivot;
		const x = out[c]!;
		x.set(rhs[c]!);
		for (let k = 0; k < n; k++) {
			const p = pivot[k]!;
			if (p !== k) {
				const t = x[k]!;
				x[k] = x[p]!;
				x[p] = t;
			}
			for (let i = k + 1; i < n; i++) x[i]! -= factors[i * n + k]! * x[k]!;
		}
		for (let i = n - 1; i >= 0; i--) {
			let sum = x[i]!;
			for (let j = i + 1; j < n; j++) sum -= factors[i * n + j]! * x[j]!;
			x[i] = sum / factors[i * n + i]!;
		}
	}
	return true;
}

export type FactorEntry = {
	dense: Float64Array[];
	lu: { factors: Float64Array; pivot: Int32Array }[];
	pivot: number;
	bytes: number;
	albedo: Float64Array;
	/** The exact final partition, compared element by element on every hit. */
	basis: Int32Array;
};

/** Factorization cache keyed by an exact operator, basis and albedo identity. */
export class FactorCache {
	readonly #entries = new Map<string, FactorEntry>();
	hits = 0;
	misses = 0;
	constructor(readonly limit = 4) {}

	get bytes() {
		let total = 0;
		for (const entry of this.#entries.values()) total += entry.bytes;
		return total;
	}

	/**
	 * A hit requires the exact albedo bits and the complete final partition. The
	 * digest only selects a bucket; a digest collision between two distinct
	 * same-dimension partitions is rejected here, so a factor can never be reused
	 * on another basis.
	 */
	get(key: string, albedo: Float64Array, basis: Int32Array): FactorEntry | undefined {
		const hit = this.#entries.get(key);
		if (!hit || hit.albedo.length !== albedo.length || hit.basis.length !== basis.length) {
			this.misses++;
			return undefined;
		}
		for (let i = 0; i < albedo.length; i++)
			if (hit.albedo[i] !== albedo[i]) {
				this.misses++;
				return undefined;
			}
		for (let i = 0; i < basis.length; i++)
			if (hit.basis[i] !== basis[i]) {
				this.misses++;
				return undefined;
			}
		this.hits++;
		this.#entries.delete(key);
		this.#entries.set(key, hit);
		return hit;
	}

	set(key: string, entry: FactorEntry) {
		this.#entries.delete(key);
		this.#entries.set(key, entry);
		while (this.#entries.size > this.limit) {
			const oldest = this.#entries.keys().next().value;
			if (oldest === undefined) break;
			this.#entries.delete(oldest);
		}
	}

	clear() {
		this.#entries.clear();
	}
}

/** A stable digest of the partition; factorization identity is checked on albedo. */
export function digest(values: ArrayLike<number>): string {
	let h = 2166136261;
	for (let i = 0; i < values.length; i++) {
		const v = values[i]!;
		h = Math.imul(h ^ (v | 0), 16777619);
		h = Math.imul(h ^ Math.round((v - Math.trunc(v)) * 4294967296), 16777619);
	}
	return (h >>> 0).toString(36);
}
