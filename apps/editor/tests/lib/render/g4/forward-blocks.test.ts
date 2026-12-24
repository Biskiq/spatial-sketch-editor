/** G4 Stage 6b WS8 · a solve does not depend on who traces its photons. */
import { describe, expect, it } from 'vitest';
import type { CausticReleaseState } from '$lib/render/g4/caustic-producer';
import type { SolveHelp } from '$lib/render/g4/solve-help';
import { createWs6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import { createOpticalCapacity, type OpticalCapacity } from '$lib/render/optics/capacity';
import { createTileHelpers } from '$lib/render/transport/tile-helpers';
import { lateWorker } from './late-worker';
import { mirrorScene } from './stage-6a-fixtures';

async function solve(help: { helpers?: SolveHelp; capacity?: OpticalCapacity } = {}) {
	const fixture = await mirrorScene({ twoSources: true });
	expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
	const planned = createWs6ProductionPlan({
		sources: ['moon', 'sun'].map((sourceId) => ({ sourceId, targetRoots: 65536, exponent: 1 })),
		replicateCount: 8,
	});
	if (!planned.ok) throw new Error(planned.message);
	const { plan } = planned;
	const epoch = fixture.epoch();
	const released: CausticReleaseState[] = [];
	const opened = await openCausticContinuation({
		scene: fixture.world.scene,
		d1: fixture.host,
		id: 2,
		epoch,
		job: fixture.causticJob({ rootsPerReplicate: 8192, cellSizeM: 0.5, maxLeaves: 4096 }),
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
		const outcome = await opened.continuation.runStep({ step, ranges, finalSeal: step === 1 });
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		const { report, candidate } = outcome;
		rounds.push({
			field: candidate.field,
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
	it('is the same when a helper makes it', async () => {
		const fixture = await mirrorScene({ twoSources: true });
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
		const pool = createTileHelpers({
			capacity,
			spawn: () =>
				lateWorker(
					() => {},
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
		pool.release();
		expect(capacity.stats().used.cpu).toBe(0);
	}, 120_000);
});

describe('photon blocks', () => {
	it('give the same light whoever traces them', async () => {
		const quiet = createOpticalCapacity();
		const alone = await solve({ capacity: quiet });

		// Two workers that answer out of order; the first one leaves in the middle of a round.
		const capacity = createOpticalCapacity();
		let traced = 0;
		let started = 0;
		const pool = createTileHelpers({
			capacity,
			spawn: () => {
				const first = started++ === 0;
				const worker = lateWorker(
					({ kind }) => {
						if (kind !== 'photon-block') return;
						traced++;
						if (first && traced > 100) worker.onerror?.(new Error('gone'));
					},
					() => traced % 4,
				);
				return worker;
			},
		});
		const helped = await solve({ helpers: pool, capacity });
		expect(started).toBe(2);
		expect(pool.count()).toBe(1);
		expect(traced).toBeGreaterThan(150);
		expect(helped).toEqual(alone);
		pool.release();
		// Both keep the receiver geometry of their scene, and nothing else.
		expect(capacity.stats().used).toEqual(quiet.stats().used);
	}, 120_000);
});
