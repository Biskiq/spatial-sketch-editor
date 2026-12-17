import { describe, expect, it } from 'vitest';
import { runStage4bQualification } from './stage-4b-qualification';

describe('G4 Stage 4b measured spectral qualification', () => {
	const report = runStage4bQualification();
	const gates = report.gates;

	it('verifies E1 signed dual accumulation and clamping negative controls', () => {
		expect(report.e1.clamping).toBe('none');
		expect(report.e1.negativeLobeLineCount).toBeGreaterThan(0);
		expect(report.e1.linearityResidual).toBeLessThanOrEqual(gates.e1LinearityResidualMax);
		expect(report.e1.perSampleBiasMaxAbs).toBeGreaterThanOrEqual(gates.e1ClampingBiasMin);
		expect(report.e1.singleLineMomentResidual).toBeLessThanOrEqual(1e-12);
		expect(report.e1.singleLinePerSampleBias).toBeGreaterThanOrEqual(gates.e1ClampingBiasMin);
		expect(report.e1.singleLinePerPassBias).toBeGreaterThanOrEqual(
			gates.e1SingleLinePerPassBiasMin,
		);
		expect(report.obligations.E1).toContain('without clamping');
	});

	it('verifies E2 basis-consistent feasible projection, infeasibility flags and dual Y accounting', () => {
		expect(report.e2.feasibleFlatWhite.status).toBe('feasible');
		expect(report.e2.feasibleFlatWhite.residuals.dualMaxAbs).toBeLessThanOrEqual(
			gates.e2FeasibleResidualMax,
		);
		expect(report.e2.feasibleFlatWhite.residuals.yObserver).toBe(0);
		expect(report.e2.feasibleFlatWhite.residuals.yRec709).toBe(0);
		expect(report.e2.feasibleInGamut.status).toBe('feasible');
		expect(report.e2.feasibleInGamut.residuals.dualMaxAbs).toBeLessThanOrEqual(
			gates.e2FeasibleResidualMax,
		);
		expect(report.e2.infeasibleNarrowband.status).toBe('infeasible');
		expect(report.e2.infeasibleNarrowband.reason).toBe('outside-nonnegative-basis-cone');
		expect(report.e2.infeasibleNarrowband.withheld).toBe(true);
		expect(report.e2.infeasibleNarrowband.projectedRgb).toBeNull();
		expect(report.e2.infeasibleNarrowband.basisCoefficients).toBeNull();
		expect(report.e2.infeasibleNarrowband.negativeLobeMagnitude).toBeGreaterThanOrEqual(
			gates.e2NarrowbandNegativeLobeMin,
		);
		expect(report.e2.infeasibleNarrowband.photometric.yObserver).toBeGreaterThan(0);
		expect(report.e2.infeasibleNarrowband.photometric.yRec709).toBeGreaterThan(0);
		expect(report.e2.infeasibleNarrowband.residuals.dualMaxAbs).toBeGreaterThan(0);
		expect(report.e2.displayProjectionNarrowband.status).toBe('feasible');
		expect(report.e2.displayProjectionNarrowband.basisConeFeasible).toBe(false);
		expect(report.e2.displayProjectionNarrowband.clamped).toBe(true);
		expect(report.e2.displayProjectionNarrowband.projectedRgb?.every((value) => value >= 0)).toBe(
			true,
		);
		expect(
			Math.abs(report.e2.displayProjectionNarrowband.yPreservedResidual ?? 0),
		).toBeLessThanOrEqual(1e-12);
		expect(report.e2.infeasibleNegativeY.status).toBe('infeasible');
		expect(report.e2.infeasibleNegativeY.reason).toBe('negative-target-luminance');
		expect(report.e2.infeasibleNegativeY.withheld).toBe(true);
		expect(report.e2.infeasibleZeroY.reason).toBe('zero-luminance-nonzero-chroma');
		expect(report.e2.infeasibleZeroY.withheld).toBe(true);
		expect(report.e2.infeasibleZeroY.zeroYResidual).toBe(0);
		expect(report.e2.blackFeasible.projectedRgb).toEqual([0, 0, 0]);
	});

	it('verifies E3 separated observer Y, Rec.709 display Y and radiometric power controls', () => {
		expect(
			Math.abs(report.e3.flatWhite.observerResidual),
		).toBeLessThanOrEqual(gates.e3IndependentResidualMax);
		expect(
			Math.abs(report.e3.flatWhite.displayResidual),
		).toBeLessThanOrEqual(gates.e3IndependentResidualMax);
		expect(report.e3.equalPower.powerGap).toBe(0);
		expect(report.e3.equalPower.observerYGap).toBeGreaterThanOrEqual(
			gates.e3EqualPowerYObserverGapMin,
		);
		expect(report.e3.equalPower.displayYGap).toBeGreaterThanOrEqual(
			gates.e3EqualPowerYRec709GapMin,
		);
		expect(report.e3.equalObserverY.observerYGap).toBeLessThan(1e-9);
		expect(report.e3.equalObserverY.powerGap).toBeGreaterThanOrEqual(
			gates.e3EqualYPowerGapMin,
		);
		expect(report.e3.equalDisplayY.displayYGap).toBeLessThan(1e-9);
		expect(report.e3.equalDisplayY.powerGap).toBeGreaterThanOrEqual(
			gates.e3EqualYPowerGapMin,
		);
		expect(report.e3.monochromatic.line450.yObserver).not.toBeCloseTo(
			report.e3.monochromatic.line650.yObserver,
			3,
		);
	});

	it('verifies E4 defensive sampling, unequal strata accounting and variance reduction', () => {
		expect(report.e4.strata.length).toBe(4);
		expect(report.e4.pdfMin).toBeGreaterThan(0);
		expect(report.e4.uniformFloorPdf).toBeGreaterThan(0);
		expect(Math.abs(report.e4.normalizationResidual)).toBeLessThanOrEqual(
			gates.e4NormalizationResidualMax,
		);
		expect(Math.abs(report.e4.selectionProbabilitySum - 1)).toBeLessThanOrEqual(1e-9);
		expect(report.e4.drawnBundleSample).toBe(report.e4.sampleCount);
		expect(report.e4.power.relativeBias).toBeLessThanOrEqual(gates.e4BiasRelativeMax);
		expect(report.e4.power.zScore).toBeLessThanOrEqual(gates.e4BiasZScoreMax);
		expect(report.e4.power.varianceRatioImportanceToUniform).toBeLessThanOrEqual(
			gates.e4VarianceRatioMax,
		);
		expect(report.e4.power.varianceReductionFactor).toBeGreaterThan(2);
		expect(report.e4.projection.varianceRatioImportanceToUniform).toBeLessThanOrEqual(
			gates.e4VarianceRatioMax,
		);
		expect(report.e4.projection.biasRelative).toBeLessThanOrEqual(0.02);
	});

	it('verifies E5 coupled bundle covariance, marginal preservation and TIR branch divergence', () => {
		const { divergence, covariance } = report.e5;
		expect(covariance.marginalWeightsPreserved).toBe(true);
		expect(covariance.marginalMeanMaxRelativeGap).toBeLessThanOrEqual(
			gates.e5MarginalMeanGapMax,
		);
		expect(covariance.coupledBundleVariance).toBeGreaterThan(covariance.naiveDiagonalVariance);
		expect(covariance.naiveUnderestimateFraction).toBeGreaterThanOrEqual(
			gates.e5NaiveUnderestimateFractionMin,
		);
		expect(covariance.maxOffDiagonalCorrelation).toBeGreaterThanOrEqual(
			gates.e5MaxOffDiagonalCorrelationMin,
		);
		expect(covariance.independentVariance).toBeLessThan(covariance.coupledBundleVariance * 0.5);
		expect(divergence.prefixGeometryShared).toBe(true);
		expect(divergence.tirBranchDivergence).toBe(true);
		expect(divergence.tirCount).toBeGreaterThan(0);
		expect(divergence.transmittedCount).toBeGreaterThan(0);
		expect(divergence.branchCount).toBeGreaterThanOrEqual(gates.e5BranchCountMin);
		expect(divergence.splitCount).toBe(divergence.branchCount - 1);
		expect(divergence.maxTransmittedAngleSpreadRad).toBeGreaterThan(
			divergence.splitAngleToleranceRad,
		);
		expect(divergence.maxEndpointSeparationM).toBeGreaterThan(0);
	});

	it('verifies E6 spectral-first Lambert, coupled and Charlie responses and metamer pairs', () => {
		expect(report.e6.lambert.stage4aExactResidual).toBeLessThanOrEqual(1e-12);
		expect(report.e6.lambert.relativeError).toBeGreaterThanOrEqual(
			gates.e6LambertSpectralProductErrorMin,
		);
		expect(report.e6.coupled.stage4aExactResidual).toBeLessThanOrEqual(1e-12);
		expect(report.e6.coupled.relativeError).toBeGreaterThanOrEqual(
			gates.e6CoupledSpectralProductErrorMin,
		);
		expect(report.e6.charlie.stage4aExactResidual).toBeLessThanOrEqual(1e-12);
		expect(report.e6.charlie.relativeError).toBeGreaterThanOrEqual(
			gates.e6CharlieSpectralProductErrorMin,
		);
		expect(report.e6.metamer.incidentPowerDiff).toBeLessThanOrEqual(1e-12);
		expect(report.e6.metamer.incidentDualDiff).toBeLessThanOrEqual(1e-12);
		expect(report.e6.metamer.lambertSpectralFirstGap).toBeGreaterThanOrEqual(
			gates.e6MetamerSpectralGapMin,
		);
		expect(report.e6.metamer.lambertSpectralFirstRelativeGap).toBeGreaterThanOrEqual(
			gates.e6MetamerRelativeGapMin,
		);
		expect(report.e6.metamer.coupledSpectralFirstRelativeGap).toBeGreaterThanOrEqual(
			gates.e6MetamerRelativeGapMin,
		);
		expect(report.e6.metamer.charlieSpectralFirstRelativeGap).toBeGreaterThanOrEqual(
			gates.e6MetamerRelativeGapMin,
		);
		expect(report.e6.metamer.lambertPostProjectionGap).toBeLessThanOrEqual(
			gates.e6MetamerPostGapMax,
		);
		expect(report.e6.metamer.coupledPostProjectionGap).toBeLessThanOrEqual(
			gates.e6MetamerPostGapMax,
		);
		expect(report.e6.metamer.charliePostProjectionGap).toBeLessThanOrEqual(
			gates.e6MetamerPostGapMax,
		);
		expect(report.e6.metamer.lambertPostErrorA).toBeGreaterThan(0.1);
		expect(report.e6.metamer.lambertPostErrorB).toBeGreaterThan(0.1);
	});

	it('verifies E7 neutral, coloured, dispersive and mixed references plus controls', () => {
		expect(report.e7.neutral.flatRoundTripResidual).toBeLessThanOrEqual(
			gates.e7NeutralRoundTripMax,
		);
		expect(report.e7.neutral.flatIntegratedDualResidual).toBeLessThanOrEqual(
			gates.e7FlatIntegrationResidualMax,
		);
		expect(report.e7.neutral.flatWhiteResponse.maxAbsDifference).toBeLessThanOrEqual(1e-12);
		expect(Math.abs(report.e7.neutral.flatObserverResidual)).toBeLessThanOrEqual(
			gates.e3IndependentResidualMax,
		);
		expect(Math.abs(report.e7.neutral.flatDisplayResidual)).toBeLessThanOrEqual(
			gates.e3IndependentResidualMax,
		);
		expect(
			Math.abs(report.e7.neutral.flatIndependentReference.observerResidual),
		).toBeLessThanOrEqual(gates.e3IndependentResidualMax);
		expect(report.e7.neutral.flatIndependentReference.rgb[0]).toBeCloseTo(1, 6);
		expect(report.e7.neutral.daylightDualResidual).toBeLessThanOrEqual(
			gates.e7FlatIntegrationResidualMax,
		);
		expect(report.e7.neutral.daylightWhiteResponseDifference).toBeLessThanOrEqual(1e-12);
		expect(report.e7.coloured.projectionErrorRelative).toBeLessThanOrEqual(
			gates.e7ReferenceRelativeMax,
		);
		expect(report.e7.coloured.spectralProductRelativeError).toBeGreaterThan(0.01);
		expect(report.e7.coloured.observerErrorRelative).toBeLessThanOrEqual(
			gates.e7ReferenceRelativeMax,
		);
		expect(report.e7.coloured.displayErrorRelative).toBeLessThanOrEqual(
			gates.e7ReferenceRelativeMax,
		);
		expect(report.e7.coloured.powerErrorRelative).toBeLessThanOrEqual(
			gates.e7ReferenceRelativeMax,
		);
		for (const prism of [report.e7.dispersive.bk7Prism, report.e7.dispersive.cauchyPrism]) {
			expect(prism.allTransmitted).toBe(true);
			expect(prism.monotonicNoInversion).toBe(true);
			expect(prism.adjacencyViolations).toBe(0);
			expect(prism.redToVioletDeviationSpreadRad).toBeGreaterThan(0);
			expect(prism.redIndex).toBeLessThan(prism.violetIndex);
			expect(prism.redDeviationRad).not.toBeNull();
			expect(prism.violetDeviationRad).not.toBeNull();
			expect(prism.redDeviationRad!).toBeLessThan(prism.violetDeviationRad!);
		}
		expect(report.e7.mixed.projectionErrorRelative).toBeLessThanOrEqual(
			gates.e7MixedReferenceRelativeMax,
		);
		expect(report.e7.mixed.broadbandDispersiveSumResidual).toBeLessThanOrEqual(1e-9);
		expect(report.e7.controls.monochromatic520.negativeChannelCount).toBeGreaterThan(0);
		expect(report.e7.controls.equalPower.powerGap).toBe(0);
		expect(report.e7.controls.equalObserverY.observerYGap).toBeLessThan(1e-9);
		expect(report.e7.controls.equalDisplayY.displayYGap).toBeLessThan(1e-9);
	});

	it('verifies E8 bounded spectral multi-bounce stability and RGB-collapsed drift', () => {
		expect(report.e8.bounded).toBe(true);
		expect(report.e8.productionD1Modified).toBe(false);
		expect(report.e8.nodeCount).toBe(3);
		expect(report.e8.wavelengthCount).toBe(8);
		expect(report.e8.iterationsMax).toBeLessThanOrEqual(64);
		expect(report.e8.residualMax).toBeLessThanOrEqual(report.e8.tolerance);
		expect(report.e8.spectralRadiusMax).toBeLessThan(gates.e8SpectralRadiusMax);
		expect(report.e8.conditionNumberMax).toBeGreaterThan(1);
		expect(report.e8.maxRelativeError).toBeGreaterThanOrEqual(gates.e8MaxRelativeErrorMin);
		expect(report.e8.saturationDriftMax).toBeGreaterThanOrEqual(gates.e8SaturationDriftMin);
		expect(report.e8.perNodeFeedbackGainMax.length).toBe(3);
		expect(report.e8.perNodeFeedbackGainMax.every((value) => value < 1)).toBe(true);
	});

	it('verifies E10 joint vs separate signed reconstruction and negative-lobe preservation', () => {
		expect(report.e10.linearMaxAbsDifference).toBeLessThanOrEqual(
			gates.e10LinearDifferenceMax,
		);
		expect(report.e10.nonlinearMaxAbsDifference).toBeGreaterThanOrEqual(
			gates.e10NonlinearDifferenceMin,
		);
		expect(report.e10.negativeLobesPreserved).toBe(true);
		expect(report.e10.clamped).toBe(false);
		expect(report.e10.partNegativeLobesPreserved).toBe(true);
		expect(report.e10.jointDisplayProjection.clamped).toBe(true);
		expect(report.e10.separateDisplayProjections.length).toBe(2);
		expect(
			report.e10.separateDisplayProjections.every((entry) => entry.projection.clamped),
		).toBe(true);
		expect(report.e10.jointRawSigned.some((value) => value < 0)).toBe(true);
		expect(report.e10.partSignedFields.ordinary.some((value) => value < 0)).toBe(true);
		expect(report.e10.partSignedFields.caustic.some((value) => value < 0)).toBe(true);
	});

	it('verifies E14 common-node dispersive eye suffix, replay and RGB-boundary failure', () => {
		expect(report.e14.domain).toEqual({ minNm: 380, maxNm: 780 });
		expect(report.e14.nodeCount).toBe(64);
		expect(report.e14.join.dualProjectionCount).toBe(1);
		expect(report.e14.join.projectedBeforeSuffix).toBe(false);
		expect(report.e14.join.clamped).toBe(false);
		expect(report.e14.boundaryControl.dualProjectionCount).toBe(2);
		expect(report.e14.boundaryControl.projectedBeforeSuffix).toBe(true);
		expect(report.e14.boundaryControl.projectedAfterSuffix).toBe(true);
		expect(report.e14.comparison.relativeError).toBeGreaterThanOrEqual(
			gates.e14BoundaryErrorMin,
		);
		expect(report.e14.comparison.maxAbsDifference).toBeGreaterThan(0);
		const convergence = report.e14.quadratureConvergence;
		expect(convergence.length).toBe(3);
		expect(convergence.every((entry) => entry.dualProjectionCount === 1)).toBe(true);
		expect(convergence[2]!.relativeError).toBeLessThan(convergence[1]!.relativeError);
		expect(convergence[1]!.relativeError).toBeLessThan(convergence[0]!.relativeError);
		expect(convergence[2]!.relativeError).toBeLessThanOrEqual(
			gates.e14RelativeErrorVsReferenceMax,
		);
		expect(report.e14.replay.dualProjectionCount).toBe(1);
		expect(report.e14.replay.sampleCount).toBe(1024);
		expect(report.e14.replay.relativeErrorVsJoin).toBeLessThanOrEqual(
			gates.e14ReplayRelativeErrorMax,
		);
		expect(report.e14.replay.maxAbsZScore).toBeLessThanOrEqual(gates.e14ReplayZScoreMax);
		expect(report.e14.prismOrder.prismOrderPreserved).toBe(false);
		expect(report.e14.prismOrder.hueErrorMaxDeg).toBeGreaterThanOrEqual(
			gates.e14PrismOrderHueErrorMinDeg,
		);
		expect(report.e14.prismOrder.circularOrderInversions).toBeGreaterThan(0);
		expect(report.e14.prismOrder.circularOrderPairs).toBeGreaterThan(0);
	});

	it('verifies E15 excluded positive-bin and per-wavelength-clamp negative controls', () => {
		expect(report.e15.disposition).toBe('exclude');
		expect(report.e15.outOfGamutLineCount).toBeGreaterThan(0);
		expect(report.e15.perWavelengthClamp.maxRelativeError).toBeGreaterThanOrEqual(
			gates.e15ClampRelativeErrorMin,
		);
		expect(report.e15.perWavelengthClamp.meanRelativeError).toBeGreaterThanOrEqual(
			gates.e15ClampRelativeErrorMin,
		);
		expect(report.e15.perWavelengthClamp.lostNegativeLobeMagnitude).toBeGreaterThan(0);
		expect(report.e15.perWavelengthClamp.negativeLobeSampleCount).toBeGreaterThan(0);
		expect(report.e15.perWavelengthClamp.hueOrderInversions).toBeGreaterThan(0);
		expect(report.e15.fixedPositiveBins.length).toBe(8);
		const firstBin = report.e15.fixedPositiveBins[0]!;
		const lastBin = report.e15.fixedPositiveBins[report.e15.fixedPositiveBins.length - 1]!;
		expect(firstBin.meanRelativeError).toBeGreaterThanOrEqual(
			gates.e15CoarseBinRelativeErrorMin,
		);
		expect(lastBin.meanRelativeError).toBeGreaterThanOrEqual(gates.e15FineBinRelativeErrorMin);
		expect(
			firstBin.prismCollapsedPairs +
				firstBin.prismStrictOrderInversions +
				firstBin.hueOrderInversions,
		).toBeGreaterThanOrEqual(gates.e15CoarseBinPrismInversionOrCollapseMin);
		expect(firstBin.negativeLobeChannelLoss).toBeGreaterThan(0);
		for (const entry of report.e15.fixedPositiveBins) {
			expect(entry.prismStrictOrderInversions).toBe(0);
			expect(entry.prismMaxDeviationErrorRad).toBeGreaterThan(0);
		}
		expect(report.obligations.E15).toContain('Exclude');
	});

	it('verifies bounded wet-film coverage contract and Stage 4c handoff', () => {
		const wet = report.wetFilm;
		expect(wet.porous.exactC2).toBe(true);
		expect(wet.porous.relativeGapDryWet).toBeGreaterThanOrEqual(gates.wetPorousGapMin);
		expect(wet.porous.relativeGapPorousVsNonporous).toBeGreaterThan(0);
		expect(wet.porous.coverageBlendResidual).toBeLessThanOrEqual(
			gates.wetCoverageBlendResidualMax,
		);
		expect(wet.porous.dryDescriptorRepresentable).toBe(false);
		expect(wet.porous.materialAdmission).toBe('stage-4c');
		expect(wet.nonporous.exactC2).toBe(true);
		expect(wet.nonporous.relativeGapDryWet).toBeGreaterThanOrEqual(
			gates.wetNonporousGapMin,
		);
		expect(wet.nonporous.dryDescriptorRepresentable).toBe(false);
		expect(wet.nonporous.materialAdmission).toBe('stage-4c');
		expect(wet.coverageSweep.length).toBe(5);
		expect(wet.coverageSweep[0]!.relativeGapDryWet).toBe(0);
		expect(wet.coverageSweep[4]!.relativeGapDryWet).toBeCloseTo(
			wet.porous.relativeGapDryWet,
			12,
		);
		for (const entry of wet.coverageSweep) {
			expect(entry.coverageBlendResidual).toBeLessThanOrEqual(
				gates.wetCoverageBlendResidualMax,
			);
		}
		expect(wet.binding.dryDescriptorCanRepresent).toBe(false);
		expect(wet.binding.materialAdmission).toBe('stage-4c');
		expect(wet.binding.porousWetCoveredAlbedo).toEqual(wet.binding.porousWetAlbedo);
		expect(wet.handoff.owner).toBe('stage-4c');
		expect(wet.handoff.blockedBy.length).toBe(3);
		expect(wet.handoff.requiredForAdmission.length).toBe(3);
		expect(wet.boundary).toContain('no Stage 4a export');
	});

	it('lists and rejects every contract guard, and records obligations, limits and handoff', () => {
		expect(report.guards.length).toBeGreaterThanOrEqual(35);
		expect(report.guards.every((entry) => entry.rejected)).toBe(true);
		expect(report.guards.every((entry) => entry.code === entry.expected)).toBe(true);
		const guardCodes = Object.fromEntries(
			report.guards.map((entry) => [entry.name, entry.code]),
		);
		expect(guardCodes['sample-wavelength-out-of-range']).toBe('wavelength-out-of-range');
		expect(guardCodes['sample-negative-measure']).toBe('invalid-spectral-measure');
		expect(guardCodes['sample-proposal-nonpositive-floor']).toBe('invalid-mix-floor');
		expect(guardCodes['sample-neg-importance-weight']).toBe('invalid-importance-weight');
		expect(guardCodes['strata-gap']).toBe('strata-gap');
		expect(guardCodes['strata-overlap']).toBe('strata-overlap');
		expect(guardCodes['strata-domain-mismatch']).toBe('strata-domain-mismatch');
		expect(guardCodes['uniform-count-mismatch']).toBe('uniform-count-mismatch');
		expect(guardCodes['uniform-out-of-range']).toBe('invalid-uniform');
		expect(guardCodes['bundle-marginal-weight-normalization']).toBe(
			'marginal-weight-normalization',
		);
		expect(guardCodes['eye-suffix-domain-mismatch']).toBe('spectral-domain-mismatch');
		expect(guardCodes['eye-suffix-node-set-mismatch']).toBe('node-set-mismatch');
		expect(guardCodes['eye-suffix-invalid-selection-probability']).toBe(
			'invalid-selection-probability',
		);
		expect(guardCodes['multibounce-non-contractive']).toBe('non-contractive-feedback');
		expect(guardCodes['multibounce-not-converged']).toBe('feedback-not-converged');
		expect(guardCodes['wet-coverage-invalid']).toBe('invalid-film-coverage');
		expect(guardCodes['wet-coverage-metalness']).toBe('unsupported-wet-metalness');
		expect(guardCodes['infeasible-projection-outside-basis-cone']).toBe(
			'outside-nonnegative-basis-cone',
		);
		expect(guardCodes['infeasible-projection-negative-y']).toBe('negative-target-luminance');
		expect(guardCodes['infeasible-projection-zero-y-chroma']).toBe(
			'zero-luminance-nonzero-chroma',
		);

		for (const key of ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8', 'E10', 'E14', 'E15']) {
			expect(report.obligations[key]?.length ?? 0).toBeGreaterThan(20);
		}
		expect(report.limitations.some((entry) => entry.includes('smallest qualified') || entry.includes('independent acceptance package'))).toBe(true);
		expect(report.limitations.some((entry) => entry.includes('Wet film coverage stays self-contained'))).toBe(true);
		expect(report.limitations.some((entry) => entry.includes('production D1'))).toBe(true);
		expect(report.limitations.some((entry) => entry.includes('minResponse >= 0'))).toBe(true);
		expect(report.downstreamHandoff.some((entry) => entry.includes('U1 factorial'))).toBe(true);
		expect(report.downstreamHandoff.some((entry) => entry.includes('E9'))).toBe(true);
		expect(report.downstreamHandoff.some((entry) => entry.includes('wet-film material admission'))).toBe(true);
		expect(report.downstreamHandoff.every((entry) => entry.startsWith('Stage 4c:'))).toBe(true);
	});
});
