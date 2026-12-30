import { describe, expect, it } from 'vitest';
import {
	analyzeWs6Attribution,
	replicateSlotValues,
	tallySlotValues,
	type Ws6TerminalReplicates,
} from '$lib/render/g4/ws6-attribution';
import {
	measureWs6TerminalVariance,
	type Ws6ReplicateLeafSums,
	type Ws6TerminalObjective,
	type Ws6TerminalTargets,
} from '$lib/render/g4/ws6-terminal-checks';

const objective = (id: string, over: Partial<Ws6TerminalObjective> = {}): Ws6TerminalObjective => ({
	objectiveId: id,
	kind: 'flux',
	regionKind: 'base-tile',
	channel: 0,
	leaves: [0],
	areasM2: null,
	fraction: 0.1,
	scaleBySource: [10, 5],
	floorFraction: 0,
	floorBySource: [0, 0],
	...over,
});

describe('CP3C.2 ownership attribution and mean substitution', () => {
	it('reproduces terminal variance from replicate slot values', () => {
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun'],
			leafCount: 2,
			objectives: [
				objective('flux:leaves', { leaves: [0, 1], channel: 1, fraction: 0.2, scaleBySource: [10] }),
				objective('peak:leaf0', {
					kind: 'peak',
					regionKind: 'voted-interior',
					leaves: [0],
					areasM2: [2],
					channel: 0,
					fraction: 0.1,
					scaleBySource: [10],
				}),
			],
			requiredCasters: [[]],
		};
		const roots = [4, 4, 4, 4];
		// Four replicates, two leaves, three channels; leaf 0 channels 0/1, leaf 1 channel 1.
		const sums = new Float64Array(4 * 2 * 3);
		const put = (r: number, leaf: number, c: number, value: number) => {
			sums[r * 2 * 3 + leaf * 3 + c] = value * roots[r]!;
		};
		[1, 2, 3, 4].forEach((v, r) => put(r, 0, 0, v));
		[2, 4, 6, 8].forEach((v, r) => put(r, 0, 1, v));
		[1, 1, 1, 1].forEach((v, r) => put(r, 1, 1, v));
		const source: Ws6ReplicateLeafSums = { roots, dimension: 3, sums };
		const slots = replicateSlotValues(targets, source)!;
		expect(slots).toHaveLength(2);
		// First objective averages leaf 0 + leaf 1 in channel 1; second divides leaf 0 channel 0 by area 2.
		expect(slots[0]!.values).toEqual([3, 5, 7, 9]);
		expect(slots[1]!.values).toEqual([0.5, 1, 1.5, 2]);
		const variance = measureWs6TerminalVariance(targets, source)!;
		const spread = (values: readonly number[]) => {
			const n = values.length;
			const mean = values.reduce((a, v) => a + v, 0) / n;
			return values.reduce((a, v) => a + (v - mean) ** 2, 0) / (n * (n - 1));
		};
		expect(variance).toEqual([spread(slots[0]!.values), spread(slots[1]!.values)]);
	});

	it('decomposes joint covariance, reports mean-substitution arms and keeps zero-target support separate', () => {
		const r = 8;
		const fwd = Array.from({ length: r }, (_, i) => 2 + i * 0.05);
		const gat = Array.from({ length: r }, (_, i) => 1 + i * 0.05);
		const pla = Array.from({ length: r }, (_, i) => (i % 2 === 0 ? 0.2 : -0.2));
		const flat = (v: number) => new Array<number>(r).fill(v);
		const objectiveDefs: Ws6TerminalObjective[] = [
			objective('flux:correlated', {
				regionKind: 'chart-component',
				scaleBySource: [100, 100],
				fraction: 0.001,
			}),
			objective('flux:d1-patch', {
				regionKind: 'd1-patch',
				scaleBySource: [0, 0],
			}),
		];
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun', 'sky'],
			leafCount: 1,
			objectives: objectiveDefs,
			requiredCasters: [[], []],
		};
		const slots = (sourceId: string) =>
			targets.objectives.map((o) => ({
				objectiveId: o.objectiveId,
				slot: 0,
				values:
					o.objectiveId === 'flux:d1-patch'
						? flat(0)
						: sourceId === 'sun'
							? fwd
							: flat(0),
			}));
		const capture: Ws6TerminalReplicates = {
			targets,
			designEpoch: 'seed-1',
			planKey: 'plan-1',
			missingSources: [],
			techniques: [
				{ sourceId: 'sun', technique: 'forward', roots: flat(8), slots: slots('sun') },
				{
					sourceId: 'sun',
					technique: 'gather',
					roots: flat(8),
					slots: targets.objectives.map((o) => ({
						objectiveId: o.objectiveId,
						slot: 0,
						values: o.objectiveId === 'flux:d1-patch' ? flat(0) : gat,
					})),
				},
				{
					sourceId: 'sun',
					technique: 'planar',
					roots: flat(8),
					slots: targets.objectives.map((o) => ({
						objectiveId: o.objectiveId,
						slot: 0,
						values: o.objectiveId === 'flux:d1-patch' ? flat(0) : pla,
					})),
				},
				{ sourceId: 'sky', technique: 'forward', roots: flat(8), slots: slots('sky') },
				{
					sourceId: 'sky',
					technique: 'gather',
					roots: flat(8),
					slots: targets.objectives.map((o) => ({ objectiveId: o.objectiveId, slot: 0, values: flat(0) })),
				},
				{
					sourceId: 'sky',
					technique: 'planar',
					roots: flat(8),
					slots: targets.objectives.map((o) => ({ objectiveId: o.objectiveId, slot: 0, values: flat(0) })),
				},
			],
		};
		const analysis = analyzeWs6Attribution(capture);
		expect(analysis.replicates).toBe(8);
		expect(analysis.covariance).toHaveLength(2);
		const cov = analysis.covariance.find((entry) => entry.objectiveId === 'flux:correlated')!;
		expect(cov.covarianceContribution).toBeCloseTo(cov.jointVariance - cov.independentVariance, 12);
		// Perfectly aligned forward/gather streams: covariance contribution is large and positive.
		expect(cov.covarianceContribution).toBeGreaterThan(0);
		expect(cov.jointVariance).toBeCloseTo(cov.independentVariance + cov.covarianceContribution, 12);
		const pairs = cov.sources.find((s) => s.sourceId === 'sun')!.pairs;
		const pairSum = pairs.reduce((total, pair) => total + pair.crossTerm, 0);
		expect(pairSum).toBeCloseTo(cov.covarianceContribution, 12);
		const arm = (label: string) => analysis.arms.find((entry) => entry.label === `mean-substitute:${label}`)!;
		expect(arm('forward+gather+planar').missed).toBe(0);
		expect(arm('forward+gather+planar').groups.find((g) => g.group === 'flux:d1-patch')!.unsupported).toBe(0);
		expect(analysis.missedObjectiveIds).toEqual([]);
		// Zero target and zero SE skips the numeric miss but is not counted as met.
		const dark = analysis.arms[0]!.groups.find((g) => g.group === 'flux:d1-patch')!;
		expect(dark).toMatchObject({ objectives: 1, missed: 0, unsupported: 0 });
	});

	it('refuses to read a stream that was not captured as one without spread', () => {
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun'],
			leafCount: 1,
			objectives: [objective('flux', { scaleBySource: [10], floorBySource: [0] })],
			requiredCasters: [[]],
		};
		expect(() =>
			analyzeWs6Attribution({
				targets,
				designEpoch: null,
				planKey: null,
				techniques: [],
				missingSources: ['sun'],
			}),
		).toThrow('ws6-attribution-incomplete-capture:sun');
	});

	it('names the slots of a GPU tally by objective and scales them as the gate does', () => {
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun'],
			leafCount: 2,
			objectives: [
				objective('flux'),
				objective('peak', { kind: 'peak', leaves: [0, 1], areasM2: [2, 4] }),
			],
			requiredCasters: [[]],
		};
		const slots = [
			{},
			{ objective: 0 },
			{ objective: 1, perArea: 0.5 },
			{ objective: 1, perArea: 0.25 },
		];
		const tally = Float64Array.of(9, 9, 1, 2, 4, 6, 8, 12);
		expect(tallySlotValues(targets, slots, tally, 2)).toEqual([
			{ objectiveId: 'flux', slot: 0, values: [1, 2] },
			{ objectiveId: 'peak', slot: 0, values: [2, 3] },
			{ objectiveId: 'peak', slot: 1, values: [2, 3] },
		]);
		// Only the totals came: nothing is made up for the others.
		expect(tallySlotValues(targets, slots, tally.subarray(0, 2), 2)).toBeNull();
	});
});
