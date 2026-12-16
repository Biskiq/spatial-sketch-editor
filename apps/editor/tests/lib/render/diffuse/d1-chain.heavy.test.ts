/**
 * Conventional multibounce baseline on the four-room chain against the independent
 * bidirectional reference (path-tracer.ts): totals and the depth 0 / 1 / ≥ 2 split, four seeds, discretization
 * at h = 0.5 / 0.25 and the clamp versus balance reciprocal projection.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import type { DiffuseOptions } from '$lib/render/diffuse/types';
import { CHAIN_RECEIVERS, chainScene } from '../../../e2e/d1-qualification/chain';
import { LUMINANCE } from '../../../e2e/d1-qualification/depth-one';
import { bidirectionalIrradiance } from '../../../e2e/d1-qualification/path-tracer';
import { opticalWorld } from '../../../e2e/d1-qualification/world';

const SEEDS = [1, 2, 3, 4];
const PATHS = Number(process.env.D1_REFERENCE_PATHS ?? 250_000);
const T95 = 3.182; // Student t, 3 degrees of freedom

const stats = (values: number[]) => {
	const mean = values.reduce((a, b) => a + b, 0) / values.length;
	const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1));
	return { mean, half: (T95 * sd) / Math.sqrt(values.length) };
};

/**
 * Long synchronous reference and solver work starves the vitest worker's RPC
 * ("Timeout calling onTaskUpdate") on slow runners; yield between rows and at
 * the engine's own checkpoints.
 */
function yieldToWorker(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

async function d1(
	variant: Partial<DiffuseOptions>,
	scene: ReturnType<typeof chainScene>,
	world: ReturnType<typeof opticalWorld>,
) {
	const runs: DiffuseResult[] = [];
	for (const seed of SEEDS) {
		await yieldToWorker();
		const engine = new DiffuseEngine({ ...variant, seed, tolerance: 1e-4 });
		const result = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: { sky: null, lights: scene.lights, key: 'chain' },
			receivers: CHAIN_RECEIVERS.map(({ position, normal }) => ({ position, normal })),
			changes: [],
			gatherRays: 1024,
			pause: yieldToWorker,
		});
		if (result === 'cancelled') throw new Error('cancelled');
		runs.push(result);
	}
	return runs;
}

it('matches an independent multibounce path tracer through four rooms', {
	timeout: 3_600_000,
}, async () => {
	const scene = chainScene();
	const world = opticalWorld([scene.root]);
	await world.install();
	const t0 = performance.now();
	const reference: ReturnType<typeof bidirectionalIrradiance>[][] = [];
	for (const [r, { position, normal }] of CHAIN_RECEIVERS.entries()) {
		const runs: ReturnType<typeof bidirectionalIrradiance>[] = [];
		for (const seed of SEEDS) {
			await yieldToWorker();
			runs.push(
				bidirectionalIrradiance(scene.boxes, scene.lamps, position, normal, PATHS, seed * 7919 + r),
			);
		}
		reference.push(runs);
	}
	const referenceMs = performance.now() - t0;
	const ref = reference.map((runs) => ({
		depth0: stats(runs.map((d) => LUMINANCE(d[0]))),
		depth1: stats(runs.map((d) => LUMINANCE(d[1]))),
		deeper: stats(runs.map((d) => LUMINANCE(d[2]))),
		total: stats(runs.map((d) => LUMINANCE(d[0]) + LUMINANCE(d[1]) + LUMINANCE(d[2]))),
	}));
	const exposed = Math.max(...ref.map((r) => r.total.mean));
	const variants: [string, Partial<DiffuseOptions>][] = [
		['h0.5-balance', { patch: 0.5, rays: 64, maxRays: 512 }],
		['h0.5-clamp', { patch: 0.5, rays: 64, maxRays: 512, projection: 'clamp' }],
		['h0.25-balance', { patch: 0.25, rays: 64, maxRays: 512 }],
		['h0.5-balance-1024', { patch: 0.5, rays: 1024, maxRays: 1024 }],
		['h0.25-balance-256', { patch: 0.25, rays: 256, maxRays: 2048 }],
		['h0.25-balance-1024', { patch: 0.25, rays: 1024, maxRays: 1024 }],
	];
	const report: Record<string, unknown> = { paths: PATHS, referenceMs, exposed, reference: ref };
	for (const [name, variant] of variants) {
		await yieldToWorker();
		const runs = await d1(variant, scene, world);
		const per = (fn: (r: DiffuseResult, i: number) => number) =>
			CHAIN_RECEIVERS.map((_, i) => stats(runs.map((r) => fn(r, i))));
		const pick = (a: ArrayLike<number>, i: number) =>
			LUMINANCE([a[i * 3]!, a[i * 3 + 1]!, a[i * 3 + 2]!]);
		const depth0 = per((r, i) => pick(r.receivers.direct, i) + pick(r.receivers.sky, i));
		const depth1 = per((r, i) => pick(r.receivers.bounceOne, i));
		const deeper = per((r, i) => pick(r.receivers.remaining, i));
		const total = per(
			(r, i) =>
				pick(r.receivers.direct, i) +
				pick(r.receivers.sky, i) +
				pick(r.receivers.bounceOne, i) +
				pick(r.receivers.remaining, i),
		);
		// Every seed must be a finite, converged solve: a mean over seeds can hide a broken one.
		const perSeed = runs.map((r) => ({
			status: r.status,
			sweeps: r.solve.sweeps,
			bound: r.solve.bound,
			projection: r.operator.projectionMass / r.operator.rawMass,
			finite: Number.isFinite(r.operator.projectionMass) && Number.isFinite(r.solve.bound),
			buried: r.work.exchange.buried,
			removed: r.work.exchange.removed,
		}));
		const rows = CHAIN_RECEIVERS.map(({ name: receiver }, i) => ({
			receiver,
			reference: ref[i]!.total.mean,
			referenceHalf: ref[i]!.total.half / ref[i]!.total.mean,
			// Laboratory rule 2: the reference 95% half-width must be under a third of the 10% band.
			conclusive: ref[i]!.total.half / ref[i]!.total.mean < 0.1 / 3,
			d1: total[i]!.mean,
			d1Half: total[i]!.half / exposed,
			errorOfExposed: (total[i]!.mean - ref[i]!.total.mean) / exposed,
			relative: (total[i]!.mean - ref[i]!.total.mean) / ref[i]!.total.mean,
			depth0: [depth0[i]!.mean, ref[i]!.depth0.mean],
			depth1: [depth1[i]!.mean, ref[i]!.depth1.mean],
			deeper: [deeper[i]!.mean, ref[i]!.deeper.mean],
		}));
		const nrms = Math.sqrt(rows.reduce((s, r) => s + r.errorOfExposed ** 2, 0) / rows.length);
		const w = runs[0]!.work;
		report[name] = {
			nrms,
			rows,
			perSeed,
			contact: w.contact,
			patches: w.patches,
			exchangeRays: w.exchange.rays,
			refinedRows: w.refinedRows,
			sweeps: runs.map((r) => r.solve.sweeps),
			bound: runs.map((r) => r.solve.bound),
			q: runs[0]!.solve.q,
			projectionMass: runs[0]!.operator.projectionMass / runs[0]!.operator.rawMass,
			ms: Object.fromEntries(Object.entries(w.milliseconds).map(([k, v]) => [k, Math.round(v)])),
			retainedBytes: w.retainedBytes,
		};
		console.log(
			name,
			'nrms',
			(100 * nrms).toFixed(2) + '%',
			JSON.stringify(
				rows.map((r) => [
					r.receiver,
					r.reference.toPrecision(4),
					r.d1.toPrecision(4),
					(100 * r.relative).toFixed(1) + '%',
					'±' + (100 * r.referenceHalf).toFixed(1),
				]),
			),
		);
		console.log(
			name,
			'split',
			JSON.stringify(
				rows.map((r) => [
					r.receiver,
					...[r.depth0, r.depth1, r.deeper].map(
						([a, b]) => `${a.toPrecision(3)}/${b.toPrecision(3)}`,
					),
				]),
			),
		);
	}
	// Only a recording run (an explicit reference size) replaces the recorded reference.
	if (process.env.D1_REFERENCE_PATHS) {
		mkdirSync('tests/e2e/d1-qualification/evidence', { recursive: true });
		writeFileSync('tests/e2e/d1-qualification/evidence/chain.json', JSON.stringify(report, null, 1));
	}
	type Gate = {
		nrms: number;
		perSeed: { status: string; finite: boolean; buried: number; removed: number }[];
		rows: { receiver: string; errorOfExposed: number; relative: number; conclusive: boolean }[];
	};
	// Every balance variant (spatial and sampling refinement) meets the band, not one favourable configuration.
	for (const [name] of variants.filter(([name]) => name.includes('balance'))) {
		const gate = report[name] as Gate;
		for (const seed of gate.perSeed) {
			expect(seed.finite, name).toBe(true);
			expect(seed.status, name).toBe('converged');
			expect(seed.buried + seed.removed, name).toBe(0);
		}
		expect(gate.nrms, name).toBeLessThan(0.05);
		for (const r of gate.rows)
			expect(Math.abs(r.errorOfExposed), `${name} ${r.receiver}`).toBeLessThan(0.1);
		for (const r of gate.rows.filter((r) => /room[34]/.test(r.receiver) && r.conclusive))
			expect(Math.abs(r.relative), `${name} ${r.receiver}`).toBeLessThan(0.1);
	}
});
