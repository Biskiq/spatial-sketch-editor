/** WS6 frozen fitted guides: cached and rediscovered proposals must sample alike. */
import { describe, expect, it } from 'vitest';
import { encodeCanonicalTuple } from '$lib/render/g4/contract';
import { hashString128, String128Hasher } from '$lib/render/g4/measure-stage';
import { createSupportForest } from '$lib/render/g4/receiver-support-forest';
import type { Ws6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import { mirrorScene } from '../stage-6a-fixtures';

type Fixture = Awaited<ReturnType<typeof mirrorScene>>;

const job = (fixture: Fixture) =>
	fixture.causticJob({ replicates: 8, rootsPerReplicate: 4096, cellSizeM: 0.5, maxLeaves: 2048 });

/** The allocated plan cut to one short milestone; its proposal and mesh stay frozen. */
function shortPlan(plan: Ws6ProductionPlan): Ws6ProductionPlan {
	const perReplicate = 256;
	const total = perReplicate * plan.replicateCount;
	const step = (sourceId: string) => ({
		sourceId,
		step: 0,
		cumulativeRootsTotal: total,
		cumulativePerReplicate: perReplicate,
		appendTotal: total,
		appendPerReplicate: perReplicate,
	});
	return {
		...plan,
		planKey: `${plan.planKey}:short`,
		sources: plan.sources.map((source) => ({
			...source,
			targetRoots: total,
			targetPerReplicate: perReplicate,
			milestones: [step(source.sourceId)],
		})),
		milestones: [
			{
				step: 0,
				sources: plan.sources.map((source) => step(source.sourceId)),
				ranges: plan.sources.flatMap((source) =>
					Array.from({ length: plan.replicateCount }, (_, replicateIndex) => ({
						sourceId: source.sourceId,
						replicateIndex,
						firstOrdinal: 0,
						count: perReplicate,
					})),
				),
			},
		],
	} as unknown as Ws6ProductionPlan;
}

async function publish(fixture: Fixture, plan: Ws6ProductionPlan) {
	const epoch = fixture.epoch();
	const opened = await openCausticContinuation({
		scene: fixture.world.scene,
		d1: fixture.host,
		id: 3,
		epoch,
		job: job(fixture),
		stopped: () => false,
		continuationId: 'cont-fitted',
		plan,
		physicalKey: 'p-fitted',
		realizationKey: 'r-fitted',
		epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
		captureKey: 'c-fitted',
	});
	if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
	try {
		const outcome = await opened.continuation.runStep({
			step: 0,
			ranges: plan.milestones[0]!.ranges,
			finalSeal: true,
		});
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		return outcome;
	} finally {
		opened.continuation.release('done');
	}
}

describe('WS6 fitted guide replay', () => {
	it('samples the same estimate from cached and from rediscovered guides', async () => {
		const warm = await mirrorScene({ dielectric: true });
		await warm.host.run(1, warm.epoch(), warm.d1Job());
		const allocation = await allocateCausticProductionPlan({
			scene: warm.world.scene,
			d1: warm.host,
			id: 2,
			epoch: warm.epoch(),
			job: job(warm),
			stopped: () => false,
			observers: {},
		});
		if (!allocation.ok) throw new Error(allocation.outcome.reason);
		expect(allocation.plan.launchProposal?.mode).toBe('fitted');
		const plan = shortPlan(allocation.plan);
		const cached = await publish(warm, plan);

		// A host that never ran the allocation has no cached guides.
		const cold = await mirrorScene({ dielectric: true });
		await cold.host.run(1, cold.epoch(), cold.d1Job());
		const replayed = await publish(cold, plan);

		expect(cached.report.labels).toContain('ws6-launch-guide-receiver');
		expect(cached.report.labels).not.toContain('ws6-launch-guide-replayed');
		expect(replayed.report.labels).toContain('ws6-launch-guide-replayed');
		expect(cached.candidate.field.cellIds.length).toBeGreaterThan(0);
		expect(replayed.candidate.field).toEqual(cached.candidate.field);
	}, 120_000);
});

describe('WS6 batched partition hash', () => {
	it('gives one hash for every split of a text', () => {
		const text = JSON.stringify(Array.from({ length: 200 }, (_, i) => `leaf-é-${i}`));
		for (const width of [1, 7, 64, text.length]) {
			const hasher = new String128Hasher();
			for (let i = 0; i < text.length; i += width) hasher.update(text.slice(i, i + width));
			expect(hasher.digest()).toBe(hashString128(text));
		}
	});

	it('hashes a forest partition as the canonical tuple of all its leaf ids', () => {
		const built = createSupportForest(
			{
				geometryKey: 'g',
				supportRevision: 's',
				domainKey: 'd',
				occurrencePath: 'o',
				meshRevision: 'm',
				side: 'front',
				component: 'c',
				chartId: 'k',
				barrierGroup: 'b',
				basePitchM: 1,
				gridMode: 'general',
				frame: { lengthScaleM: 1, worldAreaJacobian: 1 },
			},
			[
				{
					pieceId: 'p',
					triangleIndex: 0,
					pieceIndex: 0,
					polygon: [
						[0, 0],
						[15, 0],
						[15, 11],
						[0, 11],
					],
				},
			],
		);
		if (!built.ok) throw new Error(built.message);
		const { manifestKey, splitSequence, leafFragmentIds, partitionGeneration } = built.forest;
		expect(leafFragmentIds).toHaveLength(165);
		expect(partitionGeneration).toBe(
			hashString128(
				encodeCanonicalTuple(['g4-ws6-partition/v1', manifestKey, splitSequence, leafFragmentIds]),
			),
		);
	});
});
