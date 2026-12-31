#!/usr/bin/env node
/**
 * Workstream 6 · RESEARCH PROTOTYPE: Mathematical investigation of statistical
 * experimentation methods.
 *
 * Explicitly labelled RESEARCH ONLY — does NOT alter any established WS6 or
 * CP05 qualification acceptance contract. Any proposed adoption requires
 * independent mathematical review and owner approval.
 *
 * Covers five controlled studies (< 1.5 s single-threaded):
 *  1. Sequential DIFFERENCE (defect-detection, H0: mu = 0) across 5 doubling
 *     looks [8, 16, 32, 64, 128]:
 *     - fixed-128 baseline
 *     - naive-peek (INVALID)
 *     - bonferroni-5 (alpha/5, strictly valid FWER <= 0.05)
 *     - obf-union-5 (OBF-shaped union-bound spending summing to exact 0.0500,
 *       strictly valid distribution-free FWER <= 0.05)
 *     - known-sigma-cs (valid ONLY when sigma is known/upper-bounded)
 *     - invalid-plugin-cs (demonstrates why plugging sample sd into a
 *       known-variance CS is INVALID at small n)
 *     - bounded-eb-cs (valid unknown-variance empirical-Bernstein CS for
 *       bounded variables X in [0, 1])
 *  2. Sequential EQUIVALENCE (H0: |mu| >= tau vs H1: |mu| < tau) vs difference:
 *     demonstrates why certifying equivalence requires distinct error control
 *     from defect detection.
 *  3. Predeclared non-binding futility stopping for paired mounted A/B arms.
 *  4. Independent-pilot floor-protected Neyman allocation (explicitly scoped to
 *     independent per-sensor reverse tracing / receiver-driven gather — NOT
 *     room-wide shared forward photon launches).
 *  5. Paired differences / CRN and adversarial failure controls (rare 0.3%
 *     spike; synthetic equicorrelated rho=0.7 shared-batch sensitivity model).
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { empiricalBernsteinRadius, neymanAllocation, studentTQuantile } from '../stats.mjs';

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
 * 1. Sequential DIFFERENCE (defect-detection, H0: mu = 0) across 5 predeclared
 * doubling looks [8, 16, 32, 64, 128].
 *
 * Uses exact union-bound OBF-shaped spending summing to 0.0500
 * ([0.0002, 0.001, 0.004, 0.011, 0.0338]) so FWER <= 0.05 holds strictly
 * without assuming exact multivariate-normal boundary integration.
 * Separately demonstrates valid known-sigma CS, INVALID unknown-variance
 * plug-in CS, and valid bounded-variable empirical-Bernstein CS (on [0,1]).
 */
export function studySequentialDifference({ trials = 2500, seed = 101 } = {}) {
	const looks = [8, 16, 32, 64, 128];
	// Strict union-bound OBF-shaped spending: sum = 0.0002 + 0.001 + 0.004 + 0.011 + 0.0338 = 0.0500
	const obfUnionAlphas = [0.0002, 0.001, 0.004, 0.011, 0.0338];
	const tFixed = studentTQuantile(127, 0.975);
	const tNaive = looks.map((n) => studentTQuantile(n - 1, 0.975));
	const tBonf = looks.map((n) => studentTQuantile(n - 1, 1 - 0.05 / (2 * looks.length)));
	const tObf = looks.map((n, k) => studentTQuantile(n - 1, 1 - obfUnionAlphas[k] / 2));

	// Known-sigma Robbins normal-mixture CS (sigma = 1 KNOWN, rho_mix = 1):
	// Valid ONLY when true sigma <= sigmaBound is known analytically.
	const knownSigmaCsRadius = (n, sigmaBound, alpha = 0.05) =>
		sigmaBound * Math.sqrt(((n + 1) / (n * n)) * 2 * Math.log(Math.sqrt(n + 1) / alpha));

	const evalGaussian = (mu, scSeed) => {
		const { randn } = makeRng(scSeed);
		const names = [
			'fixed-128',
			'naive-peek',
			'bonferroni-5',
			'obf-union-5',
			'known-sigma-cs',
			'invalid-plugin-cs',
		];
		const methods = Object.fromEntries(names.map((n) => [n, { rejects: 0, samples: 0 }]));
		for (let t = 0; t < trials; t += 1) {
			let sum = 0;
			let sumSq = 0;
			let n = 0;
			const stopped = Object.fromEntries(names.slice(1).map((name) => [name, false]));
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

				const check = (name, thresh) => {
					if (!stopped[name] && absMean > thresh) {
						stopped[name] = true;
						methods[name].rejects += 1;
						methods[name].samples += n;
					}
				};
				check('naive-peek', tNaive[k] * se);
				check('bonferroni-5', tBonf[k] * se);
				check('obf-union-5', tObf[k] * se);
				check('known-sigma-cs', knownSigmaCsRadius(n, 1.0, 0.05));
				// Deliberately invalid plug-in: substitutes sample sd into known-sigma CS formula
				check('invalid-plugin-cs', knownSigmaCsRadius(n, sd, 0.05));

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

	// Valid unknown-variance empirical-Bernstein CS on bounded X in [0, 1] (Bernoulli(p)):
	// Uses union-bound over the 5 predeclared looks with exact WS6 empirical-Bernstein radius
	// (valid for unknown variance without assuming Gaussianity, requires known bound B=1).
	const evalBoundedEbCs = (pTrue, pNull, scSeed) => {
		const { next } = makeRng(scSeed);
		let rejects = 0;
		let totalN = 0;
		for (let t = 0; t < trials; t += 1) {
			let hits = 0;
			let n = 0;
			let stopped = false;
			for (let k = 0; k < looks.length; k += 1) {
				const target = looks[k];
				while (n < target) {
					if (next() < pTrue) hits += 1;
					n += 1;
				}
				const mean = hits / n;
				const sampleVar = (hits * (1 - mean) ** 2 + (n - hits) * mean ** 2) / (n - 1);
				const radius = empiricalBernsteinRadius(sampleVar, 1.0, n, 0.05 / looks.length);
				if (!stopped && Math.abs(mean - pNull) > radius) {
					stopped = true;
					rejects += 1;
					totalN += n;
					break;
				}
			}
			if (!stopped) totalN += looks[looks.length - 1];
		}
		return {
			rejectRate: Number((rejects / trials).toFixed(4)),
			meanSamples: Number((totalN / trials).toFixed(1)),
			savingVsFixedPct: Number((100 * (1 - totalN / (trials * 128))).toFixed(1)),
		};
	};

	return {
		hypothesisType: 'difference-test (H0: mu = 0)',
		obfUnionAlphaSum: Number(obfUnionAlphas.reduce((a, b) => a + b, 0).toFixed(4)),
		nullH0_mu0: evalGaussian(0.0, seed),
		smallEffect_mu025: evalGaussian(0.25, seed + 1),
		largeDefect_mu10: evalGaussian(1.0, seed + 2),
		boundedUnknownVarEbCs_nullP05: evalBoundedEbCs(0.5, 0.5, seed + 3),
		boundedUnknownVarEbCs_shiftP085: evalBoundedEbCs(0.85, 0.5, seed + 4),
	};
}

/**
 * 2. Sequential EQUIVALENCE test (H0: |mu| >= tau vs H1: |mu| < tau):
 * Certifies equivalence when |mean| + t * SE <= tau.
 * Demonstrates that naive repeated equivalence peeking inflates false-equivalence
 * acceptance at the boundary mu = tau, while predeclared alpha-spending controls it.
 */
export function studyEquivalenceVsDifference({ trials = 2500, seed = 151 } = {}) {
	const looks = [16, 32, 64, 128];
	const tau = 0.5;
	// One-sided boundary error at mu = tau: fixed t_{n-1, 0.95} gives 5% false equivalence;
	// union-bound spending [0.005, 0.01, 0.015, 0.02] sums to 0.05.
	const spend = [0.005, 0.01, 0.015, 0.02];
	const tFixed = studentTQuantile(127, 0.95);
	const tNaive = looks.map((n) => studentTQuantile(n - 1, 0.95));
	const tSpent = looks.map((n, k) => studentTQuantile(n - 1, 1 - spend[k]));

	const run = (mu, scSeed) => {
		const { randn } = makeRng(scSeed);
		let fixedAcc = 0;
		let naiveAcc = 0;
		let spentAcc = 0;
		let spentSamples = 0;
		for (let t = 0; t < trials; t += 1) {
			let sum = 0;
			let sumSq = 0;
			let n = 0;
			let naiveStop = false;
			let spentStop = false;
			for (let k = 0; k < looks.length; k += 1) {
				while (n < looks[k]) {
					const x = mu + randn();
					sum += x;
					sumSq += x * x;
					n += 1;
				}
				const mean = sum / n;
				const sd = Math.sqrt(Math.max(1e-12, (sumSq - n * mean * mean) / (n - 1)));
				const se = sd / Math.sqrt(n);
				if (!naiveStop && Math.abs(mean) + tNaive[k] * se <= tau) {
					naiveStop = true;
					naiveAcc += 1;
				}
				if (!spentStop && Math.abs(mean) + tSpent[k] * se <= tau) {
					spentStop = true;
					spentAcc += 1;
					spentSamples += n;
				}
				if (k === looks.length - 1 && Math.abs(mean) + tFixed * se <= tau) {
					fixedAcc += 1;
				}
			}
			if (!spentStop) spentSamples += looks[looks.length - 1];
		}
		return {
			fixedEquivRate: Number((fixedAcc / trials).toFixed(4)),
			naivePeekEquivRate: Number((naiveAcc / trials).toFixed(4)),
			spentEquivRate: Number((spentAcc / trials).toFixed(4)),
			spentMeanSamples: Number((spentSamples / trials).toFixed(1)),
		};
	};

	return {
		hypothesisType: 'equivalence-test (H0: |mu| >= tau vs H1: |mu| < tau)',
		toleranceTau: tau,
		boundaryH0_muEqTau: run(tau, seed),
		trueEquiv_mu0: run(0.0, seed + 1),
	};
}

/**
 * 3. Predeclared non-binding futility stopping on paired mounted A/B campaigns (N=8 pairs).
 * Research prototype — requires independent mathematical review before formal adoption.
 */
export function studyFutility({ trials = 3000, seed = 202 } = {}) {
	const t2 = studentTQuantile(2, 0.95);
	const t7 = studentTQuantile(7, 0.95);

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
		status: 'research-prototype (non-binding futility)',
		nullNoGain: run(0.0, 1.0, seed),
		trueWin_2s: run(2.0, 1.0, seed + 1),
		moderateRegression_minus1p5s: run(-1.5, 1.0, seed + 2),
		cp3RecoveryB_minus5s: run(-5.0, 0.4, seed + 3),
	};
}

/**
 * 4. Independent pilot + floor-protected Neyman allocation vs uniform allocation.
 *
 * Explicit scope & assumptions:
 * - Applies ONLY to independent per-stratum samplers (e.g. per-sensor reverse
 *   path tracing or receiver-driven gather), NOT room-wide shared forward photons.
 * - Synthetic model assumes independent Gaussian per-sensor noise, uniform
 *   per-sample cost, zero bias, and strictly disjoint pilot RNG streams.
 * - Floor n_min protects dark/low-pilot-variance sensors from zero allocation,
 *   but cannot by itself discover unobserved rare paths.
 */
export function studyAllocation({ trials = 600, seed = 303 } = {}) {
	const { randn } = makeRng(seed);
	const sds = [
		...Array(4).fill(0),
		...Array(16).fill(0.04),
		...Array(8).fill(0.14),
		...Array(4).fill(0.35),
	];
	const totalBudget = 32 * 400;
	const R = 8;
	const t7 = studentTQuantile(R - 1, 0.975);
	const targetHalfWidth = 0.01;

	let uniformResolved = 0;
	let neymanResolved = 0;
	let uniformMaxHw = 0;
	let neymanMaxHw = 0;
	const litCount = sds.filter((s) => s > 0).length;

	for (let t = 0; t < trials; t += 1) {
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
		scope: 'per-sensor reverse / receiver-driven gather only (NOT shared forward photons)',
		assumptions: ['independent Gaussian sensors', 'equal per-sample cost', 'disjoint pilot RNG'],
		uniformResolvedFraction: Number((uniformResolved / trials).toFixed(4)),
		neymanResolvedFraction: Number((neymanResolved / trials).toFixed(4)),
		uniformMeanWorstHalfWidth: Number((uniformMaxHw / trials).toFixed(4)),
		neymanMeanWorstHalfWidth: Number((neymanMaxHw / trials).toFixed(4)),
		worstHalfWidthReductionFactor: Number((uniformMaxHw / neymanMaxHw).toFixed(2)),
	};
}

/**
 * 5. Paired differences & Common Random Numbers (CRN) across correlation rho.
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
			indSq += (z1 - z2) ** 2;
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
 * 6. Adversarial failure controls proving where statistical shortcuts fail.
 *
 * Note: The equicorrelated rho=0.7 model is a SYNTHETIC sensitivity model
 * illustrating coverage-dispersion inflation under positive inter-sensor
 * correlation — NOT a measured correlation of CP05 Gallery or Hall sensors.
 */
export function studyAdversarial({ trials = 1500, seed = 505 } = {}) {
	const { next, randn } = makeRng(seed);

	// Adversarial A: Rare 0.3% spike (B=100, true mean=0.30, tol=0.10) at N=100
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
		const se = Math.sqrt(sampleVar / N);
		const tCrit = studentTQuantile(N - 1, 0.975);
		if (Math.abs(mean) + tCrit * se <= tol) naiveTFalsePass += 1;
		const eb = empiricalBernsteinRadius(sampleVar, B, N, 0.01);
		if (Math.abs(mean) + eb <= tol) ebFalsePass += 1;
	}

	// Adversarial B: Synthetic equicorrelated shared-batch sensitivity model (m=40, rho=0.7)
	const mSensors = 40;
	const R = 8;
	const t7 = studentTQuantile(R - 1, 0.975);
	let indepBelow90 = 0;
	let corrBelow90 = 0;
	const rhoShared = 0.7;
	const sRoot = Math.sqrt(rhoShared);
	const iRoot = Math.sqrt(1 - rhoShared);
	for (let t = 0; t < trials; t += 1) {
		let covInd = 0;
		for (let s = 0; s < mSensors; s += 1) {
			const reps = Array.from({ length: R }, () => randn());
			const m = reps.reduce((a, b) => a + b, 0) / R;
			const sd = Math.sqrt(reps.reduce((a, x) => a + (x - m) ** 2, 0) / (R - 1));
			if (Math.abs(m) <= (t7 * sd) / Math.sqrt(R)) covInd += 1;
		}
		if (covInd / mSensors < 0.9) indepBelow90 += 1;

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
		syntheticEquicorrelatedHoldoutModel_m40_rho07: {
			modelNote: 'synthetic equicorrelated sensitivity model (not measured CP05 room correlation)',
			independentSensorsBelow90PctRate: Number((indepBelow90 / trials).toFixed(4)),
			correlatedSensorsBelow90PctRate: Number((corrBelow90 / trials).toFixed(4)),
		},
	};
}

export function runStatisticalStudy() {
	const started = performance.now();
	const report = {
		status: 'research-prototype (does not alter WS6 or CP05 contracts)',
		sequentialDifference: studySequentialDifference(),
		equivalenceVsDifference: studyEquivalenceVsDifference(),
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
