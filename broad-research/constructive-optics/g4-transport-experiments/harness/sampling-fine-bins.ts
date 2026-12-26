/* Same file runs on main (MODE=main) and the WS6 branch (MODE=ws6). */
import { writeFileSync } from 'node:fs';
import { mirrorScene } from './zz-fixtures';
import { buildHall, buildExhibitionNoDielectric } from '../ws5-inventory/fixtures';
import { produceCaustic, produceCausticProgressive } from '$lib/render/g4/caustic-producer';
import { analyticCabinetFloorField } from '../ws6-measure/references';

const MODE = process.env.MODE!;
const SCENES = process.env.SCENES!.split(',');
const SEEDS = process.env.SEEDS!.split(',').map(Number);
const ROOTS = Number(process.env.ROOTS ?? 4096);
const REFS = process.env.REFONLY === '1';
const BIN = Number(process.env.BIN ?? 0.0625);

async function load(name: string) {
	const plain = (f: any) => ({
		scene: f.world.scene, host: f.host, epoch: f.epoch, d1Job: f.d1Job,
		shading: f.shading, reflectance: f.reflectance, sources: f.sources,
	});
	if (name === 'mirror') return plain(await mirrorScene());
	if (name === 'glass') return plain(await mirrorScene({ dielectric: true, noMirror: true }));
	if (name === 'lens') return plain(await mirrorScene({ dielectric: true, noMirror: true, lens: true } as any));
	if (name === 'rough') return plain(await mirrorScene({ dielectric: true, noMirror: true, lens: true, lensRough: 0.2 } as any));
	if (name === 'mixed') return plain(await mirrorScene({ dielectric: true, lens: true, twoSources: true } as any));
	if (name === 'obstructed') return plain(await mirrorScene({ occluder: true } as any));
	const f: any = name === 'hall' ? await buildHall() : await buildExhibitionNoDielectric();
	return { ...f, sources: f.d1Job().sources };
}

/** Flux per 0.25 m world bin and surface side; meshes on both branches map to the same bins. */
function footprints(candidate: any): Record<string, number> {
	const frames = new Map<string, any>();
	for (const b of candidate.bindings) frames.set(`${b.path}|${b.side}|${b.chartKey}`, b.frame);
	const bins: Record<string, number> = {};
	for (const cell of candidate.mesh.cells) {
		if (!cell.isLeaf) continue;
		const value = candidate.field.cells[cell.cellId];
		if (!value) continue;
		const v = value.combinedValues;
		const flux = (0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]) * cell.coveredAreaM2;
		if (flux === 0) continue;
		const side = cell.side === 'back' || cell.side === 1 ? 1 : 0;
		const f = frames.get(`${cell.occurrencePath}|${side}|${cell.chartKey}`)
			?? candidate.bindings.find((b: any) => b.path === cell.occurrencePath && b.chartKey === cell.chartKey)?.frame;
		if (!f) throw new Error(`no frame for ${cell.cellId}`);
		const b = cell.bounds;
		const at = (u: number, w: number, k: number) => f.origin[k] + u * f.uAxis[k] + w * f.vAxis[k];
		const axes = [0, 1, 2].map((k) => {
			const p = at(b.uMin, b.vMin, k), q = at(b.uMax, b.vMax, k);
			const lo = Math.min(p, q) / BIN, hi = Math.max(p, q) / BIN;
			if (hi - lo < 1e-4) return [[Math.floor(lo + 1e-3), 1]];
			const out: number[][] = [];
			for (let i = Math.floor(lo + 1e-6); i < hi - 1e-6; i++) out.push([i, (Math.min(hi, i + 1) - Math.max(lo, i)) / (hi - lo)]);
			return out;
		});
		for (const [x, a] of axes[0]!) for (const [y, c] of axes[1]!) for (const [z, d] of axes[2]!) {
			const key = `${cell.occurrencePath}|${side}|${x},${y},${z}`;
			bins[key] = (bins[key] ?? 0) + flux * a! * c! * d!;
		}
	}
	return bins;
}

const rows: any[] = [];
const flush = () => writeFileSync(process.env.OUT!, JSON.stringify(rows));
import { PerformanceObserver } from 'node:perf_hooks';
let gcs: { at: number; ms: number }[] = [];
new PerformanceObserver((l) => { for (const e of l.getEntries()) gcs.push({ at: performance.timeOrigin + e.startTime, ms: e.duration }); }).observe({ entryTypes: ['gc'] });
let rssPeak = 0;
const timer = setInterval(() => { rssPeak = Math.max(rssPeak, process.memoryUsage().rss); }, 50);
timer.unref();

for (const name of SCENES) for (const seed of SEEDS) {
	const f: any = await load(name);
	const td = performance.now();
	await f.host.run(1, f.epoch(), f.d1Job());
	const d1Ms = performance.now() - td;
	(globalThis as any).gc?.();
	rssPeak = 0;
	const rss0 = process.memoryUsage().rss;
	const job = (budget: any) => ({
		revision: `bench-${seed}`, sources: f.sources, reflectance: f.reflectance,
		options: f.d1Job().options, shading: f.shading,
		budget: { replicates: 8, rootsPerReplicate: ROOTS, cellSizeM: 0.125, maxLeaves: 16384, ...budget },
	});
	const stages: any[] = [];
	const t0 = performance.now();
	const cpu0 = process.cpuUsage();
	const note = async (stage: string, o: any) => {
		await new Promise((r) => setTimeout(r, 0));
		const r = o?.report;
		const at = performance.now() - t0;
		const breaches = (r?.sliceTelemetry?.breaches ?? []).map((b: any) => ({ phase: b.phase, ms: b.elapsedMs, gcMs: gcs.reduce((n, g) => n + Math.max(0, Math.min(g.at + g.ms, b.endedAtMs) - Math.max(g.at, b.startedAtMs)), 0) }));
		stages.push({
			breaches, stage, at, status: o?.status, reason: o?.reason, detail: o?.detail ?? r?.detail, roots: r?.roots,
			cellSizeM: r?.cellSizeM, timings: r?.timingsMs, slices: r?.sliceTelemetry,
			leaves: r?.memory?.receiverLeaves, ledgerPeak: r?.memory?.ledgerPeakReservedCpuBytes,
			capacityPeak: r?.memory?.capacityPeakCpuBytes, geometryBytes: r?.memory?.receiverAccountedBytes,
			flux: r?.variability?.meanFlux, fluxRelSe: r?.variability?.meanFluxRelativeSe,
			reconstruction: r?.reconstruction, labels: r?.labels, terminal: r?.terminal,
			bins: o?.status === 'published' ? footprints(o.candidate) : undefined,
		});
		console.log(name, seed, stage, at.toFixed(0), o?.status, o?.reason ?? '', o?.detail ?? r?.detail ?? '', r?.roots, r?.memory?.receiverLeaves, r?.variability?.meanFlux, r?.variability?.meanFluxRelativeSe);
	};
	const direct = async (tag: string, budget: any) => { const t = performance.now(); const o = await produceCaustic(f.scene, f.host, 2, f.epoch(), job(budget) as any, () => false); await note(tag, o); stages.at(-1).ms = performance.now() - t - 0; };
	if (REFS) await direct('reference', { rootsPerReplicate: 32768, cellSizeM: Number(process.env.REFCELL ?? 0.0625), maxLeaves: 65536 });
	else {
		const arms: [string, () => Promise<void>][] = [];
		if (MODE === 'main') arms.push(['main', async () => {
			const t = performance.now();
			await produceCausticProgressive(f.scene, f.host, 2, f.epoch(), job({ rootsPerReplicate: 4096, maxLeaves: 8192 }) as any, () => false, {
				onStage: async (s: any) => { const ms = performance.now() - t; await note(`main-${s.rootsPerReplicate * 8}`, s.outcome); stages.at(-1).ms = ms; },
			});
		}]);
		else {
			if (!process.env.ONLY) for (const [tag, rpr, cell] of [['uni12-32k', 4096, 0.125], ['uni12-128k', 16384, 0.125], ['uni6-32k', 4096, 0.0625], ['uni6-128k', 16384, 0.0625]] as const)
				arms.push([tag, () => direct(tag, { rootsPerReplicate: rpr, cellSizeM: cell, maxLeaves: cell < 0.1 ? 262144 : 16384 })]);
			arms.push(['adaptive', async () => {
				const ws6: any = await import(/* @vite-ignore */ `${process.cwd()}/src/lib/render/g4/ws6-caustic-continuation.ts`);
				const t = performance.now();
				const base = { scene: f.scene, d1: f.host, id: 3, epoch: f.epoch(), job: job({ rootsPerReplicate: 16384 }), stopped: () => false, observers: {} };
				const a = await ws6.allocateCausticProductionPlan(base);
				if (!a.ok) throw new Error(JSON.stringify(a.outcome));
				const designMs = performance.now() - t;
				const e = f.epoch();
				const o = await ws6.openCausticContinuation({ ...base, job: { ...base.job, ws6Allocation: a.allocation }, continuationId: 'c', plan: a.plan, physicalKey: 'p', realizationKey: 'r', epochKey: `${e.project}:${e.source}:${e.assets}:${e.acceptance}`, captureKey: 'k' });
				for (const m of a.plan.milestones) {
					const out = await o.continuation.runStep({ step: m.step, finalSeal: m === a.plan.milestones.at(-1), ranges: m.ranges });
					const ms = performance.now() - t;
					await note(`adaptive-m${m.step}`, out); Object.assign(stages.at(-1), { ms, designMs });
				}
				o.continuation.release('bench');
			}]);
		}
		for (let i = 0; i < arms.length; i++) { (globalThis as any).gc?.(); await arms[(i + seed) % arms.length][1](); }
	}
	const cpu = process.cpuUsage(cpu0);
	rows.push({ mode: REFS ? 'reference' : MODE, scene: name, seed, roots: ROOTS, d1Ms, totalMs: performance.now() - t0, cpuMs: (cpu.user + cpu.system) / 1000, rss0, rssPeak, stages });
	flush();
}
void analyticCabinetFloorField;
process.exit(0);
