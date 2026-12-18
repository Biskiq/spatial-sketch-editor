import { beforeAll, describe, expect, it } from 'vitest';
import type { PatchSet } from '$lib/render/diffuse/exchange';
import type { PatchGeometry } from '$lib/render/diffuse/patches';
import {
	attributeCanonicalInternalVariance,
	type CanonicalRowMeasurement,
} from '$lib/render/g4/adaptive-attribution';
import { splitPatchGeometry } from '$lib/render/g4/adaptive-exchange';
import { transferAdaptiveField } from '$lib/render/g4/adaptive-residual';
import {
	runStage5bQualification,
	STAGE_5B_GATES,
	type Stage5bReport,
} from './stage-5b-qualification';

function testSet(patches: PatchGeometry[]): PatchSet {
	return {
		patches,
		occurrences: new Map(),
		index: new Map(patches.map((patch, index) => [patch.key, index])),
		contacts: new Map(),
		h: 0,
	};
}

function testPatch(overrides: Partial<PatchGeometry> = {}): PatchGeometry {
	return {
		key: 'test-patch',
		domain: 'base',
		path: '/test',
		range: 0,
		side: 0,
		material: 'test',
		area: 1,
		centroid: [0.5, 0.5, 0],
		normal: [0, 0, 1],
		triangles: Float64Array.from([
			0, 0, 0, 1, 0, 0, 1, 1, 0,
			0, 0, 0, 1, 1, 0, 0, 1, 0,
		]),
		normals: Float64Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
		faces: Int32Array.from([0, 1]),
		cdf: Float64Array.from([0.5, 1]),
		covered: true,
		...overrides,
	};
}

describe('G4 Stage 5b adaptive physical exchange qualification', () => {
	let report: Stage5bReport | undefined;
	beforeAll(async () => {
		report = await runStage5bQualification();
	}, 30_000);

	it('runs the physical arms, records all obligations and selects on matched accuracy and cost', () => {
		const r = report!;
		expect(Object.values(r.obligations).every(Boolean)).toBe(true);
		expect(Object.keys(r.obligations)).toEqual([
			'G1',
			'G2',
			'G3',
			'G4',
			'G5',
			'G6',
			'G7',
			'G8',
			'G9',
			'I5',
			'U6',
		]);
		expect(r.selectedArm).toBe('adaptive-combined');
		expect(r.arms.map((arm) => arm.id)).toEqual([
			'uniform-base',
			'adaptive-combined',
			'adaptive-flux-only',
			'adaptive-binary',
			'uniform-matched',
		]);
		const uniformBase = r.arms.find((arm) => arm.id === 'uniform-base')!;
		const combined = r.arms.find((arm) => arm.id === 'adaptive-combined')!;
		const fluxOnly = r.arms.find((arm) => arm.id === 'adaptive-flux-only')!;
		const binary = r.arms.find((arm) => arm.id === 'adaptive-binary')!;
		const uniformMatched = r.arms.find((arm) => arm.id === 'uniform-matched')!;

		expect(r.scene.basePatchM).toBe(0.5);
		expect(r.scene.referencePatchM).toBeLessThanOrEqual(r.scene.basePatchM / 4);
		expect(r.scene.referencePatchM).toBeLessThan(r.scene.coarseReferencePatchM);
		expect(r.referenceRefinement.orderingStable).toBe(true);
		expect(r.referenceRefinement.finePatches).toBeGreaterThan(
			r.referenceRefinement.coarsePatches,
		);
		expect(r.referenceRefinement.accuracyRatioFineReference).toBeLessThanOrEqual(
			STAGE_5B_GATES.matchedAccuracyRelativeMax,
		);
		expect(r.matchedComparison.accuracyGatePassed).toBe(true);
		expect(r.matchedComparison.gatePassed).toBe(false);
		expect(r.matchedComparison.costGatePassed).toBe(false);
		expect(r.matchedComparison.costChecks).toEqual({
			totalRays: true,
			memory: true,
			triangles: true,
			sweeps: false,
			conditioning: false,
			editChangedRecords: true,
		});
		expect(r.matchedComparison.operatorRaysAdaptive).toBeLessThan(
			r.matchedComparison.operatorRaysUniform,
		);
		expect(r.matchedComparison.probeRaysAdaptive).toBeGreaterThan(0);
		expect(r.matchedComparison.probeRaysUniform).toBe(0);
		expect(r.matchedComparison.accuracyRatio).toBeLessThanOrEqual(
			STAGE_5B_GATES.matchedAccuracyRelativeMax,
		);
		expect(r.matchedComparison.bytesAdaptive).toBeLessThan(r.matchedComparison.bytesUniform);
		expect(r.matchedComparison.totalRaysAdaptive).toBeLessThanOrEqual(
			r.matchedComparison.totalRaysUniform * 1.05,
		);
		expect(r.matchedComparison.sweepsAdaptive).toBeGreaterThan(
			r.matchedComparison.sweepsUniform,
		);

		expect(combined.patches).toBeGreaterThan(uniformBase.patches);
		expect(combined.patches).toBe(uniformMatched.patches - 2);
		expect(combined.totalRaysCast).toBeLessThan(binary.totalRaysCast);
		expect(combined.totalRaysCast).toBeGreaterThan(uniformBase.totalRaysCast);
		expect(combined.plan.triggers).toEqual(
			expect.arrayContaining([
				'flux-concentration',
				'material-variation',
				'near-field',
				'visibility-gradient',
			]),
		);
		expect(fluxOnly.plan.triggers).toEqual(['flux-concentration']);
		expect(binary.plan.triggers).toEqual(expect.arrayContaining(['near-field']));
		for (const arm of r.arms) {
			expect(arm.solve.status).toBe('converged');
			expect(arm.solve.residual).toBeLessThanOrEqual(1e-7);
			expect(arm.conditioning.reciprocityErrorM2).toBeLessThanOrEqual(
				STAGE_5B_GATES.reciprocityErrorMaxM2,
			);
			expect(arm.conditioning.maxRowSum).toBeLessThanOrEqual(STAGE_5B_GATES.rowSumMax);
			expect(arm.memory.totalBytes).toBeGreaterThan(0);
			expect(arm.memory.totalBytes).toBe(
				arm.memory.predicateBytes + arm.memory.rowBytes + arm.memory.operatorBytes,
			);
			expect(arm.geometryAreaError).toBeLessThanOrEqual(1e-9);
			expect(arm.accuracy.missingReferencePatches).toBe(0);
		}
		expect(combined.probeRays).toBeGreaterThan(0);
		expect(combined.totalSamples).toBe(combined.totalRaysCast - combined.probeRays);
		expect(uniformBase.probeRays).toBe(0);
	});

	it('verifies exact in-plane splitting, bounded planning and conservative reconstruction', () => {
		const r = report!;
		expect(r.splitWitness.ok).toBe(true);
		expect(r.splitWitness.children).toHaveLength(4);
		expect(Math.abs(r.splitWitness.childArea - r.splitWitness.parentArea)).toBeLessThanOrEqual(
			1e-12 * r.splitWitness.parentArea,
		);
		expect(r.splitWitness.children.reduce((sum, child) => sum + child.area, 0)).toBeCloseTo(
			r.splitWitness.parentArea,
			12,
		);
		const combined = r.plannedTriggers.combined;
		expect(combined).toHaveLength(8);
		expect(Math.max(...combined.map((split) => split.depth))).toBe(2);
		expect(combined.some((split) => split.triggers.includes('material-variation'))).toBe(true);
		expect(combined.some((split) => split.triggers.includes('near-field'))).toBe(true);
		expect(Object.keys(r.plannedTriggers.rejected).length).toBeGreaterThan(0);
		expect(r.plannedTriggers.topSignals.length).toBeGreaterThan(0);
		const signalPriorities = r.plannedTriggers.topSignals.map((signal) =>
			Math.max(
				signal.fluxConcentration,
				signal.materialVariation,
				signal.visibilityGradient,
				signal.secondaryErrorProbe,
				signal.nearFieldRatio !== null ? 1 - signal.nearFieldRatio : 0,
			),
		);
		for (let index = 1; index < signalPriorities.length; index++) {
			expect(signalPriorities[index - 1]!).toBeGreaterThanOrEqual(signalPriorities[index]!);
		}
		expect(r.reconstruction.transferOutcome).toBe('ok');
		expect(r.reconstruction.integralConserved).toBe(true);
		expect(r.reconstruction.transferConservationErrorMax).toBeLessThanOrEqual(
			STAGE_5B_GATES.transferConservationMax,
		);
		expect(r.reconstruction.nearestNeighbourFluxConservationError).toBeGreaterThan(1e-3);
		expect(r.reconstruction.nearestNeighbourFluxConservationError).toBeGreaterThan(
			r.reconstruction.conservativeFluxConservationError * 1e3,
		);
		expect(r.reconstruction.nearestNeighbourFieldRelativeL2).toBeGreaterThan(1e-3);
		expect(Number.isFinite(r.reconstruction.nearestNeighbourFieldRelativeL2)).toBe(true);
	});

	it('verifies selective invalidation, cold parity and fine residual propagation', () => {
		const r = report!;
		const edits = r.editInvalidation;
		expect(edits.sourceEdit.operatorRegenerated).toBe(true);
		expect(edits.sourceEdit.retainedRecords).toBeGreaterThan(0);
		expect(edits.sourceEdit.recastRecords).toBeGreaterThan(0);
		expect(edits.sourceEdit.newRecords).toBeGreaterThan(0);
		expect(edits.sourceEdit.recastRecords).toBe(edits.sourceEdit.reciprocalRecordsRecast);
		expect(edits.sourceEdit.changedRecords).toBe(
			edits.sourceEdit.recastRecords + edits.sourceEdit.newRecords,
		);
		expect(
			edits.sourceEdit.retainedRecords + edits.sourceEdit.changedRecords,
		).toBe(edits.sourceEdit.totalRecords);
		expect(edits.sourceEdit.warmRecastFraction).toBeLessThan(
			STAGE_5B_GATES.warmRecastFractionMax,
		);
		expect(edits.sourceEdit.warmChangedFraction).toBeLessThan(
			STAGE_5B_GATES.warmRecastFractionMax,
		);
		expect(edits.sourceEdit.warmChangedFraction).toBeGreaterThan(
			edits.sourceEdit.warmRecastFraction,
		);
		expect(edits.sourceEdit.coldParityExact).toBe(true);
		expect(edits.sourceEdit.coldParityMaxAbsRowDifference).toBe(0);
		expect(edits.sourceEdit.coldParityMaxAbsOperatorDifference).toBe(0);

		const propagation = edits.residualPropagation;
		expect(propagation.transferOk).toBe(true);
		expect(propagation.transferConservationErrorMax).toBeLessThanOrEqual(
			STAGE_5B_GATES.transferConservationMax,
		);
		expect(propagation.transferMappedRows).toBe(r.arms[1]!.patches);
		expect(propagation.initialResidual).not.toBeNull();
		expect(propagation.warmResidual).toBeLessThanOrEqual(1e-7);
		expect(propagation.solutionDifference).toBeLessThan(1e-8);
		expect(propagation.nearbyGainPropagation.transferOk).toBe(true);
		expect(propagation.nearbyGainPropagation.conservationErrorMax).toBe(0);
		expect(propagation.nearbyGainPropagation.warmSweeps).toBeLessThan(
			propagation.nearbyGainPropagation.coldSweeps,
		);
		expect(propagation.nearbyGainPropagation.warmResidual).toBeLessThanOrEqual(1e-7);
		expect(propagation.nearbyGainPropagation.initialResidual).not.toBeNull();

		expect(edits.geometryEdit.operatorRegenerated).toBe(true);
		expect(edits.geometryEdit.invalidatedPathRecords).toBeGreaterThan(0);
		expect(edits.geometryEdit.retainedRecords).toBeGreaterThan(0);
		expect(edits.geometryEdit.newRecords).toBeGreaterThan(0);
		expect(
			edits.geometryEdit.retainedRecords + edits.geometryEdit.changedRecords,
		).toBe(edits.geometryEdit.totalRecords);
		expect(edits.geometryEdit.changedRecords).toBe(
			edits.geometryEdit.recastRecords + edits.geometryEdit.newRecords,
		);
		expect(edits.geometryEdit.unaffectedRowsRetained).toBe(true);
		expect(edits.geometryEdit.coldParityExact).toBe(true);
		expect(edits.geometryEdit.coldParityMaxAbsRowDifference).toBe(0);
		expect(edits.geometryEdit.coldParityMaxAbsOperatorDifference).toBe(0);
		expect(edits.geometryEdit.areaError).toBeLessThanOrEqual(1e-9);

		expect(edits.materialEdit.operatorRegenerated).toBe(false);
		expect(edits.materialEdit.operatorIdentityPreserved).toBe(true);
		expect(edits.materialEdit.recastRays).toBe(0);
		expect(edits.materialEdit.residualClosed).toBe(true);
		expect(edits.materialEdit.residualAfter).toBeLessThan(edits.materialEdit.residualBefore * 1e-3);
	});

	it('verifies D2 guarded corrections, D4 shared rows and canonical prototype attribution', () => {
		const r = report!;
		expect(r.d2.fixedFineOperator).toBe(true);
		expect(r.d2.guardGate).toBe(true);
		expect(r.d2.off.status).toBe('converged');
		expect(r.d2.off.operatorRows).toBe(r.d2.frozenOperatorRows);
		expect(r.d2.off.operatorGeneration).toBe(r.d2.operatorGeneration);
		expect(r.d2.arms).toHaveLength(4);
		for (const arm of r.d2.arms) {
			expect(arm.operatorRows).toBe(r.d2.frozenOperatorRows);
			expect(arm.operatorGeneration).toBe(r.d2.operatorGeneration);
			expect(arm.bounded).toBe(true);
			expect(arm.allAcceptedGuarded).toBe(true);
			expect(arm.residualMatchesSolution).toBe(true);
			expect(arm.residual).toBeLessThanOrEqual(
				Math.max(1e-8, r.d2.off.residual * STAGE_5B_GATES.d2GuardResidualRatioMax),
			);
			expect(arm.relativeToOff).toBeLessThanOrEqual(
				STAGE_5B_GATES.d2RelativeSolutionDifferenceMax,
			);
		}
		expect(['off', ...r.d2.arms.map((arm) => arm.arm)]).toContain(r.d2.selected);

		expect(Object.values(r.d4.guards).every(Boolean)).toBe(true);
		expect(r.d4.patchDifference).toBeLessThan(STAGE_5B_GATES.d4PatchDifferenceMax);
		expect(r.d4.receiverDifference).toBeLessThan(STAGE_5B_GATES.d4ReceiverDifferenceMax);
		expect(r.d4.baySpread).toBeGreaterThan(0.001);
		expect(r.d4.certificate?.status).toBe('converged');
		expect(r.d4.shared?.accepted).toBe(true);
		expect(r.d4.guards.cacheBytesMatchMemory).toBe(true);
		expect(r.d4.guards.certificateMatchesSolve).toBe(true);

		expect(r.canonicalAttribution.triggerRowIds).toContain('bay:floor-a:row0');
		expect(r.canonicalAttribution.triggerInvariantToOccurrenceCount).toBe(true);
		const rows = r.canonicalAttribution.rows;
		expect(Number.isFinite(r.canonicalAttribution.prototypeExternalCovariance)).toBe(true);
		expect(Math.abs(r.canonicalAttribution.prototypeExternalCovariance)).toBeGreaterThan(0);
		expect(r.canonicalAttribution.prototypeExternalCovarianceOfMean).toBeCloseTo(
			r.canonicalAttribution.prototypeExternalCovariance / 4,
			14,
		);
		expect(Math.abs(r.canonicalAttribution.prototypeExternalCovarianceOfMean)).toBeGreaterThan(0);
		expect(rows.find((row) => row.canonicalRowId === 'bay:wall-a:row0')?.refinementTrigger).toBe(
			false,
		);
		expect(
			rows.find((row) => row.canonicalRowId === 'bay:floor-a:row0')?.exteriorIndependentSeries,
		).toBe(16);
		expect(rows.find((row) => row.canonicalRowId === 'bay:ceiling-a:row0')?.occurrenceCount).toBe(
			1,
		);
		expect(
			rows.find((row) => row.canonicalRowId === 'bay:floor-a:row0')?.prototypeVarianceOfMean,
		).toBeCloseTo(0.0012729166666666668, 12);
		expect(r.canonicalAttribution.globalExteriorVarianceOfMean).toBeGreaterThan(0);

		expect(r.inference.replicates).toBe(STAGE_5B_GATES.minIndependentReplicates);
		expect(r.inference.evidencePatches).toBe(r.scene.basePatches);
		expect(r.inference.probeHitFractions).toHaveLength(STAGE_5B_GATES.minIndependentReplicates);
		expect(r.inference.probeConfidence95.halfWidth).toBeGreaterThan(0);
		expect(r.inference.pairedProbeBootstrap).not.toBeNull();
		expect(r.inference.pairedProbeBootstrap!.lower).toBeLessThanOrEqual(
			r.inference.pairedProbeBootstrap!.upper,
		);
		expect(r.inference.probeRayWeightsCount).toBeGreaterThan(r.inference.replicates);
		expect(r.inference.rayWeightTail.count).toBe(r.inference.probeRayWeightsCount);
		expect(r.inference.rayWeightTail.effectiveSampleSizeDiagnostic).toBeGreaterThan(0);
		expect(r.inference.rayWeightTail.effectiveSampleSizeDiagnostic).toBeLessThanOrEqual(
			r.inference.rayWeightTail.count,
		);
	});

	it('records candidate dispositions, limitations and downstream handoff', () => {
		const r = report!;
		expect(r.dispositions.map((entry) => entry.obligation)).toEqual([
			'U6',
			'G1/G2',
			'G5/I5',
			'G6/D2',
			'G7/D4',
			'Reconstruction',
		]);
		expect(r.dispositions.find((entry) => entry.obligation === 'U6')?.decision).toBe('conditional');
		const d2Disposition = r.dispositions.find((entry) => entry.obligation === 'G6/D2');
		expect(['conditional', 'retained-control']).toContain(d2Disposition?.decision);
		expect(d2Disposition?.rationale).toContain('D2');
		expect(r.dispositions.find((entry) => entry.obligation === 'G7/D4')?.decision).toBe(
			'conditional',
		);
		expect(r.limits.length).toBeGreaterThanOrEqual(5);
		expect(r.downstreamHandoff.stage5c).toContain('sampling');
		expect(r.downstreamHandoff.stage6a).toContain('worker');
		expect(r.downstreamHandoff.stage3b).toContain('Stage 3a');
		expect(r.downstreamHandoff.preserved).toContain('Single D1 solver');
		expect(r.u6Decision).toContain('conditional');
	});

	it('qualifies split, merge, exact same-base and non-rectangular overlap plus fail-closed transfer', () => {
		const parent = testPatch();
		const splitA = splitPatchGeometry(parent, { mode: 'quad', splitFraction: [0.5, 0.5] });
		const splitB = splitPatchGeometry(parent, { mode: 'quad', splitFraction: [0.3, 0.7] });
		expect(splitA.ok).toBe(true);
		expect(splitB.ok).toBe(true);
		const baseSet = testSet([parent]);
		const setA = testSet([...splitA.children]);
		const setB = testSet([...splitB.children]);

		const split = transferAdaptiveField({
			from: baseSet,
			to: setA,
			values: Float64Array.from([2, 4, 6]),
			dimension: 3,
		});
		expect(split.ok).toBe(true);
		if (!split.ok) throw new Error(split.message);
		expect(split.splitRows).toBe(splitA.children.length);
		expect(split.values[0]).toBe(2);
		expect(split.values[1]).toBe(4);
		expect(split.values[2]).toBe(6);
		expect(Math.max(...split.conservationRelativeError)).toBeLessThanOrEqual(1e-12);

		const childValues = Float64Array.from(splitA.children.flatMap((_, index) => [index + 1, 0.5, 1]));
		const merge = transferAdaptiveField({
			from: setA,
			to: baseSet,
			values: childValues,
			dimension: 3,
		});
		expect(merge.ok).toBe(true);
		if (!merge.ok) throw new Error(merge.message);
		expect(merge.mergedRows).toBe(1);
		expect(Math.max(...merge.conservationRelativeError)).toBeLessThanOrEqual(1e-12);

		const relayout = transferAdaptiveField({
			from: setA,
			to: setB,
			values: childValues,
			dimension: 3,
		});
		expect(relayout.ok).toBe(true);
		if (!relayout.ok) throw new Error(relayout.message);
		expect(relayout.mergedRows).toBe(splitB.children.length);
		expect(Math.max(...relayout.conservationRelativeError)).toBeLessThanOrEqual(1e-8);

		const triangleTargets = [
			testPatch({
				key: 'test-patch#r1:feedbeef0',
				domain: 'adaptive:triangle-0',
				area: 0.5,
				centroid: [2 / 3, 1 / 3, 0],
				triangles: Float64Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0]),
				normals: Float64Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
				faces: Int32Array.from([0]),
				cdf: Float64Array.from([1]),
			}),
			testPatch({
				key: 'test-patch#r1:feedbeef1',
				domain: 'adaptive:triangle-1',
				area: 0.5,
				centroid: [1 / 3, 2 / 3, 0],
				triangles: Float64Array.from([0, 0, 0, 1, 1, 0, 0, 1, 0]),
				normals: Float64Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
				faces: Int32Array.from([0]),
				cdf: Float64Array.from([1]),
			}),
		];
		const overlapValues = Float64Array.from(
			splitA.children.flatMap((child) => {
				const left = child.centroid[0] < 0.5;
				const lower = child.centroid[1] < 0.5;
				const value = left ? (lower ? 1 : 3) : lower ? 2 : 4;
				return [value, value * 10, value * 100];
			}),
		);
		const overlap = transferAdaptiveField({
			from: setA,
			to: testSet(triangleTargets),
			values: overlapValues,
			dimension: 3,
		});
		expect(overlap.ok).toBe(true);
		if (!overlap.ok) throw new Error(overlap.message);
		expect(overlap.mergedRows).toBe(2);
		expect(overlap.exactRows).toBe(0);
		expect(overlap.splitRows).toBe(0);
		expect(overlap.values[0]!).toBeCloseTo(2.25, 12);
		expect(overlap.values[1]!).toBeCloseTo(22.5, 12);
		expect(overlap.values[2]!).toBeCloseTo(225, 12);
		expect(overlap.values[3]!).toBeCloseTo(2.75, 12);
		expect(overlap.values[4]!).toBeCloseTo(27.5, 12);
		expect(overlap.values[5]!).toBeCloseTo(275, 12);
		expect(Math.max(...overlap.conservationRelativeError)).toBeLessThanOrEqual(1e-10);

		const incompleteSetA = testSet(splitA.children.slice(0, 3));
		const incomplete = transferAdaptiveField({
			from: incompleteSetA,
			to: baseSet,
			values: overlapValues.slice(0, 9),
			dimension: 3,
		});
		expect(incomplete.ok).toBe(false);
		if (incomplete.ok) throw new Error('incomplete descendants should fail closed');
		expect(incomplete.reason).toBe('unmapped-patch');

		const unrelated = testPatch({
			key: 'test-patch#r1:feedbeef1',
			path: '/unrelated',
			domain: 'unrelated',
		});
		const rejected = transferAdaptiveField({
			from: baseSet,
			to: testSet([unrelated]),
			values: Float64Array.from([6, 3, 1.5]),
			dimension: 3,
		});
		expect(rejected.ok).toBe(false);
		if (rejected.ok) throw new Error('unrelated path should fail closed');
		expect(rejected.reason).toBe('unmapped-patch');
	});

	it('computes variance of the mean and prototype-only trigger invariance', () => {
		const measurements: CanonicalRowMeasurement[] = [
			{
				canonicalRowId: 'row-a',
				occurrencePaths: ['/a'],
				prototypeReplicates: [0.42, 0.58, 0.44, 0.47],
				exteriorReplicateMeansByOccurrence: {
					'/a': [0.21, 0.225, 0.218, 0.222],
				},
			},
			{
				canonicalRowId: 'row-b',
				occurrencePaths: ['/a', '/b', '/c'],
				prototypeReplicates: [0.3, 0.298, 0.305, 0.301],
				exteriorReplicateMeansByOccurrence: {
					'/a': [0.12, 0.126, 0.122, 0.118],
					'/b': [0.135, 0.13, 0.131, 0.127],
					'/c': [0.125, 0.13, 0.128, 0.124],
				},
			},
		];
		const summary = attributeCanonicalInternalVariance({
			measurements,
			relativeTrigger: 0.15,
			absoluteTrigger: 0.02,
		});
		expect(summary.triggerRowIds).toEqual(['row-a']);
		expect(summary.prototypeExternalCovarianceOfMean).toBeCloseTo(
			summary.prototypeExternalCovariance / 4,
			14,
		);
		expect(Number.isFinite(summary.prototypeExternalCovariance)).toBe(true);
		expect(Number.isFinite(summary.prototypeExternalCovarianceOfMean)).toBe(true);
		expect(summary.rows[0]!.prototypeVarianceOfMean).toBeCloseTo(
			0.005091666666666667 / 4,
			14,
		);
		expect(summary.rows[1]!.prototypeVarianceOfMean).toBeCloseTo((26e-6 / 3) / 4, 14);
		expect(summary.globalExteriorVarianceOfMean).toBeGreaterThan(0);

		const expanded = attributeCanonicalInternalVariance({
			measurements: measurements.map((measurement) => ({
				...measurement,
				occurrencePaths: [...measurement.occurrencePaths, '/extra-a', '/extra-b'],
				exteriorReplicateMeansByOccurrence: Object.fromEntries([
					...Object.entries(measurement.exteriorReplicateMeansByOccurrence ?? {}),
					['/extra-a', measurement.exteriorReplicateMeansByOccurrence?.['/a'] ?? [0, 0, 0, 0]],
				]),
			})),
			relativeTrigger: 0.15,
			absoluteTrigger: 0.02,
		});
		expect(expanded.triggerRowIds).toEqual(summary.triggerRowIds);
		expect(expanded.rows[0]!.prototypeVarianceOfMean).toBe(
			summary.rows[0]!.prototypeVarianceOfMean,
		);

		const changed = attributeCanonicalInternalVariance({
			measurements: [
				{ ...measurements[0]!, prototypeReplicates: [0.4, 0.41, 0.39, 0.405] },
				measurements[1]!,
			],
			relativeTrigger: 0.15,
			absoluteTrigger: 0.02,
		});
		expect(changed.triggerRowIds).toEqual([]);
	});
});
