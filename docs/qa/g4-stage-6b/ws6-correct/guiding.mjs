// node guiding.mjs > guiding.json (Node 26, no installed packages).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
	t975,
	welchDegreesOfFreedom,
} from '../../../../apps/editor/tests/lib/render/g4/ws6-measure/stats.ts';
import { registerHooks } from 'node:module';

// Use the reviewed Snell/Fresnel and RNG code verbatim, resolving TS's relative import.
const hook = registerHooks({
	resolve(s, c, next) {
		return next(s === './stats' ? './stats.ts' : s, c);
	},
});
const {
	createIndependentRng,
	DEFAULT_BALL_LENS_SPEC: lens,
	traceIndependentBallLensRay,
} = await import('../../../../apps/editor/tests/lib/render/g4/ws6-measure/references.ts');
hook.deregister();

const ref = JSON.parse(
	readFileSync(new URL('../ws6-measure/ws6-measure-evidence.json', import.meta.url), 'utf8'),
).referenceValidation.tier2LensForwardVsReverse;
const seed = 0x6012cafe,
	runs = 64,
	pilot = 8192,
	roots = 32768;
const { PI, cos, sin, sqrt, abs } = Math;
const radius = lens.radiusM,
	aperture = 3,
	area = 4 * radius ** 2;
const cone = 1 - cos(lens.sunHalfAngleRad),
	beam = (2 * lens.sunIrradiance) / (2 - cone);
const tile = (x, z) => Math.min(7, Math.floor(x * 8)) * 8 + Math.min(7, Math.floor(z * 8));
const grid = (x, z) => Math.floor((x + 0.125) * 16) * 4 + Math.floor((z + 0.125) * 16);
const sum = (xs) => xs.reduce((s, x) => s + x, 0);
function study(reference, samples, refSe) {
	const mean = sum(samples) / runs;
	const sd = sqrt(sum(samples.map((x) => (x - mean) ** 2)) / (runs - 1));
	const relative = mean / reference - 1;
	const se = sd / sqrt(runs);
	const df = welchDegreesOfFreedom(se, runs - 1, refSe, ref.forwardReplicates - 1);
	const hw = t975(df) * Math.hypot(se, refSe);
	return { mean, sd, relative, se, refSe, relativeBound95: abs(relative) + hw / reference };
}

function table(weights) {
	const s = sum(weights);
	if (!(s > 0 && s * s >= 32 * weights.ss)) return null;
	const ess = (s * s) / weights.ss;
	if (ess * (64 * sum(weights.map((x) => (x / s) ** 2)) - 1) <= 126) return null;
	const cdf = new Float64Array(65);
	for (let j = 0; j < 64; j++) cdf[j + 1] = cdf[j] + 0.5 / 64 + (0.5 * weights[j]) / s;
	cdf[64] = 1;
	return cdf;
}
function draw(cdf, u, v) {
	if (!cdf) return [u, v];
	let i = 0;
	while (cdf[i + 1] <= u) ++i;
	const t = (u - cdf[i]) / (cdf[i + 1] - cdf[i]);
	return [((i >> 3) + t) / 8, ((i & 7) + v) / 8];
}
function multiplier(cdf, i) {
	return cdf ? 64 * (cdf[i + 1] - cdf[i]) : 1;
}

// Uniform cone or vertical beam. Integrate the sphere-free analytic mirror-mask
// control with two coincident proposal boxes, physically counted once.
function simulate(kind, arm, stream) {
	const sphere = kind === 'lens';
	const sky = kind === 'sky';
	const point = kind === 'point';
	const shifted = kind === 'stale-mask';
	const base = arm === 'base';
	const train = arm === 'receiver';
	const copies = sphere ? 1 : 2;
	const weights = Array.from({ length: 6 * copies }, () =>
		Object.assign(new Float64Array(64), { ss: 0 }),
	);
	const occupancy = new Float64Array(16);
	let firstTotal = 0;
	let fitted = [];
	let total = 0,
		hits = 0,
		wrong = 0;
	for (let wave = 0; wave <= 1; wave++) {
		const discovery = wave === 0;
		if (discovery && !train) continue;
		const rng = createIndependentRng(stream + wave);
		const n = discovery ? pilot : roots;
		for (let i = 0; i < n; i++) {
			const target = !base && rng() >= 0.25;
			const copy = Math.floor(copies * rng());
			const az = 2 * PI * rng();
			const y = 1 - (sphere ? rng() * cone : sky || (point && !target) ? 2 * rng() : 0);
			const sinTheta = sqrt(1 - y * y);
			const d = [cos(az) * sinTheta, y, sin(az) * sinTheta];
			const z = d.reduce((s, x) => s + abs(x), 0);
			const u = rng(),
				v = rng();
			let origin;
			if (target) {
				const choice = rng() * z;
				const a = choice < abs(d[0]) ? 0 : choice < abs(d[0]) + abs(d[1]) ? 1 : 2;
				const face = a * 2 + Number(d[a] < 0);
				const [s, t] = draw(fitted[copy * 6 + face], u, v);
				const p = [0, 0, 0];
				p[a] = Math.sign(d[a]) * radius;
				p[(a + 1) % 3] = (2 * s - 1) * radius;
				p[(a + 2) % 3] = (2 * t - 1) * radius;
				const h = 4 - p.reduce((s, x, k) => s + x * d[k], 0);
				origin = p.map((x, k) => x + d[k] * h);
				if (point) {
					const r = Math.hypot(p[0], 1, p[2]);
					origin = [0, 1 + radius, 0];
					d[0] = -p[0] / r;
					d[1] = 1 / r;
					d[2] = -p[2] / r;
				}
			} else if (point) {
				origin = [0, 1 + radius, 0];
			} else {
				// Orthonormal [azimuth, meridian] basis for the disc.
				const dx = aperture * sqrt(u) * cos(2 * PI * v),
					dy = aperture * sqrt(u) * sin(2 * PI * v);
				origin = [
					4 * d[0] - sin(az) * dx + cos(az) * y * dy,
					4 * y - sinTheta * dy,
					4 * d[2] + cos(az) * dx + sin(az) * y * dy,
				];
			}

			// Independent slab intersection for PDF lookup. Outside the cube the score is zero.
			let distance = 0,
				axis = -1;
			for (let a = 0; a < 3; a++) {
				if (!d[a]) continue;
				const t = (origin[a] - Math.sign(d[a]) * radius) / d[a];
				if (t > distance) {
					distance = t;
					axis = a;
				}
			}
			if (axis < 0) {
				assert(!target);
				continue;
			}
			const coord = (k) => 0.5 + (origin[k] - distance * d[k]) / (2 * radius);
			const s = coord((axis + 1) % 3),
				t = coord((axis + 2) % 3);
			if (s < 0 || s >= 1 || t < 0 || t >= 1) {
				assert(!target);
				continue;
			}
			const face = axis * 2 + Number(d[axis] < 0);
			const bin = tile(s, t);
			const jac = point ? (distance * distance) / d[1] : 1 / z;
			let q = 0;
			for (let c = 0; c < copies; c++)
				q += (multiplier(fitted[6 * c + face], bin) * jac) / (copies * area);
			const p = point ? 1 / (4 * PI) : 1 / (PI * aperture ** 2);
			const pdf = base ? p : 0.25 * p + 0.75 * q;
			assert(p / pdf <= 4);
			let flux = 1,
				cell = 0;
			if (sphere) {
				origin[1] += lens.center[1];
				const hit = traceIndependentBallLensRay(
					lens,
					origin,
					d.map((x) => -x),
				);
				if (!hit.hit || abs(hit.x) >= 0.125 || abs(hit.z) >= 0.125) continue;
				cell = grid(hit.x, hit.z);
				flux = hit.throughput * beam;
			} else if (sky) {
				const radial = origin.reduce((s, x) => s + x * x, 0) - 16;
				if (radial >= radius ** 2) continue;
				flux = 4 * PI;
			} else if (!point) {
				const shift = shifted && !discovery ? 0.5 : 0;
				if (s < 0.125 + shift || s >= 0.375 + shift || t < 0.25 || t >= 0.5) continue;
			}
			const value = flux / pdf;
			if (discovery) {
				if (i < pilot / 2) {
					occupancy[cell] += value;
					firstTotal += value;
				} else if (target) {
					const w = value * (firstTotal > 0 && occupancy[cell] >= firstTotal / 64 ? 4 : 1);
					const row = weights[copy * 6 + face];
					row[bin] += w;
					row.ss += w * w;
				}
			} else {
				total += value;
				wrong += flux / (0.25 * p + (0.75 * q) / copies);
				hits++;
			}
		}
		if (discovery) fitted = weights.map(table);
	}
	return { flux: total / roots, hits, wrong: wrong / roots, tables: fitted.filter(Boolean).length };
}

const results = {};
for (const [k, [kind, truth]] of [
	['lens', ref.forwardTotalFluxMean],
	['mask', area / 16],
	['stale-mask', area / 16],
	['sky', 4 * PI ** 2 * radius ** 2],
	['point', 4 * Math.atan(radius ** 2 / sqrt(1 + 2 * radius ** 2))],
].entries()) {
	const report = (results[kind] = { reference: truth });
	for (const [a, arm] of ['base', 'geometry', 'receiver'].entries()) {
		const sample = Array.from({ length: runs }, (_, i) =>
			simulate(kind, arm, seed + 4096 * k + 512 * a + i * 2),
		);
		const refSe =
			kind === 'lens' ? ref.forwardTotalFluxHalfWidth95 / t975(ref.forwardReplicates - 1) : 0;
		const stats = study(
			truth,
			sample.map((r) => r.flux),
			refSe,
		);
		const mean = (key) => sum(sample.map((r) => r[key])) / runs;
		report[arm] = {
			...stats,
			meanUseful: mean('hits'),
			meanTables: mean('tables'),
			chargedRoots: roots + (arm === 'receiver' ? pilot : 0),
			...(arm !== 'base' && kind !== 'lens' && kind !== 'sky'
				? { missingOverlapMean: mean('wrong') }
				: {}),
		};
	}
}
for (const [kind, r] of Object.entries(results)) {
	for (const arm of ['geometry', 'receiver']) {
		const x = r[arm];
		assert(x.meanUseful > 50 * r.base.meanUseful);
		assert(x.sd ** 2 * x.chargedRoots < 0.1 * r.base.sd ** 2 * roots);
		if (kind !== 'stale-mask') assert(x.relativeBound95 <= 0.01);
		if (x.missingOverlapMean) assert(x.missingOverlapMean > 1.8 * r.reference);
	}
}
assert(results.mask.receiver.sd < 0.5 * results.mask.geometry.sd);
console.log(JSON.stringify({ seed, runs, pilot, roots, results }, null, 2));
