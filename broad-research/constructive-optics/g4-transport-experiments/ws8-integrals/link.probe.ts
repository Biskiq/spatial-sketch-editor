import { diffuseClosureScale } from '$lib/render/transport/surface';
import { cluster } from './cluster';
// One U -> unit Lambert link, no intermediate events. Conditional on one
// published field. A guide over *possible endpoints*, never a second score.
import { lightTree } from './light-tree';
import { it } from 'vitest';
import { buildReal } from 'lab-fixture';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import { buildCausticPublication, buildCausticTraceRuntime } from '$lib/render/g4/publication';
import { prepareGatherCell } from '$lib/render/g4/receiver-gather';
import { evaluateUReceiverTable } from '$lib/render/g4/u-receiver-table';
import { queryOpticalScene } from '$lib/render/optics/query';
import { sampler } from '$lib/render/transport/random';
import { tangentFrame } from '$lib/render/emitters/sampling';

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const Y = [0.2126, 0.7152, 0.0722];
const diff = (a, b) => a.map((v, c) => v - b[c]);
const unit = (v) => {
	let l = Math.sqrt(dot(v, v));
	return v.map((x) => x / l);
};
function pick(cdf, u) {
	let a = 0,
		b = cdf.length - 1;
	while (a < b) {
		let m = (a + b) >> 1;
		if (u < cdf[m]) b = m;
		else a = m + 1;
	}
	return a;
}
// A resolver can use chart tolerances at seams. A proposal has density
// only inside its own polygon, even when a nearby hit resolves to this row.
function contains({ corners: c, normal: n }, p) {
	let pos = false,
		neg = false;
	for (let j = 0; j < c.length; j++) {
		const a = c[j],
			d = diff(c[(j + 1) % c.length], a),
			e = diff(p, a);
		const v =
			(d[1] * e[2] - d[2] * e[1]) * n[0] +
			(d[2] * e[0] - d[0] * e[2]) * n[1] +
			(d[0] * e[1] - d[1] * e[0]) * n[2];
		pos ||= v > 0;
		neg ||= v < 0;
	}
	return !(pos && neg);
}
function point(cell, r) {
	const { corners, cumulativeArea: a } = cell;
	const i = pick(a, r.next() * a.at(-1)),
		b = Math.sqrt(r.next()),
		d = b * r.next();
	return corners[0].map(
		(v, k) => (1 - b) * v + (b - d) * corners[i + 1][k] + d * corners[i + 2][k],
	);
}
it('one-link conditional variance', async () => {
	const fx = await buildReal(),
		epoch = fx.epoch(),
		t0 = performance.now();
	await fx.host.run(1, epoch, fx.d1Job(), () => false);
	const out = await produceCaustic(
		fx.scene,
		fx.host,
		2,
		epoch,
		{
			sources: fx.sources,
			shading: fx.shading,
			reflectance: fx.reflectance,
			revision: fx.revision,
			options: fx.d1Job().options,
			budget: {
				replicates: 8,
				rootsPerReplicate: Number(process.env.ROOTS ?? 1024),
				cellSizeM: 0.125,
				maxLeaves: 262144,
				cpuBytes: 4096 * 2 ** 20,
			},
			spectral: 'spectral-first',
		},
		() => false,
		{},
	);
	if (!out.candidate) throw Error(out.reason);
	const c = out.candidate,
		T = c.uStore.table;
	const built = buildCausticPublication(
		{
			readback: c.readback,
			field: c.field,
			mesh: c.mesh,
			bindings: c.bindings,
			uStore: c.uStore,
			spectralFirst: true,
		},
		{
			surface: 'stage',
			viewKey: 'v',
			width: 96,
			height: 60,
			sceneRevision: 'r',
			spectralFirst: true,
			dependencies: { lensPresent: true, roughness: 0, sizeM: 1, spectrumKey: 's', casterKey: 'c' },
			uExpectedIdentity: c.uExpectedIdentity ?? c.uStore.identity,
			expected: out.identity,
			reflectance: new Map(out.reflectance),
		},
	);
	if (!built.ok) throw Error(built.reason);
	// Ordinary D1 next-hit closure on the same endpoint support. The short
	// normal query is only used to build the guide, never to score a sample.
	const mode = process.env.FIELD ?? 'U';
	const closure = fx.host.closure(epoch, fx.sources.key)?.closure;
	const shading = new Map(fx.shading);
	function localReading(i, wo, h, pilot = false) {
		if (mode === 'paired' && !pilot) return read(i, wo);
		if (mode === 'U') return read(i, wo);
		const b = h ? closure.radiance(h) : null;
		const value = b ? dot(Y, b) * diffuseClosureScale(shading.get(h.materialId), wo).scale : 0;
		return mode === 'D1' || mode === 'paired' ? value : value + read(i, wo);
	}
	const rt = buildCausticTraceRuntime(built.publication.trace);
	const t1 = performance.now(),
		cells = new Map(c.mesh.cells.filter((l) => l.isLeaf).map((l) => [l.cellId, l]));
	const frames = new Map(c.bindings.map((b) => [b.chartKey, b]));
	const indices = new Map(T.leafIds.map((id, i) => [id, i]));
	function read(i, wo) {
		let y = 0;
		for (let j = 0; j < T.sourceIds.length; j++)
			y += dot(Y, evaluateUReceiverTable(T, i, j, wo).rgb);
		return y;
	}
	const leaves = T.leafIds.map((id, i) => {
		const l = cells.get(id),
			cell = prepareGatherCell(l, frames.get(l.chartKey));
		const p = cell.corners[0].map(
			(_, j) => cell.corners.reduce((s, v) => s + v[j], 0) / cell.corners.length,
		);
		return {
			cell,
			p,
			a: cell.cumulativeArea.at(-1),
			n: cell.normal,
			L: Math.abs(
				localReading(
					i,
					[0, 0, 1],
					mode === 'U'
						? null
						: queryOpticalScene(fx.scene, {
								kind: 'nearest',
								ray: {
									origin: p.map((x, k) => x + cell.normal[k] * 0.0001),
									direction: cell.normal.map((x) => -x),
									mip: 0,
									blockBackfaces: true,
								},
							}).hit,
					true,
				),
			),
			path: l.occurrencePath,
			group: l.occurrencePath + '/' + p.map((v) => Math.floor(v * 2)).join('/'),
		};
	});
	console.log(
		'field',
		JSON.stringify({
			seconds: (t1 - t0) / 1000,
			mode,
			setupMs: performance.now() - t1,
			leaves: leaves.length,
			events: T.events,
			nonsep: T.depositKeys.length,
			sources: T.sourceIds,
		}),
	);
	const n = Number(process.env.N ?? 65536);
	const overlap =
		mode === 'paired'
			? cluster(
					leaves.map((v, i) => ({ ...v, L: Math.abs(read(i, [0, 0, 1])) })),
					1,
				)
			: null;
	const tt = performance.now(),
		bins = process.env.BINS ? [cluster(leaves, 1), cluster(leaves, 0.5)] : null,
		tree = bins ?? (process.env.TREE ? lightTree(leaves) : null);
	if (bins)
		console.log(
			'bins',
			JSON.stringify({ sizes: bins.map((v) => [v.count, v.rows]), ms: performance.now() - tt }),
		);
	else if (tree)
		console.log(
			'tree',
			JSON.stringify({ bytes: tree.bytes, count: tree.count, ms: performance.now() - tt }),
		);
	for (const [k, [x, N]] of [
		[
			[4.70001, 1.47, 6.26],
			[1, 0, 0],
		],
		[
			[0.10001, 1.5, 4.5],
			[1, 0, 0],
		],
		[
			[6.9, 0.00001, 5.9],
			[0, 1, 0],
		],
		[
			[6.75, 3.19999, 5.04],
			[0, -1, 0],
		],
		[
			[2.9, 0.00001, 3.6],
			[0, 1, 0],
		],
		[
			[9.4, 0.00001, 4.7],
			[0, 1, 0],
		],
	].entries()) {
		const t2 = performance.now(),
			[t, b] = tangentFrame(N);
		// Intentionally offset the proposal, while evaluating the exact target at x.
		const center = x.map((v, i) => v + Number(process.env.SHIFT ?? 0) * t[i]);
		let wrong = 0,
			uncertain = 0,
			outside = 0;
		function ray(w, origin = x) {
			const q = queryOpticalScene(fx.scene, {
				kind: 'nearest',
				ray: { origin, direction: w, mip: 0, blockBackfaces: true },
			});
			if (q.status === 'uncertain') uncertain++;
			if (q.status !== 'hit') return null;
			const h = q.hit,
				id = rt.uPointResolver.resolve(h)?.leafId,
				i = indices.get(id);
			return i === undefined ? null : { i, h };
		}
		function plans() {
			if (bins) return bins.map((v) => v.at(center, N));
			if (tree) return [tree.at(center, N, 1), tree.at(center, N, 0.125)];
			const weight = leaves.map(({ p, n, a, L }) => {
				const d = diff(p, center),
					s = dot(d, d);
				return (L * a * Math.max(0, dot(N, d)) * Math.max(0, -dot(n, d))) / Math.max(1e-6, s * s);
			});
			function plan(w) {
				const tot = w.reduce((s, v) => s + v, 0);
				if (!tot) throw Error('empty');
				const pdf = Float64Array.from(w, (a) => a / tot);
				let z = 0;
				const cdf = pdf.map((v) => (z += v));
				cdf[cdf.length - 1] = 1;
				return { pdf, cdf };
			}
			const base = plan(weight);
			const stats = new Map();
			for (let j = 0; j < 256; j++) {
				const r = sampler(37, k, j),
					i = pick(base.cdf, (j + r.next()) / 256),
					l = leaves[i];
				const a = ray(unit(diff(point(l.cell, r), center)), center);
				const u = stats.get(l.group) ?? [0, 0];
				u[0]++;
				if (a?.i === i) u[1]++;
				stats.set(l.group, u);
			}
			const pilot = plan(
				weight.map((v, i) => {
					let u = stats.get(leaves[i].group);
					return u ? (v * (u[1] + 0.1)) / (u[0] + 0.2) : v * 0.5;
				}),
			);
			return [base, pilot];
		}
		const [base, pilot] = plans();
		const prep = performance.now() - t2;
		if (overlap) {
			const other = overlap.at(center, N);
			let a = 0,
				b = 0,
				c = 0;
			for (let j = 0; j < leaves.length; j++) {
				a += base.pdf(j);
				b += other.pdf(j);
				c += Math.min(base.pdf(j), other.pdf(j));
			}
			if (Math.abs(a - 1) + Math.abs(b - 1) > 1e-8) throw Error('overlap support');
			console.log('overlap', JSON.stringify({ k, a, b, c, total: 0.25 + 0.75 * c }));
		}
		if (tree)
			for (const g of [base, pilot])
				for (let t = 0; t < 1000; t++) {
					const [i, p] = g.draw((t + 0.5) / 1000);
					if (Math.abs(g.pdf(i) - p) > 1e-12) throw Error('tree pdf');
				}
		function trial(share, g, seed, m) {
			let sum = 0,
				ss = 0,
				max = 0,
				nz = 0,
				aims = 0,
				misses = 0;
			const t0 = performance.now();
			for (let j = 0; j < m; j++) {
				const r = sampler(seed, k, j);
				let w,
					idx = -1,
					target,
					density;
				if (r.next() < share) {
					if (tree) [idx, density] = g.draw(r.next());
					else idx = pick(g.cdf, r.next());
					target = point(leaves[idx].cell, r);
					w = unit(diff(target, x));
					aims++;
				} else {
					const u = r.next(),
						v = 2 * Math.PI * r.next();
					w = N.map(
						(a, l) =>
							a * Math.sqrt(1 - u) + Math.sqrt(u) * (Math.cos(v) * t[l] + Math.sin(v) * b[l]),
					);
				}
				const a = ray(w);
				if (idx >= 0 && a?.i !== idx) {
					misses++;
					if (a && dot(diff(a.h.position, target), diff(a.h.position, target)) < 1e-12) wrong++;
					continue;
				}
				if (!a) continue;
				const { i, h } = a,
					ct = dot(w, N),
					cr = -dot(w, leaves[i].n);
				if (!(cr > 0 && ct > 0)) continue;
				const [tx, bx] = tangentFrame(leaves[i].n);
				const z = localReading(i, [-dot(tx, w), -dot(bx, w), cr], h);
				const inside = contains(leaves[i].cell, h.position);
				if (!inside) {
					outside++;
					if (idx >= 0) throw Error('Invalid proposed support');
				}
				const p = ct / Math.PI,
					q =
						inside && share
							? ((tree ? (density ?? g.pdf(i)) : g.pdf[i]) * h.distance ** 2) / (cr * leaves[i].a)
							: 0;
				const s = (z * p) / ((1 - share) * p + share * q);
				if (!Number.isFinite(s)) throw Error('score');
				sum += s;
				ss += s * s;
				max = Math.max(max, Math.abs(s));
				if (s) nz++;
			}
			return { sum, ss, max, nz, aims, misses, ms: performance.now() - t0 };
		}
		const arms = [
			[0, base],
			[0.75, base],
			[0.75, pilot],
		];
		for (const [a, g] of arms) trial(a, g, 9, 512);
		const result = arms.map(() => []);
		for (let j = 0; j < 8; j++) {
			for (const i of j % 2 ? [2, 1, 0] : [0, 1, 2])
				result[i].push(trial(...arms[i], 9000 + i * 100 + j, n / 8));
		}
		console.log(
			'link',
			JSON.stringify({ k, x, n, center, prep, wrong, outside, uncertain, result }),
		);
	}
});
