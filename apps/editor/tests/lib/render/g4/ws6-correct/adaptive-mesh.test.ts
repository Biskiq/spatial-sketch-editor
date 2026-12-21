/** WS6-correct production adaptive transport mesh selection and replay. */
import { describe, expect, it } from 'vitest';
import { createReceiverMesh } from '$lib/render/g4/receiver-coverage';
import {
	evaluateWs6ValidationBlock,
	orderWs6CostRankedSplits,
	replayWs6PartitionRefinement,
	selectWs6AdaptivePartition,
	summarizeWs6ValidationBlockVariance,
	summarizeWs6ValidationRegionVariance,
	type Ws6ReceiverObservation,
} from '$lib/render/g4/ws6-adaptive-mesh';
import { createWs6ProductionPlan, type Ws6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import { createPilotEpochRegistry } from '$lib/render/g4/receiver-epochs';
import { ws6PublishedReplyFlags } from '$lib/render/g4/ws6-delivery';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import { mirrorScene } from '../stage-6a-fixtures';

function squareMesh() {
	const cell = {
		leaf: {
			leafId: 'base',
			domainKey: 'v1-domain:test',
			occurrencePath: 'occ/a',
			meshRevision: '1',
			side: 'front' as const,
			component: 'v1-comp:occ/a:front:p1',
			chart: { kind: 's1-chart' as const, chartId: 'chart-a' },
			bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
			geometricAreaM2: 1,
			coveredAreaM2: 1,
			supportErrorM2: 0,
			coverageStatus: 'supported' as const,
		},
		barrierGroup: 'barrier-a',
	};
	const built = createReceiverMesh({
		partitionGeneration: 'test-part/v1',
		coverageRevision: 'cov-1',
		contactRevision: 'contact-1',
		cells: [cell],
	});
	if (!built.ok) throw new Error(built.message);
	return built.mesh;
}

function stream(cellId: string, point: [number, number], roots: number): Ws6ReceiverObservation[] {
	const observations: Ws6ReceiverObservation[] = [];
	for (let i = 0; i < roots; i++)
		observations.push({
			cellId,
			pointChart: point,
			weight: 1,
			rootId: `root-${i}`,
		});
	return observations;
}

describe('WS6 adaptive transport mesh selection', () => {
	it('allocates canonical pilot seed tuples, refuses duplicates and replays identically', () => {
		const estimation = {
			measurementEpoch: 'est-measure',
			designEpoch: 'est-design',
			randomizationIds: ['est-rand'],
		};
		const request = {
			sourceId: 'sun',
			estimation,
			runNamespace: 'ws6-run-1',
			recipeKey: 'recipe-a',
			physicalRevision: 'phys-1',
			designAttempt: 0,
			role: 'validation' as const,
			wave: 0,
			replicateIds: ['r0', 'r1'],
		};
		const registry = createPilotEpochRegistry();
		const first = registry.allocate(request);
		expect(first.ok).toBe(true);
		if (!first.ok) return;
		expect(first.epoch.role).toBe('validation');
		expect(first.epoch.seedTuples).toHaveLength(2);
		expect(first.epoch.seedTuples![0]).toMatchObject({
			runNamespace: 'ws6-run-1',
			recipeKey: 'recipe-a',
			physicalRevision: 'phys-1',
			designAttempt: 0,
			role: 'validation',
			wave: 0,
			sourceId: 'sun',
			replicateId: 'r0',
		});
		expect(first.epoch.seedTuples![0]!.randomizationId).not.toBe(
			first.epoch.seedTuples![1]!.randomizationId,
		);
		expect(registry.validate(first.epoch, estimation).ok).toBe(true);
		const duplicate = registry.allocate(request);
		expect(duplicate.ok).toBe(false);
		if (!duplicate.ok) expect(duplicate.reason).toBe('duplicate-pilot-identity');
		const missingRecipe = registry.allocate({ ...request, recipeKey: '' });
		expect(missingRecipe.ok).toBe(false);
		if (!missingRecipe.ok) expect(missingRecipe.reason).toBe('invalid-recipe-key');
		const replayed = createPilotEpochRegistry().allocate(request);
		expect(replayed.ok).toBe(true);
		if (replayed.ok) {
			expect(replayed.epoch.epochId).toBe(first.epoch.epochId);
			expect(replayed.epoch.seedTuples).toEqual(first.epoch.seedTuples);
		}
		const otherNamespace = registry.allocate({ ...request, runNamespace: 'ws6-run-2' });
		expect(otherNamespace.ok).toBe(true);
		if (otherNamespace.ok)
			expect(otherNamespace.epoch.measurementEpoch).not.toBe(first.epoch.measurementEpoch);
		const shared = {
			...estimation,
			randomizationIds: [first.epoch.seedTuples![0]!.randomizationId],
		};
		expect(registry.validate(first.epoch, shared).ok).toBe(false);
	});

	it('ranks cost-weighted splits and reserves one eighth per source/caster/component group', () => {
		const candidates = [
			{
				cellId: 'a-cell',
				priority: 1,
				deltaWork: 4,
				deltaBytes: 100,
				depth: 1,
				chartKey: 'chart-a',
				row: 0,
				column: 0,
			},
			{
				cellId: 'b-cell',
				priority: 1,
				deltaWork: 4,
				deltaBytes: 100,
				depth: 1,
				chartKey: 'chart-a',
				row: 0,
				column: 1,
			},
			{
				cellId: 'cheap',
				priority: 32,
				deltaWork: 4,
				deltaBytes: 100,
				depth: 1,
				chartKey: 'chart-a',
				row: 1,
				column: 0,
			},
			{
				cellId: 'expensive',
				priority: 64,
				deltaWork: 8,
				deltaBytes: 800,
				depth: 1,
				chartKey: 'chart-a',
				row: 1,
				column: 1,
			},
		];
		const anchors = [
			{ groupKey: 'sun\u0000caster-b\u0000comp-1', cellId: 'b-cell' },
			{ groupKey: 'sun\u0000caster-a\u0000comp-1', cellId: 'a-cell' },
		];
		const ranked = orderWs6CostRankedSplits({
			candidates,
			anchors,
			workFree: 1000,
			bytesFree: 10_000,
			workBudget: 64,
			bytesBudget: 10_000,
		});
		expect(ranked.reservedCellIds).toEqual(['a-cell', 'b-cell']);
		expect(ranked.orderedCellIds.slice(0, 2)).toEqual(['a-cell', 'b-cell']);
		expect(ranked.orderedCellIds.indexOf('cheap')).toBeLessThan(
			ranked.orderedCellIds.indexOf('expensive'),
		);
		const quotaLimited = orderWs6CostRankedSplits({
			candidates,
			anchors,
			workFree: 1000,
			bytesFree: 10_000,
			workBudget: 32,
			bytesBudget: 10_000,
		});
		expect(quotaLimited.reservedCellIds).toEqual(['a-cell']);
		expect(quotaLimited.orderedCellIds[0]).toBe('a-cell');
		expect(quotaLimited.orderedCellIds.indexOf('cheap')).toBeLessThan(
			quotaLimited.orderedCellIds.indexOf('b-cell'),
		);
		const byteLimited = orderWs6CostRankedSplits({
			candidates,
			anchors,
			workFree: 1000,
			bytesFree: 10_000,
			workBudget: 64,
			bytesBudget: 400,
		});
		expect(byteLimited.reservedCellIds).toEqual([]);
	});

	it('retains weak bits across designs and coarsens balanced siblings after two weak votes', () => {
		const mesh = squareMesh();
		const distributed = (prefix: string, counts: readonly number[]) => {
			const centers: readonly [number, number][] = [
				[0.25, 0.25],
				[0.75, 0.25],
				[0.25, 0.75],
				[0.75, 0.75],
			];
			const observations: Ws6ReceiverObservation[] = [];
			let root = 0;
			for (let quadrant = 0; quadrant < 4; quadrant++)
				for (let i = 0; i < (counts[quadrant] ?? 0); i++)
					observations.push({
						cellId: 'base',
						pointChart: centers[quadrant]!,
						weight: 1,
						rootId: `${prefix}-${root++}`,
					});
			return observations;
		};
		const strong = selectWs6AdaptivePartition({
			mesh,
			streams: [
				{
					sourceId: 'sun',
					roots: 128,
					a: stream('base', [0.25, 0.25], 96),
					b: stream('base', [0.25, 0.25], 96),
				},
			],
			floorM: 0.5,
			maxLiveCells: 64,
			maxWork: 1000,
		});
		expect(strong.ok).toBe(true);
		if (!strong.ok) return;
		expect(strong.refined).toBe(true);
		expect(Object.keys(strong.weakBits).sort()).toEqual([
			'base',
			'base:q0',
			'base:q1',
			'base:q2',
			'base:q3',
		]);
		expect(Object.values(strong.weakBits).every((value) => value === 0)).toBe(true);
		// Each base quadrant and the base box have 96 observations with J=0:
		// e>=64 but below the lower retain threshold (J>=0.0425, eJ>=10).
		const uniformGrid = (prefix: string) => {
			const observations: Ws6ReceiverObservation[] = [];
			let root = 0;
			for (let row = 0; row < 4; row++)
				for (let column = 0; column < 4; column++)
					for (let i = 0; i < 24; i++)
						observations.push({
							cellId: 'base',
							pointChart: [(column + 0.5) / 4, (row + 0.5) / 4],
							weight: 1,
							rootId: `${prefix}-${root++}`,
						});
			return observations;
		};
		const firstWeak = selectWs6AdaptivePartition({
			mesh,
			streams: [
				{
					sourceId: 'sun',
					roots: 512,
					a: uniformGrid('a'),
					b: uniformGrid('b'),
				},
			],
			floorM: 0.5,
			maxLiveCells: 64,
			maxWork: 1000,
			priorRefinement: { splitRounds: strong.splitRounds, weakBits: strong.weakBits },
		});
		expect(firstWeak.ok).toBe(true);
		if (!firstWeak.ok) return;
		expect(firstWeak.refined).toBe(true);
		expect(firstWeak.coarsenedCellIds).toEqual([]);
		expect(Object.keys(firstWeak.weakBits).sort()).toEqual([
			'base',
			'base:q0',
			'base:q1',
			'base:q2',
			'base:q3',
		]);
		expect(Object.values(firstWeak.weakBits).every((value) => value === 1)).toBe(true);
		expect(firstWeak.labels).toContain('ws6-adaptive-retained');
		expect(firstWeak.labels).toContain('ws6-adaptive-weak-bit');
		const unknown = selectWs6AdaptivePartition({
			mesh,
			streams: [{ sourceId: 'sun', roots: 128, a: [], b: [] }],
			floorM: 0.5,
			maxLiveCells: 64,
			maxWork: 1000,
			priorRefinement: { splitRounds: firstWeak.splitRounds, weakBits: firstWeak.weakBits },
		});
		expect(unknown.ok).toBe(true);
		if (!unknown.ok) return;
		expect(unknown.refined).toBe(true);
		expect(unknown.coarsenedCellIds).toEqual([]);
		expect(unknown.weakBits).toEqual(firstWeak.weakBits);
		expect(unknown.labels).toContain('ws6-adaptive-weak-bit');
		const retained = selectWs6AdaptivePartition({
			mesh,
			streams: [
				{
					sourceId: 'sun',
					roots: 128,
					a: distributed('a', [38, 20, 19, 19]),
					b: distributed('b', [38, 20, 19, 19]),
				},
			],
			floorM: 0.5,
			maxLiveCells: 64,
			maxWork: 1000,
			priorRefinement: { splitRounds: [['base']], weakBits: { base: 0 } },
		});
		expect(retained.ok).toBe(true);
		if (!retained.ok) return;
		expect(retained.refined).toBe(true);
		expect(retained.weakBits).toEqual({ base: 0 });
		expect(retained.labels).toContain('ws6-adaptive-retained');
		expect(retained.labels).not.toContain('ws6-adaptive-weak-bit');
		const secondWeak = selectWs6AdaptivePartition({
			mesh,
			streams: [
				{
					sourceId: 'sun',
					roots: 512,
					a: uniformGrid('a'),
					b: uniformGrid('b'),
				},
			],
			floorM: 0.5,
			maxLiveCells: 64,
			maxWork: 1000,
			priorRefinement: { splitRounds: firstWeak.splitRounds, weakBits: firstWeak.weakBits },
		});
		expect(secondWeak.ok).toBe(true);
		if (!secondWeak.ok) return;
		expect(secondWeak.refined).toBe(false);
		expect(secondWeak.mesh.leafIds).toEqual(mesh.leafIds);
		expect(secondWeak.splitRounds).toEqual([]);
		expect(secondWeak.coarsenedCellIds).toEqual([
			'base',
			'base:q0',
			'base:q1',
			'base:q2',
			'base:q3',
		]);
		expect(secondWeak.weakBits).toEqual({});
		expect(secondWeak.labels).toContain('ws6-adaptive-coarsened');
	});

	it('selects no split on uniform or empty A/B observations', () => {
		const mesh = squareMesh();
		const empty = selectWs6AdaptivePartition({
			mesh,
			streams: [{ sourceId: 'sun', roots: 256, a: [], b: [] }],
		});
		expect(empty.ok).toBe(true);
		if (!empty.ok) return;
		expect(empty.refined).toBe(false);
		expect(empty.mesh).toBe(mesh);
		expect(empty.labels).toContain('ws6-discovery-ab');
		expect(empty.labels).toContain('ws6-discovery-no-vote');

		const uniformObservations = (prefix: string): Ws6ReceiverObservation[] => {
			const observations: Ws6ReceiverObservation[] = [];
			for (let row = 0; row < 8; row++)
				for (let column = 0; column < 16; column++)
					observations.push({
						cellId: 'base',
						pointChart: [(column + 0.5) / 16, (row + 0.5) / 8],
						weight: 1,
						rootId: `${prefix}-${row}-${column}`,
					});
			return observations;
		};
		// Uniform 128-root coverage gives J = 0 at base and ESS < 64 finer.
		const symmetric = selectWs6AdaptivePartition({
			mesh,
			streams: [
				{
					sourceId: 'sun',
					roots: 128,
					a: uniformObservations('a'),
					b: uniformObservations('b'),
				},
			],
		});
		expect(symmetric.ok).toBe(true);
		if (!symmetric.ok) return;
		expect(symmetric.refined).toBe(false);
	});

	it('refines a strong independent A/B quadrant vote, replays identically and binds plan identity', () => {
		const mesh = squareMesh();
		const a = stream('base', [0.25, 0.25], 96);
		const b = stream('base', [0.25, 0.25], 96);
		const selected = selectWs6AdaptivePartition({
			mesh,
			streams: [{ sourceId: 'sun', roots: 128, a, b }],
			floorM: 0.0009765625,
			maxLiveCells: 64,
			maxWork: 1000,
		});
		expect(selected.ok).toBe(true);
		if (!selected.ok) return;
		expect(selected.refined).toBe(true);
		expect(selected.votes.length).toBeGreaterThan(0);
		expect(selected.splitRounds.length).toBeGreaterThan(0);
		expect(selected.mesh.partitionGeneration).not.toBe(mesh.partitionGeneration);
		expect(selected.labels).toContain('ws6-discovery-vote');
		expect(selected.labels).toContain('ws6-adaptive-refined');
		const leafIds = selected.mesh.cells.filter((cell) => cell.isLeaf).map((cell) => cell.cellId);
		expect(leafIds.some((id) => id.includes(':q0'))).toBe(true);
		expect(leafIds.length).toBeGreaterThan(mesh.leafCount);

		const replayed = replayWs6PartitionRefinement(mesh, selected.splitRounds, { maxLiveCells: 64 });
		expect(replayed.ok).toBe(true);
		if (!replayed.ok) return;
		expect(replayed.mesh.partitionGeneration).toBe(selected.mesh.partitionGeneration);
		expect(replayed.mesh.leafIds).toEqual(selected.mesh.leafIds);
		expect(replayed.mesh.areaErrorM2).toBe(selected.mesh.areaErrorM2);

		const plan = createWs6ProductionPlan({
			sources: [{ sourceId: 'sun', targetRoots: 32768, exponent: 0 }],
			partitionRefinement: {
				baseCellSizeM: 1,
				splitRounds: selected.splitRounds,
				partitionGeneration: selected.mesh.partitionGeneration,
			},
		});
		expect(plan.ok).toBe(true);
		if (!plan.ok) return;
		expect(plan.plan.partitionRefinement).toMatchObject({
			baseCellSizeM: 1,
			partitionGeneration: selected.mesh.partitionGeneration,
		});
		const basePlan = createWs6ProductionPlan({
			sources: [{ sourceId: 'sun', targetRoots: 32768, exponent: 0 }],
		});
		expect(basePlan.ok).toBe(true);
		if (basePlan.ok) expect(plan.plan.planKey).not.toBe(basePlan.plan.planKey);
		const retriedPlan = createWs6ProductionPlan({
			sources: [{ sourceId: 'sun', targetRoots: 32768, exponent: 0 }],
			partitionRefinement: {
				baseCellSizeM: 1,
				splitRounds: selected.splitRounds,
				partitionGeneration: selected.mesh.partitionGeneration,
				discoveryAttempt: 1,
			},
		});
		expect(retriedPlan.ok).toBe(true);
		if (retriedPlan.ok) {
			expect(retriedPlan.plan.planKey).not.toBe(plan.plan.planKey);
			expect(retriedPlan.plan.partitionRefinement?.discoveryAttempt).toBe(1);
		}
		const invalidAttempt = createWs6ProductionPlan({
			sources: [{ sourceId: 'sun', targetRoots: 32768, exponent: 0 }],
			partitionRefinement: {
				baseCellSizeM: 1,
				splitRounds: selected.splitRounds,
				partitionGeneration: selected.mesh.partitionGeneration,
				discoveryAttempt: 2,
			},
		});
		expect(invalidAttempt.ok).toBe(false);
		if (!invalidAttempt.ok) expect(invalidAttempt.reason).toBe('invalid-partition-discovery-attempt');
	});

	it('evaluates an independent validation block for retry, clear and limited outcomes', () => {
		const mesh = squareMesh();
		const strong = () =>
			selectWs6AdaptivePartition({
				mesh,
				streams: [
					{
						sourceId: 'sun',
						roots: 128,
						a: stream('base', [0.25, 0.25], 96),
						b: stream('base', [0.25, 0.25], 96),
					},
				],
				maxWork: 1000,
			});
		expect(strong().ok).toBe(true);
		const validationStreams = [
			{
				sourceId: 'sun',
				roots: 128,
				a: stream('base', [0.25, 0.25], 96),
				b: stream('base', [0.25, 0.25], 96),
			},
		];
		const unresolved = evaluateWs6ValidationBlock({
			mesh,
			streams: validationStreams,
			maxWork: 1000,
		});
		expect(unresolved.ok).toBe(true);
		if (unresolved.ok) {
			expect(unresolved.requiresRetry).toBe(true);
			expect(unresolved.labels).toContain('ws6-adaptive-validation-unresolved');
		}
		const clear = evaluateWs6ValidationBlock({
			mesh,
			streams: [{ sourceId: 'sun', roots: 128, a: [], b: [] }],
		});
		expect(clear.ok).toBe(true);
		if (clear.ok) {
			expect(clear.requiresRetry).toBe(false);
			expect(clear.labels).toContain('ws6-adaptive-validation-clear');
		}
		const lowEvidence = evaluateWs6ValidationBlock({
			mesh,
			streams: [
				{ sourceId: 'sun', roots: 128, a: stream('base', [0.25, 0.25], 8), b: [] },
			],
		});
		expect(lowEvidence.ok).toBe(true);
		if (lowEvidence.ok) {
			expect(lowEvidence.requiresRetry).toBe(true);
			expect(lowEvidence.labels).toContain('ws6-adaptive-validation-low-evidence');
			expect(lowEvidence.deficiencies).toContain('low-evidence:sun:a');
		}
		const newCaster = evaluateWs6ValidationBlock({
			mesh,
			streams: [
				{
					sourceId: 'sun',
					roots: 128,
					a: stream('base', [0.25, 0.25], 96).map((entry) => ({
						...entry,
						casterId: 'new-mirror',
					})),
					b: stream('base', [0.25, 0.25], 96),
					knownCasters: ['known-mirror'],
				},
			],
		});
		expect(newCaster.ok).toBe(true);
		if (newCaster.ok) {
			expect(newCaster.requiresRetry).toBe(true);
			expect(newCaster.labels).toContain('ws6-adaptive-validation-new-caster');
		}
		const unprovedCaster = evaluateWs6ValidationBlock({
			mesh,
			streams: [
				{
					sourceId: 'sun',
					roots: 128,
					a: stream('base', [0.25, 0.25], 96).map((entry) => ({
						...entry,
						casterId: 'mirror',
					})),
					b: stream('base', [0.25, 0.25], 96).map((entry) => ({
						...entry,
						casterId: 'mirror',
					})),
					knownCasters: ['mirror'],
					splitCasterEvidence: {
						a: { mirror: { scoredRoots: 10, ess: 10 } },
						b: { mirror: { scoredRoots: 96, ess: 96 } },
					},
				},
			],
		});
		expect(unprovedCaster.ok).toBe(true);
		if (unprovedCaster.ok) {
			expect(unprovedCaster.requiresRetry).toBe(true);
			expect(unprovedCaster.labels).toContain('ws6-adaptive-validation-unproved-caster');
			expect(unprovedCaster.deficiencies).toContain('unproved-caster:sun:a:mirror');
			expect(unprovedCaster.deficiencies).not.toContain('unproved-caster:sun:b:mirror');
		}
		const validationVariance = summarizeWs6ValidationBlockVariance([
			{
				sourceId: 'sun',
				roots: 4,
				a: [
					{ cellId: 'base', pointChart: [0.25, 0.25], weight: 2, lumaWeight: 1, rootId: 'r1' },
					{ cellId: 'base', pointChart: [0.25, 0.25], weight: 2, lumaWeight: 1, rootId: 'r1' },
					{ cellId: 'base', pointChart: [0.25, 0.25], weight: 2, lumaWeight: 2, rootId: 'r2' },
				],
				b: [
					{ cellId: 'base', pointChart: [0.25, 0.25], weight: 2, lumaWeight: 2, rootId: 'r3' },
					{ cellId: 'base', pointChart: [0.25, 0.25], weight: 2, lumaWeight: 2, rootId: 'r4' },
				],
			},
		]);
		expect(validationVariance.ok).toBe(true);
		if (validationVariance.ok) {
			const summary = validationVariance.bySource.sun!;
			expect(summary.roots).toBe(8);
			expect(summary.observedRoots).toBe(4);
			expect(summary.mean).toBeCloseTo(1, 12);
			expect(summary.variance).toBeCloseTo(8 / 7, 12);
			expect(summary.allZero).toBe(false);
		}
		expect(
			summarizeWs6ValidationBlockVariance([
				{ sourceId: 'sun', roots: 0, a: [], b: [] },
			]).ok,
		).toBe(false);
		const regionStreams = [
			{
				sourceId: 'sun',
				roots: 8,
				a: [
					{ cellId: 'base', pointChart: [0.25, 0.25] as [number, number], weight: 2, lumaWeight: 1, rootId: 'r1' },
					{ cellId: 'base', pointChart: [0.25, 0.25] as [number, number], weight: 2, lumaWeight: 1, rootId: 'r1' },
					{ cellId: 'base', pointChart: [0.25, 0.25] as [number, number], weight: 2, lumaWeight: 2, rootId: 'r2' },
					{ cellId: 'base', pointChart: [0.75, 0.75] as [number, number], weight: 2, lumaWeight: 4, rootId: 'r5' },
				],
				b: [
					{ cellId: 'base', pointChart: [0.25, 0.25] as [number, number], weight: 2, lumaWeight: 2, rootId: 'r3' },
					{ cellId: 'base', pointChart: [0.25, 0.25] as [number, number], weight: 2, lumaWeight: 2, rootId: 'r4' },
				],
			},
		];
		const chartKey = mesh.cells.find((cell) => cell.isLeaf)!.chartKey;
		const regionVariance = summarizeWs6ValidationRegionVariance({
			mesh,
			streams: regionStreams,
			leafPatchKeys: { base: 'patch-1' },
			votes: [{ chartKey, level: 1, i: 0, j: 0 }],
			displayFootprints: [
				{ footprintId: 'fp-q0', chartKey, minU: 0, maxU: 0.5, minV: 0, maxV: 0.5 },
				{ footprintId: 'fp-q3', chartKey, minU: 0.5, maxU: 1, minV: 0.5, maxV: 1 },
			],
		});
		expect(regionVariance.ok).toBe(true);
		if (regionVariance.ok) {
			const kinds = new Set(regionVariance.regions.map((region) => region.regionKind));
			expect(kinds.has('chart-component')).toBe(true);
			expect(kinds.has('base-tile')).toBe(true);
			expect(kinds.has('d1-patch')).toBe(true);
			expect(kinds.has('voted-interior')).toBe(true);
			expect(kinds.has('display-footprint')).toBe(true);
			const q0 = regionVariance.regions.find(
				(region) => region.regionId === 'display-footprint:fp-q0',
			);
			const q3 = regionVariance.regions.find(
				(region) => region.regionId === 'display-footprint:fp-q3',
			);
			expect(q0?.bySource.sun?.observedRoots).toBe(4);
			expect(q3?.bySource.sun?.observedRoots).toBe(1);
			expect(q0?.bySource.sun?.variance).not.toBeCloseTo(q3?.bySource.sun?.variance ?? 0, 12);
			const baseRegion = regionVariance.regions.find(
				(region) => region.regionId === 'base-tile:base',
			);
			expect(baseRegion?.bySource.sun?.observedRoots).toBe(5);
			expect(regionVariance.leafVariancesBySource.sun?.base).toBeCloseTo(
				baseRegion?.bySource.sun?.variance ?? -1,
				12,
			);
		}
		expect(
			summarizeWs6ValidationRegionVariance({
				mesh,
				streams: [
					{ sourceId: 'sun', roots: 1, a: [], b: [] },
					{ sourceId: 'sun', roots: 1, a: [], b: [] },
				],
			}).ok,
		).toBe(false);
		const limited = evaluateWs6ValidationBlock({
			mesh,
			streams: validationStreams,
			maxLiveCells: 1,
		});
		expect(limited.ok).toBe(true);
		if (limited.ok) {
			expect(limited.limited).toBe(true);
			expect(limited.labels).toContain('ws6-adaptive-validation-limited');
		}
		const progressFlags = ws6PublishedReplyFlags({
			labels: [
				'ws6-adaptive-validation-limited',
				'ws6-support-split-closure-at-depth-limit',
				'ws6-sparse-pilot-view',
			],
			variability: {
				perSource: { sun: { flux: 100, standardError: 4 } },
			} as never,
			allocation: {
				sources: [
					{
						sourceId: 'sun',
						sparse: false,
						unresolvedFlags: ['sparse-objective:shape'],
					},
				],
			} as never,
		});
		expect(progressFlags).toMatchObject({
			unresolvedDiscovery: true,
			unqualifiedCoverage: true,
			unboundedTails: true,
			missingSampledStrata: true,
		});
		expect(progressFlags?.terminalLinearSeChecks).toEqual([
			{
				objectiveId: 'terminal-chart-flux',
				sourceId: 'sun',
				se: 4,
				target: 3,
			},
		]);
	}, 20_000);

	it('respects the live-cell cap and reports a limited adaptive decision', () => {
		const mesh = squareMesh();
		const selected = selectWs6AdaptivePartition({
			mesh,
			streams: [{ sourceId: 'sun', roots: 128, a: stream('base', [0.25, 0.25], 96), b: stream('base', [0.25, 0.25], 96) }],
			maxLiveCells: 1,
		});
		expect(selected.ok).toBe(true);
		if (!selected.ok) return;
		expect(selected.refined).toBe(false);
		expect(selected.labels).toContain('ws6-adaptive-limited');
		expect(selected.labels).toContain('ws6-adaptive-rejected');
	});

	it('schedules blind A/B refinement in canonical allocation and replays it into a continuation', async () => {
		const fixture = await mirrorScene();
		const d1 = await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
		expect(d1.status).toBe('published');
		const allocation = await allocateCausticProductionPlan({
			scene: fixture.world.scene,
			d1: fixture.host,
			id: 2,
			epoch: fixture.epoch(),
			job: fixture.causticJob({
				replicates: 8,
				rootsPerReplicate: 4096,
				cellSizeM: 0.5,
				maxLeaves: 2048,
			}),
			stopped: () => false,
			observers: {},
		});
		expect(allocation.ok, allocation.ok ? '' : allocation.outcome.reason).toBe(true);
		if (!allocation.ok) return;
		expect(allocation.labels).toContain('ws6-discovery-ab');
		expect(allocation.labels).toContain('ws6-adaptive-refined');
		expect(allocation.labels).toContain('ws6-adaptive-validation');
		expect(allocation.labels).toContain('ws6-pilot-independent');
		expect(allocation.labels).not.toContain('ws6-adaptive-validation-new-caster');
		expect(allocation.labels).not.toContain('ws6-adaptive-validation-unproved-caster');
		expect(allocation.labels).not.toContain('ws6-discovery-low-evidence');
		expect(
			allocation.labels.includes('ws6-adaptive-validated') ||
				allocation.labels.includes('ws6-adaptive-validation-limited'),
		).toBe(true);
		const refinement = allocation.plan.partitionRefinement;
		expect(refinement).toBeDefined();
		if (!refinement) return;
		expect(refinement.splitRounds.length).toBeGreaterThan(0);
		const plan = {
			contract: 'g4-ws6-production-plan/v1',
			planKey: 'adaptive-replay-plan',
			replicateCount: 2,
			sources: [
				{
					sourceId: 'sun',
					targetRoots: 512,
					targetPerReplicate: 256,
					exponent: 0,
					sparse: false,
					unresolvedFlags: [],
					planReasons: [],
					milestones: [
						{
							sourceId: 'sun',
							step: 0,
							cumulativeRootsTotal: 512,
							cumulativePerReplicate: 256,
							appendTotal: 512,
							appendPerReplicate: 256,
						},
					],
				},
			],
			milestones: [
				{
					step: 0,
					sources: [
						{
							sourceId: 'sun',
							step: 0,
							cumulativeRootsTotal: 512,
							cumulativePerReplicate: 256,
							appendTotal: 512,
							appendPerReplicate: 256,
						},
					],
					ranges: [0, 1].map((replicateIndex) => ({
						sourceId: 'sun',
						replicateIndex,
						firstOrdinal: 0,
						count: 256,
					})),
				},
			],
			unresolvedFlags: [],
			planReasons: [],
			deterministicZeroSources: [],
			partitionRefinement: refinement,
		} as unknown as Ws6ProductionPlan;
		const opened = await openCausticContinuation({
			scene: fixture.world.scene,
			d1: fixture.host,
			id: 3,
			epoch: fixture.epoch(),
			job: fixture.causticJob({
				replicates: 2,
				rootsPerReplicate: 256,
				cellSizeM: 0.5,
				maxLeaves: 2048,
			}),
			stopped: () => false,
			continuationId: 'cont-adaptive-replay',
			plan,
			physicalKey: 'p-adaptive-replay',
			realizationKey: 'r-adaptive-replay',
			epochKey: `${fixture.epoch().project}:${fixture.epoch().source}:${fixture.epoch().assets}:${fixture.epoch().acceptance}`,
			captureKey: 'c-adaptive-replay',
		});
		if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
		try {
			const outcome = await opened.continuation.runStep({
				step: 0,
				ranges: plan.milestones[0]!.ranges,
				finalSeal: true,
			});
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
			expect(outcome.report.labels).toContain('ws6-adaptive-replayed');
			expect(outcome.report.labels).toContain('ws6-pilot-independent');
			expect(outcome.report.lifecycle.receiverGeometryKey).toContain(
				'g4-ws6-adaptive-geometry/v1',
			);
		} finally {
			opened.continuation.release('done');
		}
		// Retried designs bind discoveryAttempt=1 in the plan and replay the
		// attempt-scoped discovery guide with the exact split rounds.
		const retriedPlan = {
			...plan,
			planKey: 'adaptive-replay-plan-a1',
			partitionRefinement: { ...refinement, discoveryAttempt: 1 },
		} as Ws6ProductionPlan;
		const reopened = await openCausticContinuation({
			scene: fixture.world.scene,
			d1: fixture.host,
			id: 4,
			epoch: fixture.epoch(),
			job: fixture.causticJob({
				replicates: 2,
				rootsPerReplicate: 256,
				cellSizeM: 0.5,
				maxLeaves: 2048,
			}),
			stopped: () => false,
			continuationId: 'cont-adaptive-replay-a1',
			plan: retriedPlan,
			physicalKey: 'p-adaptive-replay-a1',
			realizationKey: 'r-adaptive-replay-a1',
			epochKey: `${fixture.epoch().project}:${fixture.epoch().source}:${fixture.epoch().assets}:${fixture.epoch().acceptance}`,
			captureKey: 'c-adaptive-replay-a1',
		});
		if (!reopened.ok) throw new Error(JSON.stringify(reopened.outcome));
		try {
			const outcome = await reopened.continuation.runStep({
				step: 0,
				ranges: retriedPlan.milestones[0]!.ranges,
				finalSeal: true,
			});
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
			expect(outcome.report.labels).toContain('ws6-adaptive-replayed');
		} finally {
			reopened.continuation.release('done');
		}
	}, 120_000);
});
