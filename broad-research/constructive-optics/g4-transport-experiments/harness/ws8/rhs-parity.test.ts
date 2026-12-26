import { it, vi } from 'vitest';
vi.mock('$lib/render/g4/caustic-rhs', async (orig) => {
	const now: any = await orig();
	const old: any = await import('$lib/render/g4/zz-rhs-old');
	return { ...now, buildCausticQOnlyRhsCooperative: async (...a: any[]) => {
		const t0 = performance.now(); const x = await old.buildCausticQOnlyRhsCooperative(...a);
		const t1 = performance.now(); const y = await now.buildCausticQOnlyRhsCooperative(...a); const t2 = performance.now();
		const worst: any = {};
		for (const k of ['rhs', 'incident', 'naiveProduct']) { let max = 0, d = 0; for (let i = 0; i < x[k].length; i++) { max = Math.max(max, Math.abs(x[k][i])); d = Math.max(d, Math.abs(x[k][i] - y[k][i])); } worst[k] = [max, d / max]; }
		console.log('BENCH RHS', x.ok, y.ok, x.reason, y.reason, JSON.stringify(worst), JSON.stringify(x.provenance.labels), JSON.stringify(y.provenance.labels), 'ms', Math.round(t1 - t0), Math.round(t2 - t1));
		return y;
	} };
});
import { Session } from 'node:inspector/promises';
import { writeFileSync } from 'node:fs';
import * as F from './ws5-inventory/zz-fixtures';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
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
	const capacity = createOpticalCapacity({ gpu: 64 * 2 ** 20, cpu: 1024 * 2 ** 20 });
	const job = {
		sources: fx.d1Job().sources,
		shading,
		reflectance,
		revision: fx.revision,
		options: fx.d1Job().options,
		budget: { replicates: 4, rootsPerReplicate: Number(E.ROOTS ?? 4096), cellSizeM: Number(E.CELL ?? 0.5), maxLeaves: 65536, cpuBytes: 1024 * 2 ** 20 },
	};
	for (const spectral of (E.MODES ?? 'rgb-control,spectral-first').split(',')) {
		if (E.PROF) await session.post('Profiler.start');
		const t = performance.now();
		const out: any = await produceCaustic(fx.scene, fx.host, 2, fx.epoch(), { ...job, spectral } as any, () => false, { capacity });
		const ms = performance.now() - t;
		if (E.PROF) {
			const { profile } = await session.post('Profiler.stop');
			writeFileSync(`${E.PROF}-${spectral}.cpuprofile`, JSON.stringify(profile));
		}
		const r = out.report;
		console.log('BENCH ' + JSON.stringify({ scene: E.SCENE, spectral, d1: d1.status, d1Ms: Math.round(d1Ms), status: out.status, reason: out.reason, ms: Math.round(ms), t: Object.fromEntries(Object.entries(r.timingsMs ?? {}).map(([k, v]) => [k, Math.round(v as number)])), roots: r.roots, cells: r.receiverLeaves, mem: r.memory && { u: [r.memory.uStoreEntries, r.memory.uStoreEvents, r.memory.uStoreBytes, r.memory.uStoreWithheldReason], store: r.memory.storeMomentBytes, live: r.memory.ledgerPeakLiveCpuBytes, res: r.memory.ledgerPeakReservedCpuBytes }, detail: r.detail }));
	}
}, 600000);
