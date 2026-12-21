// Run in Node 26, direct TypeScript support. No production imports or renderer work.
import assert from 'node:assert/strict';
import {
	regularizedIncompleteBeta,
	studentTCdf,
	studentTQuantile,
	t975,
} from '../../../../apps/editor/tests/lib/render/g4/ws6-measure/stats.ts';

const seed = 0x65ad171c;
let key = seed;
// Mulberry32; different trials consume disjoint successive draws.
function uniform() {
	key = (key + 0x6d2b79f5) >>> 0;
	let x = key;
	x = Math.imul(x ^ (x >>> 15), x | 1);
	x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
	return ((x ^ (x >>> 14)) >>> 0) / 4294967296 + 0.5 / 4294967296;
}
const normal = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
const R = 8,
	M = 200,
	audit = 32;
const critical = new Map([R, audit].map((n) => [n, t975(n - 1)]));
const widened = studentTQuantile(0.99, audit - 1);
function inspect(xs, boundary) {
	const n = xs.length;
	let sum = 0,
		ss = 0;
	for (const x of xs) sum += x;
	const mean = sum / n;
	for (const x of xs) ss += (x - mean) ** 2;
	const hw = critical.get(n) * Math.sqrt(ss / (n * (n - 1)));
	return {
		mean,
		hw,
		covers: Math.abs(mean - boundary) <= hw,
		boundaryPass: Math.abs(mean) + hw <= boundary,
	};
}

// An adaptive pilot searches for a false pass at the positive boundary. Even
// this adversarial stopping rule cannot bias a subsequent independent draw.
function stopping(trials) {
	const sd = 0.096,
		boundary = 0.1;
	const checkpoints = [1, 2, 4, 8, 16, 32, 64];
	const pilot = new Float64Array(R),
		fresh = new Float64Array(R);
	const stops = new Array(checkpoints.length).fill(0);
	let chosenMiss = 0,
		chosenPass = 0,
		freshMiss = 0,
		freshPass = 0;
	for (let i = 0; i < trials; i++) {
		pilot.fill(0);
		let prev = 0;
		for (const [j, n] of checkpoints.entries()) {
			for (let r = 0; r < R; r++) {
				pilot[r] =
					(prev * pilot[r] + (n - prev) * boundary + sd * Math.sqrt(n - prev) * normal()) / n;
			}
			prev = n;
			const check = inspect(pilot, boundary);
			if (!check.boundaryPass && j < checkpoints.length - 1) continue;
			stops[j]++;
			chosenMiss += +!check.covers;
			chosenPass += +check.boundaryPass;
			for (let r = 0; r < R; r++) fresh[r] = boundary + (sd * normal()) / Math.sqrt(n);
			const independent = inspect(fresh, boundary);
			freshMiss += +!independent.covers;
			freshPass += +independent.boundaryPass;
			break;
		}
	}
	return {
		trials,
		sd,
		boundary,
		checkpoints,
		stops,
		reusedPilot: { coverage: 1 - chosenMiss / trials, falsePass: chosenPass / trials },
		frozenIndependent: { coverage: 1 - freshMiss / trials, falsePass: freshPass / trials },
	};
}

// Max of two equally bright cells. Expected max of independent N(0,s²)
// equals s/sqrt(pi), by writing max as (x+y+|x-y|)/2.
function peak(trials) {
	const sd = 0.08,
		boundary = 0.05;
	const location = boundary - sd / Math.sqrt(Math.PI * R);
	const peaks = new Float64Array(audit);
	let smallMax = 0,
		published = 0,
		coverage = 0,
		pass = 0,
		widerPass = 0,
		widerCovers = 0;
	for (let i = 0; i < trials; i++) {
		for (let j = 0; j < audit; j++) {
			let a = 0,
				b = 0;
			for (let r = 0; r < R; r++) {
				const x = location + sd * normal(),
					y = location + sd * normal();
				a += x;
				b += y;
				smallMax += Math.max(x, y);
			}
			peaks[j] = Math.max(a, b) / R;
			published += peaks[j];
		}
		const gate = inspect(peaks, boundary);
		coverage += +gate.covers;
		pass += +gate.boundaryPass;
		const wideHw = (gate.hw * widened) / critical.get(audit);
		widerPass += +(Math.abs(gate.mean) + wideHw <= boundary);
		widerCovers += +(Math.abs(gate.mean - boundary) <= wideHw);
	}
	return {
		trials,
		sd,
		location,
		truePublishedMean: boundary,
		analyticSmallMean: location + sd / Math.sqrt(Math.PI),
		smallMean: smallMax / (trials * audit * R),
		publishedMean: published / (trials * audit),
		wholeRunCoverage: coverage / trials,
		boundaryPass: pass / trials,
		widened,
		widerPass: widerPass / trials,
		widerCovers: widerCovers / trials,
	};
}

// A rare mode changes the expectation by 0.03, leaving most 32-run
// audits apparently narrow even though the true mean is on the boundary.
// A distribution-free prediction of a typical update alone is insufficient.
function tail(trials) {
	const p = 0.005,
		sd = 0.01,
		shift = 0.03,
		boundary = 0.1;
	const one = () => boundary - shift + sd * normal() + (uniform() < p ? shift / p : 0);
	let misses = 0,
		passes = 0,
		predicts = 0,
		below = 0,
		under = 0,
		calibrated = 0;
	const calibration = new Float64Array(M),
		auditRows = new Float64Array(audit);
	for (let i = 0; i < trials; i++) {
		for (let j = 0; j < audit; j++) auditRows[j] = one();
		const gate = inspect(auditRows, boundary);
		passes += +gate.boundaryPass;
		misses += +!gate.covers;
		// The independent reference is zero here, so absolute error = |score|.
		for (let j = 0; j < M; j++) calibration[j] = Math.abs(one());
		const threshold = calibration.sort()[195];
		const fresh = Math.abs(one());
		predicts += +(fresh <= threshold);
		calibrated += +(fresh <= calibration[192]);
		below += +(threshold <= boundary);
		// Evaluate Pr(|score| <= threshold) by the same t-CDF normal limit.
		// Integrated rare component below the threshold may be non-negligible.
		under += +(
			mass(threshold, boundary - shift, sd) * (1 - p) +
				mass(threshold, boundary - shift + shift / p, sd) * p <
			0.95
		);
	}
	return {
		trials,
		p,
		sd,
		shift,
		boundary,
		expectedMissedPathProbability: (1 - p) ** audit,
		wholeRunCoverage: 1 - misses / trials,
		boundaryPass: passes / trials,
		rank193Coverage: calibrated / trials,
		expectedRank193Coverage: 193 / 201,
		rank196Coverage: predicts / trials,
		rankWithinTolerance: below / trials,
		rankMassBelow95: under / trials,
		exactRankMassBelow95: regularizedIncompleteBeta(0.95, 196, 5),
	};
}
function mass(q, m, sd) {
	return studentTCdf((q - m) / sd, 1e10) - studentTCdf((-q - m) / sd, 1e10);
}
const evidence = {
	seed,
	R,
	M,
	audit,
	stopping: stopping(100000),
	peak: peak(30000),
	tail: tail(20000),
};
assert.ok(evidence.stopping.reusedPilot.falsePass > 0.1);
assert.ok(evidence.stopping.frozenIndependent.falsePass < 0.03);
assert.ok(Math.abs(evidence.peak.publishedMean - evidence.peak.truePublishedMean) < 0.0002);
assert.ok(evidence.tail.boundaryPass > 0.8);
assert.ok(evidence.tail.rankMassBelow95 < 0.035);
assert.ok(Math.abs(evidence.tail.rank193Coverage - 193 / 201) < 0.01);
console.log(JSON.stringify(evidence, null, 2));
