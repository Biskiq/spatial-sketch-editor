import { it } from 'vitest';
import { writeFileSync } from 'node:fs';
import * as F from './ws5-inventory/fixtures';
import { uniformSky } from '../diffuse/fixtures';
import { allocateCausticProductionPlan } from '$lib/render/g4/ws6-caustic-continuation';
import { createOpticalCapacity } from '$lib/render/optics/capacity';

/** Traces ROOTS budgeted paths for each source of the gallery and writes down where each one lands; with MESH also the base cells. */
it('paths of the gallery', async () => {
	const g = globalThis as any;
	if (process.env.MOVE) g.ZZ_MOVED = { moved: { id: process.env.MOVE, by: [0.5, 0, 0] } };
	const fx = await F.buildExhibitionFull(true);
	// The three fixtures of the gallery, a uniform sky, and the sun of the headless scene.
	const lamp = (key: string, position: number[]) => ({ kind: 'point', key, position, intensity: [160, 112, 62], range: 10, decay: 2, shadow: true });
	const base = fx.d1Job();
	const sources: any = { key: 'sun+sky+lamps', sky: uniformSky(1), lights: [...base.sources.lights,
		lamp('west', [2.3, 2.9, 7.2]), lamp('centre', [7, 2.9, 6.8]), lamp('east', [11.6, 2.9, 2.4])] };
	const d1 = await fx.host.run(1, fx.epoch(), { ...base, sources } as any, () => false);
	const log: Record<string, unknown[]> = {};
	let done = 0;
	g.ZZ_SOURCE = (id: string) => { g.ZZ_LOG = log[id] = []; };
	let stop = false;
	g.ZZ_DONE = () => { done += 1; if (done === 6 && !process.env.MESH) stop = true; };
	g.ZZ_MESH = (mesh: any) => { if (!process.env.MESH || stop) return; stop = true; writeFileSync(process.env.MESH, JSON.stringify(mesh.cells.filter((c: any) => c.isLeaf).map((c: any) => [c.chartKey, c.chart.chartId ?? '', c.bounds.uMin, c.bounds.vMin, c.bounds.uMax, c.bounds.vMax, c.coveredAreaM2, c.depth]))); };
	const out: any = await allocateCausticProductionPlan({
		scene: fx.scene, d1: fx.host, id: 2, epoch: fx.epoch(), stopped: () => stop,
		capacity: createOpticalCapacity({ gpu: 64 * 2 ** 20, cpu: 3000 * 2 ** 20 }),
		job: { sources, shading: fx.shading, reflectance: fx.reflectance, revision: fx.revision, options: base.options,
			budget: { replicates: 8, rootsPerReplicate: 16384, cellSizeM: 0.125, maxLeaves: 131072, cpuBytes: 3000 * 2 ** 20, pathBudgets: true }, designEpochTag: process.env.TAG ?? '' },
	} as any);
	console.log('BENCH', d1.status, 'sources traced', done, out.ok, out.outcome?.reason ?? out.outcome?.status, JSON.stringify(out.outcome?.report?.detail ?? null));
	writeFileSync(process.env.RAW!, JSON.stringify(log));
}, 900000);
