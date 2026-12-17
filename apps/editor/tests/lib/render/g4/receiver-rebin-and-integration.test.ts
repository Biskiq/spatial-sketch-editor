import { describe, expect, it } from 'vitest';
import {
	createReceiverMesh,
	receiverLeafChartKey,
} from '$lib/render/g4/receiver-coverage';
import {
	evaluateRebinRootCovariance,
	mergeRebinRootScores,
	rebinExactFineSufficientSums,
	rebinMassOnlyFallback,
	rebinRawHistoryByEvents,
} from '$lib/render/g4/receiver-rebin';
import {
	buildDeferredReconstructionField,
	type RawReceiverField,
} from '$lib/render/g4/receiver-reconstruction';
import {
	buildPartitionOverlapMap,
	evaluateNearestCellControl,
	integrateReconstructedFieldFootprints,
	integrateReconstructedRhsProducts,
	transferConservativeField,
	type ReceiverFootprint,
	type TransferCell,
} from '$lib/render/g4/receiver-integration';
import { makeGridMesh, makeManualField, makeReceiverLeaf, polygonFromPoints } from './receiver-test-helpers';

const rect = (u0: number, v0: number, u1: number, v1: number) =>
	polygonFromPoints([u0, v0], [u1, v0], [u1, v1], [u0, v1]);
const meshChartKey = (mesh: ReturnType<typeof makeGridMesh>) =>
	mesh.cells.find((cell) => cell.isLeaf)!.chartKey;

describe('G4 Stage 2b C14: exact replay, fine sufficient sums and conservative collapsed-history fallback', () => {
	it('replays raw root events exactly, preserving flux, moments and per-root scores', () => {
		const sources = [{ sourceId: 's', roots: 2 }];
		const targets = [
			{ cellId: 'a', areaM2: 1, connectedComponentId: 'c', polygon: rect(0, 0, 1, 1), chartKey: 'chart' },
			{ cellId: 'b', areaM2: 1, connectedComponentId: 'c', polygon: rect(1, 0, 2, 1), chartKey: 'chart' },
		];
		const events = [
			{ eventId: 'e1', rootId: 'r1', sourceId: 's', pointChart: [0.2, 0.2] as const, scoreBase: [2], chartKey: 'chart' },
			{ eventId: 'e2', rootId: 'r1', sourceId: 's', pointChart: [1.5, 0.2] as const, scoreBase: [1], chartKey: 'chart' },
			{ eventId: 'e3', rootId: 'r2', sourceId: 's', pointChart: [1.8, 0.2] as const, scoreBase: [3], chartKey: 'chart' },
		];
		const outcome = rebinRawHistoryByEvents({ sources, targets, events });
		expect(outcome.ok).toBe(true);
		if (!outcome.ok) return;
		const result = outcome.result;
		expect(result.exact).toBe(true);
		expect(result.requiresReplay).toBe(false);
		expect(result.replayRequiredCellIds).toEqual([]);
		const a = result.cells.a!.perSource.s!;
		const b = result.cells.b!.perSource.s!;
		expect(a.disposition).toBe('exact');
		expect(b.disposition).toBe('exact');
		expect(a.fluxBase).toEqual([2]);
		expect(a.densityBase).toEqual([1]);
		expect(a.firstMomentUBase[0]).toBeCloseTo(0.4, 12);
		expect(a.firstMomentVBase[0]).toBeCloseTo(0.4, 12);
		expect(a.worstCaseMassIntervalBase).toEqual({ lower: [2], upper: [2] });
		expect(b.fluxBase).toEqual([4]);
		expect(b.densityBase).toEqual([2]);
		expect(b.firstMomentUBase[0]).toBeCloseTo(1.5 + 3 * 1.8, 12);
		expect(b.perRootScores).toEqual([
			{ rootId: 'r1', scoreBase: [1] },
			{ rootId: 'r2', scoreBase: [3] },
		]);
		expect(a.perRootScores).toEqual([{ rootId: 'r1', scoreBase: [2] }]);
		expect(a.rootCountWithEvents).toBe(1);
		expect(a.rootScoresAvailable).toBe(true);
		const totalFlux = [a.fluxBase[0]! + b.fluxBase[0]!];
		const totalMoment = [a.firstMomentUBase[0]! + b.firstMomentUBase[0]!];
		expect(totalFlux[0]).toBeCloseTo(6, 12);
		expect(totalMoment[0]).toBeCloseTo(0.4 + 1.5 + 3 * 1.8, 12);

		const badOutside = rebinRawHistoryByEvents({
			sources,
			targets,
			events: [{ eventId: 'out', rootId: 'r1', sourceId: 's', pointChart: [3, 0], scoreBase: [1], chartKey: 'chart' }],
		});
		expect(badOutside.ok).toBe(false);
		if (!badOutside.ok) expect(badOutside.reason).toBe('event-outside-target-coverage');
		const badDuplicate = rebinRawHistoryByEvents({
			sources,
			targets,
			events: [events[0]!, events[0]!],
		});
		expect(badDuplicate.ok).toBe(false);
		if (!badDuplicate.ok) expect(badDuplicate.reason).toBe('duplicate-event');
		const badSource = rebinRawHistoryByEvents({
			sources,
			targets,
			events: [{ eventId: 'x', rootId: 'r1', sourceId: 'missing', pointChart: [0.2, 0.2], scoreBase: [1] }],
		});
		expect(badSource.ok).toBe(false);
		if (!badSource.ok) expect(badSource.reason).toBe('unknown-event-source');
		const overlappingTargets = [
			{ cellId: 'a', areaM2: 1, connectedComponentId: 'c', polygon: rect(0, 0, 1, 1) },
			{ cellId: 'dup', areaM2: 1, connectedComponentId: 'c', polygon: rect(0, 0, 1, 1) },
		];
		const ambiguous = rebinRawHistoryByEvents({
			sources,
			targets: overlappingTargets,
			events: [{ eventId: 'amb', rootId: 'r1', sourceId: 's', pointChart: [0.2, 0.2], scoreBase: [1] }],
		});
		expect(ambiguous.ok).toBe(false);
		if (!ambiguous.ok) expect(ambiguous.reason).toBe('ambiguous-target-cell');
		const inconsistentTarget = rebinRawHistoryByEvents({
			sources,
			targets: [
				{ cellId: 'a', areaM2: 2, connectedComponentId: 'c', polygon: rect(0, 0, 1, 1) },
			],
			events: [{ eventId: 'e1', rootId: 'r1', sourceId: 's', pointChart: [0.2, 0.2], scoreBase: [1] }],
		});
		expect(inconsistentTarget.ok).toBe(false);
		if (!inconsistentTarget.ok)
			expect(inconsistentTarget.reason).toBe('target-area-polygon-mismatch');
		const selfIntersecting = rebinRawHistoryByEvents({
			sources,
			targets: [
				{
					cellId: 'star',
					areaM2: 13,
					connectedComponentId: 'c',
					polygon: polygonFromPoints([0, 3], [2, -2], [-3, 1], [3, 1], [-2, -2]),
				},
			],
			events: [],
		});
		expect(selfIntersecting.ok).toBe(false);
		if (!selfIntersecting.ok)
			expect(selfIntersecting.reason).toBe('invalid-target-polygon');
	});

	it('assigns exact events on a shared diagonal to exactly one adjacent triangle', () => {
		const targets = [
			{
				cellId: 'tri-a',
				areaM2: 0.5,
				connectedComponentId: 'c',
				polygon: polygonFromPoints([0, 0], [1, 0], [1, 1]),
			},
			{
				cellId: 'tri-b',
				areaM2: 0.5,
				connectedComponentId: 'c',
				polygon: polygonFromPoints([0, 0], [1, 1], [0, 1]),
			},
		];
		const events = [0.25, 0.5, 0.75].map((t, index) => ({
			eventId: `diag-${index}`,
			rootId: `root-${index}`,
			sourceId: 's',
			pointChart: [t, t] as const,
			scoreBase: [1],
		}));
		const outcome = rebinRawHistoryByEvents({
			sources: [{ sourceId: 's', roots: 3 }],
			targets,
			events,
		});
		expect(outcome.ok).toBe(true);
		if (!outcome.ok) return;
		const triA = outcome.result.cells['tri-a']!.perSource.s!;
		const triB = outcome.result.cells['tri-b']!.perSource.s!;
		expect((triA.fluxBase[0] ?? 0) + (triB.fluxBase[0] ?? 0)).toBeCloseTo(3, 12);
		expect(triA.perRootScores.length + triB.perRootScores.length).toBe(3);
	});

	it('preserves root correlations across cells: merged root covariance differs from naive summed cell covariance', () => {
		const sources = [{ sourceId: 's', roots: 2 }];
		const targets = [
			{ cellId: 'a', areaM2: 1, connectedComponentId: 'c', polygon: rect(0, 0, 1, 1) },
			{ cellId: 'b', areaM2: 1, connectedComponentId: 'c', polygon: rect(1, 0, 2, 1) },
		];
		const events = [
			{ eventId: 'e1', rootId: 'r1', sourceId: 's', pointChart: [0.2, 0.2] as const, scoreBase: [2] },
			{ eventId: 'e2', rootId: 'r2', sourceId: 's', pointChart: [0.3, 0.2] as const, scoreBase: [-2] },
			{ eventId: 'e3', rootId: 'r1', sourceId: 's', pointChart: [1.2, 0.2] as const, scoreBase: [-2] },
			{ eventId: 'e4', rootId: 'r2', sourceId: 's', pointChart: [1.3, 0.2] as const, scoreBase: [2] },
		];
		const outcome = rebinRawHistoryByEvents({
			sources,
			targets,
			events,
			channelSignedness: [true],
		});
		expect(outcome.ok).toBe(true);
		if (!outcome.ok) return;
		const aScores = outcome.result.cells.a!.perSource.s!.perRootScores;
		const bScores = outcome.result.cells.b!.perSource.s!.perRootScores;
		const merged = mergeRebinRootScores([aScores, bScores]);
		const mergedCov = evaluateRebinRootCovariance(2, merged, 1);
		const aCov = evaluateRebinRootCovariance(2, aScores, 1);
		const bCov = evaluateRebinRootCovariance(2, bScores, 1);
		expect(mergedCov.ok && aCov.ok && bCov.ok).toBe(true);
		if (mergedCov.ok && aCov.ok && bCov.ok) {
			expect(mergedCov.upperTriangle[0]).toBeCloseTo(0, 12);
			expect(aCov.upperTriangle[0]!).toBeGreaterThan(0);
			expect(bCov.upperTriangle[0]!).toBeGreaterThan(0);
			expect(aCov.upperTriangle[0]! + bCov.upperTriangle[0]!).toBeGreaterThan(
				mergedCov.upperTriangle[0]! + 1,
			);
		}
		expect(outcome.result.cells.a!.perSource.s!.worstCaseMassIntervalBase).toEqual({
			lower: [0],
			upper: [0],
		});
	});

	it('restricts exact fine sufficient sums to coarse cells with margins and no component transfer', () => {
		const sources = [{ sourceId: 's', roots: 2 }];
		const targets = [
			{ cellId: 'coarse', areaM2: 1, connectedComponentId: 'c', polygon: rect(0, 0, 1, 1) },
		];
		const fineCells = [
			{
				cellId: 'f1',
				areaM2: 0.4,
				connectedComponentId: 'c',
				perSource: {
					s: {
						fluxBase: [2],
						firstMomentUBase: [0.4],
						firstMomentVBase: [0.2],
						perRootScores: [{ rootId: 'r1', scoreBase: [2] }],
					},
				},
			},
			{
				cellId: 'f2',
				areaM2: 0.6,
				connectedComponentId: 'c',
				perSource: {
					s: {
						fluxBase: [3],
						absFluxBase: [3],
						firstMomentUBase: [4.5],
						firstMomentVBase: [1.8],
						firstMomentAbsUBase: [5],
						perRootScores: [{ rootId: 'r2', scoreBase: [3] }],
					},
				},
			},
		];
		const outcome = rebinExactFineSufficientSums({
			sources,
			targets,
			fineCells,
			targetOfFineCell: { f1: 'coarse', f2: 'coarse' },
		});
		expect(outcome.ok).toBe(true);
		if (!outcome.ok) return;
		const cell = outcome.result.cells.coarse!.perSource.s!;
		expect(cell.disposition).toBe('exact');
		expect(cell.fluxBase).toEqual([5]);
		expect(cell.densityBase).toEqual([2.5]);
		expect(cell.absFluxBase).toEqual([5]);
		expect(cell.firstMomentUBase[0]).toBeCloseTo(4.9, 12);
		expect(cell.firstMomentVBase[0]).toBeCloseTo(2, 12);
		expect(cell.firstMomentAbsUBase[0]).toBeCloseTo(7, 12);
		expect(cell.perRootScores).toEqual([
			{ rootId: 'r1', scoreBase: [2] },
			{ rootId: 'r2', scoreBase: [3] },
		]);
		expect(cell.worstCaseMassIntervalBase).toEqual({ lower: [5], upper: [5] });

		const wrongComponent = rebinExactFineSufficientSums({
			sources,
			targets,
			fineCells: fineCells.map((fine) => ({ ...fine, connectedComponentId: 'other' })),
			targetOfFineCell: { f1: 'coarse', f2: 'coarse' },
		});
		expect(wrongComponent.ok).toBe(false);
		if (!wrongComponent.ok) expect(wrongComponent.reason).toBe('forbidden-component-transfer');
		const missingArea = rebinExactFineSufficientSums({
			sources,
			targets,
			fineCells: [fineCells[0]!],
			targetOfFineCell: { f1: 'coarse' },
		});
		expect(missingArea.ok).toBe(false);
		if (!missingArea.ok) expect(missingArea.reason).toBe('target-area-margin');
		const missingMoment = rebinExactFineSufficientSums({
			sources,
			targets,
			fineCells: fineCells.map((fine) =>
				fine.cellId === 'f1'
					? { ...fine, perSource: { s: { fluxBase: [2] } } }
					: fine,
			) as typeof fineCells,
			targetOfFineCell: { f1: 'coarse', f2: 'coarse' },
		});
		expect(missingMoment.ok).toBe(false);
		if (!missingMoment.ok) expect(missingMoment.reason).toBe('missing-fine-first-moment');
	});

	it('reproduces the historical peak-collapse witness and collapsed-history fraction', () => {
		const sources = [{ sourceId: 's', roots: 1 }];
		const oldCell = {
			cellId: 'old',
			areaM2: 4,
			connectedComponentId: 'c',
			centroidChart: [2, 0.5] as const,
			perSource: {
				s: { roots: 1, fluxBase: [8], inheritedCount: 0 },
			},
		};
		const merged = rebinMassOnlyFallback({
			sources,
			oldCells: [oldCell],
			targets: [{ cellId: 'old', areaM2: 4, connectedComponentId: 'c', centroidChart: [2, 0.5] }],
			overlapAreas: [{ oldCellId: 'old', targetCellId: 'old', overlapAreaM2: 4 }],
		});
		expect(merged.ok).toBe(true);
		if (merged.ok) {
			const entry = merged.result.cells.old!.perSource.s!;
			expect(entry.fluxBase).toEqual([8]);
			expect(entry.densityBase).toEqual([2]);
			expect(entry.disposition).toBe('conservative-aggregate');
			expect(entry.requiresReplay).toBe(false);
			expect(entry.collapsedFraction).toBe(0);
		}

		const targets = [
			{ cellId: 'c1', areaM2: 1, connectedComponentId: 'c', centroidChart: [0.5, 0.5] as const },
			{ cellId: 'c2', areaM2: 3, connectedComponentId: 'c', centroidChart: [2.5, 0.5] as const },
		];
		const split = rebinMassOnlyFallback({
			sources,
			oldCells: [oldCell],
			targets,
			overlapAreas: [
				{ oldCellId: 'old', targetCellId: 'c1', overlapAreaM2: 1 },
				{ oldCellId: 'old', targetCellId: 'c2', overlapAreaM2: 3 },
			],
		});
		expect(split.ok).toBe(true);
		if (!split.ok) return;
		const c1 = split.result.cells.c1!.perSource.s!;
		const c2 = split.result.cells.c2!.perSource.s!;
		expect(split.result.exact).toBe(false);
		expect(split.result.requiresReplay).toBe(true);
		expect(split.result.replayRequiredCellIds).toEqual(['c1', 'c2']);
		expect(split.result.maxCollapsedFractionBySource.s).toBe(1);
		expect(c1.densityBase).toEqual([2]);
		expect(c2.densityBase).toEqual([2]);
		expect(c1.fluxBase).toEqual([2]);
		expect(c2.fluxBase).toEqual([6]);
		expect(c1.collapsedFraction).toBe(1);
		expect(c2.collapsedFraction).toBe(1);
		expect(c1.collapsedMassBase).toEqual([2]);
		expect(c2.collapsedMassBase).toEqual([6]);
		expect(c1.worstCaseMassIntervalBase).toEqual({ lower: [0], upper: [8] });
		expect(c2.worstCaseMassIntervalBase).toEqual({ lower: [0], upper: [8] });
		expect(c1.disposition).toBe('replay-required');
		expect(c1.requiresReplay).toBe(true);
		const oldPeak = 8;
		const newPeak = Math.max(c1.densityBase[0]!, c2.densityBase[0]!);
		expect((oldPeak - newPeak) / oldPeak).toBeCloseTo(0.75, 12);
		expect(c1.firstMomentUBase[0]! + c2.firstMomentUBase[0]!).toBeCloseTo(8 * 2, 12);

		const certified = rebinMassOnlyFallback({
			sources,
			oldCells: [oldCell],
			targets,
			overlapAreas: [
				{ oldCellId: 'old', targetCellId: 'c1', overlapAreaM2: 1 },
				{ oldCellId: 'old', targetCellId: 'c2', overlapAreaM2: 3 },
			],
			certifiedMaxCollapsedFraction: { s: 1 },
		});
		expect(certified.ok).toBe(true);
		if (certified.ok) {
			expect(certified.result.cells.c1!.perSource.s!.disposition).toBe('certified-collapsed-bound');
			expect(certified.result.requiresReplay).toBe(false);
			expect(certified.result.replayRequiredCellIds).toEqual([]);
			expect(certified.result.cells.c1!.perSource.s!.collapsedFraction).toBe(1);
		}
	});

	it('tracks inherited counts, signed worst-case bounds, geometric fallback and rejects invalid transfers', () => {
		const sources = [{ sourceId: 's', roots: 10 }];
		const oldCell = {
			cellId: 'old',
			areaM2: 4,
			connectedComponentId: 'c',
			centroidChart: [2, 0.5] as const,
			perSource: {
				s: {
					roots: 10,
					fluxBase: [20],
					densityBase: [0.5],
					inheritedCount: 4,
					perRootScores: [{ rootId: 'r1', scoreBase: [20] }],
				},
			},
		};
		const splitHistoric = rebinMassOnlyFallback({
			sources,
			oldCells: [oldCell],
			targets: [
				{ cellId: 'new1', areaM2: 1, connectedComponentId: 'c', centroidChart: [0.5, 0.5] },
				{ cellId: 'new2', areaM2: 3, connectedComponentId: 'c', centroidChart: [2.5, 0.5] },
			],
			overlapAreas: [
				{ oldCellId: 'old', targetCellId: 'new1', overlapAreaM2: 1 },
				{ oldCellId: 'old', targetCellId: 'new2', overlapAreaM2: 3 },
			],
		});
		expect(splitHistoric.ok).toBe(true);
		if (!splitHistoric.ok) return;
		const new1 = splitHistoric.result.cells.new1!.perSource.s!;
		const new2 = splitHistoric.result.cells.new2!.perSource.s!;
		expect(new1.inheritedCountFraction).toBeCloseTo(0.4, 12);
		expect(new2.inheritedCountFraction).toBeCloseTo(0.4, 12);
		expect(new1.inheritedCount).toBeCloseTo(4, 12);
		expect(new2.inheritedCount).toBeCloseTo(4, 12);
		expect(new1.isNewCell).toBe(true);
		expect(new2.isNewCell).toBe(true);
		expect(new1.rootScoresAvailable).toBe(false);
		expect(new2.rootScoresAvailable).toBe(false);
		expect(new1.perRootScores[0]!.scoreBase[0]).toBeCloseTo(5, 12);
		expect(new2.perRootScores[0]!.scoreBase[0]).toBeCloseTo(15, 12);

		// Signed channel worst-case mass interval covers any placement inside the old cell.
		const signedSplit = rebinMassOnlyFallback({
			sources: [{ sourceId: 's', roots: 1 }],
			oldCells: [
				{
					cellId: 'signed-old',
					areaM2: 4,
					connectedComponentId: 'c',
					centroidChart: [2, 0.5],
					perSource: { s: { roots: 1, fluxBase: [-2], absFluxBase: [3] } },
				},
			],
			targets: [0, 1, 2, 3].map((index) => ({
				cellId: index === 0 ? 'signed-child' : `signed-other-${index}`,
				areaM2: 1,
				connectedComponentId: 'c',
				centroidChart: [0.5 + index, 0.5] as const,
			})),
			overlapAreas: [0, 1, 2, 3].map((index) => ({
				oldCellId: 'signed-old',
				targetCellId: index === 0 ? 'signed-child' : `signed-other-${index}`,
				overlapAreaM2: 1,
			})),
			channelSignedness: [true],
		});
		expect(signedSplit.ok).toBe(true);
		if (signedSplit.ok) {
			const child = signedSplit.result.cells['signed-child']!.perSource.s!;
			expect(child.fluxBase).toEqual([-0.5]);
			expect(child.collapsedMassBase).toEqual([0.75]);
			expect(child.collapsedFraction).toBe(1);
			expect(child.worstCaseMassIntervalBase.lower[0]).toBeLessThanOrEqual(-0.5);
			expect(child.worstCaseMassIntervalBase.upper[0]).toBeGreaterThanOrEqual(-0.5);
			expect(child.worstCaseMassIntervalBase.lower[0]).toBeCloseTo(-3, 12);
			expect(child.worstCaseMassIntervalBase.upper[0]).toBeCloseTo(3, 12);
		}

		// Geometric fallback without an explicit overlap map.
		const geometric = rebinMassOnlyFallback({
			sources: [{ sourceId: 's', roots: 1 }],
			oldCells: [
				{
					cellId: 'old',
					areaM2: 1,
					connectedComponentId: 'c',
					chartKey: 'chart',
					chartAreaScaleM2: 1,
					polygon: rect(0, 0, 1, 1),
					centroidChart: [0.5, 0.5],
					perSource: { s: { roots: 1, fluxBase: [4], densityBase: [4] } },
				},
			],
			targets: [
				{
					cellId: 'left',
					areaM2: 0.5,
					connectedComponentId: 'c',
					chartKey: 'chart',
					chartAreaScaleM2: 1,
					polygon: rect(0, 0, 0.5, 1),
					centroidChart: [0.25, 0.5],
				},
				{
					cellId: 'right',
					areaM2: 0.5,
					connectedComponentId: 'c',
					chartKey: 'chart',
					chartAreaScaleM2: 1,
					polygon: rect(0.5, 0, 1, 1),
					centroidChart: [0.75, 0.5],
				},
			],
		});
		expect(geometric.ok).toBe(true);
		if (geometric.ok) {
			expect(geometric.result.cells.left!.perSource.s!.densityBase).toEqual([4]);
			expect(geometric.result.cells.right!.perSource.s!.fluxBase).toEqual([2]);
			expect(geometric.result.requiresReplay).toBe(true);
		}

		// Masked cells cannot use geometric fallback without explicit overlaps.
		const masked = rebinMassOnlyFallback({
			sources: [{ sourceId: 's', roots: 1 }],
			oldCells: [
				{
					cellId: 'old',
					areaM2: 0.5,
					connectedComponentId: 'c',
					chartKey: 'chart',
					chartAreaScaleM2: 1,
					polygon: rect(0, 0, 1, 1),
					perSource: { s: { roots: 1, fluxBase: [1] } },
				},
			],
			targets: [
				{ cellId: 't', areaM2: 0.5, connectedComponentId: 'c', chartKey: 'chart', chartAreaScaleM2: 1, polygon: rect(0, 0, 1, 1) },
			],
		});
		expect(masked.ok).toBe(false);
		if (!masked.ok) expect(masked.reason).toBe('coverage-masked-cell-requires-explicit-overlap');

		const crossComponent = rebinMassOnlyFallback({
			sources,
			oldCells: [oldCell],
			targets: [{ cellId: 'other', areaM2: 4, connectedComponentId: 'other' }],
			overlapAreas: [{ oldCellId: 'old', targetCellId: 'other', overlapAreaM2: 4 }],
		});
		expect(crossComponent.ok).toBe(false);
		if (!crossComponent.ok) expect(crossComponent.reason).toBe('forbidden-component-transfer');
		const badMargin = rebinMassOnlyFallback({
			sources,
			oldCells: [oldCell],
			targets: [{ cellId: 'new', areaM2: 3, connectedComponentId: 'c' }],
			overlapAreas: [{ oldCellId: 'old', targetCellId: 'new', overlapAreaM2: 3 }],
		});
		expect(badMargin.ok).toBe(false);
		if (!badMargin.ok) expect(badMargin.reason).toBe('source-area-margin');
		const badDensity = rebinMassOnlyFallback({
			sources,
			oldCells: [
				{
					...oldCell,
					perSource: {
						s: { ...oldCell.perSource.s!, densityBase: [0.6] },
					},
				},
			],
			targets: [{ cellId: 'new', areaM2: 4, connectedComponentId: 'c' }],
			overlapAreas: [{ oldCellId: 'old', targetCellId: 'new', overlapAreaM2: 4 }],
		});
		expect(badDensity.ok).toBe(false);
		if (!badDensity.ok) expect(badDensity.reason).toBe('density-flux-mismatch');
		const duplicateOverlap = rebinMassOnlyFallback({
			sources,
			oldCells: [oldCell],
			targets: [{ cellId: 'new', areaM2: 4, connectedComponentId: 'c' }],
			overlapAreas: [
				{ oldCellId: 'old', targetCellId: 'new', overlapAreaM2: 2 },
				{ oldCellId: 'old', targetCellId: 'new', overlapAreaM2: 2 },
			],
		});
		expect(duplicateOverlap.ok).toBe(false);
		if (!duplicateOverlap.ok) expect(duplicateOverlap.reason).toBe('duplicate-overlap-entry');
	});

	it('merges fractional inherited counts and feeds deferred reconstruction', () => {
		const sources = [{ sourceId: 's', roots: 5 }];
		const oldCells = [
			{
				cellId: 'oldA',
				areaM2: 0.5,
				connectedComponentId: 'c',
				centroidChart: [0.25, 0.5] as const,
				perSource: { s: { roots: 5, fluxBase: [2.5], densityBase: [1], inheritedCount: 1 } },
			},
			{
				cellId: 'oldB',
				areaM2: 0.5,
				connectedComponentId: 'c',
				centroidChart: [0.75, 0.5] as const,
				perSource: { s: { roots: 5, fluxBase: [5], densityBase: [2], inheritedCount: 2 } },
			},
		];
		const merged = rebinMassOnlyFallback({
			sources,
			oldCells,
			targets: [
				{ cellId: 'c-000-000', areaM2: 1, connectedComponentId: 'c', centroidChart: [0.5, 0.5] },
			],
			overlapAreas: [
				{ oldCellId: 'oldA', targetCellId: 'c-000-000', overlapAreaM2: 0.5 },
				{ oldCellId: 'oldB', targetCellId: 'c-000-000', overlapAreaM2: 0.5 },
			],
		});
		expect(merged.ok).toBe(true);
		if (!merged.ok) return;
		const target = merged.result.cells['c-000-000']!.perSource.s!;
		expect(target.fluxBase).toEqual([7.5]);
		expect(target.densityBase).toEqual([1.5]);
		expect(target.inheritedCount).toBeCloseTo(1.5, 12);
		expect(Number.isInteger(target.inheritedCount)).toBe(false);
		expect(target.rootScoresAvailable).toBe(false);
		const mesh = makeGridMesh({ nx: 1, ny: 1 });
		const leaf = mesh.cells.find((cell) => cell.isLeaf)!;
		expect(leaf.cellId).toBe('c-000-000');
		expect(leaf.coveredAreaM2).toBe(1);
		const rawField: RawReceiverField = {
			contract: 'g4-raw-receiver-field/v1',
			generation: 1,
			status: 'measured',
			basisKey: 'test-basis',
			dimension: 1,
			channelSignedness: [false],
			channelUnits: ['1'],
			sources: { s: { sourceId: 's', baseGain: 1, roots: 5, misses: 0 } },
			cells: {
				'c-000-000': {
					cellId: 'c-000-000',
					supportLeafId: 'c-000-000',
					coveredAreaM2: 1,
					perSource: {
						s: {
							sourceId: 's',
							roots: 5,
							fluxBase: target.fluxBase,
							densityBase: target.densityBase,
							absFluxBase: target.absFluxBase,
							inheritedCount: target.inheritedCount,
							collapsedFraction: target.collapsedFraction,
						},
					},
				},
			},
			omittedMassBound: 0,
		};
		const deferred = buildDeferredReconstructionField({
			mesh,
			rawField,
			gains: { s: 1 },
			sourceFilter: ['s'],
			method: 'neumann-diffusion',
			certifiedMaxCollapsedFraction: 1,
			certifiedMaxInheritedCountFraction: 1,
		});
		expect(deferred.ok).toBe(true);
		if (deferred.ok) {
			expect(deferred.field.diagnostics.maxInheritedCountFraction).toBeCloseTo(0.3, 12);
			expect(deferred.field.sources.s!.conservationRelativeError[0]).toBeLessThan(1e-9);
		}
	});
});

describe('G4 Stage 2b C10/C15: footprint/RHS integration and conservative transfer', () => {
	it('normalizes footprints, checks both area margins and conserves full-tiling flux', () => {
		const mesh = makeGridMesh({ nx: 2, ny: 1 });
		const chartKey = meshChartKey(mesh);
		const field = makeManualField({
			mesh,
			valuesByCell: { 'c-000-000': [2], 'c-001-000': [6] },
		});
		const tiling: ReceiverFootprint[] = [
			{ footprintId: 'p0', pieces: [{ chartKey, chartAreaScaleM2: 1, polygon: rect(0, 0, 1, 1) }] },
			{ footprintId: 'p1', pieces: [{ chartKey, chartAreaScaleM2: 1, polygon: rect(1, 0, 2, 1) }] },
		];
		const outcome = integrateReconstructedFieldFootprints({
			mesh,
			field,
			footprints: tiling,
			options: { requireFullCellCoverage: true },
		});
		expect(outcome.ok).toBe(true);
		if (!outcome.ok) return;
		expect(outcome.result.footprints.map((entry) => entry.value)).toEqual([[2], [6]]);
		expect(outcome.result.footprints.map((entry) => entry.integratedFlux)).toEqual([[2], [6]]);
		expect(outcome.result.diagnostics.fieldTotalFlux).toEqual([8]);
		expect(outcome.result.diagnostics.footprintTotalFlux).toEqual([8]);
		expect(outcome.result.diagnostics.totalFluxRelativeError).toEqual([0]);
		expect(outcome.result.diagnostics.maxRowAreaMarginErrorM2).toBeLessThan(1e-12);
		expect(outcome.result.diagnostics.maxColumnOverflowM2).toBeLessThan(1e-12);
		expect(outcome.result.diagnostics.maxColumnUndercoverageM2).toBeLessThan(1e-12);
		expect(outcome.result.cellCoveredAreaM2).toEqual({ 'c-000-000': 1, 'c-001-000': 1 });

		const spanning = integrateReconstructedFieldFootprints({
			mesh,
			field,
			footprints: [
				{ footprintId: 'span', pieces: [{ chartKey, chartAreaScaleM2: 1, polygon: rect(0.5, 0, 1.5, 1) }] },
			],
		});
		expect(spanning.ok).toBe(true);
		if (spanning.ok) {
			const footprint = spanning.result.footprints[0]!;
			expect(footprint.value[0]).toBeCloseTo(4, 12);
			expect(footprint.integratedFlux[0]).toBeCloseTo(4, 12);
			expect(footprint.contributions.map((entry) => entry.weight)).toEqual([0.5, 0.5]);
		}

		const overlap = integrateReconstructedFieldFootprints({
			mesh,
			field,
			footprints: [
				tiling[0]!,
				{ footprintId: 'partial', pieces: [{ chartKey, chartAreaScaleM2: 1, polygon: rect(0.5, 0, 1, 1) }] },
			],
		});
		expect(overlap.ok).toBe(false);
		if (!overlap.ok) expect(overlap.reason).toBe('column-area-margin-overflow');
		const allowedOverlap = integrateReconstructedFieldFootprints({
			mesh,
			field,
			footprints: [
				tiling[0]!,
				{ footprintId: 'partial', pieces: [{ chartKey, chartAreaScaleM2: 1, polygon: rect(0.5, 0, 1, 1) }] },
			],
			options: { allowFootprintOverlap: true },
		});
		expect(allowedOverlap.ok).toBe(true);
		const uncovered = integrateReconstructedFieldFootprints({
			mesh,
			field,
			footprints: [
				{ footprintId: 'overflow', pieces: [{ chartKey, chartAreaScaleM2: 1, polygon: rect(0, 0, 3, 1) }] },
			],
		});
		expect(uncovered.ok).toBe(false);
		if (!uncovered.ok) expect(uncovered.reason).toBe('footprint-coverage-mismatch');
		const invalidPiece = integrateReconstructedFieldFootprints({
			mesh,
			field,
			footprints: [
				{
					footprintId: 'bowtie',
					pieces: [
						{
							chartKey,
							chartAreaScaleM2: 1,
							polygon: polygonFromPoints([0, 0], [1, 1], [1, 0], [0, 1]),
						},
					],
				},
			],
		});
		expect(invalidPiece.ok).toBe(false);
		if (!invalidPiece.ok) expect(invalidPiece.reason).toBe('invalid-footprint-piece');
	});

	it('sweeps footprint phase continuously without seam steps and retains nearest-cell control as nonconservative', () => {
		const mesh = makeGridMesh({ nx: 2, ny: 1 });
		const chartKey = meshChartKey(mesh);
		const field = makeManualField({
			mesh,
			valuesByCell: { 'c-000-000': [2], 'c-001-000': [6] },
		});
		const width = 0.4;
		const values: number[] = [];
		for (let i = 0; i <= 80; i++) {
			const center = 0.4 + (1.2 * i) / 80;
			const outcome = integrateReconstructedFieldFootprints({
				mesh,
				field,
				footprints: [
					{
						footprintId: 'p',
						pieces: [
							{
								chartKey,
								chartAreaScaleM2: 1,
								polygon: rect(center - width / 2, 0.2, center + width / 2, 0.8),
							},
						],
					},
				],
				options: { allowUncoveredArea: true },
			});
			expect(outcome.ok).toBe(true);
			if (!outcome.ok) return;
			const value = outcome.result.footprints[0]!.value[0]!;
			const expectedWeight =
				Math.max(0, Math.min(2, center + width / 2) - Math.max(1, center - width / 2)) / width;
			expect(value).toBeCloseTo(2 * (1 - expectedWeight) + 6 * expectedWeight, 12);
			values.push(value);
		}
		let maxStep = 0;
		for (let i = 1; i < values.length; i++) maxStep = Math.max(maxStep, Math.abs(values[i]! - values[i - 1]!));
		expect(maxStep).toBeLessThan(0.16);
		expect(values[0]).toBeCloseTo(2, 12);
		expect(values[values.length - 1]).toBeCloseTo(6, 12);

		const cells: TransferCell[] = [
			{ cellId: 'c-000-000', polygon: rect(0, 0, 1, 1), chartKey: 'chart', chartAreaScaleM2: 1, connectedComponentId: 'comp' },
			{ cellId: 'c-001-000', polygon: rect(1, 0, 2, 1), chartKey: 'chart', chartAreaScaleM2: 1, connectedComponentId: 'comp' },
		];
		const leftControl = evaluateNearestCellControl({
			cells,
			pointChart: [0.999, 0.5],
			valuesByCell: { 'c-000-000': [2], 'c-001-000': [6] },
		});
		const rightControl = evaluateNearestCellControl({
			cells,
			pointChart: [1.001, 0.5],
			valuesByCell: { 'c-000-000': [2], 'c-001-000': [6] },
		});
		expect(leftControl.label).toBe('nonconservative-nearest-cell-control');
		expect(leftControl.value).toEqual([2]);
		expect(rightControl.value).toEqual([6]);
		expect(Math.abs(rightControl.value![0]! - leftControl.value![0]!)).toBe(4);
	});

	it('integrates masked irregular and bounded-quadrature cells conservatively with reported uncertainty', () => {
		const maskedMeshResult = createReceiverMesh({
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'k',
			cells: [
				{
					leaf: makeReceiverLeaf({ leafId: 'masked', coveredAreaM2: 0.5 }),
					coveragePolygons: [rect(0, 0, 0.5, 1)],
				},
			],
		});
		expect(maskedMeshResult.ok).toBe(true);
		if (!maskedMeshResult.ok) return;
		const maskedField = makeManualField({ mesh: maskedMeshResult.mesh, valuesByCell: { masked: [4] } });
		const maskedChartKey = maskedMeshResult.mesh.cells[0]!.chartKey;
		const fullFootprint: ReceiverFootprint[] = [
			{ footprintId: 'full', pieces: [{ chartKey: maskedChartKey, chartAreaScaleM2: 1, polygon: rect(0, 0, 1, 1) }] },
		];
		const maskedOutcome = integrateReconstructedFieldFootprints({
			mesh: maskedMeshResult.mesh,
			field: maskedField,
			footprints: fullFootprint,
			options: { allowUncoveredArea: true, requireFullCellCoverage: true },
		});
		expect(maskedOutcome.ok).toBe(true);
		if (maskedOutcome.ok) {
			const footprint = maskedOutcome.result.footprints[0]!;
			expect(footprint.coveredAreaM2).toBeCloseTo(0.5, 12);
			expect(footprint.uncoveredAreaM2).toBeCloseTo(0.5, 12);
			expect(footprint.value[0]).toBeCloseTo(2, 12);
			expect(footprint.integratedFlux[0]).toBeCloseTo(2, 12);
			expect(footprint.areaUncertaintyM2).toBe(0);
			expect(footprint.contributions[0]!.overlapAreaM2).toBeCloseTo(0.5, 12);
		}

		const quadratureMeshResult = createReceiverMesh({
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'k',
			cells: [
				{
					leaf: makeReceiverLeaf({ leafId: 'quad', coveredAreaM2: 0.5 }),
					boundedQuadrature: {
						classify: (bounds) => (bounds.uMin >= 0.6 ? 'inside' : bounds.uMax <= 0.4 ? 'outside' : 'mixed'),
						maxDepth: 0,
					},
				},
			],
		});
		expect(quadratureMeshResult.ok).toBe(true);
		if (!quadratureMeshResult.ok) return;
		const quadField = makeManualField({ mesh: quadratureMeshResult.mesh, valuesByCell: { quad: [4] } });
		const quadOutcome = integrateReconstructedFieldFootprints({
			mesh: quadratureMeshResult.mesh,
			field: quadField,
			footprints: fullFootprint,
			options: { allowUncoveredArea: true },
		});
		expect(quadOutcome.ok).toBe(true);
		if (quadOutcome.ok) {
			const footprint = quadOutcome.result.footprints[0]!;
			const contribution = footprint.contributions[0]!;
			expect(contribution.overlapAreaM2).toBeCloseTo(0.5, 12);
			expect(contribution.overlapAreaLowerM2).toBeCloseTo(0, 12);
			expect(contribution.overlapAreaUpperM2).toBeCloseTo(1, 12);
			expect(contribution.overlapAreaErrorBoundM2).toBeCloseTo(0.5, 12);
			expect(footprint.areaUncertaintyM2).toBeCloseTo(0.5, 12);
			expect(quadOutcome.result.diagnostics.totalAreaUncertaintyM2).toBeCloseTo(0.5, 12);
			expect(footprint.value[0]).toBeCloseTo(2, 12);
			expect(quadOutcome.result.diagnostics.fieldTotalFlux[0]).toBeCloseTo(2, 12);
		}
		const tooUncertain = integrateReconstructedFieldFootprints({
			mesh: quadratureMeshResult.mesh,
			field: quadField,
			footprints: fullFootprint,
			options: { allowUncoveredArea: true, maxAreaUncertaintyM2: 0.1 },
		});
		expect(tooUncertain.ok).toBe(false);
		if (!tooUncertain.ok) expect(tooUncertain.reason).toBe('area-uncertainty-exceeds-limit');
	});

	it('integrates matched chart-seam footprint pieces and rejects component jumps and ownership mismatches', () => {
		const leafA = makeReceiverLeaf({
			leafId: 'a',
			bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
			chartId: 'chart-a',
		});
		const leafB = makeReceiverLeaf({
			leafId: 'b',
			bounds: { uMin: 1, uMax: 2, vMin: 0, vMax: 1 },
			chartId: 'chart-b',
		});
		const chartA = receiverLeafChartKey(leafA);
		const chartB = receiverLeafChartKey(leafB);
		const build = (proved: boolean) =>
			createReceiverMesh({
				partitionGeneration: 'p',
				coverageRevision: 'c',
				contactRevision: 'k',
				cells: [{ leaf: leafA }, { leaf: leafB }],
				...(proved
					? {
							provedSeams: [
								{
									chartKeyA: chartA,
									chartKeyB: chartB,
									continuousSupport: true as const,
									frameTransport: 'identity' as const,
								},
							],
						}
					: {}),
			});
		const unproved = build(false);
		expect(unproved.ok).toBe(true);
		if (!unproved.ok) return;
		const fieldA = makeManualField({ mesh: unproved.mesh, valuesByCell: { a: [2], b: [6] } });
		const seamFootprint: ReceiverFootprint[] = [
			{
				footprintId: 'seam',
				pieces: [
					{ chartKey: chartA, chartAreaScaleM2: 1, polygon: rect(0.8, 0, 1, 1) },
					{ chartKey: chartB, chartAreaScaleM2: 1, polygon: rect(1, 0, 1.2, 1) },
				],
			},
		];
		const refused = integrateReconstructedFieldFootprints({
			mesh: unproved.mesh,
			field: fieldA,
			footprints: seamFootprint,
		});
		expect(refused.ok).toBe(false);
		if (!refused.ok) expect(refused.reason).toBe('footprint-spans-components');

		const proved = build(true);
		expect(proved.ok).toBe(true);
		if (!proved.ok) return;
		const fieldProved = makeManualField({ mesh: proved.mesh, valuesByCell: { a: [2], b: [6] } });
		const seamOk = integrateReconstructedFieldFootprints({
			mesh: proved.mesh,
			field: fieldProved,
			footprints: seamFootprint,
		});
		expect(seamOk.ok).toBe(true);
		if (seamOk.ok) {
			expect(seamOk.result.footprints[0]!.value[0]).toBeCloseTo(4, 12);
			expect(seamOk.result.footprints[0]!.coveredAreaM2).toBeCloseTo(0.4, 12);
			expect(seamOk.result.footprints[0]!.contributions.map((entry) => entry.cellId)).toEqual([
				'a',
				'b',
			]);
		}

		const wrongOwnership = integrateReconstructedFieldFootprints({
			mesh: proved.mesh,
			field: fieldProved,
			footprints: [
				{
					footprintId: 'owned',
					pieces: [
						{
							chartKey: chartA,
							chartAreaScaleM2: 1,
							polygon: rect(0, 0, 1, 1),
							ownership: { domainKey: 'not-this-domain' },
						},
					],
				},
			],
			options: { allowUncoveredArea: true },
		});
		expect(wrongOwnership.ok).toBe(true);
		if (wrongOwnership.ok) {
			expect(wrongOwnership.result.footprints[0]!.coveredAreaM2).toBe(0);
			expect(wrongOwnership.result.footprints[0]!.value[0]).toBe(0);
		}
		const duplicate = integrateReconstructedFieldFootprints({
			mesh: proved.mesh,
			field: fieldProved,
			footprints: [seamFootprint[0]!, seamFootprint[0]!],
		});
		expect(duplicate.ok).toBe(false);
		if (!duplicate.ok) expect(duplicate.reason).toBe('duplicate-footprint');
		const provisional = integrateReconstructedFieldFootprints({
			mesh: proved.mesh,
			field: makeManualField({ mesh: proved.mesh, valuesByCell: { a: [2], b: [6] }, status: 'provisional' }),
			footprints: seamFootprint,
		});
		expect(provisional.ok).toBe(false);
		if (!provisional.ok) expect(provisional.reason).toBe('provisional-field-not-permitted');
	});

	it('restricts RHS products per cell before footprint averaging and prevents dual-field substitution', () => {
		const mesh = makeGridMesh({ nx: 2, ny: 1 });
		const chartKey = meshChartKey(mesh);
		const field = makeManualField({
			mesh,
			valuesByCell: { 'c-000-000': [2], 'c-001-000': [6] },
		});
		const response = { 'c-000-000': [1], 'c-001-000': [3] };
		const outcome = integrateReconstructedRhsProducts({
			mesh,
			field,
			responseByCell: response,
			footprints: [
				{ footprintId: 'span', pieces: [{ chartKey, chartAreaScaleM2: 1, polygon: rect(0.5, 0, 1.5, 1) }] },
			],
		});
		expect(outcome.ok).toBe(true);
		if (!outcome.ok) return;
		const footprint = outcome.result.footprints[0]!;
		expect(footprint.fieldMean[0]).toBeCloseTo(4, 12);
		expect(footprint.responseMean[0]).toBeCloseTo(2, 12);
		expect(footprint.meanProduct[0]).toBeCloseTo(10, 12);
		expect(footprint.productOfAverages[0]).toBeCloseTo(8, 12);
		expect(footprint.restrictionDifference[0]).toBeCloseTo(2, 12);
		expect(footprint.integratedProduct[0]).toBeCloseTo(10, 12);

		const tiled = integrateReconstructedRhsProducts({
			mesh,
			field,
			responseByCell: response,
			footprints: [
				{ footprintId: 'p0', pieces: [{ chartKey, chartAreaScaleM2: 1, polygon: rect(0, 0, 1, 1) }] },
				{ footprintId: 'p1', pieces: [{ chartKey, chartAreaScaleM2: 1, polygon: rect(1, 0, 2, 1) }] },
			],
			options: { requireFullCellCoverage: true },
		});
		expect(tiled.ok).toBe(true);
		if (tiled.ok) {
			expect(tiled.result.diagnostics.fieldTotalProductFlux).toEqual([20]);
			expect(tiled.result.diagnostics.footprintTotalProductFlux).toEqual([20]);
			expect(tiled.result.diagnostics.productFluxRelativeError).toEqual([0]);
			expect(tiled.result.footprints[0]!.meanProduct).toEqual([2]);
			expect(tiled.result.footprints[1]!.meanProduct).toEqual([18]);
		}
		const missingResponse = integrateReconstructedRhsProducts({
			mesh,
			field,
			responseByCell: { 'c-000-000': [1] },
			footprints: [
				{ footprintId: 'p', pieces: [{ chartKey, chartAreaScaleM2: 1, polygon: rect(0, 0, 2, 1) }] },
			],
		});
		expect(missingResponse.ok).toBe(false);
		if (!missingResponse.ok) expect(missingResponse.reason).toBe('invalid-rhs-response');
	});

	it('transfers fields conservatively for fine/coarse restriction and prolongation over irregular and scaled cells', () => {
		const fineCells: TransferCell[] = [
			{ cellId: 'f0', polygon: rect(0, 0, 1, 1), chartKey: 'chart', chartAreaScaleM2: 1, connectedComponentId: 'comp' },
			{ cellId: 'f1', polygon: rect(1, 0, 2, 1), chartKey: 'chart', chartAreaScaleM2: 1, connectedComponentId: 'comp' },
		];
		const coarseCells: TransferCell[] = [
			{ cellId: 'c0', polygon: rect(0, 0, 2, 1), chartKey: 'chart', chartAreaScaleM2: 1, connectedComponentId: 'comp' },
		];
		const map = buildPartitionOverlapMap({ sourceCells: fineCells, targetCells: coarseCells });
		expect(map.ok).toBe(true);
		if (!map.ok) return;
		expect(map.map.entries).toHaveLength(2);
		expect(map.map.maxSourceMarginErrorM2).toBeLessThan(1e-12);
		expect(map.map.maxTargetMarginErrorM2).toBeLessThan(1e-12);
		const restriction = transferConservativeField({
			sourceCells: fineCells,
			targetCells: coarseCells,
			sourceValuesByCell: { f0: [2], f1: [6] },
		});
		expect(restriction.ok).toBe(true);
		if (!restriction.ok) return;
		expect(restriction.result.targetValuesByCell.c0).toEqual([4]);
		expect(restriction.result.sourceIntegratedFlux).toEqual([8]);
		expect(restriction.result.targetIntegratedFlux).toEqual([8]);
		expect(restriction.result.conservationRelativeError).toEqual([0]);
		expect(restriction.result.minTargetValue).toBeCloseTo(4, 12);
		const prolongation = transferConservativeField({
			sourceCells: coarseCells,
			targetCells: fineCells,
			sourceValuesByCell: { c0: [4] },
		});
		expect(prolongation.ok).toBe(true);
		if (prolongation.ok) {
			expect(prolongation.result.targetValuesByCell.f0).toEqual([4]);
			expect(prolongation.result.targetValuesByCell.f1).toEqual([4]);
			expect(prolongation.result.conservationRelativeError).toEqual([0]);
			expect(prolongation.result.minTargetValue).toBeGreaterThanOrEqual(2);
			expect(prolongation.result.minTargetValue).toBeLessThanOrEqual(6);
		}
		// Non-planar chart scale and coincident irregular triangle.
		const scale = 2;
		const triangle = polygonFromPoints([0, 0], [1, 0], [0, 1]);
		const scaled = transferConservativeField({
			sourceCells: [
				{ cellId: 's', polygon: triangle, chartKey: 'chart', chartAreaScaleM2: scale, connectedComponentId: 'comp' },
			],
			targetCells: [
				{ cellId: 't', polygon: triangle, chartKey: 'chart', chartAreaScaleM2: scale, connectedComponentId: 'comp' },
			],
			sourceValuesByCell: { s: [3] },
		});
		expect(scaled.ok).toBe(true);
		if (scaled.ok) {
			expect(scaled.result.targetValuesByCell.t).toEqual([3]);
			expect(scaled.result.sourceIntegratedFlux[0]).toBeCloseTo(3, 12);
			expect(scaled.result.conservationRelativeError[0]).toBeLessThan(1e-12);
		}
		const maskedArea = transferConservativeField({
			sourceCells: [
				{
					cellId: 's',
					polygon: rect(0, 0, 1, 1),
					chartKey: 'chart',
					chartAreaScaleM2: 1,
					areaM2: 0.5,
					connectedComponentId: 'comp',
				},
			],
			targetCells: [
				{ cellId: 't', polygon: rect(0, 0, 1, 1), chartKey: 'chart', chartAreaScaleM2: 1, connectedComponentId: 'comp' },
			],
			sourceValuesByCell: { s: [1] },
		});
		expect(maskedArea.ok).toBe(false);
		if (!maskedArea.ok) expect(maskedArea.reason).toBe('masked-cell-requires-explicit-overlap');
		const maskedSource: TransferCell = {
			cellId: 's',
			polygon: rect(0, 0, 1, 1),
			chartKey: 'chart',
			chartAreaScaleM2: 1,
			areaM2: 0.5,
			connectedComponentId: 'comp',
		};
		const maskedTarget: TransferCell = {
			cellId: 't',
			polygon: rect(0, 0, 1, 1),
			chartKey: 'chart',
			chartAreaScaleM2: 1,
			areaM2: 0.5,
			connectedComponentId: 'comp',
		};
		const explicitMasked = transferConservativeField({
			sourceCells: [maskedSource],
			targetCells: [maskedTarget],
			sourceValuesByCell: { s: [2] },
			overlapMap: {
				contract: 'g4-partition-overlap-map/v1',
				entries: [{ sourceCellId: 's', targetCellId: 't', overlapAreaM2: 0.5 }],
				sourceAreasM2: { s: 0.5 },
				targetAreasM2: { t: 0.5 },
				maxSourceMarginErrorM2: 0,
				maxTargetMarginErrorM2: 0,
			},
		});
		expect(explicitMasked.ok).toBe(true);
		if (explicitMasked.ok) {
			expect(explicitMasked.result.targetValuesByCell.t).toEqual([2]);
			expect(explicitMasked.result.sourceIntegratedFlux[0]).toBeCloseTo(1, 12);
			expect(explicitMasked.result.targetIntegratedFlux[0]).toBeCloseTo(1, 12);
			expect(explicitMasked.result.conservationRelativeError[0]).toBeLessThan(1e-12);
		}
		const measuredOverlap = 0.5 - 5e-10;
		const expectedMargin = Math.abs(measuredOverlap - 0.5);
		const measuredMargins = transferConservativeField({
			sourceCells: [maskedSource],
			targetCells: [maskedTarget],
			sourceValuesByCell: { s: [2] },
			overlapMap: {
				contract: 'g4-partition-overlap-map/v1',
				entries: [{ sourceCellId: 's', targetCellId: 't', overlapAreaM2: measuredOverlap }],
				sourceAreasM2: { s: 0.5 },
				targetAreasM2: { t: 0.5 },
				maxSourceMarginErrorM2: 123,
				maxTargetMarginErrorM2: 456,
			},
		});
		expect(measuredMargins.ok).toBe(true);
		if (measuredMargins.ok) {
			expect(measuredMargins.result.maxSourceMarginErrorM2).toBeCloseTo(expectedMargin, 12);
			expect(measuredMargins.result.maxTargetMarginErrorM2).toBeCloseTo(expectedMargin, 12);
			expect(measuredMargins.result.overlapMap.maxSourceMarginErrorM2).toBeCloseTo(expectedMargin, 12);
			expect(measuredMargins.result.overlapMap.maxTargetMarginErrorM2).toBeCloseTo(expectedMargin, 12);
			expect(measuredMargins.result.maxSourceMarginErrorM2).not.toBe(123);
			expect(measuredMargins.result.maxTargetMarginErrorM2).not.toBe(456);
		}
		const badExplicitMasked = transferConservativeField({
			sourceCells: [maskedSource],
			targetCells: [maskedTarget],
			sourceValuesByCell: { s: [2] },
			overlapMap: {
				contract: 'g4-partition-overlap-map/v1',
				entries: [{ sourceCellId: 's', targetCellId: 't', overlapAreaM2: 0.4 }],
				sourceAreasM2: { s: 0.5 },
				targetAreasM2: { t: 0.5 },
				maxSourceMarginErrorM2: 0,
				maxTargetMarginErrorM2: 0,
			},
		});
		expect(badExplicitMasked.ok).toBe(false);
		if (!badExplicitMasked.ok) expect(badExplicitMasked.reason).toBe('source-area-margin');
		const staleMetadata = transferConservativeField({
			sourceCells: [maskedSource],
			targetCells: [maskedTarget],
			sourceValuesByCell: { s: [2] },
			overlapMap: {
				contract: 'g4-partition-overlap-map/v1',
				entries: [{ sourceCellId: 's', targetCellId: 't', overlapAreaM2: 0.5 }],
				sourceAreasM2: { s: 0.4 },
				targetAreasM2: { t: 0.5 },
				maxSourceMarginErrorM2: 0,
				maxTargetMarginErrorM2: 0,
			},
		});
		expect(staleMetadata.ok).toBe(false);
		if (!staleMetadata.ok) expect(staleMetadata.reason).toBe('overlap-map-area-mismatch');
		const malformedEntry = transferConservativeField({
			sourceCells: [maskedSource],
			targetCells: [maskedTarget],
			sourceValuesByCell: { s: [2] },
			overlapMap: {
				contract: 'g4-partition-overlap-map/v1',
				entries: [null as never],
				sourceAreasM2: { s: 0.5 },
				targetAreasM2: { t: 0.5 },
				maxSourceMarginErrorM2: 0,
				maxTargetMarginErrorM2: 0,
			},
		});
		expect(malformedEntry.ok).toBe(false);
		if (!malformedEntry.ok) expect(malformedEntry.reason).toBe('invalid-overlap-entry');
		const crossComponent = buildPartitionOverlapMap({
			sourceCells: fineCells,
			targetCells: [
				{ cellId: 'c-other', polygon: rect(0, 0, 2, 1), chartKey: 'chart', chartAreaScaleM2: 1, connectedComponentId: 'other' },
			],
		});
		expect(crossComponent.ok).toBe(false);
		if (!crossComponent.ok) expect(crossComponent.reason).toBe('source-area-margin');
		const explicitCross = transferConservativeField({
			sourceCells: fineCells,
			targetCells: coarseCells,
			sourceValuesByCell: { f0: [2], f1: [6] },
			overlapMap: {
				contract: 'g4-partition-overlap-map/v1',
				entries: [
					{ sourceCellId: 'missing', targetCellId: 'c0', overlapAreaM2: 2 },
				],
				sourceAreasM2: { f0: 1, f1: 1 },
				targetAreasM2: { c0: 2 },
				maxSourceMarginErrorM2: 0,
				maxTargetMarginErrorM2: 0,
			},
		});
		expect(explicitCross.ok).toBe(false);
		if (!explicitCross.ok) expect(explicitCross.reason).toBe('unknown-overlap-cell');
	});
});
