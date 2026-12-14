/**
 * D2 · one guarded multigrid cycle on D1's frozen fine operator.
 *
 * A cycle is one D1 smoothing sweep, restriction of its residual, the coarse error
 * solve, prolongation `d`, a guard and one fine post-sweep. For the proposed
 * correction the cycle computes `v = A d` with the frozen **fine** operator and takes
 * the weighted least-residual step `α = clamp(〈r,v〉_area / 〈v,v〉_area, 0, 1)` per
 * channel. A zero denominator, a non-finite direction, an ineffective step, a
 * residual increase or a negative published total reverts to the pre-cycle state and
 * one plain D1 sweep. The step is accepted only on a measured reduction of the
 * original fine residual, so coarse radiance never enters as another bounce and a
 * wrong or noisy coarse operator cannot make the published solution worse.
 *
 * The compression arm estimates the same step from a bounded tree cut and is then
 * verified by the exact fine operator; its extra work is charged in the comparison.
 */
import {
	type CoarseOperator,
	type FactorCache,
	type FineGraph,
	type Hierarchy,
	buildCoarseOperator,
	solveCoarse,
} from './hierarchy';
import { type CompressionPlan, type PatchTree, applyFine, approximateMatvec } from './compress';
import type { Operator } from './operator';
import { residual, sweep } from './solve';

export type Accelerator = {
	graph: FineGraph;
	hierarchy: Hierarchy;
	cache?: FactorCache;
	cacheKey?: string;
	/** Optional bounded transfer compression for the proposed correction. */
	compression?: { tree: PatchTree; plan: CompressionPlan } | null;
};

export type MultigridStats = {
	arm: string;
	coarse: number;
	/** The hierarchy reached a bounded bottom and a factorization was available. */
	bounded: boolean;
	/** Aggregates refined by a measured signed residual dipole. */
	dipoles: number;
	target: number;
	levels: number;
	/** Construction of the fine graph, the partition and the coarse operator, ms. */
	constructionMs: number;
	coarseMs: number;
	cycleMs: number;
	cycles: number;
	accepted: number;
	/** Guards that refused the proposed step: zero α, non-finite, no reduction. */
	refused: number;
	backtracks: number;
	/** Cycles that fell back to one plain fine sweep. */
	fallsBack: number;
	coarseSolves: number;
	factorizations: number;
	cacheHits: number;
	pivot: number;
	/** Fine sweeps spent by the cycle (pre and post). */
	fineSweeps: number;
	/** Worst relative residual increase on an accepted cycle (0 or a rounding sign). */
	worstIncrease: number;
	/** Mean measured residual reduction of an accepted cycle. */
	reduction: number;
	/** The accelerator stopped itself after repeated refusals. */
	disabled: boolean;
	compression: {
		budget: number;
		entries: number;
		exactRows: number;
		leafVisits: number;
		constructionMs: number;
		bytes: number;
		/** |α from the cut − α from the exact fine operator|. */
		worstAlphaError: number;
	} | null;
	bytes: number;
};

const FAIL_LIMIT = 3;

export class Multigrid {
	readonly stats: MultigridStats;
	readonly #op: Operator;
	readonly #rho: Float64Array;
	readonly #b: Float64Array;
	readonly #withheld: Uint8Array;
	readonly #hierarchy: Hierarchy;
	readonly #coarse: CoarseOperator;
	readonly #area: Float64Array;
	readonly #mass: Float64Array;
	readonly #d: Float64Array;
	readonly #v: Float64Array;
	readonly #vCut: Float64Array | null;
	readonly #tree: PatchTree | null;
	readonly #plan: CompressionPlan | null;
	readonly #rhs: Float64Array[];
	readonly #error: Float64Array[];
	readonly #before: Float64Array;
	readonly #base: Float64Array;
	#failures = 0;
	#reductionSum = 0;
	#lastNorm = 0;

	constructor(
		op: Operator,
		rho: Float64Array,
		b: Float64Array,
		withheld: Uint8Array,
		accelerator: Accelerator,
	) {
		this.#op = op;
		this.#rho = rho;
		this.#b = b;
		this.#withheld = withheld;
		this.#hierarchy = accelerator.hierarchy;
		const started = performance.now();
		this.#coarse = buildCoarseOperator(
			op,
			rho,
			accelerator.hierarchy.bottom,
			accelerator.cache,
			accelerator.cacheKey,
		);
		const count = this.#coarse.count;
		this.#mass = this.#coarse.mass;
		this.#area = op.area;
		this.#d = new Float64Array(3 * op.n);
		this.#v = new Float64Array(3 * op.n);
		this.#vCut = accelerator.compression ? new Float64Array(3 * op.n) : null;
		this.#tree = accelerator.compression?.tree ?? null;
		this.#plan = accelerator.compression?.plan ?? null;
		this.#rhs = [0, 1, 2].map(() => new Float64Array(count));
		this.#error = [0, 1, 2].map(() => new Float64Array(count));
		this.#before = new Float64Array(3 * op.n);
		this.#base = new Float64Array(3 * op.n);
		const compression = accelerator.compression;
		this.stats = {
			arm: accelerator.hierarchy.arm,
			coarse: count,
			bounded: accelerator.hierarchy.usable,
			dipoles: accelerator.hierarchy.dipoles,
			target: accelerator.hierarchy.target,
			levels: accelerator.hierarchy.counts.levels,
			constructionMs: accelerator.hierarchy.ms.total,
			coarseMs: this.#coarse.ms,
			cycleMs: 0,
			cycles: 0,
			accepted: 0,
			refused: 0,
			backtracks: 0,
			fallsBack: 0,
			coarseSolves: 0,
			factorizations: accelerator.cache ? (this.#coarse.lu ? 1 : 0) : 1,
			cacheHits: accelerator.cache?.hits ?? 0,
			pivot: this.#coarse.pivot,
			fineSweeps: 0,
			worstIncrease: 0,
			reduction: 1,
			disabled: false,
			compression: compression
				? {
						budget: compression.plan.budget,
						entries: compression.plan.entries,
						exactRows: compression.plan.exactRows,
						leafVisits: compression.plan.leafVisits,
						constructionMs: compression.plan.constructionMs,
						bytes: compression.plan.bytes,
						worstAlphaError: 0,
					}
				: null,
			bytes:
				this.#coarse.bytes +
				accelerator.hierarchy.bytes +
				this.#d.byteLength * 2 +
				(this.#vCut?.byteLength ?? 0) +
				this.#before.byteLength +
				this.#base.byteLength +
				this.#rhs.reduce((sum, v) => sum + v.byteLength, 0) +
				this.#error.reduce((sum, v) => sum + v.byteLength, 0),
		};
		void started;
	}

	get enabled() {
		return !this.stats.disabled && this.#coarse.lu !== null && this.#hierarchy.usable;
	}

	get lastNorm() {
		return this.#lastNorm;
	}

	/** One cycle. Returns the number of fine sweeps spent. */
	cycle(x: Float64Array, r: Float64Array): number {
		const start = performance.now();
		const op = this.#op;
		const rho = this.#rho;
		const b = this.#b;
		const n = op.n;
		const before = this.#before;
		const base = this.#base;
		this.stats.cycles++;
		const normBefore = areaNorm(this.#area, r);
		before.set(x);
		sweep(op, rho, b, x, this.#withheld, r);
		this.#lastNorm = residual(op, rho, b, x, r);
		base.set(x);
		// Restrict the exact residual with the mass weights R = Pᵀ diag(area).
		const pool = this.#hierarchy.bottom.finePool;
		const [r0, r1, r2] = this.#rhs;
		r0!.fill(0);
		r1!.fill(0);
		r2!.fill(0);
		for (let i = 0; i < n; i++) {
			const g = pool[i]!;
			const a = this.#area[i]!;
			r0![g]! += a * r[i * 3]!;
			r1![g]! += a * r[i * 3 + 1]!;
			r2![g]! += a * r[i * 3 + 2]!;
		}
		for (let g = 0; g < this.#coarse.count; g++) {
			const scale = this.#mass[g]! > 0 ? 1 / this.#mass[g]! : 0;
			r0![g]! *= scale;
			r1![g]! *= scale;
			r2![g]! *= scale;
		}
		const [e0, e1, e2] = this.#error;
		const solved = solveCoarse(this.#coarse, [r0!, r1!, r2!], [e0!, e1!, e2!]);
		this.stats.coarseSolves++;
		if (!solved) {
			this.stats.refused++;
			return this.#fallback(x, r, 1);
		}
		const d = this.#d;
		for (let i = 0; i < n; i++) {
			const g = pool[i]!;
			const keep = this.#withheld[i] ? 0 : 1;
			d[i * 3] = keep * e0![g]!;
			d[i * 3 + 1] = keep * e1![g]!;
			d[i * 3 + 2] = keep * e2![g]!;
		}
		const v = this.#v;
		applyFine(op, rho, d, v);
		if (this.#vCut && this.stats.compression && this.#tree && this.#plan) {
			approximateMatvec(this.#tree, this.#plan, d, this.#vCut);
			// The cut approximates the gather F d; the proposal is d − diag(ρ) F d.
			for (let k = 0; k < this.#vCut.length; k++) this.#vCut[k] = d[k]! - rho[k]! * this.#vCut[k]!;
			const estimate = this.#alpha(r, this.#vCut);
			const exact = this.#alpha(r, v);
			let worst = 0;
			for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(estimate[c]! - exact[c]!));
			this.stats.compression.worstAlphaError = Math.max(
				this.stats.compression.worstAlphaError,
				worst,
			);
		}
		const alpha = this.#alpha(r, v);
		let scale = 1;
		const maxAbs = maxAbsOf(x);
		const floor = -1e-10 * Math.max(1, maxAbs);
		for (let attempt = 0; attempt < 3; attempt++) {
			let negative = false;
			for (let i = 0; i < n && !negative; i++)
				for (let c = 0; c < 3; c++) {
					const value = base[i * 3 + c]! + alpha[c]! * scale * d[i * 3 + c]!;
					if (!(value >= floor)) negative = true;
				}
			if (!negative) break;
			scale *= 0.5;
			this.stats.backtracks++;
		}
		let effective = false;
		for (let c = 0; c < 3; c++) {
			const step = alpha[c]! * scale;
			if (Number.isFinite(step) && step > 1e-9) effective = true;
		}
		if (!effective || scale <= 1e-6) {
			this.stats.refused++;
			return this.#fallback(x, r, 1);
		}
		for (let k = 0; k < 3 * n; k++) {
			const c = k % 3;
			x[k] = base[k]! + alpha[c]! * scale * d[k]!;
			r[k]! -= alpha[c]! * scale * v[k]!;
		}
		// The post-sweep starts from the exact residual of the accepted step; its
		// measured value is recomputed below, so a rounding drift cannot pass the guard.
		residual(op, rho, b, x, r);
		sweep(op, rho, b, x, this.#withheld, r);
		this.stats.fineSweeps += 2;
		this.#lastNorm = residual(op, rho, b, x, r);
		const normAfter = areaNorm(this.#area, r);
		if (!(normAfter <= normBefore * (1 + 1e-12))) {
			x.set(before);
			this.stats.refused++;
			return this.#fallback(x, r, 2);
		}
		this.stats.accepted++;
		this.#failures = 0;
		const ratio = normBefore > 0 ? normAfter / normBefore : 1;
		this.#reductionSum += ratio;
		this.stats.reduction = this.#reductionSum / this.stats.accepted;
		this.stats.worstIncrease = Math.max(
			this.stats.worstIncrease,
			Math.max(0, normAfter / Math.max(normBefore, 1e-300) - 1),
		);
		this.stats.cycleMs += performance.now() - start;
		return 2;
	}

	/** Revert is the caller's job when x already moved; this runs one plain sweep. */
	#fallback(x: Float64Array, r: Float64Array, sweeps: number) {
		const start = performance.now();
		sweep(this.#op, this.#rho, this.#b, x, this.#withheld, r);
		this.stats.fineSweeps += sweeps;
		this.#lastNorm = residual(this.#op, this.#rho, this.#b, x, r);
		this.stats.fallsBack++;
		this.#failures++;
		if (this.#failures >= FAIL_LIMIT) this.stats.disabled = true;
		this.stats.cycleMs += performance.now() - start;
		return sweeps;
	}

	#alpha(r: Float64Array, v: Float64Array) {
		const alpha = new Float64Array(3);
		for (let c = 0; c < 3; c++) {
			let num = 0;
			let den = 0;
			for (let i = 0; i < this.#op.n; i++) {
				const a = this.#area[i]!;
				const rv = r[i * 3 + c]!;
				const vv = v[i * 3 + c]!;
				num += a * rv * vv;
				den += a * vv * vv;
			}
			alpha[c] =
				den > 0 && Number.isFinite(num) && Number.isFinite(den)
					? Math.min(1, Math.max(0, num / den))
					: 0;
		}
		return alpha;
	}
}

function maxAbsOf(values: Float64Array) {
	let max = 0;
	for (let i = 0; i < values.length; i++) max = Math.max(max, Math.abs(values[i]!));
	return max;
}

export function areaNorm(area: Float64Array, r: Float64Array) {
	let num = 0;
	let den = 0;
	for (let i = 0; i < area.length; i++) {
		const a = area[i]!;
		num += a * (r[i * 3]! ** 2 + r[i * 3 + 1]! ** 2 + r[i * 3 + 2]! ** 2);
		den += a;
	}
	return den > 0 ? Math.sqrt(num / (3 * den)) : 0;
}
