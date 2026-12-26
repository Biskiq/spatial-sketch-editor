import { it } from 'vitest';
import { Session } from 'node:inspector/promises';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as F from './ws5-inventory/zz-fixtures';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import { allocateCausticProductionPlan } from '$lib/render/g4/ws6-caustic-continuation';
import { plainDataAccountedBytes as pb } from '$lib/render/g4/receiver-coverage';
import { createOpticalCapacity } from '$lib/render/optics/capacity';

const E = process.env;
it('bench', async () => {
	const build = { hall: F.buildHall, full: F.buildExhibitionFull, cabinet: F.buildCabinet }[E.SCENE ?? 'hall']!;
	const fx = await build();
	// The fixture passes a metal's base colour as diffuse albedo; production multiplies by (1 - metalness).
	const metal = new Map<string, number>([...fx.shading].map(([id, v]: any) => [id, v.metalness ?? 0]));
	const fixed = (id: string, rho: any) => rho.map((v: number) => v * (1 - (metal.get(id) ?? 0)));
	const shading = [...fx.shading].map(([id, v]: any) => [id, { ...v, rho: fixed(id, v.rho) }]);
	const reflectance = [...fx.reflectance].map(([id, v]: any) => [id, { ...v, rho: fixed(id, v.rho) }]);
	const t0 = performance.now();
	const d1 = await fx.host.run(1, fx.epoch(), { ...fx.d1Job(), reflectance } as any, () => false);
	const d1Ms = performance.now() - t0;
	const session = new Session();
	session.connect();
	await session.post('Profiler.enable');
	const job = {
		sources: fx.d1Job().sources,
		shading,
		reflectance,
		revision: fx.revision,
		options: fx.d1Job().options,
		budget: { replicates: Number(E.REPS ?? 4), rootsPerReplicate: Number(E.ROOTS ?? 4096), cellSizeM: Number(E.CELL ?? 0.5), maxLeaves: Number(E.LEAVES ?? 131072), cpuBytes: 1024 * 2 ** 20 },
	};
	for (const spectral of (E.MODES ?? 'rgb-control,spectral-first').split(',')) {
		const capacity = createOpticalCapacity({ gpu: 64 * 2 ** 20, cpu: 1024 * 2 ** 20 });
		if (E.PROF) await session.post('Profiler.start');
		if (E.PROF) (function zzMarker() { (globalThis as any).__p0 = performance.timeOrigin + performance.now(); const t = performance.now(); while (performance.now() - t < 40); })();
		const t = performance.now();
		const out: any = E.ALLOC ? await (async () => { const a: any = await allocateCausticProductionPlan({ scene: fx.scene, d1: fx.host, id: 2, epoch: fx.epoch(), job: { ...job, spectral } as any, capacity, stopped: () => false } as any); console.log('BENCH PLAN', createHash('sha256').update(JSON.stringify([a.plan, a.guideKey])).digest('hex').slice(0, 16)); console.log('BENCH ALLOC', a.ok, a.outcome?.reason, a.outcome?.report?.detail); return { report: { sliceTelemetry: a.allocation?.sliceTelemetry, timingsMs: a.allocation?.timingsMs } }; })() : await produceCaustic(fx.scene, fx.host, 2, fx.epoch(), { ...job, spectral } as any, () => false, { capacity });
		const ms = performance.now() - t;
		if (E.PROF) {
			const { profile } = await session.post('Profiler.stop');
			writeFileSync(`${E.PROF}-${spectral}.cpuprofile`, JSON.stringify(profile));
		}
		const lit = (globalThis as any).LIT ?? {};
		for (const [k, v] of Object.entries(lit) as any) console.log('BENCH LIT', k.slice(0, 90), JSON.stringify(v.filter((_: any, i: number) => ((i + 1) & i) === 0 || i === v.length - 1)));
		(globalThis as any).LIT = {};
		const r = out.report;
		if (E.PROF) { const off = -(globalThis as any).__p0;
			const t = out.report?.sliceTelemetry ?? out.sliceTelemetry; console.log('BENCH SLICES', t?.longestUnitMs, t?.watchdogBreaches);
			writeFileSync(E.PROF + '-slices.json', JSON.stringify({ off, breaches: t?.breaches ?? [] })); }
		if (E.HASH && out.candidate) { const h = (v: any) => createHash('sha256').update(JSON.stringify(v, (_k, x) => ArrayBuffer.isView(x) ? [...(x as any)] : x)).digest('hex').slice(0, 16);
			const { cells, ...rest } = out.candidate.field; console.log('BENCH HASH', E.SCENE, spectral, h(cells), h(rest), h(out.candidate.readback)); }
		if (E.BYTES && out.candidate) { const c = out.candidate; const o: any = {}; for (const k of Object.keys(c)) try { o[k] = +(pb(c[k]) / 2 ** 20).toFixed(2); } catch { o[k] = '?'; }
			const f: any = {}; for (const k of Object.keys(c.field)) f[k] = +(pb(c.field[k]) / 2 ** 20).toFixed(2);
			const id = c.field.cellIds[1000]; const cell = c.field.cells[id]; const nz = Object.values(c.field.cells).filter((x: any) => x.combinedValues.some((v: number) => v !== 0)).length;
			console.log('BENCH BYTES', JSON.stringify(o), JSON.stringify(f), 'nonzero', nz, JSON.stringify(cell)); console.log('BENCH STAT', capacity.stats().peak.cpu / 2 ** 20); }
		console.log('BENCH ' + JSON.stringify({ scene: E.SCENE, spectral, d1: d1.status, d1Ms: Math.round(d1Ms), status: out.status, reason: out.reason, ms: Math.round(ms), t: Object.fromEntries(Object.entries(r.timingsMs ?? {}).map(([k, v]) => [k, Math.round(v as number)])), roots: r.roots, cells: r.memory?.receiverLeaves, peakMiB: +(capacity.stats().peak.cpu / 2 ** 20).toFixed(1), mem: r.memory && { u: [r.memory.uStoreEntries, r.memory.uStoreEvents, r.memory.uStoreBytes, r.memory.uStoreWithheldReason], store: r.memory.storeMomentBytes, live: r.memory.ledgerPeakLiveCpuBytes, res: r.memory.ledgerPeakReservedCpuBytes }, detail: r.detail }));
	}
}, 600000);
