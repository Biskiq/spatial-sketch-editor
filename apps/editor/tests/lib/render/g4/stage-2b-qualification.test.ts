import { describe, expect, it } from 'vitest';
import { runStage2bQualification } from './stage-2b-qualification';

describe('G4 Stage 2b measured qualification gates and U2 disposition', () => {
	const report = runStage2bQualification();

	it('matches conservative Neumann diffusion and the qualified Sinkhorn comparator on analytic references', () => {
		expect(report.matchedComparison.cases.length).toBeGreaterThanOrEqual(4);
		for (const entry of report.matchedComparison.cases) {
			expect(entry.gatesPass).toBe(true);
			for (const metrics of [entry.neumann, entry.sinkhorn]) {
				expect(metrics.minValue).toBeGreaterThanOrEqual(-1e-9);
				expect(Math.abs(metrics.massRelativeError)).toBeLessThanOrEqual(0.01);
				expect(metrics.shapeL1Relative).toBeLessThanOrEqual(0.08);
				if (metrics.peakRelativeError !== null)
					expect(Math.abs(metrics.peakRelativeError)).toBeLessThanOrEqual(0.05);
				if (metrics.fwhmRelativeError !== null)
					expect(Math.abs(metrics.fwhmRelativeError)).toBeLessThanOrEqual(0.08);
				expect(metrics.fallbackUsed).toBe(false);
				expect(metrics.residualInf).toBeLessThanOrEqual(1e-8);
			}
			expect(entry.lawErrors.neumannConstant).toBeLessThan(1e-8);
			expect(entry.lawErrors.neumannWeighted).toBeLessThan(1e-8);
			expect(entry.lawErrors.sinkhornConstant).toBeLessThan(1e-8);
			expect(entry.lawErrors.sinkhornWeighted).toBeLessThan(1e-8);
		}
		expect(report.u2Disposition.selected).toBe('neumann-diffusion');
		expect(report.u2Disposition.comparatorStatus).toBe('qualified-comparator');
		expect(report.u2Disposition.comparatorConfiguration).toContain('maxHops=1');
		expect(report.u2Disposition.twoHopSinkhornNote).toContain('also passes');
		expect(report.u2Disposition.twoHopSinkhornNote).toContain('sqrt((rA^2 + rB^2)/8)');
		expect(report.matchedComparison.comparatorConfiguration.twoHopWorstPeakRelativeError).toBeLessThanOrEqual(
			report.matchedComparison.gates.peakRelativeErrorMax,
		);
		expect(report.matchedComparison.comparatorConfiguration.twoHopWorstShapeL1Relative).toBeLessThanOrEqual(
			report.matchedComparison.gates.shapeL1RelativeMax,
		);
		expect(report.matchedComparison.conditioning.neumann).toBeLessThan(
			report.matchedComparison.conditioning.sinkhorn,
		);
		expect(report.matchedComparison.conditioning.sinkhornTwoHop).toBeLessThan(
			report.matchedComparison.conditioning.sinkhorn * 2,
		);
		expect(report.matchedComparison.conditioning.symmetryResidualNeumann).toBeLessThan(1e-8);
		expect(report.matchedComparison.neumannStepsSweep.map((entry) => entry.steps)).toEqual([1, 2, 4, 16]);
	});

	it('preserves operator laws on irregular, scaled, disjoint and hanging cells', () => {
		expect(report.operatorLawWitnesses.workedDomain).toEqual({
			areas: [1, 3, 2],
			faceLinks: 1,
			components: 2,
			totalArea: 6,
		});
		for (const witness of [
			...report.operatorLawWitnesses.irregularAndDetached,
			...report.operatorLawWitnesses.hangingRefined,
		]) {
			expect(witness.minEntry).toBeGreaterThanOrEqual(0);
			expect(witness.constantRightError).toBeLessThan(1e-8);
			expect(witness.weightedLeftError).toBeLessThan(1e-8);
			expect(witness.forbiddenCrossComponentTransfer).toBe(0);
			expect(witness.uniformRightError).toBeLessThan(1e-8);
			expect(Math.abs(witness.impulseMassRelativeError)).toBeLessThan(1e-8);
			expect(witness.impulseMinValue).toBeGreaterThanOrEqual(0);
			expect(Number.isFinite(witness.conditionNumber)).toBe(true);
		}
		expect(report.operatorLawWitnesses.hardShadow.wallLeakage).toBe(0);
		expect(report.operatorLawWitnesses.hardShadow.noWallLeakage).toBeGreaterThan(0);
		expect(Math.abs(report.operatorLawWitnesses.hardShadow.wallMassRelativeError)).toBeLessThan(1e-8);
	});

	it('qualifies pilots, noise refusal, bounded allocation and clipped controls', () => {
		const pilots = report.coverageAndPilots;
		expect(pilots.narrowOffCentreSpot.incidence).toBe('focused');
		expect(pilots.narrowOffCentreSpot.probeToCoarseRatio).toBeGreaterThan(5);
		expect(pilots.narrowOffCentreSpot.concentrationIndex).toBeGreaterThan(0.9);
		// The 3σ floor thresholds products of independent Gaussian fits, whose tails
		// are heavier than Gaussian; on the fixed 48 trials the corrected floor
		// gives 1/48 noise-only refinements, so accept a documented 5% allowance.
		expect(pilots.noiseDrivenRefinement.falsePositiveRate).toBeLessThanOrEqual(0.05);
		expect(pilots.noiseDrivenRefinement.trueSignalDetectionRate).toBeGreaterThanOrEqual(0.95);
		expect(pilots.noiseDrivenRefinement.rawCurvaturePositiveRateInNoise).toBeGreaterThan(0.25);
		expect(pilots.noiseDrivenRefinement.meanNoiseCurvatureNoiseFloor).toBeGreaterThan(0);
		expect(pilots.allocation.deterministic).toBe(true);
		expect(pilots.allocation.selected).toContain('c-000-000');
		expect(pilots.allocation.stopReason).toBe('budget-exhausted');
		expect(pilots.allocation.probeBins).toBe(16);
		expect(pilots.allocation.occupiedProbeBins).toBe(1);
		expect(pilots.clippedBoundary.supportAreaAtEdge).toBeCloseTo(Math.PI / 2, 12);
		expect(pilots.clippedBoundary.supportAreaAtRadius).toBeCloseTo(Math.PI, 12);
		expect(pilots.clippedBoundary.pointwiseGatherEdgeBias).toBeLessThan(0.75);
		expect(pilots.clippedBoundary.pointwiseGatherDeepValue).toBeCloseTo(1, 2);
		expect(pilots.clippedBoundary.maskedFootprintValue).toBeCloseTo(2, 12);
		expect(pilots.clippedBoundary.maskedFootprintUncertaintyM2).toBe(0);
		expect(pilots.clippedBoundary.boundedQuadratureValue).toBeCloseTo(2, 12);
		expect(pilots.clippedBoundary.boundedQuadratureUncertaintyM2).toBeCloseTo(0.5, 12);
	});

	it('qualifies adaptive bandwidth, schedule and roughness/ratio sweeps', () => {
		const bandwidth = report.bandwidth;
		expect(bandwidth.scheduleSlopeSupportArea).toBeCloseTo(-1 / 3, 10);
		expect(bandwidth.scheduleSlopeRadius).toBeCloseTo(-1 / 6, 10);
		expect(bandwidth.scheduleFloorRadiusM).toBeCloseTo(0.5, 12);
		const coarse = bandwidth.roughnessSweep[bandwidth.roughnessSweep.length - 1]!;
		expect(coarse.featureScaleM).toBe(1);
		expect(coarse.radiusM).toBeCloseTo(0.5, 12);
		expect(coarse.secondMomentM2).toBeCloseTo(0.0625, 12);
		for (const entry of bandwidth.neighborRatioSweep) {
			expect(entry.converged).toBe(true);
			expect(entry.achievedMaxRatio).toBeLessThanOrEqual(entry.limit + 1e-6);
			expect(entry.iterations).toBeGreaterThan(0);
		}
		expect(bandwidth.radiusSensitivity.map((entry) => entry.radiusM)).toEqual([0.003125, 0.00625, 0.0125]);
		expect(bandwidth.radiusSensitivity[2]!.peakRelativeError).toBeLessThan(-0.05);
	});

	it('qualifies historical rebinning bias, exact replay, correlation preservation and footprint/RHS integration', () => {
		const rebin = report.historicalRebinning;
		expect(rebin.progressiveKdeMerged).toBeCloseTo(16.26765184, 6);
		expect(rebin.finalBandwidthKde).toBeCloseTo(18.99973273, 6);
		expect(rebin.historicalBiasFraction).toBeCloseTo(-0.14379575, 5);
		expect(Math.abs(rebin.splitDifferenceFraction)).toBeLessThan(0.01);
		expect(rebin.uniformInvariantError).toBeLessThan(1e-12);
		expect(rebin.exactReplayFlux).toBeCloseTo(6, 12);
		expect(rebin.exactReplayMomentU).toBeCloseTo(7.3, 12);
		expect(rebin.subBatchReplayRelativeError).toBeLessThan(1e-12);
		expect(rebin.collapsedPeakLossFraction).toBeCloseTo(0.75, 12);
		expect(rebin.collapsedHistoryFraction).toBe(1);
		expect(rebin.replayRequiredCells).toEqual(['c1', 'c2']);
		expect(rebin.rootCorrelationDifference).toBeGreaterThan(0);
		const footprint = report.footprintIntegration;
		expect(footprint.phaseSweepMaxStep).toBeLessThan(0.2);
		expect(footprint.nearestCellSeamStep).toBe(4);
		expect(footprint.fullTilingFluxError).toBeLessThan(1e-12);
		expect(footprint.maskedCoveredArea).toBeCloseTo(0.5, 12);
		expect(footprint.maskedUncoveredArea).toBeCloseTo(0.5, 12);
		expect(footprint.rhsMeanProduct).toBeCloseTo(10, 12);
		expect(footprint.rhsProductOfAverages).toBeCloseTo(8, 12);
		expect(footprint.rhsRestrictionDifference).toBeCloseTo(2, 12);
		expect(footprint.transferConservationError).toBeLessThan(1e-12);
		for (const obligation of ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'C1', 'C2', 'C4', 'C5', 'C6', 'C7', 'C8', 'C10', 'C12', 'C13', 'C14', 'C15', 'W2', 'U2'])
			expect(report.obligations[obligation]).toBeTruthy();
		expect(report.limitations.length).toBeGreaterThan(0);
	});

	it('shows 3.125 mm refinement stability and measured operator laws on the finer grid', () => {
		const stability = report.refinementStability;
		// Calibrated V8 heap-shape accounting replaces the former fixed 320 B/cell model.
		// WS8 packs face links and neighbours: 2,975,531 bytes before, same cells and links.
		expect(stability.grid).toEqual({ nx: 40, hM: 0.003125, cells: 1600, estimatedBytes: 1_437_901 });
		for (const metrics of [
			stability.gaussianSigma2cm.neumann,
			stability.gaussianSigma2cm.sinkhornMaxHops1,
		]) {
			expect(metrics.fallbackUsed).toBe(false);
			expect(metrics.minValue).toBeGreaterThanOrEqual(0);
			expect(Math.abs(metrics.massRelativeError)).toBeLessThan(1e-5);
			expect(metrics.shapeL1Relative).toBeLessThanOrEqual(report.matchedComparison.gates.shapeL1RelativeMax);
			expect(metrics.shapeL1Relative).toBeLessThan(0.01);
			expect(metrics.peakRelativeError).not.toBeNull();
			expect(Math.abs(metrics.peakRelativeError!)).toBeLessThanOrEqual(0.02);
			expect(metrics.fwhmRelativeError).not.toBeNull();
			expect(Math.abs(metrics.fwhmRelativeError!)).toBeLessThanOrEqual(0.02);
			expect(metrics.constantRightError).toBeLessThan(1e-8);
			expect(metrics.residualInf).toBeLessThan(1e-8);
		}
		expect(Math.abs(stability.gaussianSigma2cm.neumann.peakRelativeError!)).toBeLessThan(
			Math.abs(stability.coarseReference.neumannPeakRelativeError!),
		);
		expect(
			Math.abs(stability.gaussianSigma2cm.sinkhornMaxHops1.peakRelativeError!),
		).toBeLessThan(Math.abs(stability.coarseReference.sinkhornPeakRelativeError!));
		expect(stability.gaussianSigma2cm.neumann.shapeL1Relative).toBeLessThan(
			stability.coarseReference.neumannShapeL1Relative,
		);
	});

	it('qualifies end-to-end adaptive refinement, sharp bandwidth transitions and held-out seeds', () => {
		const adaptive = report.adaptiveRefinement;
		expect(adaptive.discovery.coarseCells).toBe(100);
		expect(adaptive.discovery.pilots).toBe(100);
		expect(adaptive.discovery.pilotObservations).toBe(1800);
		expect(adaptive.discovery.positiveCandidates).toBeGreaterThan(0);
		expect(adaptive.discovery.selectedCellIds.length).toBeGreaterThanOrEqual(4);
		expect(adaptive.discovery.stopReason).toBe('budget-exhausted');
		expect(adaptive.discovery.bytes).toBe(8192);
		expect(adaptive.coarse.cellCount).toBe(100);
		expect(adaptive.refined.cellCount).toBeGreaterThan(adaptive.coarse.cellCount);
		expect(adaptive.refined.createdCells).toBeGreaterThan(0);
		expect(adaptive.refined.meshEstimatedBytes).toBeGreaterThan(adaptive.coarse.meshEstimatedBytes);
		expect(adaptive.coarse.fallbackUsed).toBe(false);
		expect(adaptive.refined.fallbackUsed).toBe(false);
		expect(adaptive.refined.minValue).toBeGreaterThanOrEqual(0);
		expect(Math.abs(adaptive.refined.massRelativeError)).toBeLessThan(0.01);
		expect(adaptive.refined.shapeL1Relative).toBeLessThan(adaptive.coarse.shapeL1Relative);
		expect(adaptive.shapeL1RelativeReduction).toBeGreaterThan(0.2);
		expect(adaptive.peakAbsoluteErrorReduction).toBeGreaterThan(0.02);
		expect(Math.abs(adaptive.refined.peakRelativeError!)).toBeLessThan(
			Math.abs(adaptive.coarse.peakRelativeError!),
		);
		// Pin the physical-metre metricPoint result; dimensionless points gave 7.43% L1 and -10.59% peak.
		expect(adaptive.refined.shapeL1Relative).toBeCloseTo(0.07957056, 7);
		expect(adaptive.refined.peakRelativeError).toBeCloseTo(-0.09062537, 7);
		expect(adaptive.shapeL1RelativeReduction).toBeCloseTo(0.22619597, 7);

		const sharp = report.sharpBandwidthTransition;
		expect(sharp.ratio).toBeCloseTo(4, 10);
		expect(sharp.projectionConverged).toBe(true);
		expect(sharp.projectionIterations).toBeGreaterThan(0);
		expect(Math.abs(sharp.massRelativeError)).toBeLessThan(1e-3);
		expect(sharp.minValue).toBeGreaterThan(0);
		expect(sharp.iterations).toBeGreaterThan(0);
		expect(sharp.shapeL1Relative).toBeLessThan(0.2);

		const sweep = report.heldOutBandwidthSweep;
		expect(sweep.map((entry) => entry.seedLabel)).toEqual([
			'fixed-h/2',
			'fixed-h',
			'fixed-2h',
			'feature-half-default',
			'feature-2h',
			'amse-local',
		]);
		for (const entry of sweep) {
			expect(entry.projectionConverged).toBe(true);
			expect(entry.projectionIterations).toBeGreaterThan(0);
			expect(entry.minValue).toBeGreaterThanOrEqual(0);
			expect(Math.abs(entry.massRelativeError)).toBeLessThan(1e-4);
			expect(entry.iterations).toBeGreaterThan(0);
		}
		const amse = sweep.find((entry) => entry.mode === 'amse')!;
		expect(amse.radiusMaxM).toBeGreaterThan(amse.radiusMinM * 2);
		expect(Math.abs(amse.peakRelativeError!)).toBeLessThanOrEqual(0.05);
		expect(amse.shapeL1Relative).toBeLessThanOrEqual(0.08);
		const fixedH = sweep.find((entry) => entry.seedLabel === 'fixed-h')!;
		expect(fixedH.peakRelativeError).toBeCloseTo(
			report.matchedComparison.cases.find((entry) => entry.caseId === 'gaussian-sigma-2cm')!.neumann
				.peakRelativeError!,
			12,
		);
		const fixedTwoH = sweep.find((entry) => entry.seedLabel === 'fixed-2h')!;
		expect(fixedTwoH.peakRelativeError!).toBeLessThan(-0.05);
	});

	it('reports measured timing and process memory at matched quality', () => {
		const work = report.workMemory;
		expect(work.timing.repeats).toBe(21);
		for (const value of [
			work.timing.neumannMedianMs,
			work.timing.sinkhornMaxHops1MedianMs,
			work.timing.sinkhornMaxHops2MedianMs,
			work.timing.identityMedianMs,
		]) {
			expect(Number.isFinite(value)).toBe(true);
			expect(value).toBeGreaterThanOrEqual(0);
			expect(value).toBeLessThan(10000);
		}
		const memory = work.memory;
		if (memory.heapUsedBeforeBytes !== null) {
			expect(memory.heapUsedBeforeBytes).toBeGreaterThan(0);
			expect(memory.heapPeakObservedBytes!).toBeGreaterThanOrEqual(memory.heapUsedBeforeBytes);
		}
		if (memory.rssBeforeBytes !== null) {
			expect(memory.rssBeforeBytes).toBeGreaterThan(0);
			expect(memory.rssPeakObservedBytes!).toBeGreaterThanOrEqual(memory.rssBeforeBytes);
		}
		expect(
			report.limitations.some((entry) =>
				entry.includes('21 measured repeats after 3 warmups'),
			),
		).toBe(true);
		expect(report.limitations.some((entry) => entry.includes('seven warm starts'))).toBe(false);
		expect(
			report.limitations.every(
				(entry) => !entry.includes('coarse coarse') && !entry.includes('crushes'),
			),
		).toBe(true);
	});
});
