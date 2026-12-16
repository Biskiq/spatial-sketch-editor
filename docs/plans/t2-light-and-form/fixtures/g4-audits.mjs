/** Independent finite counterexamples. No scene, browser, or production changes. */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Read the accepted implementation as a subject, never as the reference solver.
const pinned = await import(
	pathToFileURL(resolve('apps/editor/src/lib/render/transport/spectrum.ts'))
);
const sum = (a) => a.reduce((x, y) => x + y, 0);
const dot = (a, b) => sum(a.map((x, i) => x * b[i]));
const near = (a, b, eps = 1e-11) =>
	assert.ok(Number.isFinite(a) && Math.abs(a - b) <= eps, [a, b, eps].join(' / '));
const vector = (a, b, eps) => {
	assert.equal(a.length, b.length);
	for (const i of a.keys()) near(a[i], b[i], eps);
};
const range = (n) => Array.from({ length: n }, (_, i) => i);
const mul = (M, v) => M.map((row) => dot(row, v));
const transpose = (M) => range(M[0].length).map((j) => M.map((row) => row[j]));
const unit = (n, j) => range(n).map((i) => Number(i === j));

// Pivoted elimination instead of the rendering code's explicit 3x3 inverse.
function solve(A, b) {
	const rows = A.map((r, i) => [...r, b[i]]);
	for (const j of range(b.length)) {
		let k = j;
		for (let i = j + 1; i < rows.length; i++)
			if (Math.abs(rows[i][j]) > Math.abs(rows[k][j])) k = i;
		[rows[j], rows[k]] = [rows[k], rows[j]];
		const d = rows[j][j];
		assert.ok(Math.abs(d) > 1e-14);
		rows[j] = rows[j].map((x) => x / d);
		for (const i of range(b.length))
			if (i !== j) rows[i] = rows[i].map((x, c) => x - rows[i][j] * rows[j][c]);
	}
	return rows.map((row) => row.at(-1));
}

function spectra({ cie, basis, w, yPhot, projectRec709, projectPhot, lum709 }) {
	// Solve in XYZ directly. The intervening invertible primary matrix cancels.
	function gram(step) {
		const M = range(3).map(() => [0, 0, 0]);
		for (let l = 380 + step / 2; l < 780; l += step) {
			const b = basis(l);
			const xyz = cie(l);
			for (const j of range(3)) for (const k of range(3)) M[j][k] += step * b[j] * xyz[k];
		}
		return M;
	}
	const G = gram(0.5);
	const fine = gram(0.0625);
	const y = (M) => M.map((row) => row[1] / sum(M.map((r) => r[1])));
	vector(y(G), yPhot);
	vector(y(fine), yPhot, 1e-6);
	let maxError = 0,
		maxWhiteError = 0;
	const flat = [0, 0, 0];
	for (let l = 380.25; l < 780; l += 0.5) {
		const expected = solve(transpose(G), cie(l));
		for (const actual of [w(l), pinned.projection(l)]) {
			vector(actual, expected);
			actual.forEach((v, c) => {
				maxError = Math.max(maxError, Math.abs(v - expected[c]));
			});
		}
		vector(pinned.basis(l), basis(l));
		vector(pinned.cie1931(l), cie(l));
		const rgb = projectRec709(expected),
			phot = projectPhot(expected);
		assert.ok(Math.min(...rgb, ...phot) >= 0 && lum709(expected) > 0);
		near(lum709(rgb), lum709(expected));
		near(dot(yPhot, phot), cie(l)[1] / sum(G.map((r) => r[1])));
		expected.forEach((v, c) => {
			flat[c] += v / 2;
		});
	}
	vector(flat, [1, 1, 1]);
	for (const j of range(3)) {
		const row = solve(transpose(G), fine[j]);
		maxWhiteError = Math.max(maxWhiteError, ...row.map((v, k) => Math.abs(v - Number(j === k))));
	}
	assert.ok(maxWhiteError < 1e-5);
	// Five nonnegative line weights, four observed moments. Construct the null vector.
	const lines = [430, 490, 540, 580, 630];
	const M = transpose(lines.map((l) => [1, ...w(l)]));
	const h = [
		...solve(
			M.map((row) => row.slice(0, 4)),
			M.map((row) => -row[4]),
		),
		1,
	];
	const a = h.map((v) => Math.max(0, v)),
		b = h.map((v) => Math.max(0, -v));
	vector(mul(M, a), mul(M, b));
	const response = (a) =>
		mul(
			M,
			a.map((v, i) => v * basis(lines[i])[0]),
		);
	const materialGap = Math.max(
		...response(a)
			.slice(1)
			.map((v, c) => Math.abs(v - response(b)[c + 1])),
	);
	assert.ok(materialGap > 1e-5);
	// Same spectrum and same angular marginal, different joint response.
	const red = (l) => basis(l)[0];
	const parallel = red(650) * 1 + red(450) * 0.2;
	const crossed = red(450) * 1 + red(650) * 0.2;
	near(parallel / crossed, 5);
	return {
		maxError,
		fineGridVector: y(fine),
		fineGridBasisError: maxWhiteError,
		lines,
		spectra: [a, b],
		materialGap,
		jointRatio: parallel / crossed,
	};
}

function reconstruction() {
	// Unequal cell areas, two internal faces and an isolated fourth cell.
	const A = [1, 3, 2, 4],
		ones = A.map(() => 1);
	const H = [
		[3, -2, 0, 0],
		[-2, 6, -1, 0],
		[0, -1, 3, 0],
		[0, 0, 0, 4],
	];
	const R = transpose(
		A.map((v, j) =>
			solve(
				H,
				unit(4, j).map((x) => x * v),
			),
		),
	);
	vector(mul(R, ones), ones);
	vector(mul(transpose(R), A), A);
	assert.ok(R.flat().every((x) => x >= 0));
	// Balance a compact kernel to area margins, comparing against the same invariants.
	const W = [
		[1, 0.5, 0, 0],
		[0.5, 1, 0.25, 0],
		[0, 0.25, 1, 0],
		[0, 0, 0, 1],
	];
	let d = ones;
	for (let it = 0; it < 128; it++) {
		const wd = mul(W, d);
		d = d.map((v, i) => Math.sqrt((v * A[i]) / wd[i]));
	}
	const balanced = W.map((row, i) => row.map((v, j) => (v * d[i] * d[j]) / A[i]));
	vector(mul(balanced, ones), ones);
	vector(mul(transpose(balanced), A), A);
	assert.ok(balanced.flat().every((v) => v >= 0));
	const compactImpulse = mul(balanced, [1, 0, 0, 0]);
	near(dot(A, compactImpulse), 1);
	near(compactImpulse[2], 0);
	const impulse = mul(R, [1, 0, 0, 0]);
	near(impulse[3], 0);
	near(dot(A, impulse), 1);
	assert.ok(Math.abs(sum(impulse) - 1) > 0.1);
	const uniformMix = [0.5, 0.5, 0, 0];
	near(sum(uniformMix), 1);
	near(dot(A, uniformMix), 2); // doubly stochastic two-cell averaging fails

	// Each root lists all scores (already child/lane weighted), including empty histories.
	const roots = [
		[
			[0, 3],
			[1, 1],
		],
		[],
		[
			[0, 1],
			[0, 2],
		],
		[],
	];
	function estimate(batches) {
		const raw = A.map(() => 0);
		let n = 0;
		for (const batch of batches)
			for (const scores of batch) {
				n++;
				for (const [i, v] of scores) raw[i] += v;
			}
		return n === 0
			? null
			: mul(
					R,
					raw.map((v, i) => v / (n * A[i])),
				);
	}
	const x = estimate([roots]);
	assert.equal(estimate([[]]), null);
	vector(x, estimate([roots.slice(0, 1), [], roots.slice(1)]));
	vector(x, estimate([roots, roots]));
	near(dot(A, x), 7 / 4);
	near(dot(A, estimate([roots, [[], []]])), 7 / 6);
	const y = estimate([[[[2, 12]], []]]);
	near(dot(A, y), 6);
	const scaled = x.map((v, i) => (v * 2) / 3 + 3 * y[i]);
	near(dot(A, scaled), 7 / 6 + 18);
	// Check the variance estimate against a leave-one-root-out jackknife.
	const z = roots.map((scores) => sum(scores.filter(([j]) => j === 0).map(([, v]) => v)));
	const n = z.length;
	const vm = (n * dot(z, z) - sum(z) ** 2) / ((n - 1) * n * n);
	const leave = z.map((v) => (sum(z) - v) / (n - 1));
	near(vm, ((n - 1) / n) * sum(leave.map((v) => (v - sum(z) / n) ** 2)));
	const wrong = (n * (9 + 1 + 4) - sum(z) ** 2) / ((n - 1) * n * n);
	assert.ok(wrong < vm);
	// Constant-preserving rebinning hides subcell history, even with exact flux.
	const truth = [8, 0],
		collapsed = [2, 2],
		area = [1, 3];
	near(dot(area, truth), dot(area, collapsed));
	const peakLoss = 1 - collapsed[0] / truth[0];
	near(peakLoss, 0.75);
	return {
		impulse,
		compactImpulse,
		unweightedSum: sum(impulse),
		normalizedFlux: dot(A, x),
		relitFlux: dot(A, scaled),
		meanVariance: vm,
		wrongPerScore: wrong,
		peakLoss,
	};
}

// T = an attenuating straight sheet (outside the retained Q-to-Q exchange).
// C = identity connector. Independent oracle reads from light, candidate from eye.
function paths() {
	function oracle(s) {
		const events = s.replace(/[CT]/g, '');
		if (!/^S+[QU]/.test(events)) return null;
		const start = s.search(/[QU]/);
		if (s[start] === 'U') return start;
		let last = start;
		for (let j = start + 1; j < s.length; j++) {
			if (s[j] === 'C') continue;
			if (s[j] !== 'Q') break;
			last = j;
		}
		return last;
	}
	function scores(s, mutation) {
		let allow = true,
			gap = false;
		const owners = [];
		for (let j = s.length - 1; j >= 0; j--) {
			const v = s[j];
			if (v === 'T') {
				gap = true;
				continue;
			}
			if (v === 'C') continue;
			const retained = allow || (gap && mutation !== 'ignoreSheet');
			const gather =
				v === 'U'
					? mutation !== 'gateU' || retained
					: v === 'Q' && (retained || mutation === 'alwaysQ');
			if (gather && (j !== s.length - 1 || mutation !== 'skipPrimary')) {
				// Which light-side histories can the selected field at j actually supply?
				let k = j - 1;
				if (v === 'Q') while (k >= 0 && 'CQ'.includes(s[k])) k--;
				let spec = false;
				while (k >= 0 && 'SCT'.includes(s[k])) {
					if (s[k] === 'S') spec = true;
					k--;
				}
				if (spec && k < 0) owners.push(j);
			}
			allow = v !== 'Q';
			gap = false;
		}
		return owners;
	}
	let words = 0,
		caustic = 0,
		primary = 0,
		terminal = 0,
		scalar = 0;
	function walk(s) {
		if (s) {
			words++;
			const pick = oracle(s);
			assert.deepEqual(scores(s), pick === null ? [] : [pick], s);
			if (pick !== null) caustic++;
			if (pick !== null && !/[CTU]/.test(s)) {
				scalar++;
				// Model the old terminal strategy by taking the first Q *after* primary.
				const j = s.lastIndexOf('Q', s.length - 2);
				if (j < 0) primary++;
				else if (!s.slice(s.indexOf('Q'), j).includes('S')) terminal++;
			}
		}
		if (s.length < 7) for (const v of 'SQUCT') walk(s + v);
	}
	walk('');
	assert.deepEqual([scalar, terminal, primary, scalar - terminal - primary], [120, 70, 6, 44]);
	for (const [s, mutation] of [
		['SUQ', 'gateU'],
		['SQTQ', 'ignoreSheet'],
		['SQQ', 'alwaysQ'],
		['SQ', 'skipPrimary'],
	])
		assert.notDeepEqual(scores(s, mutation), [oracle(s)], mutation);
	// Scalar toy operator with two receivers. Sum explicit path orders separately.
	const b = [2, 1],
		rho = [0.4, 0.6],
		F = [
			[0, 0.6],
			[0.3, 0],
		];
	const M = F.map((r, i) => r.map((v, j) => Number(i === j) - rho[i] * v));
	const B = solve(M, b);
	let term = b.slice(),
		series = b.slice();
	for (let k = 1; k <= 32; k++) {
		term = mul(F, term).map((v, i) => v * rho[i]);
		series = series.map((v, i) => v + term[i]);
	}
	vector(B, series);
	const local = [5, 1],
		area = [0.25, 0.75];
	near(dot(area, local), b[0]);
	const checkout = local.map((v) => v + B[0] - b[0]);
	near(dot(area, checkout), B[0]);
	// A tile owns complete samples. For a matched constant signal, any coverage
	// weight must preserve that signal even if the raster primary disappears.
	const signal = checkout[0] / Math.PI;
	for (const alpha of [0, 0.25, 1]) {
		near(alpha * signal + (1 - alpha) * signal, signal);
		if (alpha > 0) assert.ok((1 - alpha) * signal < signal && signal + alpha * signal > signal);
	}
	return {
		words,
		caustic,
		ordinary: words - caustic,
		scalar,
		terminal,
		primary,
		remaining: scalar - terminal - primary,
		B,
	};
}

function memory() {
	const MiB = 2 ** 20;
	function example(sources, lanes, branches, hits, retain) {
		const cells = 2 ** 15,
			roots = 2 ** 20,
			replicates = 8,
			channels = 12;
		const scoreCount = roots * lanes * branches * hits;
		const footprint = {
			geometry: cells * 64,
			raw: cells * sources * replicates * channels * 4,
			scores: retain ? scoreCount * 32 : 0,
			queues: 2048 * lanes * branches * 128,
			stats: cells * (4 + 10) * 8,
			graph: cells * (4 + 6 * 12),
			reconstruct: cells * channels * 8 * 2,
			solverAndFactors: 6 * MiB,
			oldAndNewDisplay: 2 * cells * 16,
			stagingAndTransfer: 2 * MiB,
			prior: 4 * MiB,
			metadataAndSlack: 2 * MiB,
		};
		const incremental = sum(Object.values(footprint));
		const other = 32 * MiB;
		return {
			sources,
			lanes,
			branches,
			hits,
			retain,
			scoreCount,
			footprint,
			incrementalMiB: incremental / MiB,
			sharedMiB: (incremental + other) / MiB,
			fits: incremental + other <= 128 * MiB,
		};
	}
	const cases = [
		example(4, 1, 1, 1, false),
		example(8, 1, 1, 1, false),
		example(4, 4, 2, 2, true),
		example(4, 4, 2, 2, false),
	];
	assert.deepEqual(
		cases.map((c) => c.fits),
		[true, false, false, true],
	);
	return cases;
}

export function audit(out, model) {
	const spectral = spectra(model);
	const field = reconstruction();
	const structural = paths();
	assert.equal(out.closure.continuationClosureCovered, structural.terminal);
	assert.equal(out.closure.primaryDirectOnlyCount, structural.primary);
	assert.equal(out.gamut.outOfGamut, '800/800');
	assert.ok(out.mixedPair.inGamut && out.mixedPair.equalPowerPairInGamut);
	near(out.mixedPair.projectionIdentityError, 0);
	near(out.mixedPair.perPhotonClampOverRawRecLuminance, 1.21736, 1e-5);
	near(out.mixedPair.perPhotonClampOverRawPhysicalY, 1.26431, 1e-5);
	near(out.composition.separateVsJointMaxChannelDiff, 0.005897, 1e-6);
	near(out.composition.signedProductVsSpectralFirstMaxDiff, 0.001125, 1e-6);
	near(out.composition.baselineVsSpectralMaxDiff, 0.000248626, 1e-9);
	assert.ok(out.twoPatch.causticDifferenceMinChannel < -0.00078);
	near(out.projectionCommutation.causticOnly.maxChannelDifference, 0.0004917, 1e-7);
	// Check fixed point iteration against independent inverse of each 2x2 system.
	for (const [c, rho] of [0.8, 0.5, 0.2].entries()) {
		const u = 1 - 0.4 * rho,
			v = 0.3 * rho;
		const rhs = rho * out.composition.EcProjectedSeparate[c];
		vector(
			out.twoPatch.BcSeparate.map((row) => row[c]),
			[u, v].map((x) => (rhs * x) / (u * u - v * v)),
		);
	}
	near(out.clippedKernel.atEdge, Math.log(2), 0.0002);
	near(out.clippedKernel.atR, 1.1219, 0.0002);
	near(out.clippedKernel.insideFourR, 1, 0.0002);
	near(out.reconstruction.fluxRelativeError, 0);
	near(out.reconstruction.maxDeviationFromConstant, 0);
	near(out.progressive.uniformPhi2.mergedEstimate, 2);
	near(out.progressive.spot.historicalVsFinalRelativeBias, -0.1438, 1e-4);
	assert.ok(out.progressive.spot.mergeVsCapRelative > 0.02);
	near(out.variance.formulaMean, 0.95, 0.01);
	near(out.variance.naiveMean, 0);
	const norm = out.normalization;
	vector(Object.values(norm.global), [100, 100, 200]);
	vector(Object.values(norm.stratified), [100, 100, 200]);
	near(norm.invalidConditionalWeightGlobalDenominator.total, 100);
	near(norm.invalidMixtureWeightStratumDenominator.total, 400);
	vector(norm.globalMixtureGainEdit.correct, [300, 100]);
	vector(norm.globalMixtureGainEdit.wrongRecomputedP, [200, 200]);
	near(norm.gainBasisFixture.editToGain2WithBaseGain, 200);
	near(norm.zeroToPositive.hiddenReenable.reenabledAtGain2, 200);
	near(out.closureScoring.splitClosureTotal, 0.7);
	near(out.closureScoring.combinedClosureScoredAtVertices, 1.2);
	near(out.accounting.exclusivePowerLedger.sum, out.accounting.emitted);
	near(out.accounting.incidentDepositLedger, 150);
	near(out.depositAndInterface.reflectedPower, 40);
	near(out.depositAndInterface.doubleAppliedReflected, 16);
	near(out.depositAndInterface.radianceModeFactorAtAirGlass, 4 / 9);
	near(out.spectral.photometricIdentityMaxResidual, 0);
	vector(out.spectral.photometricVector, [0.279445447, 0.66446484, 0.056089712], 1e-9);
	vector(out.spectral.rec709PinnedYRow, [0.2126, 0.7152, 0.0722]);
	near(out.gamut.clampVsProjectionRec709LuminanceRatio, 2.39786, 1e-5);
	near(out.gamut.clampVsProjectionPhysicalYRatio, 2.28182, 1e-5);
	assert.ok(out.gamut.rec709MaxComponentBoundRatio <= 1);
	near(out.progressive.spot.emptyFirstVsMergedRelative, 0);
	near(out.progressive.radiusSlope, -1 / 6, 0.0003);
	assert.equal(out.closure.causticSequences, 120);
	assert.equal(out.closure.terminalGeneralPatternMisses, 44);
	assert.ok(out.closure.L_S_D_S_D_E_coveredByTerminal);
	assert.ok(!out.closure.L_S_D_S_D_S_E_coveredByTerminal);
	assert.notEqual(
		out.accounting.exclusivePowerLedger.sum + out.accounting.exclusivePowerLedger.diffuseReflectedB,
		out.accounting.emitted,
	);
	return {
		spectral,
		field,
		structural,
		sampling: sampling(),
		weightedWalk: weightedWalk(),
		memory: memory(),
	};
}

// Exhaust the small proposal space rather than simulating a lucky seed.
function sampling() {
	// Unit source intensity on three equal solid-angle cells. The guides overlap.
	const baseline = [1 / 3, 1 / 3, 1 / 3],
		left = [0.6, 0.4, 0],
		right = [0, 0.2, 0.8];
	const mix = baseline.map((p, j) => 0.25 * p + 0.375 * (left[j] + right[j]));
	near(sum(mix), 1);
	const target = [1, 3, 5];
	const weighted = mix.map((p, j) => target[j] / p);
	near(dot(mix, weighted), sum(target));
	const maxRatio = Math.max(...baseline.map((p, j) => p / mix[j]));
	assert.ok(maxRatio <= 4);
	// One direction has both lobes. Score incident before selection and compare
	// conditional sampling with thinning. Rejection until S must change the PDF.
	for (const keep of [0.1, 0.4, 0.9]) {
		near(keep * (50 / keep), 50);
		near(keep * 100 + (1 - keep) * 100, 100);
		assert.ok(keep * 100 < 100);
		assert.ok(50 / keep > 50);
	}
	// Uniform cone radiance integrated against the axial cosine, exact at midpoint in cos.
	const a = 0.4,
		omega = 2 * Math.PI * (1 - Math.cos(a));
	const axial = (omega * (1 + Math.cos(a))) / 2;
	near(axial, Math.PI * Math.sin(a) ** 2);
	// Two wavelength strata of unequal widths. Each bundle estimates a full integral.
	const integrals = [2 * 3, 5 * 7];
	const bundles = [integrals, integrals, integrals];
	near(sum(bundles.map(sum)) / bundles.length, 41);
	// Shared randomization, perfectly anticorrelated lanes. Ignoring covariance invents noise.
	const lanes = [
		[0, 2],
		[2, 0],
	];
	near(sum(lanes.map((b) => (sum(b) - 2) ** 2)), 0);
	near(sum(lanes.flat().map((v) => (v - 1) ** 2)) / 2, 2);
	// Two independent, unbiased half contrasts. Expected squared single contrast
	// includes noise; their cross-product recovers squared signal.
	const halves = [-1, 3],
		products = halves.flatMap((x) => halves.map((y) => x * y));
	near(dot(halves, halves) / 2, 5);
	near(sum(products) / 4, 1);
	const scales = [0, 1, 2, 3].map((g) => (300 * g) / 3);
	vector(scales, [0, 100, 200, 300]);
	return {
		maxRatio,
		axialToConvention: axial / omega,
		bundleIntegral: sum(integrals),
		noisySquared: dot(halves, halves) / 2,
		splitProduct: sum(products) / 4,
	};
}

// Finite transfer analogue, independent of the word enumerator. Rows are current
// terms (Q,U,S), columns the preceding light-side term. A fourth sampling outcome
// reaches Q through an attenuating sheet, outside the retained Q->Q link.
function weightedWalk() {
	const b = [1, 0.7, 0];
	const edges = [
		[0.2, 0.15, 0.12, 0.04],
		[0.25, 0.1, 0.05, 0.08],
		[0.13, 0.02, 0.18, 0.1],
	];
	const IminusK = edges.map(([q, u, s, t], i) => unit(3, i).map((v, j) => v - [q + t, u, s][j]));
	const exact = solve(IminusK, b);
	const closure = [b[0] / (1 - edges[0][0]), b[1], 0];
	function walk(prob, mutation) {
		near(sum(prob), 1);
		let enabled = [0, 0, 0],
			disabled = [0, 0, 0];
		for (let step = 0; step < 64; step++) {
			const continuation = edges.map((weights, i) =>
				sum(
					prob.map((p, j) => {
						const next = j === 3 ? 0 : j;
						const reopen = i !== 0 || (j === 3 && mutation !== 'sheet');
						const path = (reopen ? enabled : disabled)[next];
						return (p * weights[j] * path) / (mutation === 'pdf' ? 1 : p);
					}),
				),
			);
			enabled = continuation.map((x, i) => x + closure[i]);
			disabled = continuation.map((x, i) => x + (i === 1 && mutation !== 'gateU' ? closure[i] : 0));
		}
		return enabled;
	}
	const proposal = [0.1, 0.2, 0.3, 0.4];
	const estimate = walk(proposal);
	vector(estimate, exact);
	vector(walk([0.6, 0.25, 0.1, 0.05]), exact);
	const defects = {};
	for (const mutation of ['sheet', 'gateU', 'pdf']) {
		defects[mutation] = Math.max(...walk(proposal, mutation).map((x, i) => Math.abs(x - exact[i])));
		assert.ok(defects[mutation] > 0.01);
	}
	return { exact, estimate, defects };
}
