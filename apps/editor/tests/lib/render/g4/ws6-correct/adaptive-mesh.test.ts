/** WS6-correct production adaptive transport mesh selection and replay. */
import { ws6RetainedNoise } from '$lib/render/g4/receiver-bandwidth';
import { createWs6NeumannOperator } from '$lib/render/g4/ws6-reconstruction';
import { describe, expect, it } from 'vitest';
import { createReceiverMesh } from '$lib/render/g4/receiver-coverage';
import {
	replayWs6PartitionRefinement,
	selectWs6AdaptivePartition,
	summarizeWs6ValidationRegionVariance,
	type Ws6ReceiverObservation,
} from '$lib/render/g4/ws6-adaptive-mesh';
import {
	WS6_FIELD_NOISE_TARGET,
	ws6FieldTargets,
} from '$lib/render/g4/ws6-field-targets';
import { createWs6ProductionPlan, ws6PlanKey, type Ws6ProductionPlan } from '$lib/render/g4/ws6-allocation';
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

	it('selects no split without light or on even light', () => {
		const mesh = squareMesh();
		const even = (prefix: string): Ws6ReceiverObservation[] =>
			Array.from({ length: 128 }, (_, index) => ({
				cellId: 'base',
				pointChart: [((index % 16) + 0.5) / 16, (Math.floor(index / 16) + 0.5) / 8],
				weight: 1,
				rootId: `${prefix}-${index}`,
			}));
		for (const [a, b] of [
			[[], []],
			[even('a'), even('b')],
		] as const) {
			const selected = selectWs6AdaptivePartition({
				mesh,
				streams: [{ sourceId: 'sun', roots: 128, a, b }],
				productionRoots: 32_768,
				maxLiveCells: 64,
			});
			if (!selected.ok) throw new Error(selected.message);
			expect(selected.refined).toBe(false);
			expect(selected.mesh).toBe(mesh);
			expect(selected.labels).toEqual(['ws6-adaptive-base']);
		}
	});

	it('leaves most evenly lit cells whole although their pilot is noisy', () => {
		let state = 7;
		const next = () => {
			state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
			return state / 2 ** 32;
		};
		const even = (prefix: string) =>
			Array.from(
				{ length: 128 },
				(_, index): Ws6ReceiverObservation => ({
					cellId: 'base',
					pointChart: [next(), next()],
					weight: 1,
					rootId: `${prefix}-${index}`,
				}),
			);
		let leaves = 0;
		for (let trial = 0; trial < 100; trial++) {
			const selected = selectWs6AdaptivePartition({
				mesh: squareMesh(),
				streams: [{ sourceId: 'sun', roots: 8192, a: even('a'), b: even('b') }],
				productionRoots: 131_072,
				maxLiveCells: 4096,
			});
			if (!selected.ok) throw new Error(selected.message);
			leaves += selected.mesh.leafCount;
		}
		expect(leaves / 100).toBeLessThan(6);
	});

	it('does not split on light only one half saw', () => {
		const selected = selectWs6AdaptivePartition({
			mesh: squareMesh(),
			streams: [
				{
					sourceId: 'sun',
					roots: 128,
					a: stream('base', [0.25, 0.25], 96),
					b: stream('base', [0.75, 0.75], 96),
				},
			],
			productionRoots: 1_048_576,
			maxLiveCells: 64,
		});
		if (!selected.ok) throw new Error(selected.message);
		expect(selected.refined).toBe(false);
	});

	it('refines further when more production roots can pay for smaller cells', () => {
		// A faint gradient over noisy light: worth resolving only with many roots.
		const gradient = (seed: number) =>
			Array.from({ length: 2048 }, (_, index): Ws6ReceiverObservation => {
				const u = ((index * 0.754877666 + seed) % 1) ** 0.8;
				return {
					cellId: 'base',
					pointChart: [u, (index * 0.569840291 + seed) % 1],
					weight: 1,
					rootId: `g${seed}-${index}`,
				};
			});
		const cells = (productionRoots: number) => {
			const selected = selectWs6AdaptivePartition({
				mesh: squareMesh(),
				streams: [{ sourceId: 'sun', roots: 65_536, a: gradient(0.1), b: gradient(0.6) }],
				productionRoots,
				maxLiveCells: 4096,
			});
			if (!selected.ok) throw new Error(selected.message);
			return selected.mesh.leafCount;
		};
		const counts = [2 ** 8, 2 ** 15, 2 ** 24].map(cells);
		expect(counts[0]).toBe(1);
		expect(counts[1]).toBeGreaterThanOrEqual(counts[0]!);
		expect(counts[2]).toBeGreaterThan(counts[1]!);
	});

	it('spends a tight cell budget where splitting removes the most error', () => {
		const mixed = [
			...stream('base', [0.1, 0.1], 400),
			...stream('base', [0.9, 0.9], 40).map((entry) => ({ ...entry, rootId: `${entry.rootId}-dim` })),
		];
		const selected = selectWs6AdaptivePartition({
			mesh: squareMesh(),
			streams: [{ sourceId: 'sun', roots: 4096, a: mixed, b: mixed }],
			productionRoots: 131_072,
			maxLiveCells: 10,
			floorM: 0.125,
		});
		if (!selected.ok) throw new Error(selected.message);
		expect(selected.mesh.leafCount).toBeLessThanOrEqual(10);
		expect(selected.labels).toContain('ws6-adaptive-limited');
		const smallest = selected.mesh.cells
			.filter((cell) => cell.isLeaf)
			.reduce((best, cell) => (cell.depth > best.depth ? cell : best));
		expect(smallest.cellId.startsWith('base:q0')).toBe(true);
	});

	it('predicts how much noise the reconstruction of equal cells leaves', () => {
		const n = 24;
		const cells = Array.from({ length: n * n }, (_, i) => ({
			cellId: String(i).padStart(4, '0'),
			areaM2: 1,
			nominalSideM: 1,
		}));
		const face = (a: number, b: number) => ({
			cellA: cells[a]!.cellId,
			cellB: cells[b]!.cellId,
			sharedEdgeLengthM: 1,
			centerToFaceA: 0.5,
			centerToFaceB: 0.5,
		});
		const subfaces = cells.flatMap((_, k) => [
			...(k + n < n * n ? [face(k, k + n)] : []),
			...((k + 1) % n > 0 ? [face(k, k + 1)] : []),
		]);
		for (const minimumCumulativeRoots of [100, 32_768, 131_072]) {
			const built = createWs6NeumannOperator({ cells, subfaces, minimumCumulativeRoots });
			if (!built.ok) throw new Error(built.reason);
			// Unit white noise keeps the squared length of the operator's row.
			const middle = (n * n) / 2 + n / 2;
			const row = built.operator.apply(cells.map((_, i) => (i === middle ? 1 : 0))).values;
			const kept = row.reduce((sum, value) => sum + value * value, 0);
			expect(ws6RetainedNoise(minimumCumulativeRoots)).toBeCloseTo(kept, 3);
		}
		expect(ws6RetainedNoise(131_072)).toBeCloseTo(0.83, 1);
	});

	it('doubles the noisiest source until the field target or the budget', () => {
		const source = (sourceId: string, rootNoise: number, meanWork = 1) => ({
			sourceId,
			rootNoise,
			meanWork,
		});
		const target = (rootNoise: number, maxRootsPerSource = 131_072) =>
			ws6FieldTargets({ sources: [source('sun', rootNoise)], signal: 1, maxRootsPerSource }).sun;
		// Raw noise that the reconstruction of `roots` brings to the target.
		const allowed = (roots: number, scale = 1) =>
			(WS6_FIELD_NOISE_TARGET ** 2 / ws6RetainedNoise(roots, scale)) * roots;
		expect(target(0)).toBe(32_768);
		expect(target(allowed(32_768) * 0.999)).toBe(32_768);
		expect(target(allowed(32_768) * 1.001)).toBe(65_536);
		expect(target(allowed(131_072) * 0.999)).toBe(131_072);
		// Past the budget the need is reported, not rounded down to the cap.
		expect(target(allowed(131_072) * 1.5)).toBe(262_144);
		// A wide radius removes most of the noise, so the same source needs fewer roots.
		const broad = { ...source('sky', allowed(131_072) * 0.999), broad: true };
		expect(
			ws6FieldTargets({ sources: [broad], signal: 1, maxRootsPerSource: 131_072 }).sky,
		).toBe(32_768);
		const pair = ws6FieldTargets({
			sources: [source('noisy', allowed(32_768) * 1.5), source('quiet', allowed(32_768) / 300)],
			signal: 1,
			maxRootsPerSource: 131_072,
		});
		expect(pair).toEqual({ noisy: 65_536, quiet: 32_768 });
	});

	it('refines where both halves agree, replays identically and binds plan identity', () => {
		const mesh = squareMesh();
		const a = stream('base', [0.25, 0.25], 96);
		const b = stream('base', [0.25, 0.25], 96);
		const selected = selectWs6AdaptivePartition({
			mesh,
			streams: [{ sourceId: 'sun', roots: 128, a, b }],
			productionRoots: 131_072,
			maxLiveCells: 64,
		});
		expect(selected.ok).toBe(true);
		if (!selected.ok) return;
		expect(selected.refined).toBe(true);
		expect(selected.splitRounds.length).toBeGreaterThan(0);
		expect(selected.mesh.partitionGeneration).not.toBe(mesh.partitionGeneration);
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
	});

	it('summarises pilot variance per region over every launched root', () => {
		const mesh = squareMesh();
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
			// Per-root sums 2, 2, 4, 2, 2 over 16 launched roots, zeros included.
			const summary = baseRegion?.bySource.sun;
			expect(summary?.roots).toBe(16);
			expect(summary?.mean).toBeCloseTo(12 / 16, 12);
			expect(summary?.variance).toBeCloseTo((32 - 144 / 16) / 15, 12);
			expect(regionVariance.leafChannelsBySource.sun?.base?.[0]).toEqual(
				baseRegion?.channelsBySource.sun?.[0],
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
	});

	it('derives progress flags from the published labels', () => {
		const progressFlags = ws6PublishedReplyFlags({
			labels: [
				'ws6-adaptive-limited',
				'ws6-support-split-closure-at-depth-limit',
				'ws6-sparse-pilot-view',
			],
			terminal: {
				contract: 'g4-ws6-terminal-report/v1',
				groups: [
					{
						group: 'flux:chart-component',
						objectives: 3,
						missed: 1,
						unsupported: 0,
						worstObjectiveId: 'flux:chart:c0',
						worstSe: 4,
						worstTarget: 3,
					},
				],
				casters: [],
			},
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
				objectiveId: 'flux:chart-component',
				sourceId: 'combined',
				se: 4,
				target: 3,
			},
		]);
		// Nobody counted the goals, so nobody can call them met.
		expect(progressFlags?.unsupportedUncertainty).toBe(true);
		// Production casters outrank what a pilot could not see.
		const seen = (sparse: boolean) =>
			ws6PublishedReplyFlags({
				labels: ['ws6-sparse-pilot-view'],
				terminal: {
					contract: 'g4-ws6-terminal-report/v1',
					groups: [],
					casters: [{ sourceId: 'sun', casterId: 'pane', sparse, reasons: [] }],
				},
				allocation: {
					sources: [{ sourceId: 'sun', sparse: true, unresolvedFlags: ['sparse-caster-support'] }],
				} as never,
			})?.missingSampledStrata;
		expect(seen(false)).toBeUndefined();
		expect(seen(true)).toBe(true);
		// A sealed report without frozen targets cannot claim settled accuracy.
		expect(ws6PublishedReplyFlags({ labels: [], allocation: null })).toEqual({
			unsupportedUncertainty: true,
		});
	}, 20_000);

	it('respects the live-cell cap and reports a limited adaptive decision', () => {
		const mesh = squareMesh();
		const selected = selectWs6AdaptivePartition({
			mesh,
			streams: [{ sourceId: 'sun', roots: 128, a: stream('base', [0.25, 0.25], 96), b: stream('base', [0.25, 0.25], 96) }],
			productionRoots: 32_768,
			maxLiveCells: 1,
		});
		expect(selected.ok).toBe(true);
		if (!selected.ok) return;
		expect(selected.refined).toBe(false);
		expect(selected.labels).toContain('ws6-adaptive-limited');
	});

	it('chooses the partition during allocation and replays it into a continuation', async () => {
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
		expect(allocation.labels).toContain('ws6-adaptive-refined');
		expect(allocation.labels).toContain('ws6-pilot-independent');
		expect(allocation.labels).not.toContain('ws6-discovery-low-evidence');
		const refinement = allocation.plan.partitionRefinement;
		expect(refinement).toBeDefined();
		if (!refinement) return;
		expect(refinement.splitRounds.length).toBeGreaterThan(0);
		const unnamed = {
			contract: 'g4-ws6-production-plan/v1',
			replicateCount: 2,
			workRoots: 512,
			sources: [
				{
					sourceId: 'sun',
					targetRoots: 512,
					targetPerReplicate: 256,
					capRoots: 512,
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
		const plan = { ...unnamed, planKey: ws6PlanKey(unnamed) };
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
			// A geometry plan replays without tracing any pilot.
			expect(outcome.report.labels).not.toContain('ws6-pilot-independent');
			expect(outcome.report.lifecycle.receiverGeometryKey).toContain(
				'g4-ws6-adaptive-geometry/v1',
			);
		} finally {
			opened.continuation.release('done');
		}
	}, 120_000);
});
