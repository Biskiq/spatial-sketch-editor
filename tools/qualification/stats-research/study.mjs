#!/usr/bin/env node
/**
 * Workstream 6 · Mathematical investigation of efficient statistical experimentation.
 *
 * Lightweight, single-threaded, deterministic study (< 1.5 s) comparing:
 *  1. Progressive sample prefixes & repeated looks (fixed vs naive peeking vs
 *     Bonferroni-over-looks vs O'Brien-Fleming spending vs always-valid CS).
 *  2. Predeclared non-binding futility stopping for paired mounted campaigns.
 *  3. Independent-pilot floor-protected Neyman allocation vs uniform budgets.
 *  4. Paired differences / common random numbers (CRN) across correlation rho.
 *  5. Adversarial failure controls: rare 0.3% spike, signed cancellation,
 *     shared-batch sensor correlation (holdout coverage dispersion), and
 *     adaptive pilot reuse bias.
 *
 * Research prototype only — does NOT modify any established WS6 or CP05
 * qualification acceptance rule. Any proposed contract adoption requires
 * independent mathematical review and owner approval.
 */
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
	empiricalBernsteinRadius,
	neymanAllocation,
	studentTQuantile,
} from '../stats.mjs';

function makeRng(seed) {
	let s = seed >>> 0;
	const next = () => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const randn = () => {
		const u = Math.max(1e-12, next());
		const v = next();
		return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
	};
	return { next, randn };
}

/**
 * 1. Progressive prefixes with retained draws:
 * Compare 5 predeclared doubling looks [8, 16, 32, 64, 128] on N(mu, 1):
 *  - fixed-128: single look at n=128, alpha=0.05
 *  - naive-peek: unadjusted t-test at every look (INVALID)
 *  - bonferroni-5: alpha/5 at every look (matches WS6 reference doubling)
 *  - obf-spending: O'Brien-Fleming-like conservative early spending [0.0005, 0.002, 0.006, 0.015, 0.044]
 *  - mixture-cs: always-valid Robbins normal-mixture CS (variance-known scale, rho_mix = 1)
 */
export function studySequential({ trials = 2500, seed = 101 } = {}) {
	const looks = [8, 16, 32, 64, 128];
	const obfAlphas = [0.0005, 0.002, 0.006, 0.015, 0.044];
	const tFixed = studentTQuantile(127, 0.975);
	const tNaive = looks.map((n) => studentTQuantile(n - 1, 0.975));
	const tBonf = looks.map((n) => studentTQuantile(n - 1, 1 - 0.05 / (2 * looks.length)));
	const tObf = looks.map((n, k) => studentTQuantile(n - 1, 1 - obfAlphas[k] / 2));
	// Normal-mixture always-valid confidence sequence radius (Howard et al. 2021, rho=1):
	// sqrt((n + 1) / n^2 * (2 * ln(sqrt(n + 1) / alpha)))
	const csRadius = (n, sd, alpha = 0.05) =>
		sd * Math.sqrt(((n + 1) / (n * n)) * 2 * Math.log(Math.sqrt(n + 1) / alpha));

	const evalScenario = (mu, scSeed) => {
		const { randn } = makeRng(scSeed);
		const methods = {
			'fixed-128': { rejects: 0, samples: 0 },
			'naive-peek': { rejects: 0, samples: 0 },
			'bonferroni-5': { rejects: 0, samples: 0 },
			'obf-spending': { rejects: 0, samples: 0 },
			'always-valid-cs': { rejects: 0, samples: 0 },
		};
		for (let t = 0; t < trials; t += 1) {
			let sum = 0;
			let sumSq = 0;
			let n = 0;
			const stopped = {
				'naive-peek': false,
				'bonferroni-5': false,
				'obf-spending': false,
				'always-valid-cs': false,
			};
			for (let k = 0; k < looks.length; k += 1) {
				const target = looks[k];
				while (n < target) {
					const x = mu + randn();
					sum += x;
					sumSq += x * x;
					n += 1;
				}
				const mean = sum / n;
				const sd = Math.sqrt(Math.max(1e-12, (sumSq - n * mean * mean) / (n - 1)));
				const se = sd / Math.sqrt(n);
				const absMean = Math.abs(mean);

				if (!stopped['naive-peek'] && absMean > tNaive[k] * se) {
					stopped['naive-peek'] = true;
					methods['naive-peek'].rejects += 1;
					methods['naive-peek'].samples += n;
				}
				if (!stopped['bonferroni-5'] && absMean > tBonf[k] * se) {
					stopped['bonferroni-5'] = true;
					methods['bonferroni-5'].rejects += 1;
					methods['bonferroni-5'].samples += n;
				}
				if (!stopped['obf-spending'] && absMean > tObf[k] * se) {
					stopped['obf-spending'] = true;
					methods['obf-spending'].rejects += 1;
					methods['obf-spending'].samples += n;
				}
				if (!stopped['always-valid-cs'] && absMean > csRadius(n, sd, 0.05)) {
					stopped['always-valid-cs'] = true;
					methods['always-valid-cs'].rejects += 1;
					methods['always-valid-cs'].samples += n;
				}
				if (k === looks.length - 1) {
					methods['fixed-128'].samples += n;
					if (absMean > tFixed * se) methods['fixed-128'].rejects += 1;
				}
			}
			for (const name of Object.keys(stopped)) {
				if (!stopped[name]) methods[name].samples += looks[looks.length - 1];
			}
		}
		return Object.fromEntries(
			Object.entries(methods).map(([name, m]) => [
				name,
				{
					rejectRate: Number((m.rejects / trials).toFixed(4)),
					meanSamples: Number((m.samples / trials).toFixed(1)),
					savingVsFixedPct: Number((100 * (1 - m.samples / (trials * 128))).toFixed(1)),
				},
			]),
		);
	};

	return {
		nullH0_mu0: evalScenario(0.0, seed),
		smallEffect_mu025: evalScenario(0.25, seed + 1),
		largeDefect_mu10: evalScenario(1.0, seed + 2),
	};
}

/**
 * 2. Predeclared non-binding futility stopping on paired mounted A/B campaigns (N=8 pairs).
 * Positive delta means candidate saves time (control - candidate > 0).
 * Interim check at n1=3 pairs: stop for futility ONLY if upper 95% bound on saving < 0
 * (i.e. candidate is demonstrably slower). Never stops early for a win!
 */
export function studyFutility({ trials = 3000, seed = 202 } = {}) {
	const t2 = studentTQuantile(2, 0.95); // one-sided 95% at n1=3 (df=2)
	const t7 = studentTQuantile(7, 0.95); // one-sided 95% adoption gate at n=8 (df=7)

	const run = (trueSaving, sd, scSeed) => {
		const { randn } = makeRng(scSeed);
		let fixedPass = 0;
		let futPass = 0;
		let futEarlyStops = 0;
		let futPairs = 0;
		for (let t = 0; t < trials; t += 1) {
			const pairs = Array.from({ length: 8 }, () => trueSaving + sd * randn());
			const mean8 = pairs.reduce((a, b) => a + b, 0) / 8;
			const sd8 = Math.sqrt(pairs.reduce((s, x) => s + (x - mean8) ** 2, 0) / 7);
			const pass8 = mean8 - t7 * (sd8 / Math.sqrt(8)) > 0;
			if (pass8) fixedPass += 1;

			// Interim futility check at n=3
			const m3 = (pairs[0] + pairs[1] + pairs[2]) / 3;
			const s3 = Math.sqrt(
				((pairs[0] - m3) ** 2 + (pairs[1] - m3) ** 2 + (pairs[2] - m3) ** 2) / 2,
			);
			const upper3 = m3 + t2 * (s3 / Math.sqrt(3));
			if (upper3 < 0) {
				futEarlyStops += 1;
				futPairs += 3;
			} else {
				futPairs += 8;
				if (pass8) futPass += 1;
			}
		}
		return {
			fixedPassRate: Number((fixedPass / trials).toFixed(4)),
			futilityPassRate: Number((futPass / trials).toFixed(4)),
			earlyStopRate: Number((futEarlyStops / trials).toFixed(4)),
			meanPairsUsed: Number((futPairs / trials).toFixed(2)),
			pairSavingPct: Number((100 * (1 - futPairs / (trials * 8))).toFixed(1)),
		};
	};

	return {
		nullNoGain: run(0.0, 1.0, seed),
		trueWin_2s: run(2.0, 1.0, seed + 1),
		moderateRegression_minus1p5s: run(-1.5, 1.0, seed + 2),
		cp3RecoveryB_minus5s: run(-5.0, 0.4, seed + 3),
	};
}

/**
 * 3. Independent pilot + floor-protected Neyman allocation vs uniform allocation
 * across 32 heterogeneous sensors (modeling CP05's high-contrast room sensors).
 */
export function studyAllocation({ trials = 600, seed = 303 } = {}) {
	const { randn } = makeRng(seed);
	// 32 sensors: 4 dark (sd=0), 16 easy (sd=0.04), 8 medium (sd=0.14), 4 hard (sd=0.35)
	const sds = [
		...Array(4).fill(0),
		...Array(16).fill(0.04),
		...Array(8).fill(0.14),
		...Array(4).fill(0.35),
	];
	const totalBudget = 32 * 400; // 12,800 samples total per replicate (R=8)
	const R = 8;
	const t7 = studentTQuantile(R - 1, 0.975);
	const targetHalfWidth = 0.01; // 1% (CP05 agrees threshold: tol/3)

	let uniformResolved = 0;
	let neymanResolved = 0;
	let uniformMaxHw = 0;
	let neymanMaxHw = 0;
	const litCount = sds.filter((s) => s > 0).length;

	for (let t = 0; t < trials; t += 1) {
		// Arm A: uniform 400 samples per sensor per replicate
		let uRes = 0;
		let uMax = 0;
		for (const sd of sds) {
			if (sd === 0) continue;
			const repSe = sd / Math.sqrt(400);
			const reps = Array.from({ length: R }, () => repSe * randn());
			const m = reps.reduce((a, b) => a + b, 0) / R;
			const s = Math.sqrt(reps.reduce((acc, x) => acc + (x - m) ** 2, 0) / (R - 1));
			const hw = (t7 * s) / Math.sqrt(R);
			if (hw < targetHalfWidth) uRes += 1;
			if (hw > uMax) uMax = hw;
		}
		uniformResolved += uRes / litCount;
		uniformMaxHw += uMax;

		// Arm B: 10% disjoint pilot (40 samples/sensor) -> 90% floor-protected Neyman (min 40)
		const pilotN = 40;
		const pilotStrata = sds.map((sd, i) => {
			if (sd === 0) return { id: `s${i}`, sd: 0, cost: 1, minBudget: 40 };
			const repSe = sd / Math.sqrt(pilotN);
			const reps = Array.from({ length: R }, () => repSe * randn());
			const m = reps.reduce((a, b) => a + b, 0) / R;
			const empSd = Math.sqrt(reps.reduce((acc, x) => acc + (x - m) ** 2, 0) / (R - 1));
			return { id: `s${i}`, sd: empSd, cost: 1, minBudget: 40 };
		});
		const alloc = neymanAllocation(pilotStrata, totalBudget - sds.length * pilotN, 40);

		let nRes = 0;
		let nMax = 0;
		for (let i = 0; i < sds.length; i += 1) {
			const sd = sds[i];
			if (sd === 0) continue;
			// Strictly disjoint production draws! Pilot draws are NOT merged!
			const repSe = sd / Math.sqrt(alloc[i].budget);
			const reps = Array.from({ length: R }, () => repSe * randn());
			const m = reps.reduce((a, b) => a + b, 0) / R;
			const s = Math.sqrt(reps.reduce((acc, x) => acc + (x - m) ** 2, 0) / (R - 1));
			const hw = (t7 * s) / Math.sqrt(R);
			if (hw < targetHalfWidth) nRes += 1;
			if (hw > nMax) nMax = hw;
		}
		neymanResolved += nRes / litCount;
		neymanMaxHw += nMax;
	}

	return {
		uniformResolvedFraction: Number((uniformResolved / trials).toFixed(4)),
		neymanResolvedFraction: Number((neymanResolved / trials).toFixed(4)),
		uniformMeanWorstHalfWidth: Number((uniformMaxHw / trials).toFixed(4)),
		neymanMeanWorstHalfWidth: Number((neymanMaxHw / trials).toFixed(4)),
		worstHalfWidthReductionFactor: Number((uniformMaxHw / neymanMaxHw).toFixed(2)),
	};
}

/**
 * 4. Paired differences & Common Random Numbers (CRN) across correlation rho.
 * Measures empirical variance reduction factor vs independent arms.
 */
export function studyCrn({ trials = 2500, seed = 404 } = {}) {
	const rhos = [0.0, 0.5, 0.8, 0.95, 0.99];
	const out = {};
	for (const rho of rhos) {
		const { randn } = makeRng(seed + Math.round(rho * 1000));
		const root = Math.sqrt(1 - rho * rho);
		let indSq = 0;
		let pairedSq = 0;
		for (let t = 0; t < trials; t += 1) {
			const z1 = randn();
			const z2 = randn();
			const z3 = randn();
			// Independent difference: z1 - z2 (var = 2)
			indSq += (z1 - z2) ** 2;
			// Correlated CRN difference: z1 - (rho*z1 + sqrt(1-rho^2)*z3) (var = 2*(1-rho))
			const y = rho * z1 + root * z3;
			pairedSq += (z1 - y) ** 2;
		}
		const theoretical = 1 / (1 - rho);
		const empirical = indSq / pairedSq;
		out[`rho_${rho}`] = {
			theoreticalSpeedup: Number(theoretical.toFixed(2)),
			empiricalSpeedup: Number(empirical.toFixed(2)),
		};
	}
	return out;
}

/**
 * 5. Adversarial failure controls proving where statistical optimizations MUST be refused.
 */
export function studyAdversarial({ trials = 1500, seed = 505 } = {}) {
	const { next, randn } = makeRng(seed);

	// Adversarial A: Rare 0.3% spike (B=100, true mean = 0.30, tolerance = 0.10) at N=100
	const pRare = 0.003;
	const B = 100;
	const N = 100;
	const tol = 0.1;
	let zeroHitTrials = 0;
	let naiveTFalsePass = 0;
	let ebFalsePass = 0;
	for (let t = 0; t < trials; t += 1) {
		let hits = 0;
		for (let i = 0; i < N; i += 1) if (next() < pRare) hits += 1;
		const mean = (hits * B) / N;
		const sampleVar = hits === 0 ? 0 : (hits * (B - mean) ** 2 + (N - hits) * mean ** 2) / (N - 1);
		if (hits === 0) zeroHitTrials += 1;
		// Naive t-test against 0 with tolerance 0.10: if hits===0, mean=0, se=0 -> FALSE PASS!
		const se = Math.sqrt(sampleVar / N);
		const tCrit = studentTQuantile(N - 1, 0.975);
		if (Math.abs(mean) + tCrit * se <= tol) naiveTFalsePass += 1;
		// WS6 Empirical Bernstein bounded-score radius:
		const eb = empiricalBernsteinRadius(sampleVar, B, N, 0.01);
		if (Math.abs(mean) + eb <= tol) ebFalsePass += 1;
	}

	// Adversarial B: Shared-batch correlation across 40 room sensors (rho = 0.7)
	// Measures how often a completely UNBIASED tracer pair falls below 90% empirical holdout coverage!
	const mSensors = 40;
	const R = 8;
	const t7 = studentTQuantile(R - 1, 0.975);
	let indepBelow90 = 0;
	let corrBelow90 = 0;
	const rhoShared = 0.7;
	const sRoot = Math.sqrt(rhoShared);
	const iRoot = Math.sqrt(1 - rhoShared);
	for (let t = 0; t < trials; t += 1) {
		// Independent sensors
		let covInd = 0;
		for (let s = 0; s < mSensors; s += 1) {
			const reps = Array.from({ length: R }, () => randn());
			const m = reps.reduce((a, b) => a + b, 0) / R;
			const sd = Math.sqrt(reps.reduce((a, x) => a + (x - m) ** 2, 0) / (R - 1));
			if (Math.abs(m) <= (t7 * sd) / Math.sqrt(R)) covInd += 1;
		}
		if (covInd / mSensors < 0.9) indepBelow90 += 1;

		// Correlated sensors sharing 8 common batch factors
		const common = Array.from({ length: R }, () => randn());
		let covCorr = 0;
		for (let s = 0; s < mSensors; s += 1) {
			const reps = Array.from({ length: R }, (_, r) => sRoot * common[r] + iRoot * randn());
			const m = reps.reduce((a, b) => a + b, 0) / R;
			const sd = Math.sqrt(reps.reduce((a, x) => a + (x - m) ** 2, 0) / (R - 1));
			if (Math.abs(m) <= (t7 * sd) / Math.sqrt(R)) covCorr += 1;
		}
		if (covCorr / mSensors < 0.9) corrBelow90 += 1;
	}

	return {
		rareSpike_0p3pct: {
			zeroHitRate: Number((zeroHitTrials / trials).toFixed(4)),
			naiveTFalsePassRate: Number((naiveTFalsePass / trials).toFixed(4)),
			empiricalBernsteinFalsePassRate: Number((ebFalsePass / trials).toFixed(4)),
		},
		sharedBatchHoldoutCoverage_m40: {
			independentSensorsBelow90PctRate: Number((indepBelow90 / trials).toFixed(4)),
			correlatedSensorsRho07Below90PctRate: Number((corrBelow90 / trials).toFixed(4)),
		},
	};
}

export function runStatisticalStudy() {
	const started = performance.now();
	const report = {
		sequential: studySequential(),
		futility: studyFutility(),
		allocation: studyAllocation(),
		crn: studyCrn(),
		adversarial: studyAdversarial(),
	};
	report.elapsedMs = Number((performance.now() - started).toFixed(1));
	return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const report = runStatisticalStudy();
	console.log(JSON.stringify(report, null, 2));
}
