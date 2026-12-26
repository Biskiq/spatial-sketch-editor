/** G4 Stage 6b WS8 · a solve does not depend on who traces its photons. */
import { describe, expect, it } from 'vitest';
import type { CausticReleaseState } from '$lib/render/g4/caustic-producer';
import { mergeResidentFields } from '$lib/render/g4/resident-results';
import { createDesignStore, type DesignStore } from '$lib/render/g4/kept-design';
import type { ResidentPhotonBeginInput, SolveHelp } from '$lib/render/g4/solve-help';
import { createWs6ProductionPlan, type Ws6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
	prepareCausticReceivers,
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
	help: { helpers?: SolveHelp; capacity?: OpticalCapacity; designs?: DesignStore } = {},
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
		const capacity = createOpticalCapacity({ cpu: 2 ** 30, gpu: 2 ** 28 });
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

	it('names its cells before it is done, and the solve takes the receivers built meanwhile', async () => {
		const fixture = await scene();
		const epoch = fixture.epoch();
		const job = fixture.causticJob({ rootsPerReplicate: 4096, cellSizeM: 0.5, maxLeaves: 4096 });
		const pool = createTileHelpers({ spawn: () => lateWorker(() => {}, () => 0) });
		const task = pool.beginDesign(fixture.world.scene, { epoch, job });
		const heard: string[] = [];
		void task.partition.then(() => heard.push('cells'));
		void task.result.then(() => heard.push('plan'));
		const partition = await task.partition;
		const planned = await task.result;
		if (!partition || !planned?.ok) throw new Error(JSON.stringify([partition, planned]));
		expect(heard).toEqual(['cells', 'plan']);
		expect(partition).toEqual(planned.plan.partitionRefinement);
		task.end();
		pool.release();

		const capacity = createOpticalCapacity();
		const kept = createDesignStore(capacity);
		const taken: (string | null)[] = [];
		const designs: DesignStore = {
			...kept,
			receivers(generation) {
				const mesh = kept.receivers(generation);
				taken.push(mesh?.partitionGeneration ?? null);
				return mesh;
			},
		};
		const input = { scene: fixture.world.scene, d1: fixture.host, id: 1, epoch, job };
		const observers = { capacity, designs };
		await prepareCausticReceivers({ ...input, stopped: () => false, observers }, partition);
		taken.length = 0;
		const light = await solve(fixture, planned.plan, 4096, observers);
		expect(taken).toEqual([partition.partitionGeneration]);
		// Only the solve that had to split the cells itself says that it did.
		const alone = await solve(await scene(), planned.plan, 4096);
		expect(alone[0]!.labels).toContain('ws6-adaptive-replayed');
		expect(light).toEqual(
			alone.map((round) => ({
				...round,
				labels: round.labels.filter((label) => label !== 'ws6-adaptive-replayed'),
			})),
		);
	}, 120_000);

	it('has no cells to name when it ends early', async () => {
		const fixture = await scene();
		const job = fixture.causticJob({ rootsPerReplicate: 4096, cellSizeM: 0.5, maxLeaves: 4096 });
		const pool = createTileHelpers({ spawn: () => lateWorker(() => {}, () => 0) });
		const task = pool.beginDesign(fixture.world.scene, { epoch: fixture.epoch(), job });
		task.end();
		expect(await task.partition).toBeNull();
		pool.release();
	});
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

	it('leave nothing of a GPU that gave up part way through a source', async () => {
		const plan = evenPlan();
		expect(plan.milestones.length).toBeGreaterThan(1);
		const alone = await solve(await scene(), plan, 8192);
		const capacity = createOpticalCapacity();
		let taken = 0;
		const helpers: SolveHelp = {
			beginSolve: () => ({
				refused: () => null,
				gather: () => undefined,
				trace: () => undefined,
				gatherers: () => [],
				tracers: () => [],
				smoothers: () => [],
				end: () => undefined,
				residentPhotons: (input) => ({
					ready: Promise.resolve(true),
					accepts: (sourceId) => sourceId === 'sun',
					end: () => undefined,
					// It takes the first prefix, with light that no photon left, and then no more.
					traceSource: async ({ sourceId, rootsPerReplicate }) =>
						taken++ === 0 ? madeUpLight(input, sourceId, rootsPerReplicate) : null,
				}),
			}),
		};
		const helped = await solve(await scene(), plan, 8192, { helpers, capacity });
		expect(taken).toBe(2);
		expect(helped[0]!.field).not.toEqual(alone[0]!.field);
		const told = ['gpu-resident-photons', 'resident-source-replayed'];
		for (const [step, round] of helped.entries()) {
			if (step === 0) continue;
			expect(round.labels).toEqual(expect.arrayContaining(told));
			expect({ ...round, labels: round.labels.filter((label) => !told.includes(label)) }).toEqual(
				alone[step],
			);
		}
	}, 120_000);
});

/** A prefix that is well formed and wrong everywhere. */
function madeUpLight(input: Omit<ResidentPhotonBeginInput, 'scene'>, sourceId: string, roots: number) {
	const leaves = input.mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => (a.cellId < b.cellId ? -1 : 1));
	const domains = leaves.map((cell) => cell.domainKey);
	const { replicates } = input;
	const count = {
		launchPower: 1,
		diffuseTerminatedPower: 1,
		absorbedPower: 0,
		escapedPower: 0,
		interceptedPower: 0,
		omittedMassBound: 1,
		rouletteResidual: 0,
		sensorPower: 1,
		queries: 1,
		coincident: 0,
		rouletteKills: 0,
		deposits: 1,
		truncated: 0,
		missed: 0,
		labels: [],
	};
	const field = (light: number, counted: number) => ({
		sourceId,
		replicateSums: {
			roots: new Array<number>(replicates).fill(counted),
			dimension: 3,
			sums: new Float64Array(replicates * leaves.length * 3).fill(light),
		},
		meanExtensive: new Float64Array(leaves.length * 3),
		domainMoments: new Map(),
		ledger: count,
		casterStats: new Map([
			['made-up', Array.from({ length: replicates }, () => ({ positiveRoots: 3, absoluteTotal: 9, maxAbsolute: 5 }))],
		]),
		aimedStats: new Map(),
		undecidedCount: 0,
		totalRoots: replicates * counted,
		elapsedMs: 1,
	});
	return {
		...mergeResidentFields(field(roots, roots), field(0, 0), domains),
		uMoments: {
			cells: Uint32Array.from(leaves.keys()),
			moments: new Float64Array(leaves.length * 4).fill(roots),
			bands: new Float32Array(0),
		},
		undecidedDeposits: [],
	};
}
