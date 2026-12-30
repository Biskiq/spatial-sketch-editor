import { describe, expect, it } from 'vitest';
import { buildWs6BaselineInventory, WS6_INVENTORY_FAMILIES } from '$lib/render/g4/ws6-baseline-inventory';
import { Ws6ScoredRoots } from '$lib/render/g4/ws6-scored-roots';
import {
	evaluateWs6TerminalChecks,
	type Ws6TerminalEvidence,
	type Ws6TerminalObjective,
	type Ws6TerminalTargets,
} from '$lib/render/g4/ws6-terminal-checks';

const objective = (
	id: string,
	family: { kind: 'flux' | 'peak'; regionKind: Ws6TerminalObjective['regionKind'] },
	over: Partial<Ws6TerminalObjective> = {},
): Ws6TerminalObjective => ({
	objectiveId: id,
	kind: family.kind,
	regionKind: family.regionKind,
	channel: 0,
	leaves: [0],
	areasM2: family.kind === 'peak' ? [1] : null,
	fraction: 0.1,
	scaleBySource: [100, 50],
	floorFraction: 0,
	floorBySource: [0, 0],
	...over,
});

describe('CP3C.2 six-family baseline inventory', () => {
	it('exports every objective by stable ID, source, technique, root and seed and reproduces the gate', () => {
		const families: readonly { readonly kind: 'flux' | 'peak'; readonly regionKind: Ws6TerminalObjective['regionKind'] }[] = [
			{ kind: 'flux', regionKind: 'base-tile' },
			{ kind: 'flux', regionKind: 'chart-component' },
			{ kind: 'flux', regionKind: 'd1-patch' },
			{ kind: 'flux', regionKind: 'display-footprint' },
			{ kind: 'flux', regionKind: 'voted-interior' },
			{ kind: 'peak', regionKind: 'voted-interior' },
		];
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun', 'sky'],
			leafCount: 2,
			objectives: families.map((family, index) =>
				objective(`${family.kind}:${family.regionKind}:objective-${index}`, family, {
					leaves: [index % 2],
					areasM2: family.kind === 'peak' ? [1] : null,
					scaleBySource: [100, 50],
				}),
			),
			requiredCasters: [[], []],
		};
		// Slot totals: 5 flux objectives (one slot each) + 1 peak objective (one leaf) = 6.
		const forwardSun = [4, 9, 4, 16, 36, 400];
		const gatherSun = [1, 0, 1, 4, 9, 100];
		const planarSun = [0, 1, 0, 0, 4, 0];
		const forwardSky = [1, 4, 1, 0, 4, 36];
		const gatherSky = [0, 0, 0, 0, 1, 9];
		const planarSky = [0, 0, 0, 0, 0, 0];
		const add = (a: readonly number[], b: readonly number[], c: readonly number[]) =>
			a.map((value, i) => value + b[i]! + c[i]!);
		const evidence: Ws6TerminalEvidence = {
			varianceBySource: [add(forwardSun, gatherSun, planarSun), add(forwardSky, gatherSky, planarSky)],
			gatheredBySource: [
				[0.5, 0.4, 0.3, 0.2, 0.1, 0.05],
				[0.25, 0.2, 0.15, 0.1, 0.05, 0.025],
			],
			casters: [],
			fieldNoise: { relativeRms: 0.02, target: 0.05, met: true, contrasts: 7 },
		};
		const rootsBySource = [
			[4096, 4096, 4096, 4096, 4096, 4096, 4096, 4096],
			[2048, 2048, 2048, 2048, 2048, 2048, 2048, 2048],
		];
		const inventory = buildWs6BaselineInventory({
			targets,
			evidence,
			randomizationIdsBySource: {
				sun: Array.from({ length: 8 }, (_, r) => `design:sun:r${r}`),
				sky: Array.from({ length: 8 }, (_, r) => `design:sky:r${r}`),
			},
			designEpoch: 'design',
			planKey: 'plan-1',
			techniques: [
				{
					forward: {
						variance: forwardSun,
						drawnPerReplicate: rootsBySource[0]!,
						scoringReplicates: [8, 8, 8, 7, 6, 2],
						scoredRoots: [900, 800, 700, 60, 50, 4],
					},
					gather: { variance: gatherSun, drawnPerReplicate: new Array<number>(8).fill(64) },
					planar: { variance: planarSun, drawnPerReplicate: null },
				},
				// The sky integrates no planar words: its share is absent, not zero.
				{
					forward: { variance: forwardSky, drawnPerReplicate: rootsBySource[1]! },
					gather: { variance: gatherSky, drawnPerReplicate: new Array<number>(8).fill(64) },
				},
			],
		});
		expect(inventory.families.map((family) => family.family)).toEqual([...WS6_INVENTORY_FAMILIES]);
		expect(inventory.rows).toHaveLength(families.length);
		expect(inventory.designEpoch).toBe('design');
		expect(inventory.planKey).toBe('plan-1');
		expect(inventory.replicates).toBe(8);
		expect(inventory.fieldNoise).toEqual(evidence.fieldNoise);
		// Every technique drew a number of its own, and none is repeated for another.
		expect(inventory.sources).toEqual([
			{
				sourceId: 'sun',
				techniques: [
					{ technique: 'forward', drawnPerReplicate: rootsBySource[0] },
					{ technique: 'gather', drawnPerReplicate: new Array(8).fill(64) },
					{ technique: 'planar', drawnPerReplicate: null },
				],
				seeds: Array.from({ length: 8 }, (_, r) => `design:sun:r${r}`),
			},
			{
				sourceId: 'sky',
				techniques: [
					{ technique: 'forward', drawnPerReplicate: rootsBySource[1] },
					{ technique: 'gather', drawnPerReplicate: new Array(8).fill(64) },
				],
				seeds: Array.from({ length: 8 }, (_, r) => `design:sky:r${r}`),
			},
		]);
		const report = evaluateWs6TerminalChecks(targets, evidence);
		for (const group of report.groups) {
			const family = inventory.families.find((entry) => entry.family === group.group)!;
			expect(family.objectives).toBe(group.objectives);
			expect(family.missed).toBe(group.missed);
			expect(family.unsupported).toBe(group.unsupported);
		}
		for (const row of inventory.rows) {
			expect(row.sources).toHaveLength(5);
			const varianceShares = row.sources.reduce((total, share) => total + share.varianceShare, 0);
			expect(varianceShares).toBeCloseTo(1, 12);
			const targetShare = row.sources.reduce(
				(total, share) => total + (share.technique === 'forward' ? share.targetShare : 0),
				0,
			);
			expect(targetShare).toBeCloseTo(1, 12);
			expect(row.dominantTechnique).toBe('forward');
			expect(row.status).toBeDefined();
			expect(row.cause).toBeDefined();
		}
		expect(
			inventory.rows.map(({ sources: [forward] }) => [
				forward!.scoredRoots,
				forward!.scoringReplicates,
			]),
		).toEqual([
			[900, 8],
			[800, 8],
			[700, 8],
			[60, 7],
			[50, 6],
			[4, 2],
		]);
		expect(inventory.rows.every(({ sources: [, gather] }) => gather!.scoredRoots === null)).toBe(true);
		// The sun has far more variance than the sky and forward dominates; the peak row misses.
		const peak = inventory.rows.find((row) => row.family === 'peak:voted-interior')!;
		expect(peak).toMatchObject({ status: 'missed', cause: 'unproven', dominantTechnique: 'forward' });
		expect(peak.target).toBeCloseTo(Math.max(0.1 * (150 + 0.075), 0), 12);
	});

	const single = (over: Partial<Ws6TerminalObjective> = {}): Ws6TerminalTargets => ({
		contract: 'g4-ws6-terminal-targets/v1',
		sourceIds: ['sun', 'sky'],
		leafCount: 2,
		objectives: [
			objective('peak', { kind: 'peak', regionKind: 'voted-interior' }, { leaves: [0, 1], areasM2: [1, 1] }),
			objective('flux', { kind: 'flux', regionKind: 'base-tile' }, over),
		],
		requiredCasters: [[], []],
	});

	it('calls a spread that the GPU measured as one what it is, and refuses a breakdown that lacks light', () => {
		const targets = single();
		const evidence: Ws6TerminalEvidence = {
			varianceBySource: [
				[1, 2, 3],
				[4, 5, 6],
			],
			casters: [],
		};
		const inventory = buildWs6BaselineInventory({ targets, evidence, techniques: [null, null] });
		for (const row of inventory.rows)
			expect(row.sources.map(({ technique }) => technique)).toEqual(['combined', 'combined']);
		expect(inventory.sources[0]!.techniques).toEqual([
			{ technique: 'combined', drawnPerReplicate: null },
		]);
		expect(() =>
			buildWs6BaselineInventory({
				targets,
				evidence,
				techniques: [{ forward: { variance: [0, 0, 0], drawnPerReplicate: null } }, null],
			}),
		).toThrow('ws6-inventory-technique-mismatch:sun');
	});

	it('weighs gathered light by its objective, not by the slot that it is scored in', () => {
		const inventory = buildWs6BaselineInventory({
			targets: single({ scaleBySource: [0, 0] }),
			evidence: {
				varianceBySource: [
					[0, 0, 1],
					[0, 0, 1],
				],
				gatheredBySource: [
					[0, 30],
					[0, 10],
				],
				casters: [],
			},
		});
		const row = inventory.rows.find(({ objectiveId }) => objectiveId === 'flux')!;
		expect(row.sources.map(({ targetShare }) => targetShare)).toEqual([0.75, 0.25]);
	});

	it('counts each root once for every objective it lit, and only when it saw them all', () => {
		const targets: Ws6TerminalTargets = {
			...single(),
			sourceIds: ['sun'],
			objectives: [
				objective('both', { kind: 'flux', regionKind: 'base-tile' }, { leaves: [0, 1] }),
				objective('blue', { kind: 'flux', regionKind: 'base-tile' }, { leaves: [1], channel: 2 }),
			],
		};
		const scored = new Ws6ScoredRoots(targets, ['a', 'b']);
		const block = {
			count: 4,
			leaves: {
				names: ['b', 'a'],
				// The first root lights both cells, the second neither, the third one of them in blue.
				place: Uint32Array.of(0, 1, 0),
				ends: Uint32Array.of(2, 2, 3, 3),
				sums: Float64Array.of(1, 0, 0, 1, 0, 0, 0, 0, 5),
			},
		};
		scored.add('sun', 0, block);
		expect(scored.read('sun', [4])).toEqual([[1], [1]]);
		expect(scored.read('sun', [8])).toBeNull();
		// Replicates stay apart, and each has to be counted whole: their sum hides what one lacks.
		scored.add('sun', 1, block);
		scored.add('sun', 1, block);
		expect(scored.read('sun', [4, 8])).toEqual([[1, 2], [1, 2]]);
		expect(scored.read('sun', [8, 4])).toBeNull();
		expect(scored.read('sun', [6, 6])).toBeNull();
		expect(scored.read('sun', [4])).toBeNull();
		scored.forget('sun');
		expect(scored.read('sun', [4, 8])).toBeNull();
	});
});
