import { it } from 'vitest';
import { Session } from 'node:inspector/promises';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as F from './ws5-inventory/zz-fixtures';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import { allocateCausticProductionPlan } from '$lib/render/g4/ws6-caustic-continuation';
import { createTraceHost } from '$lib/render/transport/host';
import { buildCausticPublication } from '$lib/render/g4/publication';
import { PerspectiveCamera } from 'three';
import { plainDataAccountedBytes as pb } from '$lib/render/g4/receiver-coverage';
import { createOpticalCapacity } from '$lib/render/optics/capacity';

const E = process.env;
it('eye', async () => {
	const build = { hall: F.buildHall, full: F.buildExhibitionFull, cabinet: F.buildCabinet }[E.SCENE ?? 'hall']!;
	const fx = await build();
	// The fixture passes a metal's base colour as diffuse albedo; production multiplies by (1 - metalness).
	const metal = new Map<string, number>([...fx.shading].map(([id, v]: any) => [id, v.metalness ?? 0]));
	const fixed = (id: string, rho: any) => rho.map((v: number) => v * (1 - (metal.get(id) ?? 0)));
	const shading = [...fx.shading].map(([id, v]: any) => [id, { ...v, rho: fixed(id, v.rho) }]);
	const reflectance = [...fx.reflectance].map(([id, v]: any) => [id, { ...v, rho: fixed(id, v.rho) }]);
	await fx.host.run(1, fx.epoch(), { ...fx.d1Job(), reflectance } as any, () => false);
	const job = { sources: fx.d1Job().sources, shading, reflectance, revision: fx.revision, options: fx.d1Job().options,
		budget: { replicates: 8, rootsPerReplicate: Number(E.ROOTS ?? 1024), cellSizeM: Number(E.CELL ?? 0.25), maxLeaves: 131072, cpuBytes: 1024 * 2 ** 20 } };
	const out: any = await produceCaustic(fx.scene, fx.host, 2, fx.epoch(), { ...job, spectral: 'spectral-first' } as any, () => false, {});
	console.log('BENCH', out.status, out.reason, out.report?.cellSizeM);
	const c = out.candidate;
	const built: any = buildCausticPublication({ readback: c.readback, field: c.field, mesh: c.mesh, bindings: c.bindings, uStore: c.uStore, spectralFirst: true } as any, {
		surface: 'stage', viewKey: 'v', width: 96, height: 60, sceneRevision: 'r', spectralFirst: true,
		dependencies: { lensPresent: true, roughness: 0, sizeM: 1, spectrumKey: 's', casterKey: 'c' },
		uExpectedIdentity: c.uExpectedIdentity ?? c.uStore?.identity, expected: out.identity, reflectance: new Map(out.reflectance) } as any);
	console.log('BENCH pub', built.ok, built.reason);
	{ const inT = new Set(c.uStore?.table?.leafIds ?? []); const by: any = {}; let all = 0; const sizes: any = {};
		const mat = new Map(c.bindings.map((b: any) => [b.chartKey, b]));
		for (const q of c.mesh.cells) { if (!q.isLeaf) continue; all++; const w = +(q.bounds.uMax - q.bounds.uMin).toFixed(4); sizes[w] = (sizes[w] ?? 0) + 1; if (inT.has(q.cellId)) continue; const b: any = mat.get(q.chartKey); const k = q.occurrencePath.slice(-50) + ' ' + q.cellId.replace(/[0-9]+/g, '#') + ' ' + JSON.stringify(b?.materialId ?? b?.materialKey ?? null); by[k] = (by[k] ?? 0) + 1; }
		console.log('BENCH leaves', all, 'table', inT.size, 'missing', JSON.stringify(by), JSON.stringify(Object.entries(sizes).sort((a: any, b: any) => b[1] - a[1]).slice(0, 8)), out.report?.roots, JSON.stringify(out.report?.reconstruction ?? null).slice(0, 700)); }
	const W = Number(E.W ?? 96), H = Number(E.H ?? 60), SPP = Number(E.SPP ?? 4);
	const cam = new PerspectiveCamera(58, W / H, 0.05, 100);
	const p = (E.CAM ?? '7.9,1.65,7.8,7.4642,1.4834,6.9155').split(',').map(Number);
	cam.position.set(p[0]!, p[1]!, p[2]!); cam.lookAt(p[3]!, p[4]!, p[5]!); cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
	{ const { buildCausticTraceRuntime } = await import('$lib/render/g4/publication'); const { queryOpticalScene } = await import('$lib/render/optics/query'); const { Vector3 } = await import('three');
		const rt: any = buildCausticTraceRuntime(structuredClone(built.publication.trace)); const tally: any = {}; const sh = new Map(shading as any);
		for (let y = 1; y < 20; y++) for (let x = 1; x < 32; x++) { const v = new Vector3(x / 16 - 1, 1 - y / 10, 0.5).unproject(cam).sub(cam.position).normalize();
			const r: any = queryOpticalScene(fx.scene, { kind: 'nearest', ray: { origin: cam.position.toArray(), direction: v.toArray(), mip: 0 } } as any);
			let k = r.status; if (r.status === 'hit') { const q = rt.provider.query(r.hit); const pt = rt.uPointResolver?.resolve(r.hit); const s: any = sh.get(r.hit.materialId);
				k = [r.hit.mediumInterface.kind, q.ok ? 'Q' : q.reason, pt ? 'pt' : 'nopt', 'm' + s?.metalness, 'r' + s?.roughness, 'f' + s?.f0?.[0]].join(' '); if (!pt || !q.ok) k += ' ' + r.hit.instancePath.slice(-40); }
			tally[k] = (tally[k] ?? 0) + 1; }
		for (const [k, n] of Object.entries(tally).sort((a: any, b: any) => b[1] - a[1]).slice(0, 16)) console.log('BENCH hit', n, k); console.log('BENCH u', c.uStore?.entries.length, c.uStore?.table?.leafIds.length); }

	{ const { buildCausticTraceRuntime } = await import('$lib/render/g4/publication'); const { traceEyePathSample } = await import('$lib/render/g4/eye-transport'); const { sampler } = await import('$lib/render/transport/random'); const { Vector3 } = await import('three');
	const rt: any = buildCausticTraceRuntime(structuredClone(built.publication.trace)); const tally: any = {}, ex: any = {}; let n = 0; const px = new Map<string, Set<number>>();
	const sh = new Map(shading as any); const spp = Number(E.SPP ?? 16);
	let last: any = null; const resolver = (hit: any) => { const p = rt.uPointResolver.resolve(hit); if (!p || !p) last = { hit, p, bad: true }; else if (!last?.bad) last = { hit, p }; return p; };
	for (let i = 0; i < W * H; i++) for (let s = 0; s < spp; s++) { const rng = sampler(1, i, s);
		const v = new Vector3((((i % W) + rng.next()) / W) * 2 - 1, 1 - ((Math.floor(i / W) + rng.next()) / H) * 2, 0.5).unproject(cam).sub(cam.position).normalize();
		last = null; const r: any = traceEyePathSample({ ctx: { scene: fx.scene, shading: sh, fog: [], medium: null }, origin: cam.position.toArray(), direction: v.toArray(), sampler: rng, pixelOwner: 'x', pathTag: 'x', stratum: s, rotation: 0.3, qProvider: rt.provider, uStore: rt.uStore, uPointResolver: resolver, uExpectedIdentity: c.uExpectedIdentity ?? c.uStore?.identity } as any);
		n++; if (r.qualified) continue;
		const h = last?.hit; const un = (r.labels ?? []).filter((l: string) => /unavail|missing|leak|refus/.test(l)).join(',');
		const k = r.termination.reason + ' | ' + un + ' | ' + (h?.instancePath ?? '-').slice(-46) + ' | ' + (h?.normal ?? []).map((x: number) => Math.round(x)).join('') + ' ' + h?.side + ' pt' + !!last?.p;
		tally[k] = (tally[k] ?? 0) + 1; (ex[k] ??= []).length < 3 && ex[k].push([h?.position?.map((x: number) => +x.toFixed(5)), last?.p?.leafId, r.termination.path ?? r.termination.instancePath]); if (!px.has(k)) px.set(k, new Set()); px.get(k)!.add(i); }
	console.log('BENCH paths', n, 'pixels', W * H);
	for (const [k, m] of Object.entries(tally).sort((a: any, b: any) => b[1] - a[1]).slice(0, 40)) console.log('BENCH ref', m, px.get(k)!.size, k, JSON.stringify(ex[k])); }
}, 900000);
