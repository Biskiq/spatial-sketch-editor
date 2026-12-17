import { describe, expect, it } from 'vitest';
import { createReceiverMesh } from '$lib/render/g4/receiver-coverage';
import { makeReceiverLeaf } from './receiver-test-helpers';
import { buildDeferredReconstructionField } from '$lib/render/g4/receiver-reconstruction';
import { integrateReconstructedFieldFootprints } from '$lib/render/g4/receiver-integration';
import {
	buildPilotProvisionalPreview,
	createPilotEpochRegistry,
	assertPilotPlansExcluded,
} from '$lib/render/g4/receiver-epochs';
import {
	evaluateMergedCellStatistics,
	evaluateRebinStatistics,
	evaluateRootStatistics,
	studentTCdf,
	studentTQuantile,
	validateStatisticsDesign,
} from '$lib/render/g4/receiver-statistics';
import type { RebinResult } from '$lib/render/g4/receiver-rebin';
import { makeSnapshot, scalarPowerBasis } from './g4-fixtures';

const IID = { kind: 'iid' as const, lawKey: 'iid-1' };
const RQMC = { kind: 'rqmc-prefix' as const, lawKey: 'rqmc-1', scrambleKind: 'owen' as const };

function makeRebinResult(overrides: {
	readonly requiresReplay?: boolean;
	readonly rootScoresAvailable?: boolean;
	readonly perRootScores?: readonly { readonly rootId: string; readonly scoreBase: readonly number[] }[];
}): RebinResult {
	const entry = {
		roots: 4,
		fluxBase: [4],
		densityBase: [1],
		absFluxBase: [4],
		firstMomentUBase: [0],
		firstMomentVBase: [0],
		firstMomentAbsUBase: [0],
		firstMomentAbsVBase: [0],
		collapsedFluxBase: [0],
		collapsedMassBase: [0],
		collapsedFractionByChannel: [0],
		collapsedFraction: 0,
		worstCaseMassIntervalBase: { lower: [4], upper: [4] },
		perRootScores: overrides.perRootScores ?? [
			{ rootId: 'r1', scoreBase: [1] },
			{ rootId: 'r2', scoreBase: [2] },
			{ rootId: 'r3', scoreBase: [3] },
			{ rootId: 'r4', scoreBase: [4] },
		],
		rootScoresAvailable: overrides.rootScoresAvailable ?? true,
		rootCountWithEvents: 4,
		inheritedCountFraction: 0,
		inheritedCount: 0,
		isNewCell: false,
		disposition: overrides.requiresReplay ? ('replay-required' as const) : ('exact' as const),
		requiresReplay: overrides.requiresReplay ?? false,
	};
	return {
		contract: 'g4-rebin-result/v1',
		sourceIds: ['A'],
		dimension: 1,
		exact: !overrides.requiresReplay,
		requiresReplay: overrides.requiresReplay ?? false,
		cells: {
			'cell-1': {
				cellId: 'cell-1',
				areaM2: 1,
				connectedComponentId: 'comp-1',
				perSource: { A: entry },
			},
		},
		maxCollapsedFractionBySource: { A: overrides.requiresReplay ? 0.5 : 0 },
		replayRequiredCellIds: overrides.requiresReplay ? ['cell-1'] : [],
	};
}

describe('Stage 2c statistics, ESS/CIs and pilot epochs', () => {
	it('computes Student-t quantiles and accurate ESS/CI on balanced IID replicates', () => {
		expect(studentTCdf(0, 5)).toBeCloseTo(0.5, 12);
		expect(studentTCdf(2.015048373333024, 5)).toBeCloseTo(0.95, 5);
		expect(studentTQuantile(0.975, 3)).toBeCloseTo(3.182446305284263, 8);
		const result = evaluateRootStatistics({
			totalRoots: 4,
			perRootScores: [
				{ rootId: 'r1', scoreBase: [1] },
				{ rootId: 'r2', scoreBase: [2] },
				{ rootId: 'r3', scoreBase: [3] },
				{ rootId: 'r4', scoreBase: [4] },
			],
			dimension: 1,
			design: {
				expectedReplicateIds: ['rep-0', 'rep-1'],
				replicates: [
					{ replicateId: 'rep-0', roots: 2, samplingLaw: IID },
					{ replicateId: 'rep-1', roots: 2, samplingLaw: IID },
				],
			},
		});
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const channel = result.channels[0]!;
		const se = Math.sqrt(5 / 12);
		const quantile = 3.182446305284263;
		expect(channel.meanPerRoot).toBeCloseTo(2.5, 12);
		expect(channel.standardError).toBeCloseTo(se, 12);
		expect(channel.ciLower).toBeCloseTo(2.5 - quantile * se, 8);
		expect(channel.ciUpper).toBeCloseTo(2.5 + quantile * se, 8);
		expect(channel.degreesOfFreedom).toBe(3);
		expect(channel.ess).toBeCloseTo(100 / 30, 12);
		expect(result.ess[0]).toBeCloseTo(100 / 30, 12);
		expect(result.clustered).toBe(false);
	});

	it('B1/B2: uses replicate-mean variance for multi-replicate rqmc-prefix and validates assignment and root counts', () => {
		const design = {
			replicates: [
				{ replicateId: 'rep-0', roots: 2, samplingLaw: RQMC },
				{ replicateId: 'rep-1', roots: 2, samplingLaw: RQMC },
			],
		};
		const perRootScores = [
			{ rootId: 'r1', scoreBase: [1] },
			{ rootId: 'r2', scoreBase: [3] },
			{ rootId: 'r3', scoreBase: [5] },
			{ rootId: 'r4', scoreBase: [7] },
		];
		expect(validateStatisticsDesign(design, 4)).toMatchObject({
			ok: false,
			reason: 'replicate-assignment-required',
		});
		const missingAssignment = evaluateRootStatistics({
			totalRoots: 4,
			perRootScores,
			dimension: 1,
			design,
		});
		expect(missingAssignment).toMatchObject({ ok: false, reason: 'replicate-assignment-required' });
		const assigned = evaluateRootStatistics({
			totalRoots: 4,
			perRootScores,
			dimension: 1,
			design: {
				...design,
				replicateIdByRoot: { r1: 'rep-0', r2: 'rep-0', r3: 'rep-1', r4: 'rep-1' },
			},
		});
		expect(assigned.ok).toBe(true);
		if (!assigned.ok) return;
		expect(assigned.varianceBasis).toBe('replicate-means');
		expect(assigned.clusters).toBe(2);
		const channel = assigned.channels[0]!;
		// Replicate means [2, 6]: sample variance across means 8, Var(mean) = 8 / 2 = 4, SE = 2.
		expect(channel.meanPerRoot).toBeCloseTo(4, 12);
		expect(channel.standardError).toBeCloseTo(2, 12);
		expect(channel.degreesOfFreedom).toBe(1);
		expect(channel.ess).toBeCloseTo(64 / 40, 12);
		// Pooled IID variance would give SE sqrt(5/3) ~= 1.29; replicate-mean SE is larger.
		expect(channel.standardError).toBeGreaterThan(1.5);
		const rootIdsAssignment = evaluateRootStatistics({
			totalRoots: 4,
			perRootScores,
			dimension: 1,
			design: {
				replicates: [
					{ replicateId: 'rep-0', roots: 2, samplingLaw: RQMC, rootIds: ['r1', 'r2'] },
					{ replicateId: 'rep-1', roots: 2, samplingLaw: RQMC, rootIds: ['r3', 'r4'] },
				],
			},
		});
		expect(rootIdsAssignment.ok).toBe(true);
		if (rootIdsAssignment.ok)
			expect(rootIdsAssignment.channels[0]!.standardError).toBeCloseTo(2, 12);

		expect(validateStatisticsDesign(design, 5)).toMatchObject({
			ok: false,
			reason: 'inconsistent-root-counts',
		});
		expect(
			validateStatisticsDesign({
				replicates: [
					{ replicateId: 'rep-0', roots: 2, samplingLaw: IID },
					{ replicateId: 'rep-0', roots: 2, samplingLaw: IID },
				],
			},
			4,
		),
		).toMatchObject({ ok: false, reason: 'invalid-inputs' });
		expect(
			evaluateRootStatistics({
				totalRoots: 4,
				perRootScores,
				dimension: 1,
				rootIds: ['r1', 'r2', 'r3', 'r3'],
			}),
		).toMatchObject({ ok: false, reason: 'invalid-inputs' });
		expect(
			evaluateRootStatistics({
				totalRoots: 4,
				perRootScores,
				dimension: 1,
				rootIds: ['r1', 'r2', 'r3', 'r4', 'r5'],
			}),
		).toMatchObject({ ok: false, reason: 'inconsistent-root-counts' });
		expect(
			evaluateRootStatistics({
				totalRoots: 4,
				perRootScores: perRootScores.slice(0, 3),
				dimension: 1,
				prototypeKeyByRoot: { r1: 'p-a', r2: 'p-a', r3: 'p-b' },
			}),
		).toMatchObject({ ok: false, reason: 'invalid-inputs' });
		const clusteredWithZero = evaluateRootStatistics({
			totalRoots: 4,
			perRootScores: perRootScores.slice(0, 3),
			dimension: 1,
			rootIds: ['r1', 'r2', 'r3', 'r4'],
			prototypeKeyByRoot: { r1: 'p-a', r2: 'p-a', r3: 'p-b', r4: 'p-b' },
		});
		expect(clusteredWithZero.ok).toBe(true);
		if (clusteredWithZero.ok) {
			expect(clusteredWithZero.clustered).toBe(true);
			expect(clusteredWithZero.clusters).toBe(2);
			expect(clusteredWithZero.channels[0]!.degreesOfFreedom).toBe(1);
		}
		expect(
			evaluateRootStatistics({
				totalRoots: 4,
				perRootScores: perRootScores.slice(0, 3),
				dimension: 1,
				rootIds: ['r1', 'r2', 'r3', 'r4'],
				prototypeKeyByRoot: { r1: 'p-a', r2: 'p-a', r3: 'p-b' },
			}),
		).toMatchObject({ ok: false, reason: 'invalid-inputs' });
	});

	it('withholds ESS/CIs on partial rebins, missing replicates, unequal counts, mixtures and heterogeneous laws', () => {
		const base = {
			totalRoots: 4,
			perRootScores: [
				{ rootId: 'r1', scoreBase: [1] },
				{ rootId: 'r2', scoreBase: [2] },
				{ rootId: 'r3', scoreBase: [3] },
				{ rootId: 'r4', scoreBase: [4] },
			],
			dimension: 1,
		};
		const unavailable = evaluateRootStatistics({ ...base, rootScoresAvailable: false });
		expect(unavailable).toMatchObject({ ok: false, reason: 'root-scores-unavailable' });
		const incomplete = evaluateRootStatistics({
			...base,
			design: {
				expectedReplicateIds: ['rep-0', 'rep-1'],
				replicates: [{ replicateId: 'rep-0', roots: 4, samplingLaw: IID }],
			},
		});
		expect(incomplete).toMatchObject({ ok: false, reason: 'incomplete-replicates' });
		const unequal = evaluateRootStatistics({
			...base,
			design: {
				replicates: [
					{ replicateId: 'rep-0', roots: 2, samplingLaw: IID },
					{ replicateId: 'rep-1', roots: 4, samplingLaw: IID },
				],
			},
		});
		expect(unequal).toMatchObject({ ok: false, reason: 'unequal-replicate-counts' });
		const mixture = validateStatisticsDesign({
			samplingLaw: { kind: 'mixture', lawKey: 'mix', componentKeys: ['a', 'b'] },
		});
		expect(mixture).toMatchObject({ ok: false, reason: 'mixture-sampling-law' });
		const heterogeneous = validateStatisticsDesign({
			replicates: [
				{ replicateId: 'rep-0', roots: 2, samplingLaw: IID },
				{
					replicateId: 'rep-1',
					roots: 2,
					samplingLaw: { kind: 'rqmc-prefix', lawKey: 'rqmc-1', scrambleKind: 'owen' },
				},
			],
		});
		expect(heterogeneous).toMatchObject({ ok: false, reason: 'heterogeneous-sampling-laws' });
		const singleRqmc = validateStatisticsDesign({
			replicates: [
				{
					replicateId: 'rep-0',
					roots: 4,
					samplingLaw: { kind: 'rqmc-prefix', lawKey: 'rqmc-1', scrambleKind: 'owen' },
				},
			],
		});
		expect(singleRqmc).toMatchObject({ ok: false, reason: 'non-iid-sampling-law' });
		const tooFew = evaluateRootStatistics({
			totalRoots: 1,
			perRootScores: [{ rootId: 'r1', scoreBase: [1] }],
			dimension: 1,
		});
		expect(tooFew).toMatchObject({ ok: false, reason: 'insufficient-samples' });

		const partial = evaluateRebinStatistics({
			result: makeRebinResult({ requiresReplay: true }),
		});
		expect(partial.ok).toBe(true);
		if (partial.ok) {
			expect(partial.withheld).toHaveLength(1);
			expect(partial.withheld[0]).toMatchObject({
				cellId: 'cell-1',
				sourceId: 'A',
				reason: 'replay-required',
			});
			expect(partial.cells['cell-1']?.A).toMatchObject({ ok: false, reason: 'replay-required' });
		}
		const noRootScores = evaluateRebinStatistics({
			result: makeRebinResult({ rootScoresAvailable: false }),
		});
		expect(noRootScores.ok).toBe(true);
		if (noRootScores.ok) {
			expect(noRootScores.withheld[0]).toMatchObject({
				reason: 'root-scores-unavailable',
			});
		}
	});

	it('preserves root correlations across merged cells and clusters repeated prototype transport', () => {
		const merged = evaluateMergedCellStatistics({
			cells: [
				{
					cellId: 'a',
					totalRoots: 2,
					perRootScores: [
						{ rootId: 'r1', scoreBase: [1] },
						{ rootId: 'r2', scoreBase: [-1] },
					],
				},
				{
					cellId: 'b',
					totalRoots: 2,
					perRootScores: [
						{ rootId: 'r1', scoreBase: [1] },
						{ rootId: 'r2', scoreBase: [-1] },
					],
				},
			],
			dimension: 1,
		});
		expect(merged.ok).toBe(true);
		if (!merged.ok) return;
		// Merged per-root scores are [2, -2]: sample variance 8, Var(mean) 4, SE 2.
		expect(merged.statistics.channels[0]!.meanPerRoot).toBeCloseTo(0, 12);
		expect(merged.statistics.channels[0]!.standardError).toBeCloseTo(2, 12);
		// Naive independent-cell variance would give sqrt(1 + 1) = 1.414.
		expect(merged.statistics.channels[0]!.standardError).toBeGreaterThan(1.9);
		const withheldMerge = evaluateMergedCellStatistics({
			cells: [
				{
					cellId: 'a',
					totalRoots: 2,
					perRootScores: [{ rootId: 'r1', scoreBase: [1] }],
					rootScoresAvailable: false,
				},
			],
			dimension: 1,
		});
		expect(withheldMerge).toMatchObject({ ok: false, reason: 'root-scores-unavailable' });

		const clustered = evaluateRootStatistics({
			totalRoots: 4,
			perRootScores: [
				{ rootId: 'r1', scoreBase: [1] },
				{ rootId: 'r2', scoreBase: [2] },
				{ rootId: 'r3', scoreBase: [3] },
				{ rootId: 'r4', scoreBase: [4] },
			],
			dimension: 1,
			prototypeKeyByRoot: { r1: 'proto-a', r2: 'proto-a', r3: 'proto-b', r4: 'proto-b' },
		});
		expect(clustered.ok).toBe(true);
		if (!clustered.ok) return;
		expect(clustered.clustered).toBe(true);
		expect(clustered.clusters).toBe(2);
		expect(clustered.channels[0]!.degreesOfFreedom).toBe(1);
		expect(clustered.channels[0]!.standardError).toBeCloseTo(1, 12);
		expect(clustered.ess[0]).toBeCloseTo(100 / 58, 12);
	});

	it('B8/C8: allocates fresh independent pilot epochs, rejects reused epochs/randomization, and separates pilot totals', () => {
		const registry = createPilotEpochRegistry();
		const estimation = {
			measurementEpoch: 'est-measure-1',
			designEpoch: 'est-design-1',
			randomizationIds: ['est-rand-1'],
		};
		const first = registry.allocate({ sourceId: 'A', estimation });
		expect(first.ok).toBe(true);
		if (!first.ok) return;
		expect(first.epoch.measurementEpoch).not.toBe(estimation.measurementEpoch);
		expect(first.epoch.designEpoch).not.toBe(estimation.designEpoch);
		expect(Object.values(first.epoch.randomizationIds)).not.toContain('est-rand-1');
		expect(registry.validate(first.epoch, estimation).ok).toBe(true);
		const second = registry.allocate({ sourceId: 'A', estimation });
		expect(second.ok).toBe(true);
		if (!second.ok) return;
		expect(second.epoch.epochId).not.toBe(first.epoch.epochId);
		expect(second.epoch.measurementEpoch).not.toBe(first.epoch.measurementEpoch);
		expect(Object.values(second.epoch.randomizationIds)).not.toEqual(
			Object.values(first.epoch.randomizationIds),
		);
		// Reused measurement epoch is rejected.
		const reusedEpoch = {
			...first.epoch,
			measurementEpoch: estimation.measurementEpoch,
		};
		const reused = registry.validate(reusedEpoch, estimation);
		expect(reused.ok).toBe(false);
		expect(reused.issues.some((entry) => entry.code === 'shared-measurement-epoch')).toBe(true);
		// Shared randomization is rejected.
		const sharedRandomization = {
			...first.epoch,
			randomizationIds: { ...first.epoch.randomizationIds, discovery: 'est-rand-1' },
			pilots: first.epoch.pilots.map((pilot) =>
				pilot.purpose === 'discovery' ? { ...pilot, randomizationId: 'est-rand-1' } : pilot,
			),
		};
		const shared = registry.validate(sharedRandomization, estimation);
		expect(shared.ok).toBe(false);
		expect(shared.issues.some((entry) => entry.code === 'shared-randomization')).toBe(true);
		expect(
			assertPilotPlansExcluded({
				epoch: first.epoch,
				estimationRandomizationIds: ['est-rand-1'],
			}),
		).toEqual({ ok: true, sharedRandomizationIds: [] });
		expect(
			assertPilotPlansExcluded({
				epoch: sharedRandomization,
				estimationRandomizationIds: ['est-rand-1'],
			}),
		).toEqual({ ok: false, sharedRandomizationIds: ['est-rand-1'] });
		registry.recordPilotRoots(first.epoch.epochId, 'A', 5);
		expect(registry.getPilotTotals()).toEqual({ A: 5 });
		expect(registry.getReportedEstimationTotals({ A: 12 })).toEqual({ A: 12 });
		expect(registry.isPilotRandomization(first.epoch.randomizationIds.discovery)).toBe(true);
		expect(registry.isPilotRandomization('est-rand-1')).toBe(false);
	});

	it('C8: pilot provisional previews are tagged provisional and refused by default reconstruction and integration', () => {
		const snapshot = makeSnapshot();
		const meshResult = createReceiverMesh({
			partitionGeneration: 'part-gen-1',
			coverageRevision: snapshot.coverage.revision,
			contactRevision: snapshot.coverage.contactRevision,
			cells: [
				{
					leaf: makeReceiverLeaf({
						leafId: 'leaf-1',
						bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
						chartId: 'chart-0',
						component: 'comp-main',
					}),
				},
				{
					leaf: makeReceiverLeaf({
						leafId: 'leaf-2',
						bounds: { uMin: 1, uMax: 2, vMin: 0, vMax: 1 },
						chartId: 'chart-0',
						component: 'comp-main',
					}),
				},
				{
					leaf: makeReceiverLeaf({
						leafId: 'leaf-3',
						bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
						chartId: 'chart-0',
						component: 'comp-detached',
					}),
				},
			],
		});
		expect(meshResult.ok).toBe(true);
		if (!meshResult.ok) return;
		const mesh = meshResult.mesh;
		const layout = scalarPowerBasis();
		const registry = createPilotEpochRegistry();
		const allocated = registry.allocate({
			sourceId: 'A',
			estimation: {
				measurementEpoch: 'est-measure-1',
				designEpoch: 'est-design-1',
				randomizationIds: ['est-rand-1'],
			},
		});
		expect(allocated.ok).toBe(true);
		if (!allocated.ok) return;
		const preview = buildPilotProvisionalPreview({
			mesh,
			layout,
			sourceUnits: snapshot.units.source,
			sourceBaseGains: { A: 3 },
			epoch: allocated.epoch,
			observations: [
				{
					sourceId: 'A',
					cellId: 'leaf-1',
					pointChart: [0.25, 0.5],
					weight: 2,
					rootId: 'pilot-r1',
				},
				{
					sourceId: 'A',
					cellId: 'leaf-2',
					pointChart: [1.5, 0.5],
					weight: 1,
					rootId: 'pilot-r2',
				},
			],
			method: 'neumann-diffusion',
		});
		expect(preview.ok).toBe(true);
		if (!preview.ok) return;
		expect(preview.preview.status).toBe('provisional');
		expect(preview.preview.rawField.status).toBe('provisional');
		expect(preview.preview.field.status).toBe('provisional');
		expect(preview.preview.pilotRoots).toBe(2);
		const refused = buildDeferredReconstructionField({
			mesh,
			rawField: preview.preview.rawField,
			gains: { A: 3 },
			method: 'neumann-diffusion',
		});
		expect(refused.ok).toBe(false);
		if (!refused.ok) expect(refused.reason).toBe('provisional-not-permitted');
		const allowed = buildDeferredReconstructionField({
			mesh,
			rawField: preview.preview.rawField,
			gains: { A: 3 },
			method: 'neumann-diffusion',
			allowProvisional: true,
		});
		expect(allowed.ok).toBe(true);
		if (allowed.ok) expect(allowed.field.status).toBe('provisional');

		const leafOne = mesh.cells.find((cell) => cell.measureLeafId === 'leaf-1')!;
		const footprint = {
			footprintId: 'fp-1',
			pieces: [
				{
					chartKey: leafOne.chartKey,
					chartAreaScaleM2: 1,
					polygon: [
						[0, 0],
						[1, 0],
						[1, 1],
						[0, 1],
					] as const,
					ownership: {
						domainKey: 'dom-grid',
						occurrencePath: '/floor',
						side: 'front' as const,
						component: 'comp-main',
					},
				},
			],
		};
		const refusedIntegration = integrateReconstructedFieldFootprints({
			mesh,
			field: preview.preview.field,
			footprints: [footprint],
		});
		expect(refusedIntegration.ok).toBe(false);
		if (!refusedIntegration.ok) {
			expect(refusedIntegration.reason).toBe('provisional-field-not-permitted');
		}
		const allowedIntegration = integrateReconstructedFieldFootprints({
			mesh,
			field: preview.preview.field,
			footprints: [footprint],
			options: { allowProvisional: true },
		});
		expect(allowedIntegration.ok, JSON.stringify(allowedIntegration)).toBe(true);
		if (allowedIntegration.ok) {
			expect(allowedIntegration.result.fieldStatus).toBe('provisional');
		}

		const sharedEpoch = buildPilotProvisionalPreview({
			mesh,
			layout,
			sourceUnits: snapshot.units.source,
			sourceBaseGains: { A: 3 },
			epoch: allocated.epoch,
			estimation: {
				measurementEpoch: allocated.epoch.measurementEpoch,
				designEpoch: 'est-design-1',
				randomizationIds: ['est-rand-1'],
			},
			observations: [
				{ sourceId: 'A', cellId: 'leaf-1', pointChart: [0.25, 0.5], weight: 2, rootId: 'pilot-r1' },
			],
			method: 'neumann-diffusion',
		});
		expect(sharedEpoch).toMatchObject({ ok: false, reason: 'invalid-pilot-epoch' });
		const outsidePoint = buildPilotProvisionalPreview({
			mesh,
			layout,
			sourceUnits: snapshot.units.source,
			sourceBaseGains: { A: 3 },
			epoch: allocated.epoch,
			observations: [
				{ sourceId: 'A', cellId: 'leaf-1', pointChart: [2.5, 0.5], weight: 2, rootId: 'pilot-r1' },
			],
			method: 'neumann-diffusion',
		});
		expect(outsidePoint).toMatchObject({ ok: false, reason: 'outside-pilot-cell-support' });
	});
});
