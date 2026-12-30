/**
 * WS6-correct · single live producer continuation tests.
 *
 * Proves that one continuation accumulates ranges without retracing them,
 * matches the direct producer at the same frozen canonical target, refuses
 * protocol/prefix violations and releases store, ledger and lease on every
 * terminal path.
 */
import { describe, expect, it } from 'vitest';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createCausticRelightableStore } from '$lib/render/g4/relightable-store';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
	type CausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import {
	produceCaustic,
	type CausticAllocationReport,
	type CausticOutcome,
	type CausticReleaseState,
} from '$lib/render/g4/caustic-producer';
import {
	createWs6ProductionPlan,
	ws6PlanKey,
	type Ws6ProductionPlan,
} from '$lib/render/g4/ws6-allocation';
import { ws6PublishedReplyFlags } from '$lib/render/g4/ws6-delivery';
import { mirrorScene } from '../stage-6a-fixtures';

type Fixture = Awaited<ReturnType<typeof mirrorScene>>;
type Published = Extract<CausticOutcome, { status: 'published' }>;

const COARSE = {
	replicates: 8,
	rootsPerReplicate: 4096,
	cellSizeM: 0.5,
	maxLeaves: 4096,
} as const;

async function settled(): Promise<Fixture> {
	const fixture = await mirrorScene();
	const outcome = await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
	expect(outcome.status).toBe('published');
	return fixture;
}

function planFor(replicateCount: number, exponent: number, sourceIds = ['sun']) {
	const targetRoots = 32768 * 2 ** exponent;
	const result = createWs6ProductionPlan({
		sources: sourceIds.map((sourceId) => ({ sourceId, targetRoots, exponent })),
		replicateCount,
	});
	if (!result.ok) throw new Error(result.message);
	return result.plan;
}

async function open(
	fixture: Fixture,
	plan: ReturnType<typeof planFor>,
	budget: Parameters<Fixture['causticJob']>[0] = COARSE,
): Promise<{ continuation: CausticContinuation; released: CausticReleaseState[] }> {
	const released: CausticReleaseState[] = [];
	const opened = await openCausticContinuation({
		scene: fixture.world.scene,
		d1: fixture.host,
		id: 2,
		epoch: fixture.epoch(),
		job: fixture.causticJob(budget),
		stopped: () => false,
		observers: { onReleased: (state) => released.push(state) },
		continuationId: 'cont-1',
		plan,
		physicalKey: 'physical-1',
		realizationKey: 'realization-1',
		epochKey: `${fixture.epoch().project}:${fixture.epoch().source}:${fixture.epoch().assets}:${fixture.epoch().acceptance}`,
		captureKey: 'capture-1',
	});
	if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
	return { continuation: opened.continuation, released };
}

function tinyPlan(replicateCount = 2, perStep = 256, steps = 1): Ws6ProductionPlan {
	const targetPerReplicate = perStep * steps;
	const targetRoots = targetPerReplicate * replicateCount;
	const sources = [
		{
			sourceId: 'sun',
			targetRoots,
			targetPerReplicate,
			capRoots: targetRoots,
			exponent: steps - 1,
			sparse: false,
			unresolvedFlags: [],
			planReasons: [],
			milestones: Array.from({ length: steps }, (_, step) => ({
				sourceId: 'sun',
				step,
				cumulativeRootsTotal: perStep * (step + 1) * replicateCount,
				cumulativePerReplicate: perStep * (step + 1),
				appendTotal: perStep * replicateCount,
				appendPerReplicate: perStep,
			})),
		},
	];
	const milestones = Array.from({ length: steps }, (_, step) => ({
		step,
		sources: sources.map((source) => ({ ...source.milestones[step]! })),
		ranges: sources.flatMap((source) =>
			Array.from({ length: replicateCount }, (_, replicateIndex) => ({
				sourceId: source.sourceId,
				replicateIndex,
				firstOrdinal: perStep * step,
				count: perStep,
			})),
		),
	}));
	const plan = {
		contract: 'g4-ws6-production-plan/v1',
		replicateCount,
		sources,
		workRoots: targetRoots,
		milestones,
		unresolvedFlags: [],
		planReasons: [],
		deterministicZeroSources: [],
	} as unknown as Ws6ProductionPlan;
	return { ...plan, planKey: ws6PlanKey(plan) };
}

function expectReleased(released: readonly CausticReleaseState[]) {
	expect(released.length).toBeGreaterThan(0);
	expect(released.at(-1)).toEqual({
		storeReleased: true,
		ledgerReservations: 0,
		ledgerResidentHoldings: 0,
		ledgerRetainedHoldings: 0,
		capacityUsedCpuBytes: 0,
		capacityLeases: 0,
	});
}

describe('WS6 producer single continuation', () => {
	it('matches the direct producer at the canonical 8 × 4096 target and releases everything', async () => {
		const fixture = await settled();
		const plan = planFor(8, 0);
		const { continuation, released } = await open(fixture, plan);
		expect(continuation.sealedRanges).toEqual([]);
		expect(continuation.sealedBySource.sun).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
		const step = plan.milestones[0]!;
		const outcome = await continuation.runStep({
			step: 0,
			ranges: step.ranges,
			finalSeal: true,
		});
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		expect(outcome.report.roots).toBe(32768);
		expect(outcome.report.slices).toBeGreaterThan(0);
		expect(outcome.report.reconstruction!.selected).toBe('ws6-neumann-1');
		expect(outcome.report.reconstruction!.minimumCumulativeRoots).toBe(32768);
		expect(outcome.report.allocation!.planKey).toBe(plan.planKey);
		expect(outcome.report.allocation!.pilotReplicates).toBe(0);
		expect(outcome.report.labels).toContain('ws6-milestone-continuation');
		expect(continuation.sealedBySource.sun).toEqual([4096, 4096, 4096, 4096, 4096, 4096, 4096, 4096]);
		expect(continuation.sealedRanges).toHaveLength(8);
		expect(continuation.released).toBe(true);
		expectReleased(released);
		// The next step on a released continuation refuses without touching state.
		const after = await continuation.runStep({ step: 1, ranges: [], finalSeal: true });
		expect(after.status).toBe('withheld');

		// Direct producer at the same canonical target: identical field, variability and operator.
		const direct = await produceCaustic(
			fixture.world.scene,
			fixture.host,
			3,
			fixture.epoch(),
			// The plan says nothing of how to aim, so its paths are not budgeted.
			fixture.causticJob({ ...COARSE, pathBudgets: false }),
			() => false,
		);
		if (direct.status !== 'published') throw new Error(JSON.stringify(direct));
		expect(outcome.candidate.field).toEqual(direct.candidate.field);
		expect(outcome.report.variability).toEqual(direct.report.variability);
		expect(outcome.report.reconstruction).toEqual(direct.report.reconstruction);
		expect(outcome.report.guideKey).toBe(direct.report.guideKey);
		expect(outcome.report.roots).toBe(direct.report.roots);
	}, 120_000);

	it('appends two milestones without retracing committed roots and seals at the final barrier', async () => {
		const fixture = await settled();
		const plan = planFor(8, 1, ['sun']);
		expect(plan.milestones).toHaveLength(2);
		let tracedRoots = 0;
		const sliceCounts: number[] = [];
		const released: CausticReleaseState[] = [];
		const opened = await openCausticContinuation({
			scene: fixture.world.scene,
			d1: fixture.host,
			id: 4,
			epoch: fixture.epoch(),
			job: fixture.causticJob({ ...COARSE, rootsPerReplicate: 8192 }),
			stopped: () => false,
			observers: {
				onSlice: (_sourceId, _replicate, count) => {
					tracedRoots += count;
					sliceCounts.push(count);
				},
				onReleased: (state) => released.push(state),
			},
			continuationId: 'cont-2',
			plan,
			physicalKey: 'physical-2',
			realizationKey: 'realization-2',
			epochKey: `${fixture.epoch().project}:${fixture.epoch().source}:${fixture.epoch().assets}:${fixture.epoch().acceptance}`,
			captureKey: 'capture-2',
		});
		if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
		const continuation = opened.continuation;
		const first = await continuation.runStep({
			step: 0,
			ranges: plan.milestones[0]!.ranges,
			finalSeal: false,
		});
		if (first.status !== 'published') throw new Error(JSON.stringify(first));
		expect(first.report.roots).toBe(32768);
		expect(first.report.variability!.rootsPerReplicate).toBe(4096);
		expect(Math.max(...sliceCounts)).toBeLessThanOrEqual(256);
		expect(sliceCounts.every((count) => count === 256)).toBe(true);
		expect(tracedRoots).toBe(32768);
		expect(continuation.released).toBe(false);
		expect(continuation.sealedBySource.sun).toEqual([4096, 4096, 4096, 4096, 4096, 4096, 4096, 4096]);
		expect(released).toEqual([]);
		const second = await continuation.runStep({
			step: 1,
			ranges: plan.milestones[1]!.ranges,
			finalSeal: true,
		});
		if (second.status !== 'published') throw new Error(JSON.stringify(second));
		expect(second.report.roots).toBe(65536);
		// Only the second milestone's 32,768 roots were traced; nothing was replayed.
		expect(tracedRoots).toBe(65536);
		expect(second.report.reconstruction!.minimumCumulativeRoots).toBe(65536);
		expect(continuation.sealedBySource.sun).toEqual([8192, 8192, 8192, 8192, 8192, 8192, 8192, 8192]);
		expect(continuation.sealedRanges).toHaveLength(16);
		expect(continuation.released).toBe(true);
		expectReleased(released);
	}, 120_000);

	it('refuses non-contiguous ranges and protocol mismatches, releasing the continuation', async () => {
		const fixture = await settled();
		const plan = planFor(8, 1, ['sun']);
		const { continuation, released } = await open(fixture, plan, { ...COARSE, rootsPerReplicate: 8192 });
		const bad = plan.milestones[0]!.ranges.map((range, index) =>
			index === 0 ? { ...range, firstOrdinal: 256 } : range,
		);
		const mismatch = await continuation.runStep({ step: 0, ranges: bad, finalSeal: false });
		expect(mismatch.status).toBe('withheld');
		if (mismatch.status !== 'withheld') return;
		expect(mismatch.reason).toMatch(/^ws6-continuation-protocol-/);
		expect(continuation.released).toBe(true);
		expectReleased(released);

		// A missing-caster open refuses cleanly and acquires nothing.
		const noMirror = await mirrorScene({ noMirror: true });
		const denied = await openCausticContinuation({
			scene: noMirror.world.scene,
			d1: noMirror.host,
			id: 5,
			epoch: noMirror.epoch(),
			job: noMirror.causticJob({ ...COARSE, rootsPerReplicate: 8192 }),
			stopped: () => false,
			continuationId: 'cont-denied',
			plan,
			physicalKey: 'p',
			realizationKey: 'r',
			epochKey: `${noMirror.epoch().project}:${noMirror.epoch().source}:${noMirror.epoch().assets}:${noMirror.epoch().acceptance}`,
			captureKey: 'c',
		});
		expect(denied.ok).toBe(false);
		if (!denied.ok) expect(denied.outcome).toMatchObject({ status: 'absent', reason: 'no-caustic-caster' });
	}, 60_000);

	it('cancels mid-step and on explicit release with zero held resources', async () => {
		const fixture = await settled();
		const plan = planFor(8, 0);
		let stop = false;
		const released: CausticReleaseState[] = [];
		const opened = await openCausticContinuation({
			scene: fixture.world.scene,
			d1: fixture.host,
			id: 6,
			epoch: fixture.epoch(),
			job: fixture.causticJob(COARSE),
			stopped: () => false,
			observers: { onReleased: (state) => released.push(state) },
			continuationId: 'cont-cancel',
			plan,
			physicalKey: 'p',
			realizationKey: 'r',
			epochKey: `${fixture.epoch().project}:${fixture.epoch().source}:${fixture.epoch().assets}:${fixture.epoch().acceptance}`,
			captureKey: 'c',
		});
		if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
		stop = true;
		const outcome = await opened.continuation.runStep({
			step: 0,
			ranges: plan.milestones[0]!.ranges,
			finalSeal: true,
			stopped: () => stop,
		});
		expect(outcome.status).toBe('cancelled');
		expect(opened.continuation.released).toBe(true);
		expectReleased(released);
	}, 60_000);

	it('releases a live idle continuation explicitly before any milestone', async () => {
		const fixture = await settled();
		const plan = planFor(8, 0);
		const { continuation, released } = await open(fixture, plan);
		expect(continuation.released).toBe(false);
		continuation.release('test-cancel');
		expect(continuation.released).toBe(true);
		expectReleased(released);
	}, 60_000);

	it('defers teardown requested during an in-flight step until the step unwinds', async () => {
		const fixture = await settled();
		const plan = tinyPlan(2, 256, 1);
		const released: CausticReleaseState[] = [];
		let continuation: CausticContinuation | null = null;
		const opened = await openCausticContinuation({
			scene: fixture.world.scene,
			d1: fixture.host,
			id: 7,
			epoch: fixture.epoch(),
			job: fixture.causticJob({ replicates: 2, rootsPerReplicate: 256, cellSizeM: 0.5, maxLeaves: 2048 }),
			stopped: () => false,
			observers: {
				onSlice: () => continuation?.release('mid-step-cancel'),
				onReleased: (state) => released.push(state),
			},
			continuationId: 'cont-deferred-release',
			plan,
			physicalKey: 'p-deferred',
			realizationKey: 'r-deferred',
			epochKey: `${fixture.epoch().project}:${fixture.epoch().source}:${fixture.epoch().assets}:${fixture.epoch().acceptance}`,
			captureKey: 'c-deferred',
		});
		if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
		continuation = opened.continuation;
		const outcome = await continuation.runStep({
			step: 0,
			ranges: plan.milestones[0]!.ranges,
			finalSeal: true,
		});
		expect(outcome.status).toBe('cancelled');
		expect(continuation.released).toBe(true);
		expectReleased(released);
	}, 60_000);

	it('retains a continuation final seal for gain-only relight reuse', async () => {
		const fixture = await settled();
		// What paths meet is said of their light, however often it is used again.
		const textured = (job: ReturnType<typeof fixture.causticJob>) => ({
			...job,
			shading: job.shading.map(([id, own]) => [id, { ...own, labels: [...own.labels, 'textured-shading-approximate'] }] as const),
		}) as typeof job;
		const budget = { replicates: 2, rootsPerReplicate: 256, cellSizeM: 0.5, maxLeaves: 2048 } as const;
		const unnamed = {
			...tinyPlan(2, 256, 1),
			partitionRefinement: {
				baseCellSizeM: 0.5,
				splitRounds: [
					[
						'v1-cell-46c47f1dhyuchz88751e5b', 'v1-cell-46c47f1dhyuchzm4751e5b', 'v1-cell-46c47f1dhyuci000751e5b',
						'v1-cell-46c47f1dhyuci0dw751e5b', 'v1-cell-46c47f1dhz88hz88751e5b', 'v1-cell-46c47f1dhz88hzm4751e5b',
						'v1-cell-46c47f1dhz88i000751e5b', 'v1-cell-46c47f1dhz88i0dw751e5b', 'v1-cell-46c47f1dhzm4hz88751e5b',
						'v1-cell-46c47f1dhzm4hzm4751e5b', 'v1-cell-46c47f1dhzm4i000751e5b', 'v1-cell-46c47f1dhzm4i0dw751e5b',
					],
					[
						'v1-cell-46c47f1dhyuchz88751e5b:q3', 'v1-cell-46c47f1dhyuchzm4751e5b:q2', 'v1-cell-46c47f1dhyuchzm4751e5b:q3',
						'v1-cell-46c47f1dhyuci000751e5b:q2', 'v1-cell-46c47f1dhyuci000751e5b:q3', 'v1-cell-46c47f1dhyuci0dw751e5b:q2',
						'v1-cell-46c47f1dhz88hz88751e5b:q1', 'v1-cell-46c47f1dhz88hz88751e5b:q3', 'v1-cell-46c47f1dhz88hzm4751e5b:q0',
						'v1-cell-46c47f1dhz88hzm4751e5b:q1', 'v1-cell-46c47f1dhz88hzm4751e5b:q2', 'v1-cell-46c47f1dhz88hzm4751e5b:q3',
						'v1-cell-46c47f1dhz88i000751e5b:q0', 'v1-cell-46c47f1dhz88i000751e5b:q1', 'v1-cell-46c47f1dhz88i000751e5b:q2',
						'v1-cell-46c47f1dhz88i000751e5b:q3', 'v1-cell-46c47f1dhz88i0dw751e5b:q0', 'v1-cell-46c47f1dhz88i0dw751e5b:q2',
						'v1-cell-46c47f1dhzm4hz88751e5b:q1', 'v1-cell-46c47f1dhzm4hzm4751e5b:q0', 'v1-cell-46c47f1dhzm4hzm4751e5b:q1',
						'v1-cell-46c47f1dhzm4i000751e5b:q0', 'v1-cell-46c47f1dhzm4i000751e5b:q1', 'v1-cell-46c47f1dhzm4i0dw751e5b:q0',
					],
				],
				partitionGeneration: 'g4-receiver-partition/v1:0160fe19e4599875',
			},
		} as Ws6ProductionPlan;
		const plan = { ...unnamed, planKey: ws6PlanKey(unnamed) };
		const capacity = createOpticalCapacity({ gpu: 16 * 1024 * 1024, cpu: 16 * 1024 * 1024 });
		const store = createCausticRelightableStore(capacity);
		try {
			const opened = await openCausticContinuation({
				scene: fixture.world.scene,
				d1: fixture.host,
				id: 11,
				epoch: fixture.epoch(),
				job: textured(fixture.causticJob(budget)),
				stopped: () => false,
				observers: { relightable: store },
				continuationId: 'cont-relight-retain',
				plan,
				physicalKey: 'p-relight',
				realizationKey: 'r-relight',
				epochKey: `${fixture.epoch().project}:${fixture.epoch().source}:${fixture.epoch().assets}:${fixture.epoch().acceptance}`,
				captureKey: 'c-relight',
			});
			if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
			const outcome = await opened.continuation.runStep({
				step: 0,
				ranges: plan.milestones[0]!.ranges,
				finalSeal: true,
			});
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
			expect(outcome.report.labels).toContain('relight-retained');
			expect(outcome.report.labels).toContain('textured-shading-approximate');
			expect(outcome.report.labels).toContain('ws6-adaptive-replayed');
			expect(outcome.report.lifecycle.receiverGeometryKey).toContain('g4-ws6-adaptive-geometry/v1');
			expect(outcome.report.lifecycle.relight.outcome).toBe('retained');
			expect(store.stats()).toMatchObject({ entries: 1, stores: 1, hits: 0 });

			// Double the sun gain, resettle D1 and recombine without forward tracing.
			const sun = fixture.sources.lights.find(
				(light) => light.kind === 'distant' && light.key === 'sun',
			);
			if (!sun || sun.kind !== 'distant') throw new Error('fixture has no sun');
			const base = sun.irradiance[0]!;
			(sun as { irradiance: [number, number, number] }).irradiance = [base * 2, base * 2, base * 2];
			(fixture.sources as { key: string }).key = 'sun@2';
			const d1 = await fixture.host.run(12, fixture.epoch(), fixture.d1Job());
			expect(d1.status).toBe('published');
			const relit = await produceCaustic(
				fixture.world.scene,
				fixture.host,
				13,
				fixture.epoch(),
				textured(fixture.causticJob(budget)),
				() => false,
				{ capacity, relightable: store },
			);
			if (relit.status !== 'published') throw new Error(JSON.stringify(relit));
			expect(relit.report.labels).toContain('relight-reused');
			expect(relit.report.labels).toContain('textured-shading-approximate');
			// How the first light was made is not what it is.
			expect(relit.report.labels).not.toContain('relight-retained');
			expect(relit.report.labels).toContain('ws6-adaptive-replayed');
			expect(relit.report.lifecycle.receiverGeometryKey).toContain('g4-ws6-adaptive-geometry/v1');
			expect(relit.report.roots).toBe(0);
			expect(relit.report.lifecycle.relight.mode).toBe('recombined');
			expect(relit.report.lifecycle.relight.gains).toEqual({ sun: 2 });
			expect(store.stats()).toMatchObject({ entries: 1, stores: 1, hits: 1 });
		} finally {
			store.releaseAll();
		}
	}, 60_000);

	it('says that sunlight through flat glass had no room, and gives everything back', async () => {
		for (const full of [true, false]) {
			const fixture = await mirrorScene({ dielectric: true, noMirror: true });
			expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
			const capacity = createOpticalCapacity();
			const outcome = await produceCaustic(
				fixture.world.scene,
				fixture.host,
				2,
				fixture.epoch(),
				fixture.causticJob(COARSE),
				() => false,
				{
					capacity: {
						...capacity,
						reserve: (owner, ...rest) =>
							full && owner === 'g4-planar-field' ? null : capacity.reserve(owner, ...rest),
					},
				},
			);
			expect([outcome.status, 'reason' in outcome && outcome.reason]).toEqual(
				full ? ['withheld', 'planar-field-capacity-refused'] : ['published', false],
			);
			expect(capacity.stats().byClass['job-scratch'].cpu).toBe(0);
		}
	}, 60_000);

	it('says that a mirror was never sampled when no light finds it, and does not when some does', async () => {
		for (const hidden of [true, false]) {
			const fixture = await mirrorScene({ dielectric: true, ...(hidden ? { mirrorHeight: -1 } : {}) });
			expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
			const planned = await allocateCausticProductionPlan({
				scene: fixture.world.scene,
				d1: fixture.host,
				id: 2,
				epoch: fixture.epoch(),
				// One milestone: no source may have more roots than the budget gives each.
				job: fixture.causticJob({ ...COARSE, sourceHeadroom: 1 }),
				stopped: () => false,
			});
			if (!planned.ok) throw new Error(JSON.stringify(planned.outcome));
			const { continuation } = await open(fixture, planned.plan);
			const outcome = await continuation.runStep({
				step: 0,
				ranges: planned.plan.milestones[0]!.ranges,
				finalSeal: true,
			});
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
			const [mirror, glass] = outcome.report.terminal!.casters;
			expect(mirror).toMatchObject({ sparse: hidden, reasons: hidden ? ['unobserved-caster'] : [] });
			// Light finds the glass in both Worlds. Most of it is sampled apart from the photons, which does
			// not stand in for them: the few that are left are too few to go by.
			expect(glass!.sparse).toBe(true);
			expect(glass!.reasons).not.toContain('unobserved-caster');
			expect(glass!.reasons).toContain('replicate-1:fewer-than-32-positive-roots');
			expect(ws6PublishedReplyFlags(outcome.report)?.missingSampledStrata).toBe(true);
		}
	}, 120_000);

	it('reuses a retained design under a gain edit, with and without evidence to judge it by', async () => {
		for (const [withTargets, budget] of [
			[true, COARSE],
			// A World too large for the cells asked for, so its mesh is a coarser one.
			[true, { ...COARSE, cellSizeM: 0.25, coarsenAbove: 2 }],
			[false, COARSE],
		] as const) {
			const fixture = await settled();
			const store = createCausticRelightableStore(
				createOpticalCapacity({ gpu: 64 * 1024 * 1024, cpu: 256 * 1024 * 1024 }),
			);
			const observers = { relightable: store };
			const allocate = async (id: number) => {
				const reply = await allocateCausticProductionPlan({
					scene: fixture.world.scene,
					d1: fixture.host,
					id,
					epoch: fixture.epoch(),
					job: fixture.causticJob(budget),
					stopped: () => false,
					observers,
				});
				if (!reply.ok) throw new Error(JSON.stringify(reply.outcome));
				return reply;
			};
			const trace = async (id: number, plan: Ws6ProductionPlan, allocation?: CausticAllocationReport) => {
				const epoch = fixture.epoch();
				const opened = await openCausticContinuation({
					scene: fixture.world.scene,
					d1: fixture.host,
					id,
					epoch,
					job: {
						...fixture.causticJob(budget),
						...(allocation ? { ws6Allocation: allocation } : {}),
					},
					stopped: () => false,
					observers,
					continuationId: `cont-${id}`,
					plan,
					physicalKey: 'p',
					realizationKey: 'r',
					epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
					captureKey: 'c',
				});
				if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
				const outcome = await opened.continuation.runStep({
					step: 0,
					ranges: plan.milestones[0]!.ranges,
					finalSeal: true,
				});
				if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
				return outcome;
			};
			try {
				const first = withTargets ? await allocate(20) : null;
				const plan = first?.plan ?? planFor(8, 0);
				expect(plan.milestones).toHaveLength(1);
				const traced = await trace(21, plan, first?.allocation);
				expect(traced.report.labels.includes('receiver-coarsened')).toBe(budget !== COARSE);
				const sun = fixture.sources.lights.find(
					(light) => light.kind === 'distant' && light.key === 'sun',
				) as unknown as { irradiance: [number, number, number] };
				sun.irradiance = sun.irradiance.map((value) => value * 2) as [number, number, number];
				(fixture.sources as { key: string }).key = 'sun@edit';
				await fixture.host.run(22, fixture.epoch(), fixture.d1Job());
				const edited = await allocate(23);
				const answered = await trace(24, edited.plan, edited.allocation);
				if (withTargets) {
					expect(plan.terminalTargets).toBeTruthy();
					expect(edited.allocation.reason).toBe('relight-reused');
					expect(edited.plan.planReasons).toEqual(plan.planReasons);
					expect(edited.plan.sources).toMatchObject(
						plan.sources.map(({ sourceId, targetRoots, sparse }) => ({
							sourceId,
							targetRoots,
							sparse,
						})),
					);
					expect(answered.report.labels).toContain('relight-reused');
				} else {
					// A gain edit traces nothing, though the design kept no evidence to judge it by.
					expect(edited.allocation.reason).toBe('relight-reused');
					expect(edited.plan.terminalTargets).toBeUndefined();
					expect(answered.report.roots).toBe(0);
					expect(answered.report.terminal).toBeNull();
				}
			} finally {
				store.releaseAll();
			}
		}
	}, 240_000);
});
