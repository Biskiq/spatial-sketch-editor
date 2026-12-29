/**
 * Residual-driven solve of (I − diag(ρ)F) B = diag(ρ) H0 on a frozen operator.
 *
 * Baseline: fair whole-domain Gauss–Seidel sweeps ordered by |r|. Alternative: CG on
 * the reciprocal symmetric form diag(A/ρ) − S, which is SPD whenever every row loses
 * energy. Either way an a-posteriori bound is evaluated on the true residual. With
 * K = diag(ρ)F and any positive weight w, |e_i| ≤ max_j w_j · max_j(|r_j|/w_j) / (1 − q_w),
 * q_w = max_i (Kw)_i / w_i. The plain choice w = 1 gives q = max ρ ΣF, which is 1 for
 * any white patch that sees only patches, so it can never certify a scene with white
 * cards; the weight w = Σ_{k<N} K^k 1 (a truncated (I − K)^{-1} 1) gives
 * q_w = 1 − (1 − (K^N 1)_i) / w_i < 1 whenever the spectral radius is below one. A connected component that is lossless in a
 * channel (ρ = 1 and every ray landed on a patch) has no bounded solution with a
 * source in it: those entries are withheld and labelled, never solved by changing ρ.
 */
import { drainSteps } from '../optics/cooperative';
import { operatorObserved, operatorRowSum, operatorValue, type Operator } from './operator';
import { cloneHierarchy, splitDipoles } from './dipole';
import { type Accelerator, Multigrid, type MultigridStats } from './multigrid';

export function allFinite(values: ArrayLike<number>): boolean {
	for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i]!)) return false;
	return true;
}

export type Solution = {
	x: Float64Array;
	residual: number;
	bound: number;
	q: number;
	sweeps: number;
	/**
	 * `converged`: the a-posteriori bound meets the tolerance. `unconverged`: a finite
	 * bound (q < 1) above it, a bounded approximation. `unbounded`: no certificate
	 * exists (q ≥ 1 or a non-finite bound). `invalid`: a non-finite input, operator
	 * coefficient or solution value. `unsupported-lossless`: see `losslessWithheld`.
	 */
	status: 'converged' | 'unconverged' | 'unbounded' | 'invalid' | 'unsupported-lossless';
	/** False when the sweeps ran out before dim patches were as settled as bright ones. */
	settledLocally: boolean;
	/** Per patch: 1 when a lossless component with a source withholds it. */
	withheld: Uint8Array;
	/** Set where the links are on the device and it solved there. */
	device?: true;
	/** D2 accelerator diagnostics; null when the conventional sweep is the whole solve. */
	multigrid: MultigridStats | null;
	milliseconds: number;
};

export const LOSSLESS = 1 - 1e-12;

/** `F x` on the frozen reciprocal operator. */
export function exchangeMultiply(op: Operator, x: Float64Array, out: Float64Array) {
	// The solve's innermost loop: `operatorValue` is written out so it reads one array.
	const { n, rowPtr, col } = op;
	const value = op.valueRgb ?? op.value;
	const stride = op.valueRgb ? 3 : 1;
	const g = op.valueRgb ? 1 : 0;
	const b = op.valueRgb ? 2 : 0;
	for (let i = 0; i < n; i++) {
		let s0 = 0;
		let s1 = 0;
		let s2 = 0;
		for (let e = rowPtr[i]!, end = rowPtr[i + 1]!; e < end; e++) {
			const j = col[e]! * 3;
			const f = e * stride;
			s0 += value[f]! * x[j]!;
			s1 += value[f + g]! * x[j + 1]!;
			s2 += value[f + b]! * x[j + 2]!;
		}
		out[i * 3] = s0;
		out[i * 3 + 1] = s1;
		out[i * 3 + 2] = s2;
	}
}

/** One fair whole-domain D1 sweep, ordered by signed residual magnitude. */
export function sweep(
	op: Operator,
	rho: Float64Array,
	b: Float64Array,
	x: Float64Array,
	withheld: Uint8Array,
	r: Float64Array,
) {
	const n = op.n;
	const order = Array.from({ length: n }, (_, i) => i).sort(
		(a, c) =>
			Math.max(Math.abs(r[c * 3]!), Math.abs(r[c * 3 + 1]!), Math.abs(r[c * 3 + 2]!)) -
			Math.max(Math.abs(r[a * 3]!), Math.abs(r[a * 3 + 1]!), Math.abs(r[a * 3 + 2]!)),
	);
	for (const i of order) {
		if (withheld[i]) continue;
		let s0 = 0;
		let s1 = 0;
		let s2 = 0;
		for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++) {
			const j = op.col[e]! * 3;
			s0 += operatorValue(op, e, 0) * x[j]!;
			s1 += operatorValue(op, e, 1) * x[j + 1]!;
			s2 += operatorValue(op, e, 2) * x[j + 2]!;
		}
		x[i * 3] = b[i * 3]! + rho[i * 3]! * s0;
		x[i * 3 + 1] = b[i * 3 + 1]! + rho[i * 3 + 1]! * s1;
		x[i * 3 + 2] = b[i * 3 + 2]! + rho[i * 3 + 2]! * s2;
	}
}

/** r = b − x + ρ F x, returning ‖r‖∞. */
export function residual(
	op: Operator,
	rho: Float64Array,
	b: Float64Array,
	x: Float64Array,
	r: Float64Array,
) {
	exchangeMultiply(op, x, r);
	let norm = 0;
	for (let k = 0; k < r.length; k++) {
		r[k] = b[k]! - x[k]! + rho[k]! * r[k]!;
		norm = Math.max(norm, Math.abs(r[k]!));
	}
	return norm;
}

function components(op: Operator) {
	const label = new Int32Array(op.n).fill(-1);
	let count = 0;
	for (let s = 0; s < op.n; s++) {
		if (label[s]! >= 0) continue;
		const stack = [s];
		label[s] = count;
		while (stack.length) {
			const i = stack.pop()!;
			for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++) {
				const j = op.col[e]!;
				if (label[j]! < 0) {
					label[j] = count;
					stack.push(j);
				}
			}
		}
		count++;
	}
	return { label, count };
}

/** Patches in a lossless component of some channel that also holds a source. */
function losslessWithheld(op: Operator, rho: Float64Array, b: Float64Array) {
	const withheld = new Uint8Array(op.n);
	let any = false;
	for (let i = 0; i < op.n; i++)
		if (rho[i * 3]! >= LOSSLESS || rho[i * 3 + 1]! >= LOSSLESS || rho[i * 3 + 2]! >= LOSSLESS)
			any = true;
	if (!any) return withheld;
	const { label, count } = components(op);
	for (let c = 0; c < 3; c++) {
		const lossless = new Uint8Array(count).fill(1);
		const source = new Uint8Array(count);
		for (let i = 0; i < op.n; i++) {
			const k = label[i]!;
			if (rho[i * 3 + c]! < LOSSLESS || operatorObserved(op, i, c) < LOSSLESS) lossless[k] = 0;
			if (b[i * 3 + c]! > 0) source[k] = 1;
		}
		for (let i = 0; i < op.n; i++) if (lossless[label[i]!] && source[label[i]!]) withheld[i] = 1;
	}
	return withheld;
}

export function contraction(op: Operator, rho: Float64Array, withheld: Uint8Array) {
	let q = 0;
	for (let i = 0; i < op.n; i++) {
		if (withheld[i]) continue;
		for (let c = 0; c < 3; c++) q = Math.max(q, rho[i * 3 + c]! * operatorRowSum(op, i, c));
	}
	return q;
}

/** The most that entries which are off by `op.off` may add to `diag(rho) F x`; `null` where none is. */
function strayOf(op: Operator, rho: Float64Array, x: Float64Array): Float64Array | null {
	const { off } = op;
	if (!off) return null;
	const size = x.map(Math.abs);
	const [own, theirs] = [new Float64Array(x.length), new Float64Array(x.length)];
	exchangeMultiply(op, size, own);
	exchangeMultiply(
		op,
		size.map((v, k) => v * off[k]!),
		theirs,
	);
	// A share so small that what its exponential is over it is far less than a hundredth.
	return own.map((v, k) => 1.01 * rho[k]! * (off[k]! * v + theirs[k]!));
}

const WEIGHT_TERMS = 64;

type Weights = { readonly w: Float64Array; readonly q: number };

/**
 * The weight depends on the operator, ρ and the withheld patches, not on the light. A
 * caustic update solves the same operator at every milestone, so the last one is kept.
 */
const LAST_WEIGHTS = new WeakMap<
	Operator,
	Weights & { readonly rho: Float64Array; readonly withheld: Uint8Array }
>();

const sameValues = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
	return true;
};

/**
 * Per-channel weight w = Σ_{k<N} K^k 1 and its contraction q_w (Infinity-safe). It costs
 * `WEIGHT_TERMS` operator products, so it pauses after each one.
 */
function* weightSteps(
	op: Operator,
	rho: Float64Array,
	withheld: Uint8Array,
): Generator<void, Weights, void> {
	const n = op.n;
	const last = LAST_WEIGHTS.get(op);
	if (last && sameValues(last.rho, rho) && sameValues(last.withheld, withheld)) return last;
	const w = new Float64Array(3 * n).fill(1);
	let term = new Float64Array(3 * n).fill(1);
	const next = new Float64Array(3 * n);
	for (let k = 1; k < WEIGHT_TERMS; k++) {
		exchangeMultiply(op, term, next);
		for (let i = 0; i < 3 * n; i++) next[i] = withheld[(i / 3) | 0] ? 0 : rho[i]! * next[i]!;
		term = Float64Array.from(next);
		for (let i = 0; i < 3 * n; i++) w[i] += term[i]!;
		yield;
	}
	// (K w)_i = w_i + (K^N 1)_i − 1.
	exchangeMultiply(op, term, next);
	let q = 0;
	for (let i = 0; i < 3 * n; i++) {
		const tail = withheld[(i / 3) | 0] ? 0 : rho[i]! * next[i]!;
		q = Math.max(q, 1 - (1 - tail) / w[i]!);
	}
	LAST_WEIGHTS.set(op, { w, q, rho: rho.slice(), withheld: withheld.slice() });
	return { w, q };
}

export function weights(op: Operator, rho: Float64Array, withheld: Uint8Array) {
	return drainSteps(weightSteps(op, rho, withheld));
}

/** Light below this share of the brightest patch is too little to solve for on its own. */
export const LOCAL_FLOOR = 1e-6;

/**
 * Propagates residual + packed operator perturbation into a patch-by-patch solution error bound
 * via supersolution tightening `e_{t+1} = min(e_t, d + K e_t + stray(e_t))` starting from the
 * valid global weighted-norm supersolution `w * max(d/w) / (1 - qUsed)`.
 * Returns true only when every patch-channel's certified solution error is within local tolerance.
 */
function certifiedLocally(
	op: Operator,
	rho: Float64Array,
	withheld: Uint8Array,
	r: Float64Array,
	stray: Float64Array | null,
	w: Float64Array,
	qUsed: number,
	x: Float64Array,
	tolerance: number,
): boolean {
	if (!(qUsed < 1) || !Number.isFinite(qUsed)) return false;
	const len = r.length;
	let peak = 0;
	for (let k = 0; k < len; k++) peak = Math.max(peak, Math.abs(x[k]!));
	const floor = LOCAL_FLOOR * peak;
	const d = new Float64Array(len);
	let weighted = 0;
	for (let k = 0; k < len; k++) {
		const dk = Math.abs(r[k]!) + (stray?.[k] ?? 0);
		d[k] = dk;
		weighted = Math.max(weighted, dk / w[k]!);
	}
	const scale = weighted / (1 - qUsed);
	if (!Number.isFinite(scale)) return false;
	const far = new Float64Array(len);
	for (let k = 0; k < len; k++) far[k] = w[k]! * scale;
	const ok = () => {
		for (let k = 0; k < len; k++) {
			if (withheld[(k / 3) | 0]) continue;
			if (!(far[k]! <= tolerance * Math.max(Math.abs(x[k]!), floor))) return false;
		}
		return true;
	};
	if (ok()) return true;
	const kFar = new Float64Array(len);
	for (let step = 0; step < 12; step++) {
		exchangeMultiply(op, far, kFar);
		const farStray = strayOf(op, rho, far);
		let moved = false;
		for (let k = 0; k < len; k++) {
			const i = (k / 3) | 0;
			const next = withheld[i] ? 0 : d[k]! + rho[k]! * kFar[k]! + (farStray?.[k] ?? 0);
			if (next < far[k]!) {
				far[k] = next;
				moved = true;
			}
		}
		if (ok()) return true;
		if (!moved) break;
	}
	return ok();
}

export function solve(
	op: Operator,
	rho: Float64Array,
	h0: Float64Array,
	x0: Float64Array | null,
	{
		tolerance,
		maxSweeps,
		solver,
	}: { tolerance: number; maxSweeps: number; solver: 'sweep' | 'cg' },
	accelerator?: Accelerator,
	/** Already-reflected Q-only caustic first response, added to the ordinary RHS. */
	causticRhs?: Float64Array | null,
	/** What patches reflect of `h0`, when they pass bounced light on by another share. */
	of: Float64Array = rho,
): Solution {
	const start = performance.now();
	const n = op.n;
	const b = new Float64Array(3 * n);
	for (let k = 0; k < b.length; k++) b[k] = of[k]! * h0[k]!;
	if (causticRhs) for (let k = 0; k < b.length; k++) b[k] = b[k]! + causticRhs[k]!;
	const withheld = losslessWithheld(op, rho, b);
	for (let i = 0; i < n; i++) if (withheld[i]) b[i * 3] = b[i * 3 + 1] = b[i * 3 + 2] = 0;
	const { w, q } = weights(op, rho, withheld);
	let peakWeight = 0;
	for (const v of w) peakWeight = Math.max(peakWeight, v);
	const x = x0 ? Float64Array.from(x0) : Float64Array.from(b);
	for (let i = 0; i < n; i++) if (withheld[i]) x[i * 3] = x[i * 3 + 1] = x[i * 3 + 2] = 0;
	const r = new Float64Array(3 * n);
	let scale = 0;
	for (const v of b) scale = Math.max(scale, v);
	const target = () => {
		let peak = scale;
		for (const v of x) peak = Math.max(peak, Math.abs(v));
		return tolerance * Math.max(peak, 1e-30);
	};
	let norm = residual(op, rho, b, x, r);
	let sweeps = 0;
	const bound = (stray: Float64Array | null = null, by = q) => {
		if (!(by < 1)) return Infinity;
		let weighted = 0;
		for (let k = 0; k < r.length; k++)
			weighted = Math.max(weighted, (Math.abs(r[k]!) + (stray?.[k] ?? 0)) / w[k]!);
		return (peakWeight * weighted) / (1 - by);
	};
	/** Entries that are off take a part of the tolerance, so the residual may have half of it. */
	const aim = () => (op.off ? 0.5 : 1) * target();
	if (solver === 'cg') {
		sweeps = drainSteps(conjugateSteps(op, rho, b, x, withheld, maxSweeps));
		norm = residual(op, rho, b, x, r);
	}
	// D2 is a guarded acceleration of the same sweep: every correction is checked
	// on its own residual on this frozen operator before any post-smoothing, the
	// cycle is keyed to the final refined basis, and a refusal costs one plain
	// sweep. A constructive hierarchy refines itself at the measured signed
	// residual dipole before the first cycle; the retained partition is cloned.
	let active = accelerator;
	if (accelerator && accelerator.hierarchy.arm === 'constructive' && accelerator.hierarchy.usable) {
		const hierarchy = cloneHierarchy(accelerator.hierarchy);
		splitDipoles(accelerator.graph, hierarchy, r);
		active = { ...accelerator, hierarchy };
	}
	const mg =
		solver === 'sweep' && active && !op.valueRgb
			? new Multigrid(op, rho, b, withheld, active)
			: null;
	let fresh = false;
	while (
		(bound() > aim() ||
			!certifiedLocally(op, rho, withheld, r, null, w, q, x, (op.off ? 0.5 : 1) * tolerance)) &&
		sweeps < maxSweeps
	) {
		if (mg?.enabled && sweeps + 2 <= maxSweeps) {
			sweeps += mg.cycle(x, r);
			norm = mg.lastNorm;
			fresh = true;
		} else {
			sweep(op, rho, b, x, withheld, r);
			sweeps++;
			fresh = false;
		}
		if (!fresh) norm = residual(op, rho, b, x, r);
	}
	norm = residual(op, rho, b, x, r);
	const anyWithheld = withheld.some(Boolean);
	const slack = strayOf(op, rho, w);
	const qUsed = slack ? slack.reduce((most, v, k) => Math.max(most, q + v / w[k]!), q) : q;
	const stray = strayOf(op, rho, x);
	const finalBound = bound(stray, qUsed);
	const finite =
		allFinite(x) &&
		allFinite(b) &&
		(!causticRhs || allFinite(causticRhs)) &&
		allFinite(op.value) &&
		(!op.valueRgb || allFinite(op.valueRgb)) &&
		allFinite(op.area) &&
		Number.isFinite(norm);
	return {
		x,
		residual: norm,
		bound: finalBound,
		q: qUsed,
		sweeps,
		multigrid: mg ? mg.stats : null,
		status: !finite
			? 'invalid'
			: anyWithheld
				? 'unsupported-lossless'
				: finalBound <= target()
					? 'converged'
					: Number.isFinite(finalBound)
						? 'unconverged'
						: 'unbounded',
		settledLocally: certifiedLocally(op, rho, withheld, r, stray, w, qUsed, x, tolerance),
		withheld,
		milliseconds: performance.now() - start,
	};
}

/** Run paused steps to completion, offering a checkpoint at every pause. */
export async function runWith<T>(
	steps: Generator<void, T, void>,
	checkpoint: () => Promise<void>,
): Promise<T> {
	for (;;) {
		const step = steps.next();
		if (step.done) return step.value;
		await checkpoint();
	}
}

/**
 * WS5/C20 cooperative D1 solve: identical math, residual, bound, sweeps and
 * status to `solve()`, yielding between weight terms and sweeps via `checkpoint` so large
 * solves stay inside the cooperative slice budget.
 */
export async function solveCooperative(
	op: Operator,
	rho: Float64Array,
	h0: Float64Array,
	x0: Float64Array | null,
	options: { tolerance: number; maxSweeps: number; solver: 'sweep' | 'cg' },
	checkpoint: () => Promise<void>,
	accelerator?: Accelerator,
	causticRhs?: Float64Array | null,
	of: Float64Array = rho,
): Promise<Solution> {
	const start = performance.now();
	const n = op.n;
	const b = new Float64Array(3 * n);
	for (let k = 0; k < b.length; k++) b[k] = of[k]! * h0[k]!;
	if (causticRhs) for (let k = 0; k < b.length; k++) b[k] = b[k]! + causticRhs[k]!;
	const withheld = losslessWithheld(op, rho, b);
	for (let i = 0; i < n; i++) if (withheld[i]) b[i * 3] = b[i * 3 + 1] = b[i * 3 + 2] = 0;
	const { w, q } = await runWith(weightSteps(op, rho, withheld), checkpoint);
	await checkpoint();
	let peakWeight = 0;
	for (const v of w) peakWeight = Math.max(peakWeight, v);
	const x = x0 ? Float64Array.from(x0) : Float64Array.from(b);
	for (let i = 0; i < n; i++) if (withheld[i]) x[i * 3] = x[i * 3 + 1] = x[i * 3 + 2] = 0;
	const r = new Float64Array(3 * n);
	let scale = 0;
	for (const v of b) scale = Math.max(scale, v);
	const target = () => {
		let peak = scale;
		for (const v of x) peak = Math.max(peak, Math.abs(v));
		return options.tolerance * Math.max(peak, 1e-30);
	};
	let norm = residual(op, rho, b, x, r);
	let sweeps = 0;
	const bound = (stray: Float64Array | null = null, by = q) => {
		if (!(by < 1)) return Infinity;
		let weighted = 0;
		for (let k = 0; k < r.length; k++)
			weighted = Math.max(weighted, (Math.abs(r[k]!) + (stray?.[k] ?? 0)) / w[k]!);
		return (peakWeight * weighted) / (1 - by);
	};
	/** Entries that are off take a part of the tolerance, so the residual may have half of it. */
	const aim = () => (op.off ? 0.5 : 1) * target();
	if (options.solver === 'cg') {
		sweeps = await runWith(conjugateSteps(op, rho, b, x, withheld, options.maxSweeps), checkpoint);
		norm = residual(op, rho, b, x, r);
		await checkpoint();
	}
	let active = accelerator;
	if (accelerator && accelerator.hierarchy.arm === 'constructive' && accelerator.hierarchy.usable) {
		const hierarchy = cloneHierarchy(accelerator.hierarchy);
		splitDipoles(accelerator.graph, hierarchy, r);
		active = { ...accelerator, hierarchy };
	}
	const mg =
		options.solver === 'sweep' && active && !op.valueRgb
			? new Multigrid(op, rho, b, withheld, active)
			: null;
	let fresh = false;
	while (
		(bound() > aim() ||
			!certifiedLocally(
				op,
				rho,
				withheld,
				r,
				null,
				w,
				q,
				x,
				(op.off ? 0.5 : 1) * options.tolerance,
			)) &&
		sweeps < options.maxSweeps
	) {
		if (mg?.enabled && sweeps + 2 <= options.maxSweeps) {
			sweeps += mg.cycle(x, r);
			norm = mg.lastNorm;
			fresh = true;
		} else {
			sweep(op, rho, b, x, withheld, r);
			sweeps++;
			fresh = false;
		}
		if (!fresh) norm = residual(op, rho, b, x, r);
		await checkpoint();
	}
	norm = residual(op, rho, b, x, r);
	const anyWithheld = withheld.some(Boolean);
	const slack = strayOf(op, rho, w);
	const qUsed = slack ? slack.reduce((most, v, k) => Math.max(most, q + v / w[k]!), q) : q;
	const stray = strayOf(op, rho, x);
	const finalBound = bound(stray, qUsed);
	const finite =
		allFinite(x) &&
		allFinite(b) &&
		(!causticRhs || allFinite(causticRhs)) &&
		allFinite(op.value) &&
		(!op.valueRgb || allFinite(op.valueRgb)) &&
		allFinite(op.area) &&
		Number.isFinite(norm);
	return {
		x,
		residual: norm,
		bound: finalBound,
		q: qUsed,
		sweeps,
		multigrid: mg ? mg.stats : null,
		status: !finite
			? 'invalid'
			: anyWithheld
				? 'unsupported-lossless'
				: finalBound <= target()
					? 'converged'
					: Number.isFinite(finalBound)
						? 'unconverged'
						: 'unbounded',
		settledLocally: certifiedLocally(op, rho, withheld, r, stray, w, qUsed, x, options.tolerance),
		withheld,
		milliseconds: performance.now() - start,
	};
}

/**
 * Jacobi-preconditioned CG per channel on diag(A/ρ) − S, S = A F (symmetric), to a
 * relative preconditioned residual of 1e-12. Rows with ρ = 0 or withheld stay at b.
 * Pauses after every iteration.
 */
function* conjugateSteps(
	op: Operator,
	rho: Float64Array,
	b: Float64Array,
	x: Float64Array,
	withheld: Uint8Array,
	maxIterations: number,
): Generator<void, number, void> {
	const n = op.n;
	let iterations = 0;
	for (let c = 0; c < 3; c++) {
		const free = Uint8Array.from({ length: n }, (_, i) =>
			Number(!withheld[i] && rho[i * 3 + c]! > 0),
		);
		const diag = Float64Array.from({ length: n }, (_, i) =>
			free[i] ? op.area[i]! / rho[i * 3 + c]! : 1,
		);
		const apply = (p: Float64Array, out: Float64Array) => {
			for (let i = 0; i < n; i++) {
				if (!free[i]) {
					out[i] = 0;
					continue;
				}
				let s = 0;
				for (let e = op.rowPtr[i]!; e < op.rowPtr[i + 1]!; e++)
					if (free[op.col[e]!]) s += operatorValue(op, e, c) * p[op.col[e]!]!;
				out[i] = diag[i]! * p[i]! - op.area[i]! * s;
			}
		};
		const xc = Float64Array.from({ length: n }, (_, i) => x[i * 3 + c]!);
		const ap = new Float64Array(n);
		apply(xc, ap);
		const r = Float64Array.from({ length: n }, (_, i) =>
			free[i] ? (op.area[i]! * b[i * 3 + c]!) / rho[i * 3 + c]! - ap[i]! : 0,
		);
		const z = Float64Array.from(r, (v, i) => v / diag[i]!);
		const p = Float64Array.from(z);
		let rz = r.reduce((s, v, i) => s + v * z[i]!, 0);
		const floor = rz * 1e-24;
		while (iterations < maxIterations && rz > floor && rz > 0) {
			apply(p, ap);
			const pap = p.reduce((s, v, i) => s + v * ap[i]!, 0);
			if (!(pap > 0)) break;
			const alpha = rz / pap;
			for (let i = 0; i < n; i++) {
				xc[i] += alpha * p[i]!;
				r[i] -= alpha * ap[i]!;
				z[i] = r[i]! / diag[i]!;
			}
			const next = r.reduce((s, v, i) => s + v * z[i]!, 0);
			for (let i = 0; i < n; i++) p[i] = z[i]! + (next / rz) * p[i]!;
			rz = next;
			iterations++;
			yield;
		}
		for (let i = 0; i < n; i++) if (free[i]) x[i * 3 + c] = xc[i]!;
	}
	return iterations;
}
