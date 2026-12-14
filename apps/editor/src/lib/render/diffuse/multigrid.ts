/**
 * D2 · one guarded multigrid cycle on D1's frozen fine operator.
 *
 * A cycle is one D1 smoothing sweep, restriction of that exact residual, the coarse
 * error solve, prolongation `d`, a guard and one fine post-sweep. The coarse
 * correction is accepted on its own: with `r` the exact residual after the pre-sweep
 * and `v = A d` on the frozen **fine** operator, the cycle takes the weighted
 * least-residual step `α = clamp(〈r,v〉_area / 〈v,v〉_area, 0, 1)` per channel and
 * requires the exact residual of the correction alone, `r − α v`, to fall. A zero
 * denominator, a non-finite direction, an ineffective step, a negative or
 * non-finite published value, or a residual increase restores the coherent
 * pre-correction state and spends one plain D1 sweep. The post-sweep is therefore
 * never the reason a correction looks good, and coarse radiance never enters as
 * another bounce.
 *
 * The compression arm estimates the same step from a bounded tree cut. It is a
 * diagnostic only: the accepted step always uses the exact fine matvec, so a cut
 * error cannot change the published solution. Its measured α error is recorded as
 * the reason it is not offered as an accelerated proposal.
 */
import {
	type CoarseOperator,
	type FactorCache,
	buildCoarseOperator,
	factorKey,
	solveCoarse,
} from './coarse';
import type { FineGraph } from './graph';
import type { Hierarchy } from './hierarchy';
import { type CompressionPlan, type PatchTree, applyFine, approximateMatvec } from './compress';
import type { Operator } from './operator';
import { residual, sweep } from './solve';

export type Accelerator = {
	graph: FineGraph;
	hierarchy: Hierarchy;
	cache?: FactorCache;
	/** Operator/basis prefix; the final refined basis is appended by the cycle. */
	cacheKey?: string;
	/** Bounded transfer compression, evaluated as a diagnostic only. */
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
	/** Elapsed time of every attempted cycle, accepted or refused. */
	cycleMs: number;
	cycles: number;
	/** Corrections actually attempted (a coarse direction was formed). */
	attempted: number;
	/** Corrections accepted on their own measured residual reduction. */
	accepted: number;
	/** Corrections refused by the guard (including a failed coarse solve). */
	refused: number;
	/** Coarse factorizations skipped because of a poor pivot or non-finite entry. */
	coarseFailures: number;
	/** Refused because the residual was already at the rounding floor. */
	refusedRounding: number;
	/** Refused because the step was non-finite, negative or ineffective. */
	refusedStep: number;
	/** Refused because the correction alone did not reduce the residual. */
	refusedReduction: number;
	/** Refused because the published state failed the final finite/admissible check. */
	refusedPublish: number;
	backtracks: number;
	/** Cycles that ended in a plain fine sweep. */
	fallsBack: number;
	coarseSolves: number;
	/** Actual factorizations computed by this solve. */
	factorizations: number;
	/** This solve reused a cached factorization under an exact identity. */
	cacheHits: number;
	fromCache: boolean;
	pivot: number;
	/** Identity of the final basis the coarse operator was assembled on. */
	basis: string;
	/** Fine sweeps actually performed (pre, post and fallback), and exact matvecs. */
	fineSweeps: number;
	/** Sweeps spent by accepted cycles and by refused cycles; their sum is fineSweeps. */
	acceptedSweeps: number;
	rejectedSweeps: number;
	preSweeps: number;
	postSweeps: number;
	fineMatvecs: number;
	/** Worst relative increase of the correction-only residual (0 for an accepted step). */
	worstIncrease: number;
	/** Mean correction-only residual ratio `‖r − α v‖ / ‖r‖` of an accepted step. */
	reduction: number;
	/** The accelerator stopped itself after repeated refusals. */
	disabled: boolean;
	compression: {
		/** The cut never forms an accepted proposal; it only estimates α. */
		mode: 'diagnostic';
		proposal: false;
		budget: number;
		entries: number;
		exactRows: number;
		leafVisits: number;
		constructionMs: number;
		bytes: number;
		/** Cut matvecs and α estimates evaluated. */
		estimates: number;
		cutMs: number;
		/** |α from the cut − α from the exact fine operator|. */
		worstAlphaError: number;
	} | null;
	bytes: number;
};

const FAIL_LIMIT = 3;
const MAX_BACKTRACKS = 4;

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
	readonly #alphaOut = new Float64Array(3);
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
		const key =
			accelerator.cache && accelerator.cacheKey
				? factorKey(accelerator.cacheKey, accelerator.hierarchy.bottom, rho)
				: undefined;
		this.#coarse = buildCoarseOperator(
			op,
			rho,
			accelerator.hierarchy.bottom,
			accelerator.cache,
			key,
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
			attempted: 0,
			accepted: 0,
			refused: 0,
			coarseFailures: 0,
			refusedRounding: 0,
			refusedStep: 0,
			refusedReduction: 0,
			refusedPublish: 0,
			backtracks: 0,
			fallsBack: 0,
			coarseSolves: 0,
			factorizations: this.#coarse.factored ? 1 : 0,
			cacheHits: this.#coarse.fromCache ? 1 : 0,
			fromCache: this.#coarse.fromCache,
			pivot: this.#coarse.pivot,
			basis: this.#coarse.basis,
			fineSweeps: 0,
			acceptedSweeps: 0,
			rejectedSweeps: 0,
			preSweeps: 0,
			postSweeps: 0,
			fineMatvecs: 0,
			worstIncrease: 0,
			reduction: 1,
			disabled: false,
			compression: compression
				? {
						mode: 'diagnostic',
						proposal: false,
						budget: compression.plan.budget,
						entries: compression.plan.entries,
						exactRows: compression.plan.exactRows,
						leafVisits: compression.plan.leafVisits,
						constructionMs: compression.plan.constructionMs,
						bytes: compression.plan.bytes,
						estimates: 0,
						cutMs: 0,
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
	}

	get enabled() {
		return !this.stats.disabled && this.#coarse.lu !== null && this.#hierarchy.usable;
	}

	get lastNorm() {
		return this.#lastNorm;
	}

	/**
	 * One cycle. Returns the number of fine sweeps spent (always two here: the
	 * pre-sweep plus either the post-sweep or the fallback sweep). The elapsed time
	 * covers the entire attempt, accepted or refused, including a fallback sweep.
	 */
	cycle(x: Float64Array, r: Float64Array): number {
		const start = performance.now();
		const spent = this.#runCycle(x, r);
		this.stats.cycleMs += performance.now() - start;
		return spent;
	}

	#runCycle(x: Float64Array, r: Float64Array): number {
		const op = this.#op;
		const rho = this.#rho;
		const b = this.#b;
		const n = op.n;
		const before = this.#before;
		const base = this.#base;
		this.stats.cycles++;
		const normBefore = areaNorm(this.#area, r);
		before.set(x);
		// 1. Pre-smoothing: one D1 sweep, then the exact residual of that state.
		sweep(op, rho, b, x, this.#withheld, r);
		this.stats.preSweeps++;
		this.stats.fineSweeps++;
		this.#lastNorm = residual(op, rho, b, x, r);
		base.set(x);
		const normBase = areaNorm(this.#area, r);
		// A residual at the rounding floor of the current state has no correction
		// to offer: refuse it instead of publishing a meaningless step.
		if (!(normBase > 1e-12 * Math.max(1, maxAbsOf(base)))) {
			this.stats.refused++;
			this.stats.refusedRounding++;
			this.stats.rejectedSweeps += 2;
			return this.#fallback(x, r, 1);
		}
		// 2. Restrict that exact residual with the mass weights R = Pᵀ diag(area).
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
			this.stats.coarseFailures++;
			this.stats.rejectedSweeps += 2;
			return this.#fallback(x, r, 1);
		}
		this.stats.attempted++;
		// 3. Prolong the coarse error and form the exact fine direction A d.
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
		this.stats.fineMatvecs++;
		const alpha = Float64Array.from(this.#alpha(r, v));
		// The cut is measured only after the exact step is known; it is never applied.
		if (this.#vCut && this.stats.compression && this.#tree && this.#plan) {
			const cutStart = performance.now();
			approximateMatvec(this.#tree, this.#plan, d, this.#vCut);
			// The cut approximates the gather F d; the proposal is d − diag(ρ) F d.
			for (let k = 0; k < this.#vCut.length; k++) this.#vCut[k] = d[k]! - rho[k]! * this.#vCut[k]!;
			const estimate = this.#alpha(r, this.#vCut);
			let worst = 0;
			for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(estimate[c]! - alpha[c]!));
			this.stats.compression.worstAlphaError = Math.max(
				this.stats.compression.worstAlphaError,
				worst,
			);
			this.stats.compression.estimates++;
			this.stats.compression.cutMs += performance.now() - cutStart;
		}
		// 4. Admissible step: finite, nonnegative with a numerical floor.
		const floor = -1e-10 * Math.max(1, maxAbsOf(base));
		let scale = 1;
		let admissible = false;
		for (let attempt = 0; attempt <= MAX_BACKTRACKS; attempt++) {
			admissible = true;
			for (let i = 0; i < n && admissible; i++)
				for (let c = 0; c < 3; c++) {
					const value = base[i * 3 + c]! + alpha[c]! * scale * d[i * 3 + c]!;
					if (!Number.isFinite(value) || value < floor) {
						admissible = false;
						break;
					}
				}
			if (admissible) break;
			scale *= 0.5;
			this.stats.backtracks++;
		}
		let effective = false;
		for (let c = 0; c < 3; c++) {
			const step = alpha[c]! * scale;
			if (Number.isFinite(step) && step > 1e-9) effective = true;
		}
		if (!admissible || !effective || !(scale > 1e-6)) {
			this.stats.refused++;
			this.stats.refusedStep++;
			this.stats.rejectedSweeps += 2;
			return this.#fallback(x, r, 1);
		}
		// 5. Accept the correction on its own measured reduction: r − α v must fall
		// before any post-smoothing can contribute. The pre-sweep already moved x.
		let normStep = 0;
		for (let k = 0; k < r.length; k++) {
			const c = k % 3;
			r[k] = r[k]! - alpha[c]! * scale * v[k]!;
			const a = this.#area[(k / 3) | 0]!;
			normStep += a * r[k]! * r[k]!;
		}
		let denominator = 0;
		for (let i = 0; i < n; i++) denominator += this.#area[i]!;
		normStep = denominator > 0 ? Math.sqrt(normStep / (3 * denominator)) : 0;
		if (!Number.isFinite(normStep) || !(normStep < normBase * (1 - 1e-12))) {
			this.stats.refused++;
			this.stats.refusedReduction++;
			this.stats.rejectedSweeps += 2;
			residual(op, rho, b, base, r);
			return this.#fallback(x, r, 1);
		}
		// 6. Apply the accepted correction, then one post-sweep.
		for (let k = 0; k < 3 * n; k++) x[k] = base[k]! + alpha[k % 3]! * scale * d[k]!;
		sweep(op, rho, b, x, this.#withheld, r);
		this.stats.postSweeps++;
		this.stats.fineSweeps++;
		this.#lastNorm = residual(op, rho, b, x, r);
		const normAfter = areaNorm(this.#area, r);
		// 7. The published state must stay finite, admissible and no worse than the
		// state the cycle started from. A failure restores that state exactly.
		if (
			!Number.isFinite(normAfter) ||
			!(normAfter <= normBefore * (1 + 1e-12)) ||
			minOf(x) < floor
		) {
			x.set(before);
			this.#lastNorm = residual(op, rho, b, x, r);
			this.stats.refused++;
			this.stats.refusedPublish++;
			this.stats.rejectedSweeps += 2;
			this.stats.fallsBack++;
			this.#failures++;
			if (this.#failures >= FAIL_LIMIT) this.stats.disabled = true;
			return 2;
		}
		this.stats.accepted++;
		this.stats.acceptedSweeps += 2;
		this.#failures = 0;
		const ratio = normBase > 0 ? normStep / normBase : 1;
		this.#reductionSum += ratio;
		this.stats.reduction = this.#reductionSum / this.stats.accepted;
		this.stats.worstIncrease = Math.max(
			this.stats.worstIncrease,
			Math.max(0, normStep / Math.max(normBase, 1e-300) - 1),
		);
		return 2;
	}

	/** The pre-sweep state is coherent: one plain D1 sweep and an exact residual. */
	#fallback(x: Float64Array, r: Float64Array, sweeps: number) {
		sweep(this.#op, this.#rho, this.#b, x, this.#withheld, r);
		this.stats.fineSweeps += sweeps;
		this.stats.fallsBack++;
		this.#failures++;
		if (this.#failures >= FAIL_LIMIT) this.stats.disabled = true;
		this.#lastNorm = residual(this.#op, this.#rho, this.#b, x, r);
		// The pre-sweep of this cycle is work already spent; report it as well as the
		// fallback sweep, so the caller's maxSweeps budget counts every fine sweep.
		return sweeps + 1;
	}

	#alpha(r: Float64Array, v: Float64Array) {
		const alpha = this.#alphaOut;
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

function minOf(values: Float64Array) {
	let min = Infinity;
	for (let i = 0; i < values.length; i++) min = Math.min(min, values[i]!);
	return min;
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
