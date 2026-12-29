import { describe, expect, it } from 'vitest';
import { buildWs6BaselineInventory, WS6_INVENTORY_FAMILIES } from '$lib/render/g4/ws6-baseline-inventory';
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
			rootsBySource,
			randomizationIdsBySource: {
				sun: Array.from({ length: 8 }, (_, r) => `design:sun:r${r}`),
				sky: Array.from({ length: 8 }, (_, r) => `design:sky:r${r}`),
			},
			designEpoch: 'design',
			planKey: 'plan-1',
			technique: {
				forward: [forwardSun, forwardSky],
				gather: [gatherSun, gatherSky],
				planar: [planarSun, planarSky],
			},
		});
		expect(inventory.families.map((family) => family.family)).toEqual([...WS6_INVENTORY_FAMILIES]);
		expect(inventory.rows).toHaveLength(families.length);
		expect(inventory.designEpoch).toBe('design');
		expect(inventory.planKey).toBe('plan-1');
		expect(inventory.replicates).toBe(8);
		expect(inventory.fieldNoise).toEqual(evidence.fieldNoise);
		expect(inventory.sources).toEqual([
			{ sourceId: 'sun', scoredRoots: 32768, rootsPerReplicate: rootsBySource[0], seeds: Array.from({ length: 8 }, (_, r) => `design:sun:r${r}`) },
			{ sourceId: 'sky', scoredRoots: 16384, rootsPerReplicate: rootsBySource[1], seeds: Array.from({ length: 8 }, (_, r) => `design:sky:r${r}`) },
		]);
		const report = evaluateWs6TerminalChecks(targets, evidence);
		for (const group of report.groups) {
			const family = inventory.families.find((entry) => entry.family === group.group)!;
			expect(family.objectives).toBe(group.objectives);
			expect(family.missed).toBe(group.missed);
			expect(family.unsupported).toBe(group.unsupported);
			expect(family.scoredRootsBySource).toEqual({ sun: 32768, sky: 16384 });
		}
		for (const row of inventory.rows) {
			expect(row.scoredRoots).toBe(32768 + 16384);
			expect(row.seeds).toHaveLength(16);
			expect(row.sources).toHaveLength(6);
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
		// The sun has far more variance than the sky and forward dominates; the peak row misses.
		const peak = inventory.rows.find((row) => row.family === 'peak:voted-interior')!;
		expect(peak).toMatchObject({ status: 'missed', cause: 'variance', dominantTechnique: 'forward' });
		expect(peak.target).toBeCloseTo(Math.max(0.1 * (150 + 0.075), 0), 12);
	});
});
