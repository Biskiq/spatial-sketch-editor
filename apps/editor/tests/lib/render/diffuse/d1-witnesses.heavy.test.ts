/**
 * Remaining L0 witnesses: an independent coloured source (linearity and its own
 * remote reference), mixed patch areas in a white furnace, and the solver
 * experiments (sweeps versus CG, clamp versus balance) at matched tolerance.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { BoxGeometry, Mesh } from 'three';
import { expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import type { DiffuseOptions, DiffuseSources } from '$lib/render/diffuse/types';
import { CHAIN_RECEIVERS, chainScene } from '../../../e2e/d1-qualification/chain';
import { LUMINANCE } from '../../../e2e/d1-qualification/depth-one';
import { group, lambert, sealedRoom } from '../../../e2e/d1-qualification/fixtures';
import { bidirectionalIrradiance } from '../../../e2e/d1-qualification/path-tracer';
import { opticalWorld } from '../../../e2e/d1-qualification/world';
import { FLOOR } from '../../../e2e/d1-qualification/chain';

const report: Record<string, unknown> = {};
const receivers = CHAIN_RECEIVERS.map(({ position, normal }) => ({ position, normal }));

/**
 * Long synchronous reference and solver work starves the vitest worker's RPC
 * ("Timeout calling onTaskUpdate") on slow runners; yield between rows and at
 * the engine's own checkpoints.
 */
function yieldToWorker(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

async function solveChain(
	world: ReturnType<typeof opticalWorld>,
	sources: DiffuseSources,
	options: Partial<DiffuseOptions> = {},
) {
	const result = await new DiffuseEngine({ tolerance: 1e-5, ...options }).update(world.scene, {
		reflectance: world.reflectance(),
		sources,
		receivers,
		changes: [],
		gatherRays: 1024,
		pause: yieldToWorker,
	});
	if (result === 'cancelled') throw new Error('cancelled');
	return result;
}
const total = (r: DiffuseResult, i: number) => {
	const c = r.receivers;
	return [0, 1, 2].map(
		(k) =>
			c.direct[i * 3 + k]! + c.sky[i * 3 + k]! + c.bounceOne[i * 3 + k]! + c.remaining[i * 3 + k]!,
	);
};

it('keeps an independent coloured source linear and matches its remote reference', {
	timeout: 1_800_000,
}, async () => {
	const scene = chainScene({ redLamp: true });
	const world = opticalWorld([scene.root]);
	await world.install();
	const [warm, red] = scene.lights;
	const both = await solveChain(world, { sky: null, lights: [warm!, red!], key: 'both' });
	const warmOnly = await solveChain(world, { sky: null, lights: [warm!], key: 'warm' });
	const redOnly = await solveChain(world, { sky: null, lights: [red!], key: 'red' });
	let peak = 0;
	let worst = 0;
	CHAIN_RECEIVERS.forEach((_, i) => {
		const a = total(both, i);
		const b = total(warmOnly, i).map((v, k) => v + total(redOnly, i)[k]!);
		for (let k = 0; k < 3; k++) {
			peak = Math.max(peak, a[k]!);
			worst = Math.max(worst, Math.abs(a[k]! - b[k]!));
		}
	});
	expect(worst / peak).toBeLessThan(1e-4);
	// The red lamp lights room 4; its light reaches room 1 through three doors.
	const rows = await Promise.all(
		CHAIN_RECEIVERS.map(async ({ name, position, normal }, i) => {
			const runs: ReturnType<typeof bidirectionalIrradiance>[] = [];
			for (const seed of [1, 2, 3, 4]) {
				await yieldToWorker();
				runs.push(
					bidirectionalIrradiance(
						scene.boxes,
						[scene.lamps[1]!],
						position,
						normal,
						100_000,
						seed * 104729 + i,
					),
				);
			}
			const ref = runs.map((d) => [0, 1, 2].map((k) => d[0][k]! + d[1][k]! + d[2][k]!));
		const mean = [0, 1, 2].map((k) => ref.reduce((s, r) => s + r[k]!, 0) / 4);
		const lum = ref.map(LUMINANCE);
		const m = LUMINANCE(mean);
		const sd = Math.sqrt(lum.reduce((s, v) => s + (v - m) ** 2, 0) / 3);
			const d1 = total(redOnly, i);
			return {
				name,
				reference: mean,
				referenceHalf: (3.182 * sd) / 2 / m,
				d1,
				relative: (LUMINANCE(d1) - m) / m,
				redOverGreen: [d1[0]! / d1[1]!, mean[0]! / mean[1]!],
			};
		}),
	);
	report.colouredSource = { linearity: worst / peak, rows };
	console.log(
		'red',
		JSON.stringify(
			rows.map((r) => [
				r.name,
				(100 * r.relative).toFixed(1) + '%',
				'±' + (100 * r.referenceHalf).toFixed(1),
				r.redOverGreen.map((v) => v.toFixed(2)),
			]),
		),
	);
	for (const r of rows.filter((r) => /room[34]/.test(r.name)))
		expect(Math.abs(r.relative), r.name).toBeLessThan(0.1);
});

it('changes remote light with the reference sign after repainting the first floor', {
	timeout: 1_800_000,
}, async () => {
	const DARK: [number, number, number] = [0.12, 0.12, 0.12];
	const scene = chainScene();
	const world = opticalWorld([scene.root]);
	await world.install();
	const engine = new DiffuseEngine({ tolerance: 1e-5 });
	const sources = { sky: null, lights: scene.lights, key: 'warm' };
	const before = (await engine.update(world.scene, {
		reflectance: world.reflectance(),
		sources,
		receivers,
		changes: world.take(),
		gatherRays: 1024,
		pause: yieldToWorker,
	})) as DiffuseResult;
	const floor = scene.root.children.find((o) => o.name.startsWith('floor1:')) as Mesh;
	floor.material = lambert(DARK);
	await world.install();
	const after = (await engine.update(world.scene, {
		reflectance: world.reflectance(),
		sources,
		receivers,
		changes: world.take(),
		gatherRays: 1024,
		pause: yieldToWorker,
	})) as DiffuseResult;
	expect(after.work.exchange.rays).toBe(0);
	const dark = chainScene({ albedo: (_, kind) => (kind === 'floor1' ? DARK : undefined) });
	const rows = await Promise.all(
		CHAIN_RECEIVERS.map(async ({ name, position, normal }, i) => {
			const ref = async (boxes: typeof scene.boxes) => {
				const values: number[] = [];
				for (const seed of [1, 2, 3, 4]) {
					await yieldToWorker();
					const d = bidirectionalIrradiance(
						boxes,
						scene.lamps,
						position,
						normal,
						60_000,
						seed * 15485863 + i,
					);
					values.push(LUMINANCE([0, 1, 2].map((k) => d[0][k]! + d[1][k]! + d[2][k]!)));
				}
				return values;
			};
			const a = await ref(scene.boxes);
			const b = await ref(dark.boxes);
			const deltas = a.map((v, k) => b[k]! - v);
			const mean = deltas.reduce((s, v) => s + v, 0) / 4;
			const sd = Math.sqrt(deltas.reduce((s, v) => s + (v - mean) ** 2, 0) / 3);
			const d1 = LUMINANCE(total(after, i)) - LUMINANCE(total(before, i));
			return {
				name,
				reference: mean,
				referenceHalf: (3.182 * sd) / 2,
				d1,
				relative: (d1 - mean) / Math.abs(mean),
			};
		}),
	);
	report.repaint = { floor: FLOOR, dark: DARK, rows };
	console.log(
		'repaint',
		JSON.stringify(
			rows.map((r) => [
				r.name,
				r.reference.toPrecision(3),
				r.d1.toPrecision(3),
				(100 * r.relative).toFixed(1) + '%',
			]),
		),
	);
	for (const r of rows) {
		expect(Math.sign(r.d1), r.name).toBe(Math.sign(r.reference));
		expect(Math.abs(r.d1 - r.reference), r.name).toBeLessThan(
			0.1 * Math.abs(r.reference) + r.referenceHalf,
		);
	}
});

it('closes the furnace with mixed patch areas and records the reciprocal projections', {
	timeout: 600_000,
}, async () => {
	const rho = 0.82;
	const material = lambert(rho);
	const room = sealedRoom([4, 3, 5], lambert(rho));
	const plinth = new Mesh(new BoxGeometry(1.2, 0.9, 0.6), material);
	plinth.position.set(1.2, 0.45, 1.5);
	const cube = new Mesh(new BoxGeometry(0.15, 0.15, 0.15), material);
	cube.position.set(2.8, 1.4, 3.1);
	const slab = new Mesh(new BoxGeometry(2.2, 0.04, 0.9), material);
	slab.position.set(2.5, 2.2, 3.6);
	const world = opticalWorld([group(room, plinth, cube, slab)]);
	await world.install();
	const rows: Record<string, unknown>[] = [];
	for (const projection of ['balance', 'clamp'] as const)
		for (const rays of [64, 256, 1024]) {
			await yieldToWorker();
			const result = (await new DiffuseEngine({
				rays,
				maxRays: rays,
				tolerance: 1e-7,
				projection,
			}).update(world.scene, {
				reflectance: world.reflectance(),
				sources: {
					sky: null,
					lights: [{ kind: 'point', key: 'p', position: [3.1, 2.4, 1.1], intensity: [40, 40, 40] }],
					key: 'p',
				},
				receivers: [],
				changes: [],
				pause: yieldToWorker,
			})) as DiffuseResult;
			const { area, h0, b } = result.patches;
			let injected = 0;
			let reflected = 0;
			let smallest = Infinity;
			let largest = 0;
			for (let i = 0; i < area.length; i++) {
				injected += area[i]! * h0[i * 3]!;
				reflected += area[i]! * b[i * 3]!;
				if (area[i]! > 0) smallest = Math.min(smallest, area[i]!);
				largest = Math.max(largest, area[i]!);
			}
			const closure = reflected / ((rho * injected) / (1 - rho)) - 1;
			rows.push({
				projection,
				rays,
				closure,
				patches: area.length,
				smallest,
				largest,
				projectionMass: result.operator.projectionMass / result.operator.rawMass,
				status: result.status,
				sweeps: result.solve.sweeps,
			});
			if (projection === 'balance') expect(Math.abs(closure), `balance ${rays}`).toBeLessThan(1e-4);
		}
	report.furnace = rows;
	console.log('furnace', JSON.stringify(rows));
});

it('compares Gauss–Seidel sweeps with CG at matched tolerance', { timeout: 600_000 }, async () => {
	const scene = chainScene();
	const world = opticalWorld([scene.root]);
	await world.install();
	const rows: Record<string, unknown>[] = [];
	for (const patch of [0.5, 0.25])
		for (const solver of ['sweep', 'cg'] as const) {
			await yieldToWorker();
			const result = await solveChain(
				world,
				{ sky: null, lights: scene.lights, key: 'warm' },
				{ patch, solver, tolerance: 1e-6 },
			);
			rows.push({
				patch,
				solver,
				patches: result.patches.keys.length,
				iterations: result.solve.sweeps,
				bound: result.solve.bound,
				status: result.status,
				ms: Math.round(result.solve.milliseconds),
			});
		}
	report.solvers = rows;
	console.log('solvers', JSON.stringify(rows));
	mkdirSync('tests/e2e/d1-qualification/evidence', { recursive: true });
	writeFileSync(
		'tests/e2e/d1-qualification/evidence/witnesses.json',
		JSON.stringify(report, null, 1),
	);
	for (const row of rows) expect(row.status).toBe('converged');
});
