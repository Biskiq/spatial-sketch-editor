// node reconstruction.mjs > reconstruction.json
// Isolated equal-area, reflecting-boundary FV Neumann comparator. SI units.
// Orthonormal cell-centred DCT-II diagonalizes the four implicit solves.
import assert from 'node:assert/strict';

const side = 32,
	length = side ** 2,
	h = 0.005,
	R = 8,
	P = 8192,
	trials = 12;
const budgets = [32768, 262144, 2097152],
	seed = 0x40e50acc;
const vec = (f) => Float64Array.from({ length }, (_, i) => f(i, i % side, i >> 5));
const cosine = vec(
	(_, x, k) => Math.sqrt((k ? 2 : 1) / side) * Math.cos((Math.PI * k * (x + 0.5)) / side),
);
const squares = cosine.map((x) => x * x);
const eigen = vec(
	(_, x, y) => (4 - 2 * Math.cos((Math.PI * x) / side) - 2 * Math.cos((Math.PI * y) / side)) / 32,
);
function transform(field, inverse = false, matrix = cosine) {
	for (let axis = 0; axis < 2; axis++) {
		let next = new Float64Array(length);
		for (let i = 0; i < side; i++)
			for (let k = 0; k < side; k++) {
				let z = 0;
				for (let x = 0; x < side; x++)
					z += field[i * side + x] * matrix[inverse ? x * side + k : k * side + x];
				next[k * side + i] = z;
			}
		field = next;
	}
	return field;
}
function multiplier(i, radius) {
	const z = 1 + eigen[i] * radius * radius;
	return 1 / (z * z * z * z);
}
const sum = (a) => a.reduce((x, y) => x + y, 0);
const mean = (a) => sum(a) / a.length;
function smooth(modes, r) {
	const x = transform(
		modes.map((v, i) => v * multiplier(i, r)),
		true,
	);
	assert(Math.abs(sum(x) - 1) < 1e-12 && Math.min(...x) > -1e-13);
	return x;
}
function fixture(kind, phase) {
	// Truth in units of unnormalised peak. Unit integrated flux after normalising.
	const offset = phase / 16;
	const bell = (x) => Math.exp(-0.5 * ((x - 16 - offset) / 4) ** 2);
	const box = (x) => Math.max(0, Math.min(x + 1, 24 + offset) - Math.max(x, 8 + offset));
	const gaussian = kind === 'gaussian';
	const integral = (x) => mean(Array.from({ length: 64 }, (_, j) => bell(x + (j + 0.5) / 64)));
	const q = vec((_, x, y) => (gaussian ? integral(x) * integral(y) : box(x) * box(y)));
	const total = sum(q);
	const weights = q.map((v) => v / total);
	const cdf = new Float64Array(side);
	for (let i = 0; i < side; i++) cdf[i] = (i ? cdf[i - 1] : 0) + Math.sqrt(weights[i * side + i]);
	assert(Math.abs(cdf[31] - 1) < 1e-13);
	function pick(u) {
		let k = 0;
		for (let step = 16; step; step >>= 1) if (cdf[k + step - 1] < u) k += step;
		return k;
	}
	function draw(n, state) {
		const values = new Float64Array(length);
		function random() {
			state = (state + 0x9e3779b9) >>> 0;
			let z = Math.imul(state ^ (state >>> 16), 0x21f0aaad);
			z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
			return ((z ^ (z >>> 15)) >>> 0) / 4294967296;
		}
		for (let j = 0; j < n; j++) {
			const x = pick(random()),
				y = pick(random());
			values[y * side + x] += 1 / n;
		}
		return values;
	}
	// Exact binary box integral. Gaussian absolute-error midpoint quadrature.
	function error(field, K = 12) {
		let s = 0;
		const axis = Float64Array.from({ length: side * K }, (_, i) => bell((i + 0.5) / K));
		for (let i = 0; i < length; i++) {
			const a = field[i] * total;
			if (!gaussian) s += q[i] * Math.abs(1 - a) + (1 - q[i]) * Math.abs(a);
			else {
				let e = 0;
				for (let j = 0; j < K; j++)
					for (let k = 0; k < K; k++)
						e += Math.abs(axis[(i % side) * K + j] * axis[(i >> 5) * K + k] - a);
				s += e / (K * K);
			}
		}
		return s / total;
	}
	return { weights, draw, error, total };
}
function fit(reps, n, diagonal) {
	const modes = reps.map((v) => transform(v));
	const y = vec((i) => mean(modes.map((v) => v[i])));
	const variance = (a) =>
		vec((i) => {
			const m = mean(a.map((v) => v[i]));
			return ((P / R) * sum(a.map((v) => (v[i] - m) ** 2))) / (R - 1);
		});
	const c = diagonal ? transform(variance(reps), false, squares) : variance(modes);
	const signal = y.map((v, i) => v * v - c[i] / P);
	function risk(r) {
		let value = 0;
		for (let i = 0; i < length; i++) {
			const s = multiplier(i, r);
			value += (1 - s) ** 2 * signal[i] + (s * s * c[i]) / n;
		}
		return value;
	}
	// Global grid bracket then refine its best basin. Include endpoints.
	let best = 0,
		score = risk(0);
	function test(r) {
		const f = risk(r);
		if (f < score) {
			best = r;
			score = f;
		}
		return f;
	}
	for (let j = 1; j <= 64; j++) test(j / 32);
	let low = Math.max(0, best - 1 / 32),
		high = Math.min(2, best + 1 / 32);
	for (let i = 0; i < 22; i++) {
		const a = (2 * low + high) / 3,
			b = (low + 2 * high) / 3;
		if (test(a) < test(b)) high = b;
		else low = a;
	}
	return { best, score };
}
const results = [];
let quadratureDelta = 0;
for (const kind of ['gaussian', 'step'])
	for (const n of budgets) {
		const runs = {};
		for (let phase = 0; phase <= 8; phase++) {
			const { weights, draw, error, total } = fixture(kind, phase);
			const exact = transform(weights);
			const rootVariance = transform(weights, false, squares).map((v, i) => v - exact[i] ** 2);
			const norm = sum(weights.map((v) => v * v));
			for (let t = 0; t < trials; t++) {
				const id = (kind === 'step' ? 120 : 0) + phase * trials + t;
				// Each stream uses disjoint indices in same 32-bit counter permutation.
				const at = (i) => (seed + Math.imul(0x9e3779b9, id * 5000000 + 2 * i)) >>> 0;
				const pilot = Array.from({ length: R }, (_, i) => draw(P / R, at((i * P) / R)));
				const measured = transform(draw(n, at(P)));
				const full = fit(pilot, n, false),
					diagonal = fit(pilot, n, true);
				const decay = (1 + n / 32768) ** (-1 / 6);
				for (const [name, r] of Object.entries({
					identity: 0,
					merged: Math.max(0.5, (1 + n / 1000) ** (-1 / 6)),
					decay,
					fast: decay ** 2,
					unfloored: (1 + n / 1000) ** (-1 / 6),
					sure: full.best,
					diagonal: diagonal.best,
					capped: Math.min(full.best, decay),
				})) {
					const field = smooth(measured, r);
					const l1 = error(field);
					if (!t) quadratureDelta = Math.max(quadratureDelta, Math.abs(error(field, 24) - l1));
					const bias2 = sum(exact.map((v, i) => (v * (multiplier(i, r) - 1)) ** 2)) / norm;
					const variance = sum(rootVariance.map((v, i) => v * multiplier(i, r) ** 2)) / (n * norm);
					(runs[name] ??= []).push({
						r,
						l1,
						bias2,
						variance,
						phase,
						peakAbs: Math.abs(Math.max(...field) * total - 1),
						kernelPeakLoss: 1 - Math.max(...smooth(exact, r)) * total,
						risk: bias2 + variance,
						...(name === 'sure' ? { estimatedRisk: full.score / norm } : {}),
					});
				}
			}
		}
		for (const [name, rows] of Object.entries(runs)) {
			const average = (k) => mean(rows.map((x) => x[k]));
			const worstMean = (k) =>
				Math.max(
					...Array.from({ length: 9 }, (_, i) =>
						mean(rows.filter((x) => x.phase === i).map((x) => x[k])),
					),
				);
			const delta = rows.map((x, i) => x.l1 - runs.merged[i].l1);
			results.push({
				kind,
				n,
				name,
				r: average('r'),
				rMax: Math.max(...rows.map((x) => x.r)),
				meanL1: average('l1'),
				worstMeanL1: worstMean('l1'),
				worstMeanAbsPeak: worstMean('peakAbs'),
				deltaL1vsMerged: mean(delta),
				pairedSE: Math.sqrt(
					sum(delta.map((x) => (x - mean(delta)) ** 2)) / (delta.length * (delta.length - 1)),
				),
				meanPeakLossWithoutNoise: average('kernelPeakLoss'),
				bias2: average('bias2'),
				variance: average('variance'),
				risk: average('risk'),
				...(name === 'sure' ? { estimatedRisk: average('estimatedRisk') } : {}),
			});
		}
	}
console.log(
	JSON.stringify(
		{ side, h, R, P, trials, budgets, seed, quadratureDelta, results },
		(_, x) => (typeof x === 'number' ? Number(x.toPrecision(10)) : x),
		2,
	),
);
