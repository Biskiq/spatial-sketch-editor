/**
 * G4 Stage 6b · WS6-measure statistical protocol and diagnostics.
 *
 * Implements the adjudicated Packet B statistical contracts:
 * - B4 mechanical acceptance formula with Welch–Satterthwaite degrees of freedom
 * - B18 all six mechanical inconclusive conditions
 * - B15 calibration: empirical coverage with binomial CI, SD/RMS-SE ratio,
 *   and Anderson–Darling goodness-of-fit test against exact Student-t_nu
 * - B16 replicate-level functional intervals vs naive cell-quadrature SE
 * - R_L1 ratio diagnostic testing whether successive-update L1 is explained by variance
 * - Tier 3 Richardson extrapolation and GCI with monotonicity and asymptotic-range checks
 */

export const WS6_STATS_VERSION = 'g4-ws6-stats/1' as const;

// ─── Exact special functions for Student-t CDF and quantile ──────────────────

function logGamma(z: number): number {
	// Lanczos approximation (g = 7, n = 9), accurate to ~1e-15 for z > 0.5
	const c = [
		0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
		-176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
		1.5056327351493116e-7,
	];
	if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
	const zm1 = z - 1;
	let x = c[0]!;
	for (let i = 1; i < c.length; i++) x += c[i]! / (zm1 + i);
	const t = zm1 + 7.5;
	return 0.5 * Math.log(2 * Math.PI) + (zm1 + 0.5) * Math.log(t) - t + Math.log(x);
}

function betacf(a: number, b: number, x: number): number {
	const MAX_ITER = 200;
	const EPS = 3e-15;
	const FPMIN = 1e-300;
	const qab = a + b;
	const qap = a + 1;
	const qam = a - 1;
	let c = 1;
	let d = 1 - (qab * x) / qap;
	if (Math.abs(d) < FPMIN) d = FPMIN;
	d = 1 / d;
	let h = d;
	for (let m = 1; m <= MAX_ITER; m++) {
		const m2 = 2 * m;
		let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
		d = 1 + aa * d;
		if (Math.abs(d) < FPMIN) d = FPMIN;
		c = 1 + aa / c;
		if (Math.abs(c) < FPMIN) c = FPMIN;
		d = 1 / d;
		h *= d * c;
		aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
		d = 1 + aa * d;
		if (Math.abs(d) < FPMIN) d = FPMIN;
		c = 1 + aa / c;
		if (Math.abs(c) < FPMIN) c = FPMIN;
		d = 1 / d;
		const del = d * c;
		h *= del;
		if (Math.abs(del - 1) < EPS) break;
	}
	return h;
}

/** Regularized incomplete beta function I_x(a, b). */
export function regularizedIncompleteBeta(x: number, a: number, b: number): number {
	if (x <= 0) return 0;
	if (x >= 1) return 1;
	const bt = Math.exp(
		logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
	);
	if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a;
	return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** Exact Student-t cumulative distribution function for arbitrary real df > 0. */
export function studentTCdf(t: number, df: number): number {
	if (!Number.isFinite(t)) return t > 0 ? 1 : 0;
	if (!(df > 0)) return Number.NaN;
	if (df > 1e8) return 0.5 * (1 + erf(t / Math.SQRT2));
	const x = df / (df + t * t);
	const ib = regularizedIncompleteBeta(x, df / 2, 0.5);
	return t >= 0 ? 1 - 0.5 * ib : 0.5 * ib;
}

function erf(x: number): number {
	// Abramowitz & Stegun 7.1.26, max error 1.5e-7
	const sign = x < 0 ? -1 : 1;
	const ax = Math.abs(x);
	const t = 1 / (1 + 0.3275911 * ax);
	const y =
		1 -
		(((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
			0.254829592) *
			t) *
			Math.exp(-ax * ax);
	return sign * y;
}

/**
 * Exact two-sided 95% Student-t critical value t_{df, 0.975} via bisection on
 * `studentTCdf`, supporting fractional Welch–Satterthwaite degrees of freedom.
 */
export function studentTQuantile(p: number, df: number): number {
	if (!(p > 0 && p < 1) || !(df > 0)) return Number.NaN;
	if (p === 0.5) return 0;
	if (p < 0.5) return -studentTQuantile(1 - p, df);
	let lo = 0;
	let hi = 1;
	while (studentTCdf(hi, df) < p && hi < 1e6) hi *= 2;
	for (let iter = 0; iter < 80; iter++) {
		const mid = 0.5 * (lo + hi);
		if (studentTCdf(mid, df) < p) lo = mid;
		else hi = mid;
	}
	return 0.5 * (lo + hi);
}

export function t975(df: number): number {
	return studentTQuantile(0.975, df);
}

/** Welch–Satterthwaite effective degrees of freedom for two independent variances. */
export function welchDegreesOfFreedom(
	seA: number,
	dfA: number,
	seB: number,
	dfB: number,
): number {
	const vA = seA * seA;
	const vB = seB * seB;
	if (vA === 0 && vB === 0) return Math.max(dfA, dfB, 1);
	if (vB === 0 || !Number.isFinite(dfB)) return Math.max(dfA, 1);
	if (vA === 0 || !Number.isFinite(dfA)) return Math.max(dfB, 1);
	const num = (vA + vB) ** 2;
	const den = (vA * vA) / dfA + (vB * vB) / dfB;
	return den > 0 ? num / den : Math.max(dfA, dfB, 1);
}

// ─── Basic summary statistics ────────────────────────────────────────────────

export function mean(values: readonly number[]): number {
	if (values.length === 0) return Number.NaN;
	let s = 0;
	for (const v of values) s += v;
	return s / values.length;
}

export function sampleVariance(values: readonly number[]): number {
	if (values.length < 2) return Number.NaN;
	const m = mean(values);
	let s = 0;
	for (const v of values) s += (v - m) ** 2;
	return s / (values.length - 1);
}

export function sampleSd(values: readonly number[]): number {
	return Math.sqrt(sampleVariance(values));
}

export function sampleSe(values: readonly number[]): number {
	return Math.sqrt(sampleVariance(values) / values.length);
}

export function median(values: readonly number[]): number {
	if (values.length === 0) return Number.NaN;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1 ? sorted[mid]! : 0.5 * (sorted[mid - 1]! + sorted[mid]!);
}

export function quantile(values: readonly number[], q: number): number {
	if (values.length === 0) return Number.NaN;
	const sorted = [...values].sort((a, b) => a - b);
	const pos = q * (sorted.length - 1);
	const lo = Math.floor(pos);
	const hi = Math.ceil(pos);
	if (lo === hi) return sorted[lo]!;
	return sorted[lo]! + (pos - lo) * (sorted[hi]! - sorted[lo]!);
}

export type ReplicateSummary = {
	readonly n: number;
	readonly df: number;
	readonly mean: number;
	readonly sd: number;
	readonly se: number;
	readonly tCritical95: number;
	readonly halfWidth95: number;
	readonly ci95: readonly [number, number];
};

export function summarizeReplicates(values: readonly number[]): ReplicateSummary {
	const n = values.length;
	const df = Math.max(1, n - 1);
	const m = mean(values);
	const sd = n >= 2 ? sampleSd(values) : 0;
	const se = n >= 2 ? sd / Math.sqrt(n) : 0;
	const tc = t975(df);
	const hw = tc * se;
	return {
		n,
		df,
		mean: m,
		sd,
		se,
		tCritical95: tc,
		halfWidth95: hw,
		ci95: [m - hw, m + hw],
	};
}

/**
 * Delete-one jackknife of a (possibly nonlinear) statistic over R independent replicates.
 * Used for pooled-field peak and width functionals so that intervals never come from
 * averaging per-replicate maxima (an order-statistic estimator biased upward by noise).
 */
export type JackknifeEstimate = {
	readonly n: number;
	readonly df: number;
	/** Statistic on all replicates pooled (the reported point estimate; not bias-corrected). */
	readonly estimate: number;
	/** Jackknife bias estimate (R - 1)(mean of leave-one-out - estimate). */
	readonly jackknifeBias: number;
	readonly se: number;
	readonly tCritical95: number;
	readonly halfWidth95: number;
	readonly ci95: readonly [number, number];
};

export function jackknifeStatistic(
	replicates: number,
	statistic: (indices: readonly number[]) => number,
): JackknifeEstimate {
	if (!(replicates >= 2)) throw new Error('Jackknife needs at least two replicates.');
	const all = Array.from({ length: replicates }, (_, i) => i);
	const estimate = statistic(all);
	const loo: number[] = [];
	for (let i = 0; i < replicates; i++) loo.push(statistic(all.filter((j) => j !== i)));
	const looMean = mean(loo);
	let ss = 0;
	for (const v of loo) ss += (v - looMean) ** 2;
	const se = Math.sqrt(((replicates - 1) / replicates) * ss);
	const df = replicates - 1;
	const tc = t975(df);
	return {
		n: replicates,
		df,
		estimate,
		jackknifeBias: (replicates - 1) * (looMean - estimate),
		se,
		tCritical95: tc,
		halfWidth95: tc * se,
		ci95: [estimate - tc * se, estimate + tc * se],
	};
}

/**
 * Monte Carlo risk of checking a nominal 95% Student-t gate at several cumulative
 * milestones of one progressive-accumulation run (R replicate streams, each milestone
 * pooling the first k updates per stream, as `runCalibrationStudy` does).
 *
 * - `familywiseNonCoverage`: P(the 95% interval misses the truth at ANY milestone) for an
 *   unbiased estimator.
 * - `boundaryFalsePass`: P(|err| + HW <= tolerance at ANY milestone) when the true bias
 *   equals the tolerance exactly (a correct gate should pass with probability <= 2.5%).
 * - Bonferroni variants use t_{1 - 0.025/m} at each of m milestones.
 * Normal replicate deviations; independent of production code.
 */
export type SequentialMilestoneRisk = {
	readonly replicates: number;
	readonly milestones: readonly number[];
	readonly perUpdateReplicateSd: number;
	readonly tolerance: number;
	readonly trials: number;
	readonly singleCheckNonCoverage: number;
	readonly familywiseNonCoverage: number;
	readonly familywiseNonCoverageBonferroni: number;
	readonly boundaryFalsePassFirstMilestone: number;
	readonly boundaryFalsePassAnyMilestone: number;
	readonly boundaryFalsePassAnyMilestoneBonferroni: number;
};

export function simulateSequentialMilestoneRisk(options: {
	readonly replicates: number;
	readonly milestones: readonly number[];
	readonly perUpdateReplicateSd: number;
	readonly tolerance: number;
	readonly trials: number;
	readonly seed: number;
}): SequentialMilestoneRisk {
	const { replicates: R, milestones, perUpdateReplicateSd: sd, tolerance, trials } = options;
	let state = options.seed >>> 0;
	const u01 = (): number => {
		state = (state + 0x9e3779b9) >>> 0;
		let z = state;
		z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
		z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
		z = (z ^ (z >>> 16)) >>> 0;
		return (z + 0.5) / 4294967296;
	};
	const randn = (): number =>
		Math.sqrt(-2 * Math.log(u01())) * Math.cos(2 * Math.PI * u01());
	const df = R - 1;
	const t = t975(df);
	const tBonf = studentTQuantile(1 - 0.025 / milestones.length, df);
	const maxK = Math.max(...milestones);
	const milestoneSet = new Set(milestones);
	let single = 0;
	let fw = 0;
	let fwB = 0;
	let bpFirst = 0;
	let bpAny = 0;
	let bpAnyB = 0;
	const sums = new Float64Array(R);
	for (let trial = 0; trial < trials; trial++) {
		sums.fill(0);
		let miss = false;
		let missB = false;
		let pass = false;
		let passB = false;
		let first = true;
		for (let k = 1; k <= maxK; k++) {
			for (let r = 0; r < R; r++) sums[r] = sums[r]! + sd * randn();
			if (!milestoneSet.has(k)) continue;
			let m = 0;
			for (let r = 0; r < R; r++) m += sums[r]! / k;
			m /= R;
			let v = 0;
			for (let r = 0; r < R; r++) v += (sums[r]! / k - m) ** 2;
			const se = Math.sqrt(v / (R - 1) / R);
			const thisMiss = Math.abs(m) > t * se;
			if (first && thisMiss) single++;
			if (thisMiss) miss = true;
			if (Math.abs(m) > tBonf * se) missB = true;
			// Boundary: true bias = +tolerance.
			const err = tolerance + m;
			const thisPass = Math.abs(err) + t * se <= tolerance;
			if (first && thisPass) bpFirst++;
			if (thisPass) pass = true;
			if (Math.abs(err) + tBonf * se <= tolerance) passB = true;
			first = false;
		}
		if (miss) fw++;
		if (missB) fwB++;
		if (pass) bpAny++;
		if (passB) bpAnyB++;
	}
	return {
		replicates: R,
		milestones,
		perUpdateReplicateSd: sd,
		tolerance,
		trials,
		singleCheckNonCoverage: single / trials,
		familywiseNonCoverage: fw / trials,
		familywiseNonCoverageBonferroni: fwB / trials,
		boundaryFalsePassFirstMilestone: bpFirst / trials,
		boundaryFalsePassAnyMilestone: bpAny / trials,
		boundaryFalsePassAnyMilestoneBonferroni: bpAnyB / trials,
	};
}

// ─── B4 & B18 Mechanical Gate & Inconclusive Evaluator ───────────────────────

export type InconclusiveReason =
	| 'half-width-too-wide'
	| 'unconverged-reference'
	| 'under-resolved-or-capped'
	| 'calibration-failure'
	| 'unisolated-systematics'
	| 'target-mismatch';

export type GateVerdict = 'pass' | 'fail' | 'inconclusive';

export type ScalarGateInput = {
	readonly metric: string;
	readonly prodMean: number;
	readonly prodSe: number;
	readonly prodDf: number;
	readonly refMean: number;
	readonly refSe: number;
	readonly refDf: number;
	/** Only unmeasured reference systematics (B4: never double-count measured bias). */
	readonly refSystematicBound: number;
	readonly tolerance: number;
	/** Optional flags for B18 conditions (3)–(6). */
	readonly underResolved?: boolean;
	readonly leafCapSaturated?: boolean;
	readonly calibrationFailed?: boolean;
	readonly unisolatedSystematics?: boolean;
	readonly targetMismatch?: boolean;
	readonly refConverged?: boolean;
};

export type ScalarGateResult = {
	readonly metric: string;
	readonly verdict: GateVerdict;
	readonly inconclusiveReasons: readonly InconclusiveReason[];
	readonly absDiff: number;
	readonly combinedSe: number;
	readonly welchDf: number;
	readonly tCritical95: number;
	readonly halfWidth95: number;
	readonly refHalfWidth95: number;
	readonly refSystematicBound: number;
	readonly totalBound: number;
	readonly tolerance: number;
	readonly margin: number;
};

/**
 * B4 + B18 mechanical acceptance evaluator:
 *   |mean_prod - mean_ref| + t_{nu, 0.975} * sqrt(SE_prod^2 + SE_ref^2) + delta_sys,ref <= tol
 *
 * Distinguishes:
 * - `fail`: even the point difference (or lower confidence bound) exceeds tolerance
 *   when not invalidated by reference/resolution/calibration failure;
 *   specifically, if `absDiff - halfWidth95 > tolerance` (statistically demonstrated failure)
 *   we still report `fail` unless reference itself is unconverged or under-resolved.
 * - `inconclusive`: any of the six B18 conditions holds, OR `absDiff <= tolerance` but
 *   `totalBound > tolerance` because the confidence interval is too wide.
 * - `pass`: `totalBound <= tolerance` and zero B18 inconclusive conditions hold.
 */
export function evaluateScalarGate(input: ScalarGateInput): ScalarGateResult {
	const absDiff = Math.abs(input.prodMean - input.refMean);
	const combinedSe = Math.hypot(input.prodSe, input.refSe);
	const welchDf = welchDegreesOfFreedom(input.prodSe, input.prodDf, input.refSe, input.refDf);
	const tCritical95 = combinedSe > 0 ? t975(welchDf) : 0;
	const halfWidth95 = tCritical95 * combinedSe;
	const refHalfWidth95 =
		input.refSe > 0 ? t975(Math.max(1, input.refDf)) * input.refSe : 0;
	const totalBound = absDiff + halfWidth95 + input.refSystematicBound;

	const reasons: InconclusiveReason[] = [];
	if (input.underResolved || input.leafCapSaturated) reasons.push('under-resolved-or-capped');
	if (
		input.refConverged === false ||
		refHalfWidth95 > input.tolerance / 3 + 1e-15
	) {
		reasons.push('unconverged-reference');
	}
	if (input.calibrationFailed) reasons.push('calibration-failure');
	if (input.unisolatedSystematics) reasons.push('unisolated-systematics');
	if (input.targetMismatch) reasons.push('target-mismatch');

	// Demonstrated failure: lower confidence bound on |mean - ref| exceeds tolerance
	const demonstratedFailure = absDiff - halfWidth95 > input.tolerance;

	let verdict: GateVerdict;
	if (reasons.length > 0) {
		// Under-resolution or unconverged reference is always INCONCLUSIVE (B6/B18),
		// never silently passed; we still record absDiff and totalBound for diagnosis.
		verdict = 'inconclusive';
	} else if (totalBound <= input.tolerance) {
		verdict = 'pass';
	} else if (demonstratedFailure) {
		verdict = 'fail';
	} else {
		reasons.push('half-width-too-wide');
		verdict = 'inconclusive';
	}

	return {
		metric: input.metric,
		verdict,
		inconclusiveReasons: reasons,
		absDiff,
		combinedSe,
		welchDf,
		tCritical95,
		halfWidth95,
		refHalfWidth95,
		refSystematicBound: input.refSystematicBound,
		totalBound,
		tolerance: input.tolerance,
		margin: input.tolerance - totalBound,
	};
}

// ─── B15 Calibration & Anderson–Darling against Student-t_nu ────────────────

export type AndersonDarlingResult = {
	readonly n: number;
	readonly df: number;
	readonly statisticA2: number;
	/**
	 * Asymptotic critical values for known-distribution Anderson–Darling A^2
	 * (Marsaglia & Marsaglia 2004 / Stephens 1974, Case 0: fully specified null t_df):
	 *   10%: 1.933, 5%: 2.492, 1%: 3.857
	 */
	readonly critical05: number;
	readonly critical01: number;
	readonly pValueApprox: number;
	readonly rejectsAt05: boolean;
};

/**
 * Exact Anderson–Darling A^2 statistic testing whether observed standardized pivots
 * T_m = (estimate_m - truth) / SE_m follow the fully specified Student-t(df) distribution.
 *
 * Uses Marsaglia & Marsaglia (2004) asymptotic p-value approximation for Case 0
 * (fully specified continuous null distribution).
 */
export function andersonDarlingStudentT(
	pivots: readonly number[],
	df: number,
): AndersonDarlingResult {
	const finite = pivots.filter(Number.isFinite);
	const n = finite.length;
	if (n < 5) {
		return {
			n,
			df,
			statisticA2: Number.NaN,
			critical05: 2.492,
			critical01: 3.857,
			pValueApprox: Number.NaN,
			rejectsAt05: false,
		};
	}
	const u = finite
		.map((t) => {
			const c = studentTCdf(t, df);
			return Math.min(1 - 1e-15, Math.max(1e-15, c));
		})
		.sort((a, b) => a - b);
	let sum = 0;
	for (let i = 0; i < n; i++) {
		const k = i + 1;
		sum += (2 * k - 1) * (Math.log(u[i]!) + Math.log(1 - u[n - 1 - i]!));
	}
	const A2 = -n - sum / n;
	// Marsaglia & Marsaglia (2004) piecewise asymptotic tail approximation for Case 0
	const pValueApprox = adCase0PValue(A2);
	return {
		n,
		df,
		statisticA2: A2,
		critical05: 2.492,
		critical01: 3.857,
		pValueApprox,
		rejectsAt05: A2 > 2.492,
	};
}

function adCase0PValue(z: number): number {
	if (!(z > 0)) return 1;
	// Marsaglia & Marsaglia (2004) "Evaluating the Anderson-Darling Distribution", JSS 9(2)
	// Complement of ADinf(z): p = 1 - ADinf(z)
	if (z < 2) {
		const adInf =
			Math.exp(-1.2337141 / z) *
			(2.00012 + (0.247105 - (0.0649821 - (0.0347962 - (0.011672 - 0.00168691 * z) * z) * z) * z) * z) /
			Math.sqrt(z);
		return Math.max(0, Math.min(1, 1 - adInf));
	}
	const adInf = Math.exp(
		-Math.exp(
			1.0776 -
				(2.30695 - (0.43424 - (0.082433 - (0.008056 - 0.0003146 * z) * z) * z) * z) * z,
		),
	);
	return Math.max(0, Math.min(1, 1 - adInf));
}

/** Wilson 95% score interval for an empirical coverage proportion k / n. */
export function wilsonInterval95(k: number, n: number): readonly [number, number] {
	if (n <= 0) return [0, 1];
	const z = 1.959963984540054;
	const p = k / n;
	const denom = 1 + (z * z) / n;
	const center = (p + (z * z) / (2 * n)) / denom;
	const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom;
	return [Math.max(0, center - half), Math.min(1, center + half)];
}

export type CalibrationStratumSummary = {
	readonly stratum: string;
	readonly m: number;
	readonly df: number;
	readonly truth: number;
	readonly pooledMean: number;
	readonly bias: number;
	readonly relativeBias: number;
	readonly pooledSe: number;
	readonly pooledZ: number;
	readonly crossUpdateSd: number;
	readonly rmsReportedSe: number;
	readonly sdToRmsSeRatio: number;
	readonly tCritical95: number;
	readonly coveredCount: number;
	readonly empiricalCoverage95: number;
	readonly coverageWilson95: readonly [number, number];
	readonly tailRateGt2: number;
	readonly maxAbsT: number;
	readonly andersonDarling: AndersonDarlingResult;
};

/**
 * Evaluate B15 calibration for one scalar stratum over M independent updates
 * against converged/analytic truth (never against the sample mean).
 */
export function evaluateCalibrationStratum(
	stratum: string,
	estimates: readonly number[],
	reportedSes: readonly number[],
	truth: number,
	df: number,
): CalibrationStratumSummary {
	const m = estimates.length;
	const pooledMean = mean(estimates);
	const bias = pooledMean - truth;
	const relativeBias = Math.abs(truth) > 1e-15 ? bias / truth : bias;
	const crossUpdateSd = sampleSd(estimates);
	const pooledSe = crossUpdateSd / Math.sqrt(m);
	const pooledZ = pooledSe > 0 ? bias / pooledSe : 0;
	const rmsReportedSe = Math.sqrt(mean(reportedSes.map((s) => s * s)));
	const sdToRmsSeRatio = rmsReportedSe > 0 ? crossUpdateSd / rmsReportedSe : Number.NaN;
	const tc = t975(df);

	const pivots: number[] = [];
	let coveredCount = 0;
	let gt2 = 0;
	let maxAbsT = 0;
	for (let i = 0; i < m; i++) {
		const se = reportedSes[i]!;
		const err = estimates[i]! - truth;
		const t = se > 0 ? err / se : err === 0 ? 0 : Math.sign(err) * 1e6;
		pivots.push(t);
		const at = Math.abs(t);
		if (at <= tc) coveredCount++;
		if (at > 2) gt2++;
		if (at > maxAbsT) maxAbsT = at;
	}
	const empiricalCoverage95 = coveredCount / m;
	return {
		stratum,
		m,
		df,
		truth,
		pooledMean,
		bias,
		relativeBias,
		pooledSe,
		pooledZ,
		crossUpdateSd,
		rmsReportedSe,
		sdToRmsSeRatio,
		tCritical95: tc,
		coveredCount,
		empiricalCoverage95,
		coverageWilson95: wilsonInterval95(coveredCount, m),
		tailRateGt2: gt2 / m,
		maxAbsT,
		andersonDarling: andersonDarlingStudentT(pivots, df),
	};
}

// ─── R_L1 Ratio Diagnostic (Packet B adjudication) ──────────────────────────

export type L1VarianceDiagnostic = {
	/** Observed mean successive-update area-weighted relative L1. */
	readonly observedSuccessiveL1: number;
	/**
	 * Predicted E[||E^(m) - E^(m+1)||_{1,A}] / ||E_mean||_{1,A} from independent
	 * Gaussian cell differences: sum_c A_c * sqrt(4 / pi) * SE_c / sum_c A_c * |E_c|.
	 */
	readonly predictedFromCellSe: number;
	/** Ratio observed / predicted (~1 if cell SE explains successive-update L1). */
	readonly ratioR_L1: number;
	/** Implied flux-weighted cell relative SE: sum_c A_c SE_c / sum_c A_c |E_c|. */
	readonly fluxWeightedCellRelativeSe: number;
};

export function computeL1VarianceDiagnostic(
	observedSuccessiveL1: number,
	cellAreas: readonly number[],
	cellMeans: readonly number[],
	cellSes: readonly number[],
): L1VarianceDiagnostic {
	let fluxNorm = 0;
	let seWeighted = 0;
	for (let i = 0; i < cellAreas.length; i++) {
		fluxNorm += cellAreas[i]! * Math.abs(cellMeans[i]!);
		seWeighted += cellAreas[i]! * cellSes[i]!;
	}
	const fluxWeightedCellRelativeSe = fluxNorm > 0 ? seWeighted / fluxNorm : 0;
	// For two independent draws X, Y with SD = SE_c, E[|X - Y|] = sqrt(4 / pi) * SE_c
	const predictedFromCellSe = Math.sqrt(4 / Math.PI) * fluxWeightedCellRelativeSe;
	return {
		observedSuccessiveL1,
		predictedFromCellSe,
		ratioR_L1: predictedFromCellSe > 0 ? observedSuccessiveL1 / predictedFromCellSe : Number.NaN,
		fluxWeightedCellRelativeSe,
	};
}

// ─── Tier 3 Richardson Triplet and GCI (B2) ─────────────────────────────────

export type RichardsonTripletResult = {
	readonly hFine: number;
	readonly hMid: number;
	readonly hCoarse: number;
	readonly refinementRatio: number;
	readonly fFine: number;
	readonly fMid: number;
	readonly fCoarse: number;
	readonly monotone: boolean;
	readonly observedOrderP: number | null;
	readonly richardsonExtrapolate: number | null;
	readonly gciFine: number | null;
	readonly gciMid: number | null;
	/** Theoretical (formal) order of accuracy p_th the triplet is checked against. */
	readonly theoreticalOrder: number;
	/**
	 * Roache asymptotic-range ratio with the KNOWN theoretical order:
	 *   |e23| / (r^{p_th} * |e12|) = r^{p_obs - p_th},
	 * which is ~1 only when the observed order matches the formal order. (The former
	 * `GCI_mid / (r^p * GCI_fine)` with the observed p is identically |fFine / fMid| for
	 * every triplet, because r^p_obs = |e23 / e12| by construction, so it carried no
	 * asymptotic-range information.)
	 */
	readonly asymptoticRatio: number | null;
	readonly asymptoticValid: boolean;
	readonly reason: string;
};

/**
 * Roache Grid Convergence Index (GCI) on a uniform-ratio triplet (h1 < h2 < h3)
 * with refinement ratio r = h2/h1 = h3/h2 (typically r = 2).
 *
 * Strictly enforces B2: "Richardson triplet with GCI on asymptotic rungs only".
 * Non-monotone, non-positive-order triplets, and triplets whose observed order departs
 * from the theoretical order `theoreticalOrder` (asymptotic ratio outside
 * [0.85, 1.15], i.e. |p_obs - p_th| > ~0.2 at r = 2), are flagged invalid.
 */
export function evaluateRichardsonTriplet(
	hFine: number,
	fFine: number,
	hMid: number,
	fMid: number,
	hCoarse: number,
	fCoarse: number,
	theoreticalOrder: number,
	safetyFactor = 1.25,
): RichardsonTripletResult {
	if (!(theoreticalOrder > 0)) throw new Error('Richardson triplet requires a positive theoretical order.');
	const r12 = hMid / hFine;
	const r23 = hCoarse / hMid;
	const r = 0.5 * (r12 + r23);
	const e12 = fMid - fFine;
	const e23 = fCoarse - fMid;
	const monotone = e12 * e23 > 0;
	if (!monotone || Math.abs(e12) < 1e-15 || Math.abs(e23) < 1e-15) {
		return {
			hFine,
			hMid,
			hCoarse,
			refinementRatio: r,
			fFine,
			fMid,
			fCoarse,
			monotone,
			observedOrderP: null,
			richardsonExtrapolate: null,
			gciFine: null,
			gciMid: null,
			theoreticalOrder,
			asymptoticRatio: null,
			asymptoticValid: false,
			reason: !monotone ? 'non-monotone-triplet' : 'zero-step-difference',
		};
	}
	const ratio = Math.abs(e23 / e12);
	const p = Math.log(ratio) / Math.log(r);
	if (!(p > 0) || !Number.isFinite(p)) {
		return {
			hFine,
			hMid,
			hCoarse,
			refinementRatio: r,
			fFine,
			fMid,
			fCoarse,
			monotone,
			observedOrderP: p,
			richardsonExtrapolate: null,
			gciFine: null,
			gciMid: null,
			theoreticalOrder,
			asymptoticRatio: null,
			asymptoticValid: false,
			reason: 'divergent-or-nonpositive-order',
		};
	}
	const rp = r ** p;
	const extrapolate = fFine + (fFine - fMid) / (rp - 1);
	const scaleFine = Math.max(1e-12, Math.abs(fFine));
	const scaleMid = Math.max(1e-12, Math.abs(fMid));
	const gciFine = (safetyFactor * Math.abs(e12)) / (scaleFine * (rp - 1));
	const gciMid = (safetyFactor * Math.abs(e23)) / (scaleMid * (rp - 1));
	const asymptoticRatio = Math.abs(e23) / (r ** theoreticalOrder * Math.abs(e12));
	// Asymptotic range check against the formal order (Roache): ratio within [0.85, 1.15]
	// and a plausible observed order 0.5 <= p <= 4.
	const asymptoticValid =
		Number.isFinite(asymptoticRatio) &&
		asymptoticRatio >= 0.85 &&
		asymptoticRatio <= 1.15 &&
		p >= 0.5 &&
		p <= 4.0;
	return {
		hFine,
		hMid,
		hCoarse,
		refinementRatio: r,
		fFine,
		fMid,
		fCoarse,
		monotone,
		observedOrderP: p,
		richardsonExtrapolate: extrapolate,
		gciFine,
		gciMid,
		theoreticalOrder,
		asymptoticRatio,
		asymptoticValid,
		reason: asymptoticValid
			? 'asymptotic-valid'
			: p < 0.5 || p > 4.0
				? 'order-outside-asymptotic-bounds'
				: 'asymptotic-ratio-out-of-range',
	};
}
