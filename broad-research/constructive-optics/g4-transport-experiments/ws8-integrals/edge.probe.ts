// Conditional integration of a line of receiver footprints for the single
// east pane path. The glass block is an occluder for this history only.
import { writeFileSync } from 'node:fs';
import { lobes, evaluateSurfaceSplit } from '$lib/render/transport/surface';
import { luminance, toLocal } from '$lib/render/transport/context';
import { tangentFrame } from '$lib/render/emitters/sampling';
import { it } from 'vitest';
import { buildReal } from 'lab-fixture';
import { queryOpticalScene } from '$lib/render/optics/query';
import { gatherSheetsSteps } from '$lib/render/g4/receiver-gather';
import { scatterForwardSheet } from '$lib/render/g4/forward-scattering';
import { createSobolOwenSampler } from '$lib/render/g4/sampling-rqmc';
import { coneDirection } from '$lib/render/emitters/sampling';
import { sampler } from '$lib/render/transport/random';
import { createLightSet } from '$lib/render/transport/lights';
const start = 8.25,
	len = 1,
	pixels = 200;
const stations = [4.25, 4.6, 4.85, 5.15];
const neg = (v) => v.map((x) => -x);
function box(x, y, z, w, h, d, theta) {
	const c = Math.cos(theta),
		s = Math.sin(theta);
	return Array.from({ length: 8 }, (_, i) => {
		let u = (i & 1 ? 0.5 : -0.5) * w,
			v = (i & 2 ? 0.5 : -0.5) * d;
		return [x + c * u + s * v, y + (i & 4 ? 0.5 : -0.5) * h, z + c * v - s * u];
	});
}
const blockers = [box(11.4, 1, 4.4, 0.5, 0.8, 0.42, 0.18), box(11.4, 0.3, 4.4, 0.9, 0.6, 0.9, 0)];
// Project all box edges. The section of a projected convex body is an interval.
function section(corners, z, u, v) {
	let lo = Infinity,
		hi = -Infinity;
	for (let i = 0; i < 8; i++)
		for (const j of [1, 2, 4]) {
			if (i & j) continue;
			const a = corners[i],
				b = corners[i + j];
			const h = a[2] - a[1] * v,
				k = b[2] - b[1] * v;
			if (z < Math.min(h, k) || z > Math.max(h, k) || h === k) continue;
			const t = (z - h) / (k - h);
			const x = (1 - t) * (a[0] - u * a[1]) + t * (b[0] - u * b[1]);
			lo = Math.min(lo, x);
			hi = Math.max(hi, x);
		}
	return [lo, hi];
}
function intervals(z, u, v, s, t, depth) {
	let a = start,
		b = start + len;
	// Require the same ray to pass both faces of the reveal and door.
	function clip(c, m, low, high) {
		if (!m) {
			if (c < low || c > high) b = -Infinity;
			return;
		}
		const i = (c - low) / m,
			j = (c - high) / m;
		a = Math.max(a, Math.min(i, j));
		b = Math.min(b, Math.max(i, j));
	}
	for (const [at, oy, oz] of [
		[14 - depth, 0, 0],
		[14, depth * s, depth * t],
	]) {
		clip(at * u + oy, u, 0.85, 2.65);
		clip(z + at * v + oz, v, 3.2, 5.8);
	}
	for (const x of [9.4 - depth, 9.4 + depth]) {
		clip(x * u, u, 0, 2.25);
		clip(z + x * v, v, 3.85, 5.15);
	}
	if (a >= b) return [];
	let out = [[a, b]];
	for (const solid of blockers) {
		const [l, h] = section(solid, z, 1 / u, v / u);
		if (h < l) continue;
		const next = [];
		for (const [x, y] of out) {
			if (x < l) next.push([x, Math.min(l, y)]);
			if (y > h) next.push([Math.max(x, h), y]);
		}
		out = next;
	}
	return out;
}
function deposit(row, intervals, g) {
	const n = row.length;
	for (const [a, b] of intervals) {
		const low = (a - start) * n,
			high = (b - start) * n;
		for (let j = Math.floor(low); j < high && j < n; j++)
			row[j] += g * (Math.min(j + 1, high) - Math.max(j, low));
	}
}
const sq = (x) => x * x;
const sum = (a) => a.reduce((s, x) => s + x, 0);
it('exhibition aperture conditional footprints', async () => {
	const fx = await buildReal(),
		scene = fx.scene;
	const sun = createLightSet(fx.sources).lights.find((l) => l.key === 'sun');
	const g = gatherSheetsSteps(scene);
	let step = g.next();
	while (!step.done) step = g.next();
	const pane = [...step.value.byPath.values()].find((a) => a.path.includes('pane-east'));
	const depth = Number(process.env.DEPTH ?? 0.1);
	console.log(
		'setup',
		JSON.stringify({
			sun: sun.cone,
			pane: pane.centre,
			u: pane.u,
			v: pane.v,
			depth,
			bounds: [...scene.occurrences]
				.filter(([k]) => /gallery-partition-east|exhibit-glass-block|plinth-glass-block/.test(k))
				.map(([k, v]) => [k, v.bounds])
				.slice(0, 6),
		}),
	);
	const draw = (rng) => {
		const s = coneDirection(sun.cone, rng(), rng());
		const v = scatterForwardSheet(pane.hits[0], neg(s), null, rng(), rng);
		if (v.outcome !== 'transmit') return null;
		const d = neg(v.outgoingDirection);
		if (d[1] <= 0 || d[0] <= 1e-9) return null;
		return { s, d, w: (v.weight[1] * s[0] * d[1]) / d[0] };
	};
	const beam = (z, { d, s }) =>
		intervals(z, d[1] / d[0], d[2] / d[0], s[1] / s[0], s[2] / s[0], depth);
	let unclear = 0;
	function actual(x, z, { d, s }) {
		const ray = (origin, direction, from?) =>
			queryOpticalScene(scene, {
				kind: 'nearest',
				ignoreRefusedDielectrics: true,
				ray: { origin, direction, mip: 0, blockBackfaces: true, from },
			});
		const r = ray([x, 0, z], d, { position: [x, 0, z], normal: [0, 1, 0], positionError: 4e-7 });
		if (process.env.DEBUG_RAY && !globalThis.logr) {
			globalThis.logr = true;
			console.log('path', pane.path, x, z, r.status, r.hit?.instancePath, r.hit?.position);
		}
		if (r.status === 'uncertain') unclear++;
		if (r.status !== 'hit' || r.hit.instancePath !== pane.path) return false;
		const h = r.hit,
			r2 = ray(h.position, s, {
				position: h.position,
				normal: h.normal,
				positionError: h.positionError,
			});
		if (process.env.DEBUG_RAY && !globalThis.logr2) {
			globalThis.logr2 = true;
			console.log('path', pane.path, x, z, r2.status, r2.hit?.instancePath, r2.hit?.position);
		}
		if (r2.status === 'uncertain') unclear++;
		return r2.status === 'clear';
	}
	if (process.env.RETURN) {
		// The directional density of the ordinary label-after-direction proposal
		// transported onto a small receiver patch. Integrate its 2nd moment by change
		// of measure, without waiting for one hit in many thousands of launches.
		const N = [0, 1, 0],
			[tx, bx] = tangentFrame(N),
			sh = new Map(fx.shading);
		const downward = queryOpticalScene(scene, {
			kind: 'nearest',
			ray: { origin: [8.81, 0.2, 4.25], direction: [0, -1, 0], mip: 0 },
		}).hit;
		const floor = sh.get(downward.materialId),
			width = 0.125;
		console.log(
			'floor',
			JSON.stringify({ path: downward.instancePath, rough: floor.roughness, rho: floor.rho }),
		);
		for (const [k, [cy, cz]] of [
			[3.0765, 2.5304],
			[1.47, 6.26],
			[2.7, 4.8],
		].entries()) {
			const values = [];
			for (let rep = 0; rep < 8; rep++) {
				let m = 0,
					a2 = 0,
					b2 = 0,
					hits = 0,
					v1 = 0,
					attempts = 0;
				const n = 8192,
					r = sampler(1907 + k, rep, 20);
				for (let j = 0; j < n; j++) {
					const p = draw(r.next);
					if (!p) continue;
					const z = 4.2 + r.next(),
						ix = beam(z, p),
						len = sum(ix.map(([a, b]) => b - a));
					if (!len) continue;
					let q = r.next() * len,
						x = 0;
					for (const [a, b] of ix) {
						x = a + q;
						if (x < b) break;
						q -= b - a;
					}
					attempts++;
					if (!actual(x, z, p)) continue;
					const target = [
						4.699999809265138,
						cy + (r.next() - 0.5) * width,
						cz + (r.next() - 0.5) * width,
					];
					const origin = [x, downward.position[1], z],
						d = target.map((v, i) => v - origin[i]);
					const r2 = sum(d.map(sq)),
						w = d.map((e) => e / Math.sqrt(r2));
					const hit = queryOpticalScene(scene, {
						kind: 'nearest',
						ray: {
							origin,
							direction: w,
							mip: 0,
							blockBackfaces: true,
							from: { position: origin, normal: N, positionError: 4e-7 },
						},
					});
					if (hit.status === 'uncertain') throw Error('visibility');
					if (
						hit.status !== 'hit' ||
						!hit.hit.instancePath.includes('gallery-partition-west') ||
						Math.abs(hit.hit.distance - Math.sqrt(r2)) > 1e-5
					)
						continue;
					v1++;
					const wo = toLocal(p.d, tx, bx, N),
						wi = toLocal(w, tx, bx, N);
					const { diffuse, specular, pdf } = evaluateSurfaceSplit(lobes(floor, wo, false), wo, wi);
					const ps = luminance(specular) / (luminance(diffuse) + luminance(specular));
					const jac = -w[0] / r2,
						prob = pdf * ps * jac * width ** 2;
					const value = p.w * len * specular[1] * w[1] * jac;
					m += value / n;
					a2 += (value * value) / n;
					b2 += (value * value) / prob / n;
					hits += prob / n;
				}
				if (unclear || !Number.isFinite(b2)) throw Error('invalid');
				values.push({ m, a2, b2, hits, attempts, v1 });
			}
			console.log('return', JSON.stringify({ cy, cz, values }));
		}
		return;
	}
	if (process.env.PACK) {
		const R = 128,
			H = 200,
			net = createSobolOwenSampler({ seedKey: 'packet' });
		const rays = Array.from({ length: R }, (_, j) => {
			let dim = 0;
			const p = draw(() => net.sample(j, dim++));
			if (!p) return [0, 0, 0, 0, 0, 0, 0, 0];
			const { s, d, w } = p;
			return [d[1] / d[0], d[2] / d[0], s[1] / s[0], s[2] / s[0], w / R, 0, 0, 0];
		});
		const cpu = [];
		let rows;
		for (let run = 0; run < 14; run++) {
			const t = performance.now();
			rows = new Float64Array(H * pixels);
			for (let y = 0; y < H; y++) {
				const z = 4.2 + (y + 0.5) / H,
					row = rows.subarray(y * pixels, (y + 1) * pixels);
				for (const [u, v, s, t, w] of rays) if (w) deposit(row, intervals(z, u, v, s, t, depth), w);
			}
			cpu.push(performance.now() - t);
		}
		writeFileSync(
			process.env.PACK,
			JSON.stringify({
				rays: rays.flat(),
				blockers: blockers.flat().flatMap((v) => [...v, 0]),
				rows: [...rows],
				cpu,
			}),
		);
		return;
	}
	for (const [i, z] of stations.entries()) {
		let audit = 0,
			fn = 0,
			fp = 0,
			lit = 0,
			meanDiff = 0;
		const split = Number(process.env.AUDIT ?? 65536);
		for (let j = 0; j < split; j++) {
			let r = sampler(107, i, j),
				x = start + r.next(),
				p = draw(r.next);
			if (!p) continue;
			let hit = actual(x, z, p),
				approx = beam(z, p).some(([a, b]) => x >= a && x <= b);
			audit++;
			lit += +hit;
			if (hit && !approx) fn++;
			if (!hit && approx) fp++;
			meanDiff += ((+hit - +approx) * p.w) / split;
		}
		console.log('audit', JSON.stringify({ i, z, split, audit, lit, fn, fp, meanDiff, unclear }));
		if (process.env.CHECK) continue;
		const run = (kind, seed, count) => {
			const t = performance.now();
			const n = kind === 'cell' ? 8 : pixels;
			const row = new Float64Array(n);
			const sob = createSobolOwenSampler({ seedKey: 'beam/' + seed + '/' + i });
			const iid = sampler(seed, i, 3);
			const num = kind === 'cell' ? 8 * count : count;
			for (let j = 0; j < num; j++) {
				let dim = 0;
				const q = () => sob.sample(j, dim++);
				const p = draw(kind === 'owen' ? q : iid.next);
				if (!p) continue;
				const ranges = beam(z, p);
				if (kind === 'cell') {
					const x = start + ((j % 8) + iid.next()) / 8;
					if (ranges.some(([a, b]) => x >= a && x <= b)) row[j % 8] += p.w / count;
				} else deposit(row, ranges, p.w / count);
			}
			return {
				ms: performance.now() - t,
				v: Array.from({ length: pixels }, (_, j) => row[Math.floor((j * n) / pixels)]),
			};
		};
		const ref = run('iid', 701, 131072).v;
		const check = run('iid', 702, 131072).v;
		const metric = (y) => Math.sqrt(sum(y.map((v, j) => sq(v - ref[j]))) / sum(ref.map(sq)));
		const block = ref.map(
			(_, j) => sum(ref.slice(Math.floor(j / 25) * 25, Math.floor(j / 25) * 25 + 25)) / 25,
		);
		console.log(
			'reference',
			JSON.stringify({ i, repeat: metric(check), block: metric(block), v: ref }),
		);
		for (const [kind, count] of [
			['cell', 16],
			['iid', 16],
			['owen', 16],
			['iid', 128],
			['owen', 128],
		]) {
			const stats = [];
			for (let j = 0; j < 32; j++) {
				const { ms, v } = run(kind, 800 + j, count);
				stats.push([metric(v), sum(v) / sum(ref) - 1, ms]);
				if (!j) console.log('row', JSON.stringify({ i, kind, count, v }));
			}
			console.log('edge', JSON.stringify({ i, kind, count, stats }));
		}
	}
});
