/** G4 Stage 6b WS8 · a solve does not depend on who traces its photons. */
import { describe, expect, it } from 'vitest';
import type { CausticReleaseState } from '$lib/render/g4/caustic-producer';
import type { SolveHelp } from '$lib/render/g4/solve-help';
import { createWs6ProductionPlan, type Ws6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import { createGpuTransport } from '$lib/render/gpu-photons/transport-help';
import { createOpticalCapacity, type OpticalCapacity } from '$lib/render/optics/capacity';
import { createTileHelpers } from '$lib/render/transport/tile-helpers';
import { lateWorker } from './late-worker';
import { mirrorScene } from './stage-6a-fixtures';

const scene = () => mirrorScene({ twoSources: true });
type Fixture = Awaited<ReturnType<typeof scene>>;

function evenPlan() {
	const planned = createWs6ProductionPlan({
		sources: ['moon', 'sun'].map((sourceId) => ({ sourceId, targetRoots: 65536, exponent: 1 })),
		replicateCount: 8,
	});
	if (!planned.ok) throw new Error(planned.message);
	return planned.plan;
}

async function solve(
	fixture: Fixture,
	plan: Ws6ProductionPlan,
	rootsPerReplicate: number,
	help: { helpers?: SolveHelp; capacity?: OpticalCapacity } = {},
) {
	expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
	const epoch = fixture.epoch();
	const released: CausticReleaseState[] = [];
	const opened = await openCausticContinuation({
		scene: fixture.world.scene,
		d1: fixture.host,
		id: 2,
		epoch,
		job: {
			...fixture.causticJob({ rootsPerReplicate, cellSizeM: 0.5, maxLeaves: 4096 }),
			shading: fixture.shading.map(([id, surface]) => [
				id,
				id === 'floor-material' ? { ...surface, f0: [0.04, 0.04, 0.04], roughness: 0.6 } : surface,
			]),
		},
		stopped: () => false,
		observers: { onReleased: (state) => released.push(state), ...help },
		continuationId: 'shared',
		plan,
		physicalKey: 'physical',
		realizationKey: 'realization',
		epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
		captureKey: 'capture',
	});
	if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
	const rounds = [];
	for (const [step, { ranges }] of plan.milestones.entries()) {
		const outcome = await opened.continuation.runStep({ step, ranges, finalSeal: step === plan.milestones.length - 1 });
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		const { report, candidate } = outcome;
		rounds.push({
			field: candidate.field,
			glossy: candidate.uStore?.table,
			roots: report.roots,
			variability: report.variability,
			reconstruction: report.reconstruction,
			allocation: { ...report.allocation, sliceTelemetry: null },
			labels: report.labels,
		});
	}
	expect(released.at(-1)?.storeReleased).toBe(true);
	return rounds;
}

describe('the plan of a solve', () => {
	it('is the same when a helper makes it, and so is the light when it goes on to help', async () => {
		const fixture = await scene();
		const epoch = fixture.epoch();
		const job = fixture.causticJob({ rootsPerReplicate: 4096, cellSizeM: 0.5, maxLeaves: 4096 });
		const here = await allocateCausticProductionPlan({
			scene: fixture.world.scene,
			d1: fixture.host,
			id: 1,
			epoch,
			job,
			stopped: () => false,
		});
		const capacity = createOpticalCapacity();
		let traced = 0;
		const pool = createTileHelpers({
			capacity,
			spawn: () =>
				lateWorker(
					({ kind }) => kind === 'photon-block' && traced++,
					() => 0,
				),
		});
		const task = pool.beginDesign(fixture.world.scene, {
			epoch,
			job,
			cpuBytes: capacity.limits().cpu,
		});
		const there = await task.result;
		expect(pool.count()).toBe(1);
		if (!here.ok || !there?.ok) throw new Error(JSON.stringify([here, there]).slice(0, 500));
		const untimed = ({ allocation, ...rest }: typeof here) => ({
			...rest,
			allocation: { ...allocation, sliceTelemetry: null },
		});
		expect(untimed(there)).toEqual(untimed(here));
		task.end();
		// The one that planned has the receivers already, and starts at once.
		expect(here.plan.partitionRefinement?.splitRounds.length).toBeGreaterThan(0);
		const alone = await solve(await scene(), here.plan, 4096);
		expect(await solve(fixture, there.plan, 4096, { helpers: pool })).toEqual(alone);
		expect(await solve(await scene(), here.plan, 4096, { helpers: pool })).toEqual(alone);
		expect(traced).toBeGreaterThan(0);
		pool.release();
		expect(capacity.stats().used.cpu).toBe(0);
	}, 120_000);
});

describe('photon blocks', () => {
	it('give the same light whoever traces them', async () => {
		const quiet = createOpticalCapacity();
		const alone = await solve(await scene(), evenPlan(), 8192, { capacity: quiet });

		// Two workers that answer out of order; the first one leaves in the middle of a round.
		const capacity = createOpticalCapacity();
		let traced = 0;
		let started = 0;
		let lanes = 0;
		const pool = createTileHelpers({
			capacity,
			spawn: () => {
				const first = started++ === 0;
				const worker = lateWorker(
					({ kind }) => {
						if (kind === 'lane-block') lanes++;
						if (kind !== 'photon-block') return;
						traced++;
						if (first && traced > 100) worker.onerror?.(new Error('gone'));
					},
					() => traced % 4,
				);
				return worker;
			},
		});
		const helped = await solve(await scene(), evenPlan(), 8192, { helpers: pool, capacity });
		expect(started).toBe(2);
		expect(pool.count()).toBe(1);
		expect(traced).toBeGreaterThan(150);
		expect(lanes).toBeGreaterThan(0);
		expect(alone.at(-1)!.glossy!.momentKeys.length).toBeGreaterThan(0);
		expect(helped).toEqual(alone);
		pool.release();
		// Both keep the receiver geometry of their scene, and nothing else.
		expect(capacity.stats().used).toEqual(quiet.stats().used);
	}, 120_000);

	it('say why the GPU left them to the workers, and give the same light', async () => {
		const alone = await solve(await scene(), evenPlan(), 8192);
		const pool = createTileHelpers({
			photons: createGpuTransport({ device: async () => null }),
			spawn: () => lateWorker(() => undefined, () => 0),
		});
		const helped = await solve(await scene(), evenPlan(), 8192, { helpers: pool });
		pool.release();
		const told = 'gpu-paths-refused:no-gpu';
		expect(helped.at(-1)!.labels).toContain(told);
		expect(helped.map((round) => ({ ...round, labels: round.labels.filter((label) => label !== told) }))).toEqual(alone);
	}, 120_000);
});
