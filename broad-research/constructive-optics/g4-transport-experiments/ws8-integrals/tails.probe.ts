// Observe final accepted forward histories on the authored exhibition.
// Retain the identity of the parent through wavelength branching.
import { it, vi } from 'vitest';
import { buildReal } from 'lab-fixture';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import { projectSpectralBundle } from '$lib/render/g4/wavelength-lanes';
import { evaluateUReceiverTable } from '$lib/render/g4/u-receiver-table';
import { buildCausticPublication, buildCausticTraceRuntime } from '$lib/render/g4/publication';
import { queryOpticalScene } from '$lib/render/optics/query';
import { PerspectiveCamera, Vector3 } from 'three';
const hook = vi.hoisted(() => ({ read: null }));
vi.mock('$lib/render/g4/forward-scattering', async (original) => {
	const t = await original();
	return {
		...t,
		scatterForwardOpaqueSpecular(...args) {
			hook.first ??= args[0].instancePath;
			return t.scatterForwardOpaqueSpecular(...args);
		},
	};
});
vi.mock('$lib/render/g4/forward-transport', async (original) => {
	const t = await original();
	return {
		...t,
		traceForwardRoot(...args) {
			hook.first = null;
			const r = t.traceForwardRoot(...args);
			hook.read?.(r);
			return r;
		},
	};
});
const Y = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
it('parent and source census', async () => {
	const fx = await buildReal(),
		epoch = fx.epoch();
	await fx.host.run(1, epoch, fx.d1Job(), () => false);
	const budget = {
		replicates: 8,
		rootsPerReplicate: Number(process.env.ROOTS ?? 16384),
		cellSizeM: 0.125,
		maxLeaves: 262144,
		cpuBytes: 4096 * 2 ** 20,
	};
	const counts = {},
		raw = new Map();
	hook.read = ({ closedRoot, rawHistory: r }) => {
		if (/pilot|design|valid/i.test(r.measurementEpoch)) return;
		counts[r.sourceId] = (counts[r.sourceId] ?? 0) + 1;
		if (!closedRoot?.deposits.length) return;
		const hits = new Map();
		for (const d of closedRoot.deposits) {
			if (!/wall|gallery-ground-floor/.test(d.address.occurrencePath)) continue;
			let u = d.historyId,
				events = [];
			while (u !== null) {
				const e = r.descendants[Number(u.slice(1))];
				if (e.event !== 'launch') events.unshift(e.event);
				u = e.parentHistoryId;
			}
			const label =
				r.sourceId +
				' ' +
				events.join('/') +
				(events.join('/') === 'transmission/specular' ? ' ' + (hook.first ?? 'solid') : '');
			let h = hits.get(d.leafId);
			if (!h) {
				h = { label, position: d.address.position, value: 0, lanes: 0 };
				hits.set(d.leafId, h);
			}
			if (label !== h.label) h.label = 'mixed ' + r.sourceId;
			h.value += Y(projectSpectralBundle(d.payload));
			h.lanes++;
		}
		for (const [id, h] of hits) {
			let a = raw.get(id);
			if (!a) {
				a = [];
				raw.set(id, a);
			}
			a.push({ ...h, rep: r.replicateId, ordinal: r.ordinal });
		}
	};
	const out = await produceCaustic(
		fx.scene,
		fx.host,
		2,
		epoch,
		{
			sources: fx.sources,
			shading: fx.shading,
			reflectance: fx.reflectance,
			revision: fx.revision + (process.env.TAG ?? ''),
			options: fx.d1Job().options,
			budget,
			spectral: 'spectral-first',
		},
		() => false,
		{},
	);
	hook.read = null;
	const c = out.candidate;
	if (!c) throw Error(out.reason + ' ' + out.detail);
	const T = c.uStore.table;
	console.log(
		'counts',
		JSON.stringify({
			counts,
			roots: out.report?.roots,
			leaves: T.leafIds.length,
			sinks: T.events,
			keys: raw.size,
		}),
	);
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
	const rt = buildCausticTraceRuntime(built.publication.trace);
	const W = 480,
		H = 300,
		cam = new PerspectiveCamera(58, W / H, 0.05, 100);
	cam.position.set(7.9, 1.65, 7.8);
	cam.lookAt(6.2, 1, 4.35);
	cam.updateMatrixWorld(true);
	const pix = [],
		tab = new Map(T.leafIds.map((id, i) => [id, i]));
	const rank = new Map();
	for (let p = 0; p < W * H; p++) {
		const d = new Vector3(
			(((p % W) + 0.5) * 2) / W - 1,
			1 - ((Math.floor(p / W) + 0.5) * 2) / H,
			0.5,
		)
			.unproject(cam)
			.sub(cam.position)
			.normalize()
			.toArray();
		const h = queryOpticalScene(fx.scene, {
			kind: 'nearest',
			ray: { origin: cam.position.toArray(), direction: d, mip: 0 },
		}).hit;
		if (!h || !h.instancePath.includes('"wall"')) continue;
		const id = rt.uPointResolver.resolve(h)?.leafId,
			i = tab.get(id);
		if (i === undefined) continue;
		if (!rank.has(id)) {
			const light = T.sourceIds
				.map((s, j) => [s, Y(evaluateUReceiverTable(T, i, j, [0, 0, 1]).rgb)])
				.sort((a, b) => b[1] - a[1]);
			rank.set(id, {
				id,
				path: h.instancePath,
				light,
				y: light.reduce((s, a) => s + a[1], 0),
				p: [],
				near: new Set(),
			});
		}
		pix[p] = rank.get(id);
		pix[p].p.push(p);
	}
	const sorted = [];
	for (const o of rank.values()) {
		for (const p of o.p)
			for (const i of [p - 1, p + 1, p + W, p - W]) {
				if (pix[i] && pix[i] !== o && pix[i].path === o.path) o.near.add(pix[i]);
			}
		if (o.near.size < 3 || o.p.length < 4) continue;
		const n = [...o.near].map((a) => a.y).sort((a, b) => a - b);
		const med = n[n.length >> 1],
			delta = o.y - med;
		const p = o.p[o.p.length >> 1],
			roots = raw.get(o.id) ?? [];
		const peak = roots.toSorted((a, b) => b.value - a.value)[0];
		sorted.push({
			xy: [p % W, Math.floor(p / W)],
			size: o.p.length,
			y: o.y,
			delta,
			med,
			src: o.light.slice(0, 2),
			n: roots.length,
			peak,
		});
	}
	sorted.sort((a, b) => b.delta - a.delta);
	console.log(
		'peaks',
		JSON.stringify({
			tiles: rank.size,
			eligible: sorted.length,
			top: sorted.slice(0, 12),
			interior: sorted.filter((a) => a.med > 0 && a.size >= 12 && a.y > 1.25 * a.med).slice(0, 14),
		}),
	);
	for (const name of ['visible-wall', 'all-wall', 'floor']) {
		let sum = 0,
			cells = 0;
		const a = {};
		for (const cell of c.mesh.cells) {
			if (!cell.isLeaf) continue;
			const wall = cell.occurrencePath.includes('"wall"');
			if (
				name === 'floor'
					? !cell.occurrencePath.includes('gallery-ground-floor')
					: !wall || (name === 'visible-wall' && !rank.has(cell.cellId))
			)
				continue;
			cells++;
			for (const r of raw.get(cell.cellId) ?? []) {
				const v = r.value ** 2 / cell.coveredAreaM2;
				const q = (a[r.label] ??= [0, 0, 0]);
				q[0]++;
				q[1] += v;
				q[2] = Math.max(q[2], v);
				sum += v;
			}
		}
		console.log(
			'tail',
			JSON.stringify({
				name,
				cells,
				sum,
				top: Object.entries(a)
					.sort((a, b) => b[1][1] - a[1][1])
					.slice(0, 10),
			}),
		);
	}
});
