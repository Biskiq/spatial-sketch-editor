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
	const session = new Session(); session.connect(); await session.post('Profiler.enable');
	for (const g4 of [false, true]) {
		const host = createTraceHost(fx.scene, () => ({ closure: { patches: shading.length, radiance: () => [0, 0, 0] } as any, reflectance: JSON.stringify(reflectance) }) as any);
		let kept: any = null;
		if (E.PROF && g4) await session.post('Profiler.start');
		const t = performance.now();
		const r: any = await host.run(7, fx.epoch(), { view: { key: 'eye', width: W, height: H, inverseProjection: cam.projectionMatrixInverse.elements.slice(), world: cam.matrixWorld.elements.slice() },
			sources: fx.d1Job().sources, shading, passes: [SPP], ...(g4 ? { caustic: structuredClone(built.publication.trace) } : {}) } as any, (q: any) => { kept = q; });
		const ms = performance.now() - t;
		if (E.PROF && g4) writeFileSync(`${E.PROF}.cpuprofile`, JSON.stringify((await session.post('Profiler.stop')).profile));
		const ps = r.pass ?? kept?.pass ?? kept; const G = ps?.g4;
		console.log('BENCH eye', g4, r.status, r.reason, 'ms', Math.round(ms), 'owned', ps?.owned, 'us/path', ((ms * 1000) / (ps?.stats?.paths || 1)).toFixed(1), 'paths', ps?.stats?.paths);
		if (G) { const h = createHash('sha256'); for (const k of ['ordinary', 'retainedQ', 'explicitU', 'combined']) h.update(new Uint8Array(G.channels[k].buffer));
			console.log('BENCH g4', JSON.stringify({ owned: G.ownedPixels, q: G.qualifiedPixels, ref: G.refusedPixels, disp: G.dispersivePixels, hash: h.digest('hex').slice(0, 16), sums: ['ordinary', 'retainedQ', 'explicitU'].map((k) => Math.round(G.channels[k].reduce((a: number, x: number) => a + x, 0))) }), G.labels.filter((l: string) => /unavail|missing|refus|withheld|boundary/.test(l)).join(' ')); }
	}
}, 600000);
