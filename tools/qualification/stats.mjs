/**
 * Pure analytical statistical utilities for experimental preflight, power analysis,
 * bounded-score uncertainty, and optimal allocation (zero external dependencies).
 *
 * Used by `preflight.mjs` and numerical qualification tools to:
 * - compute exact Student-t, normal, chi-square quantiles and Holm-Bonferroni adjustments;
 * - calculate analytical minimum sample budgets for target precision (H95 < tol/3);
 * - verify positive and negative control discriminability before expensive runs;
 * - detect mathematically infeasible precision targets (e.g. systematic floor >= tolerance);
 * - compute floor-protected Neyman allocations across strata.
 *
 * These utilities inform preflight design and planning; they never weaken or
 * alter any existing WS6 or CP05 statistical acceptance gate.
 */

// ---------------------------------------------------------------- special functions

/** Lanczos approximation to ln(Gamma(z)) for z > 0 (relative accuracy < 1e-13). */
export function logGamma(z) {
	const g = 7;
	const p = [
		0.9999999999998099, 676.5203681218851, -1259.1392167224028, 771.3234287776531,
		-176.6150291621406, 12.507343278686905, -0.13857109526572012, 9.984369578019572e-6,
		1.5056327351493116e-7,
	];
	if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
	const u = z - 1;
	let x = p[0];
	for (let i = 1; i < p.length; i += 1) x += p[i] / (u + i);
	const t = u + g + 0.5;
	return 0.5 * Math.log(2 * Math.PI) + (u + 0.5) * Math.log(t) - t + Math.log(x);
}

/** Regularized incomplete beta I_x(a, b) via Lentz continued fraction. */
export function regularizedBeta(x, a, b) {
	if (x <= 0) return 0;
	if (x >= 1) return 1;
	const bt = Math.exp(
		logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
	);
	if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a;
	return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

function betacf(a, b, x) {
	const MAX_ITER = 200;
	const EPS = 3e-12;
	const FPMIN = 1e-300;
	const qab = a + b;
	const qap = a + 1;
	const qam = a - 1;
	let c = 1;
	let d = 1 - (qab * x) / qap;
	if (Math.abs(d) < FPMIN) d = FPMIN;
	d = 1 / d;
	let h = d;
	for (let m = 1; m <= MAX_ITER; m += 1) {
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

/** Error function erf(x) (Abramowitz & Stegun 7.1.26, max error < 1.5e-7; refined for tail accuracy). */
export function erf(x) {
	const sign = x < 0 ? -1 : 1;
	const a = Math.abs(x);
	if (a > 6) return sign;
	const t = 1 / (1 + 0.3275911 * a);
	const poly =
		t *
		(0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
	return sign * (1 - poly * Math.exp(-a * a));
}

export const normalCdf = (z) => 0.5 * (1 + erf(z / Math.SQRT2));

/** Inverse standard normal CDF (Acklam's rational approximation, error < 1.15e-9). */
export function normalQuantile(p) {
	if (!(p > 0 && p < 1)) throw new RangeError(`normalQuantile requires p in (0, 1), got ${p}`);
	const a = [
		-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2,
		-3.066479806614716e1, 2.506628277459239,
	];
	const b = [
		-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1,
		-1.328068155288572e1,
	];
	const c = [
		-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734,
		4.374664141464968, 2.938163982698783,
	];
	const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
	const pLow = 0.02425;
	const pHigh = 1 - pLow;
	if (p < pLow) {
		const q = Math.sqrt(-2 * Math.log(p));
		return (
			(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
			((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
		);
	}
	if (p <= pHigh) {
		const q = p - 0.5;
		const r = q * q;
		return (
			((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
			(((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
		);
	}
	const q = Math.sqrt(-2 * Math.log(1 - p));
	return -(
		(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
		((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
	);
}

/** Exact Student-t CDF for df > 0. */
export function studentTCdf(t, df) {
	if (!(df > 0)) throw new RangeError(`studentTCdf requires df > 0, got ${df}`);
	if (t === 0) return 0.5;
	const x = df / (df + t * t);
	const ib = regularizedBeta(x, 0.5 * df, 0.5);
	return t > 0 ? 1 - 0.5 * ib : 0.5 * ib;
}

/** Exact two-sided Student-t p-value for statistic t and degrees of freedom df. */
export function studentTTwoSidedP(t, df) {
	if (!(df > 0)) throw new RangeError(`studentTTwoSidedP requires df > 0, got ${df}`);
	const x = df / (df + t * t);
	return regularizedBeta(x, 0.5 * df, 0.5);
}

/** Exact Student-t quantile for df > 0 and p in (0, 1) via bracketed Newton/bisection. */
export function studentTQuantile(df, p) {
	if (!(df > 0)) throw new RangeError(`studentTQuantile requires df > 0, got ${df}`);
	if (!(p > 0 && p < 1)) throw new RangeError(`studentTQuantile requires p in (0, 1), got ${p}`);
	if (p === 0.5) return 0;
	if (p < 0.5) return -studentTQuantile(df, 1 - p);
	if (df === 1) return Math.tan(Math.PI * (p - 0.5));
	if (df === 2) {
		const a = 2 * p - 1;
		return Math.SQRT2 * (a / Math.sqrt(1 - a * a));
	}
	let lo = normalQuantile(p);
	let hi = Math.max(lo * 2, 1);
	while (studentTCdf(hi, df) < p) hi *= 2;
	for (let iter = 0; iter < 80; iter += 1) {
		const mid = 0.5 * (lo + hi);
		if (studentTCdf(mid, df) < p) lo = mid;
		else hi = mid;
		if (hi - lo <= 1e-11 * Math.max(1, hi)) break;
	}
	return 0.5 * (lo + hi);
}

/** Regularized lower incomplete gamma P(a, x) for chi-square CDF. */
export function regularizedGammaP(a, x) {
	if (x <= 0) return 0;
	const logG = logGamma(a);
	if (x < a + 1) {
		let sum = 1 / a;
		let term = sum;
		for (let n = 1; n <= 300; n += 1) {
			term *= x / (a + n);
			sum += term;
			if (Math.abs(term) < Math.abs(sum) * 1e-13) break;
		}
		return Math.min(1, sum * Math.exp(-x + a * Math.log(x) - logG));
	}
	let b = x + 1 - a;
	let c = 1e300;
	let d = 1 / b;
	let h = d;
	for (let i = 1; i <= 300; i += 1) {
		const an = -i * (i - a);
		b += 2;
		d = an * d + b;
		if (Math.abs(d) < 1e-300) d = 1e-300;
		c = b + an / c;
		if (Math.abs(c) < 1e-300) c = 1e-300;
		d = 1 / d;
		const del = d * c;
		h *= del;
		if (Math.abs(del - 1) < 1e-13) break;
	}
	return Math.max(0, 1 - Math.exp(-x + a * Math.log(x) - logG) * h);
}

export const chi2Cdf = (x, df) => regularizedGammaP(0.5 * df, 0.5 * x);

/** Chi-square quantile for df > 0 and p in (0, 1). */
export function chi2Quantile(df, p) {
	if (!(df > 0)) throw new RangeError(`chi2Quantile requires df > 0, got ${df}`);
	if (!(p > 0 && p < 1)) throw new RangeError(`chi2Quantile requires p in (0, 1), got ${p}`);
	let lo = 0;
	let hi = Math.max(df + 10 * Math.sqrt(2 * df), 16);
	while (chi2Cdf(hi, df) < p) hi *= 2;
	for (let iter = 0; iter < 80; iter += 1) {
		const mid = 0.5 * (lo + hi);
		if (chi2Cdf(mid, df) < p) lo = mid;
		else hi = mid;
		if (hi - lo <= 1e-11 * Math.max(1, hi)) break;
	}
	return 0.5 * (lo + hi);
}

// ---------------------------------------------------------------- tests & bounds

/** Holm-Bonferroni step-down adjusted p-values, preserving original array order. */
export function holmAdjustedP(pValues) {
	const n = pValues.length;
	const order = pValues.map((p, index) => ({ p, index })).sort((a, b) => a.p - b.p);
	const out = new Array(n);
	let runningMax = 0;
	for (let k = 0; k < n; k += 1) {
		runningMax = Math.max(runningMax, Math.min(1, order[k].p * (n - k)));
		out[order[k].index] = runningMax;
	}
	return out;
}

/** Two-sample Welch test on independent batch summaries. */
export function welchTest(meanA, varA, nA, meanB, varB, nB, alpha = 0.05) {
	const se2A = varA / nA;
	const se2B = varB / nB;
	const varDiff = se2A + se2B;
	const diff = meanB - meanA;
	if (varDiff === 0) {
		return {
			diff,
			se: 0,
			df: Number.POSITIVE_INFINITY,
			t: diff === 0 ? 0 : Math.sign(diff) * Number.POSITIVE_INFINITY,
			p: diff === 0 ? 1 : 0,
			halfWidth: 0,
		};
	}
	const se = Math.sqrt(varDiff);
	const denom =
		(se2A > 0 ? (se2A * se2A) / (nA - 1) : 0) + (se2B > 0 ? (se2B * se2B) / (nB - 1) : 0);
	const df = (varDiff * varDiff) / denom;
	const t = diff / se;
	const p = studentTTwoSidedP(t, df);
	const halfWidth = studentTQuantile(df, 1 - alpha / 2) * se;
	return { diff, se, df, t, p, halfWidth };
}

/**
 * WS6 empirical-Bernstein bounded-score radius for N IID scores in [0, B]:
 *   sqrt(2 * s^2 * ln(4/alpha) / N) + 7 * B * ln(4/alpha) / (3 * (N - 1))
 */
export function empiricalBernsteinRadius(sampleVar, maxBound, n, alpha = 0.01) {
	if (!(n >= 2)) throw new RangeError(`empiricalBernsteinRadius requires n >= 2, got ${n}`);
	if (!(sampleVar >= 0 && maxBound >= 0))
		throw new RangeError('sampleVar and maxBound must be non-negative');
	const logTerm = Math.log(4 / alpha);
	return Math.sqrt((2 * sampleVar * logTerm) / n) + (7 * maxBound * logTerm) / (3 * (n - 1));
}

// ---------------------------------------------------------------- preflight design checks

/**
 * Analytical minimum sample budget to meet a precision requirement:
 *   H_{1-alpha} <= targetHalfWidth  and  systematicFloor < tolerance.
 *
 * Clearly distinguishes mathematically impossible designs (`infeasible`, where
 * systematicFloor >= tolerance so no sample count can ever pass) from
 * pilot-derived underpowered advisories (`advisory-underpowered`).
 *
 * Never rejects solely on noisy pilot predictions without naming the pilot
 * uncertainty factor.
 */
export function assessSampleBudget({
	tolerance,
	systematicFloor = 0,
	precisionFraction = 1 / 3,
	pilotSe = null,
	pilotBudget = null,
	proposedBudget = null,
	replicates = 8,
	alpha = 0.05,
	familySize = 1,
	pilotConfidence = 0.9,
}) {
	if (!(tolerance > 0)) {
		return {
			status: 'infeasible',
			reason: `tolerance must be positive (got ${tolerance})`,
		};
	}
	if (systematicFloor >= tolerance) {
		return {
			status: 'infeasible',
			reason: `systematic floor (${systematicFloor}) >= tolerance (${tolerance}): no Monte Carlo sample count can clear |d| + H + delta_sys <= tolerance`,
			headroom: tolerance - systematicFloor,
		};
	}
	const targetHalfWidth = Math.min(tolerance * precisionFraction, tolerance - systematicFloor);
	if (targetHalfWidth <= 0) {
		return {
			status: 'infeasible',
			reason: `remaining stochastic headroom (${targetHalfWidth}) <= 0`,
		};
	}
	if (pilotSe === null || pilotBudget === null) {
		return {
			status: 'unchecked',
			reason: 'no pilot variance supplied; only systematic-floor feasibility verified',
			targetHalfWidth,
		};
	}
	if (!(pilotSe >= 0 && pilotBudget > 0 && replicates >= 2)) {
		return {
			status: 'infeasible',
			reason: 'invalid pilot parameters (require pilotSe >= 0, pilotBudget > 0, replicates >= 2)',
		};
	}
	const df = replicates - 1;
	const perComparisonAlpha = alpha / Math.max(1, familySize);
	const tCrit = studentTQuantile(df, 1 - perComparisonAlpha / 2);
	const currentHalfWidth = tCrit * pilotSe;
	// Point estimate of required budget scaling (SE scales as 1/sqrt(N))
	const pointScale = currentHalfWidth > 0 ? (currentHalfWidth / targetHalfWidth) ** 2 : 0;
	const pointRequiredBudget = Math.ceil(pilotBudget * pointScale);
	// Conservative upper bound accounting for chi^2_{df} uncertainty in pilot variance
	const chi2Low = chi2Quantile(df, 1 - pilotConfidence);
	const varianceUpperFactor = df / chi2Low;
	const conservativeRequiredBudget = Math.ceil(pointRequiredBudget * varianceUpperFactor);

	if (proposedBudget === null) {
		return {
			status: 'sized',
			targetHalfWidth,
			tCrit,
			pointRequiredBudget,
			conservativeRequiredBudget,
			varianceUpperFactor,
		};
	}
	const projectedHalfWidth = currentHalfWidth * Math.sqrt(pilotBudget / proposedBudget);
	const adequatePoint = proposedBudget >= pointRequiredBudget;
	const adequateConservative = proposedBudget >= conservativeRequiredBudget;
	return {
		status: adequatePoint
			? adequateConservative
				? 'adequate'
				: 'marginal'
			: 'advisory-underpowered',
		targetHalfWidth,
		tCrit,
		projectedHalfWidth,
		pointRequiredBudget,
		conservativeRequiredBudget,
		proposedBudget,
		shortfallFactor:
			proposedBudget > 0 ? pointRequiredBudget / proposedBudget : Number.POSITIVE_INFINITY,
		reason: adequatePoint
			? adequateConservative
				? `proposed budget (${proposedBudget}) clears conservative requirement (${conservativeRequiredBudget})`
				: `proposed budget (${proposedBudget}) meets point estimate (${pointRequiredBudget}) but is below ${Math.round(pilotConfidence * 100)}%-conservative sizing (${conservativeRequiredBudget})`
			: `projected half-width (${projectedHalfWidth.toPrecision(4)}) exceeds target (${targetHalfWidth.toPrecision(4)}); point-estimate requirement is ${pointRequiredBudget} (${(pointRequiredBudget / proposedBudget).toFixed(2)}x proposed)`,
	};
}

/**
 * Preflight check that a positive/negative defect control can actually
 * discriminate the intended behavior under the declared multiplicity (e.g.
 * full-family Holm over all lit pairs, not a narrowed subset).
 *
 * Catches two real historical failure modes from CP05:
 * 1. Inert physical control (`effectSize === 0`, e.g. `no-next-side-exit` at IOR 1.5).
 * 2. Underpowered control under full-family Holm (e.g. `direct-twice` at `sill`:
 *    12% effect vs 4.17% SE under m=168 pairs).
 */
export function assessControlDiscriminability({
	name,
	effectSize,
	combinedSe,
	df = 14,
	alpha = 0.05,
	familySize = 1,
	minEffectFloor = 0,
	targetPower = 0.9,
}) {
	const absEffect = Math.abs(effectSize);
	if (!(absEffect > 0)) {
		return {
			name,
			status: 'hard-inert-control',
			detectable: false,
			reason: `control "${name}" produces zero physical effect (${effectSize}); it cannot falsify any implementation`,
		};
	}
	if (minEffectFloor > 0 && absEffect <= minEffectFloor) {
		return {
			name,
			status: 'hard-below-floor',
			detectable: false,
			reason: `control "${name}" effect (${absEffect}) does not exceed minimum detection floor (${minEffectFloor})`,
		};
	}
	if (!(combinedSe >= 0)) {
		return {
			name,
			status: 'invalid',
			detectable: false,
			reason: `control "${name}" has invalid SE (${combinedSe})`,
		};
	}
	if (combinedSe === 0) {
		return {
			name,
			status: 'discriminating',
			detectable: true,
			snr: Number.POSITIVE_INFINITY,
			tCrit: 0,
			approxPower: 1,
			reason: `deterministic separation (${absEffect} > 0 with zero noise)`,
		};
	}
	// Worst-case Holm critical threshold (rank 1 of familySize)
	const tCrit = studentTQuantile(df, 1 - alpha / (2 * Math.max(1, familySize)));
	const zPower = normalQuantile(targetPower);
	const snr = absEffect / combinedSe;
	// Normal approximation to non-central t tail probability (accurate for power screening)
	const approxPower = normalCdf(snr - tCrit);
	const requiredSnr = tCrit + zPower;
	const requiredSeReduction = requiredSnr / snr;
	const requiredBudgetFactor = requiredSeReduction * requiredSeReduction;

	if (snr < tCrit) {
		return {
			name,
			status: 'underpowered-control',
			detectable: false,
			snr,
			tCrit,
			approxPower,
			requiredBudgetFactor,
			reason: `control "${name}" expected |t|=${snr.toFixed(2)} < Holm critical t=${tCrit.toFixed(2)} (m=${familySize}, df=${df}); approx power=${(approxPower * 100).toFixed(1)}%, needs ~${requiredBudgetFactor.toFixed(1)}x samples`,
		};
	}
	if (approxPower < targetPower) {
		return {
			name,
			status: 'marginal-control',
			detectable: true,
			snr,
			tCrit,
			approxPower,
			requiredBudgetFactor,
			reason: `control "${name}" expected |t|=${snr.toFixed(2)} > t_crit=${tCrit.toFixed(2)}, but approx power ${(approxPower * 100).toFixed(1)}% < ${(targetPower * 100).toFixed(0)}% (needs ~${requiredBudgetFactor.toFixed(1)}x samples for full power)`,
		};
	}
	return {
		name,
		status: 'discriminating',
		detectable: true,
		snr,
		tCrit,
		approxPower,
		requiredBudgetFactor: 1,
		reason: `control "${name}" clears Holm critical t=${tCrit.toFixed(2)} with |t|=${snr.toFixed(2)} (approx power ${(approxPower * 100).toFixed(1)}%)`,
	};
}

/**
 * Floor-protected Neyman allocation across strata:
 *   n_i = floor_i + remaining * (w_i / sum(w_j)),  w_i = weight_i * sd_i / sqrt(cost_i)
 *
 * Guarantees every stratum receives at least `minFloor` (protecting dark/rare
 * strata from starvation) while concentrating the remaining budget where
 * variance-per-cost is highest.
 */
export function neymanAllocation(strata, totalBudget, minFloor = 1) {
	if (!Array.isArray(strata) || strata.length === 0) throw new Error('strata must be non-empty');
	const floors = strata.map((s) => Math.max(minFloor, Math.floor(s.minBudget ?? minFloor)));
	const floorSum = floors.reduce((a, b) => a + b, 0);
	if (floorSum > totalBudget) {
		throw new Error(`totalBudget (${totalBudget}) is below sum of stratum floors (${floorSum})`);
	}
	const remaining = totalBudget - floorSum;
	const scores = strata.map((s) => {
		const sd = Math.max(0, Number(s.sd ?? 0));
		const cost = Math.max(1e-12, Number(s.cost ?? 1));
		const weight = Math.max(0, Number(s.weight ?? 1));
		return (weight * sd) / Math.sqrt(cost);
	});
	const totalScore = scores.reduce((a, b) => a + b, 0);
	const extra = strata.map((_, i) =>
		totalScore > 0
			? Math.floor((remaining * scores[i]) / totalScore)
			: Math.floor(remaining / strata.length),
	);
	let leftover = remaining - extra.reduce((a, b) => a + b, 0);
	const byRemainder = strata
		.map((_, i) => ({
			i,
			frac:
				totalScore > 0
					? (remaining * scores[i]) / totalScore - extra[i]
					: remaining / strata.length - extra[i],
		}))
		.sort((a, b) => b.frac - a.frac);
	for (let k = 0; k < leftover; k += 1) extra[byRemainder[k].i] += 1;
	return strata.map((s, i) => ({
		id: s.id,
		budget: floors[i] + extra[i],
		floor: floors[i],
		added: extra[i],
	}));
}
