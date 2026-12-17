import { describe, expect, it } from 'vitest';
import { runStage4aQualification } from './stage-4a-qualification';

describe('G4 Stage 4a measured qualification gates and diffuse response disposition', () => {
	const report = runStage4aQualification();
	const gates = report.gates;

	it('matches independent diffuse formulas, spectral quadrature and separable moments', () => {
		expect(report.independentTargets.lambert.rgbReference.exactVsReference.maxRel).toBeLessThanOrEqual(gates.kernelMatchRelativeErrorMax);
		expect(report.independentTargets.lambert.spectralScalarAndResponse.responseVsReference.maxRel).toBeLessThanOrEqual(gates.kernelMatchRelativeErrorMax);
		expect(report.independentTargets.coupled.coatedAnisotropicReference.exactVsReference.maxRel).toBeLessThanOrEqual(gates.kernelMatchRelativeErrorMax);
		expect(report.independentTargets.coupled.substrateCap.capActive).toBe(true);
		expect(report.independentTargets.coupled.substrateCap.reference.exactVsReference.maxRel).toBeLessThanOrEqual(gates.kernelMatchRelativeErrorMax);
		expect(report.independentTargets.coupled.spectralScalarAndResponse.responseVsReference.maxRel).toBeLessThanOrEqual(gates.kernelMatchRelativeErrorMax);
		expect(report.independentTargets.charlie.dielectricBaseReference.exactVsReference.maxRel).toBeLessThanOrEqual(gates.kernelMatchRelativeErrorMax);
		expect(report.independentTargets.charlie.lambertBaseReference.exactVsReference.maxRel).toBeLessThanOrEqual(gates.kernelMatchRelativeErrorMax);
		expect(report.independentTargets.charlie.spectralScalarAndResponse.responseVsReference.maxRel).toBeLessThanOrEqual(gates.kernelMatchRelativeErrorMax);
		for (const quadrature of [
			report.independentTargets.lambert.spectralQuadrature,
			report.independentTargets.coupled.spectralQuadrature,
			report.independentTargets.charlie.spectralQuadrature,
		]) {
			expect(quadrature.stepNm).toBe(0.5);
			expect(quadrature.finerStepNm).toBe(0.25);
			expect(quadrature.relativeError).toBeLessThanOrEqual(gates.spectralQuadratureRelativeMax);
			expect(quadrature.finerRelativeError).toBeLessThanOrEqual(gates.spectralQuadratureRelativeMax);
		}
		expect(report.independentTargets.coupled.dryVsCoatedRelativeGap).toBeGreaterThanOrEqual(gates.coatAttenuationRelativeMin);
		expect(report.independentTargets.coupled.anisotropicRotationRelativeGap).toBeGreaterThanOrEqual(gates.anisotropicRotationRelativeMin);

		expect(report.separableMoments.lambertRgb.exactVsSeparable.maxRel).toBeLessThanOrEqual(gates.separableRelativeErrorMax);
		expect(report.separableMoments.lambertRgb.relightVsReference.maxRel).toBeLessThanOrEqual(gates.spectralRelightRelativeErrorMax);
		expect(report.separableMoments.coupledRgb.exactVsSeparable.maxRel).toBeLessThanOrEqual(gates.separableRelativeErrorMax);
		expect(report.separableMoments.coupledRgb.coatOmittedRelativeGap).toBeGreaterThanOrEqual(gates.coatAttenuationRelativeMin);
		expect(report.separableMoments.spectralLambert.exactVsSeparable.maxRel).toBeLessThanOrEqual(gates.separableRelativeErrorMax);
		expect(report.separableMoments.spectralLambert.relightVsReference.maxRel).toBeLessThanOrEqual(gates.spectralRelightRelativeErrorMax);
		expect(report.separableMoments.spectralCoupled.exactVsSeparable.maxRel).toBeLessThanOrEqual(gates.separableRelativeErrorMax);
		expect(report.separableMoments.charlieRgb.separableSupported).toBe(false);
		expect(report.separableMoments.charlieRgb.rejectionCode).toBe('non-separable-response');
		expect(report.separableMoments.charlieRgb.maxAttenuationNonSeparable.maxRelativeError).toBeGreaterThanOrEqual(gates.maxAttenuationNonSeparableRelativeMin);
	});

	it('verifies E13 equal four moments with unequal reflected spectra and exact relighting', () => {
		const e13 = report.separableMoments.spectralLambert.e13;
		expect(e13.fourMomentPowerDiff).toBeLessThanOrEqual(1e-12);
		expect(e13.fourMomentDualDiff).toBeLessThanOrEqual(1e-12);
		expect(e13.reflectedSpectrumRelativeGap).toBeGreaterThan(0.5);
		expect(e13.sufficientMomentMaxAbsGap).toBeGreaterThanOrEqual(gates.jointSupportRelativeGapMin);
		expect(e13.originalResponseGap).toBeGreaterThan(0.01);
		expect(e13.relitResponseGap).toBeGreaterThan(0.1);
		expect(e13.relightRelativeErrorA).toBeLessThanOrEqual(gates.spectralRelightRelativeErrorMax);
		expect(e13.relightRelativeErrorB).toBeLessThanOrEqual(gates.spectralRelightRelativeErrorMax);
		expect(report.obligations.E13).toContain('four-moment difference');
	});

	it('verifies F13 joint directional-spectral support for coupled and Charlie receivers', () => {
		const coupledSwap = report.jointSupport.coupledSwappedWavelengthDirection;
		const charlieSwap = report.jointSupport.charlieSwappedWavelengthDirection;
		expect(coupledSwap.swappedExactGap).toBeGreaterThanOrEqual(gates.jointSupportRelativeGapMin);
		expect(charlieSwap.swappedExactGap).toBeGreaterThanOrEqual(gates.jointSupportRelativeGapMin);
		expect(coupledSwap.marginalErrorA).toBeGreaterThanOrEqual(gates.marginalFailureRelativeMin);
		expect(charlieSwap.marginalErrorA).toBeGreaterThanOrEqual(gates.marginalFailureRelativeMin);
		expect(coupledSwap.separableErrorA).not.toBeNull();
		expect(coupledSwap.separableErrorA!).toBeLessThanOrEqual(gates.separableRelativeErrorMax);
		expect(charlieSwap.separableErrorA).toBeNull();
		expect(coupledSwap.sufficientMomentGap).toBeGreaterThan(0);
		expect(report.jointSupport.charlieOppositeAzimuth.relativeGap).toBeGreaterThanOrEqual(gates.azimuthGapRelativeMin);
		expect(report.jointSupport.charlieOppositeAzimuth.coatedRelativeGap).toBeGreaterThanOrEqual(gates.azimuthGapRelativeMin);
		expect(report.jointSupport.maxAttenuation.maxRelativeError).toBeGreaterThanOrEqual(gates.maxAttenuationNonSeparableRelativeMin);
		expect(report.jointSupport.coatDryVsCoated.coupledRelativeGap).toBeGreaterThanOrEqual(gates.coatAttenuationRelativeMin);
		expect(report.jointSupport.coatDryVsCoated.charlieRelativeGap).toBeGreaterThanOrEqual(gates.coatAttenuationRelativeMin);
		expect(report.jointSupport.anisotropicRotation.relativeGap).toBeGreaterThanOrEqual(gates.anisotropicRotationRelativeMin);
	});

	it('compares bounded bins and joint low rank against held-out exact views and selects qualified representations', () => {
		const { cases, selected } = report.compression;
		expect(cases.length).toBeGreaterThanOrEqual(20);
		const spectralIds = [
			'coupled-spectral-lowrank-1',
			'charlie-spectral-lowrank-24',
			'charlie-spectral-bins-40x20',
		];
		for (const entry of cases) {
			expect(entry.boundHolds).toBe(true);
			const gatesPass =
				entry.normalizedRms <= gates.compressionNormalizedRmsMax &&
				entry.p95Relative <= gates.compressionP95RelativeMax &&
				entry.sentinelRelative <= gates.compressionSentinelRelativeMax &&
				entry.maxRelativeError <= gates.compressionMaxRelativeErrorMax &&
				(spectralIds.includes(entry.id) ||
					entry.minResponse >= gates.compressionMinResponseMin) &&
				entry.boundHolds;
			expect(entry.gatesPass).toBe(gatesPass);
		}
		const byId = (id: string) => cases.find((entry) => entry.id === id)!;
		expect(byId('lambert-balanced-lowrank-1').gatesPass).toBe(true);
		expect(byId('lambert-balanced-lowrank-1').maxRelativeError).toBeLessThan(1e-12);
		expect(byId('coupled-balanced-lowrank-1').gatesPass).toBe(true);
		expect(byId('coupled-balanced-lowrank-1').maxRelativeError).toBeLessThan(1e-12);
		expect(byId('coupled-balanced-bins-8x4').gatesPass).toBe(true);
		expect(byId('coupled-balanced-bins-8x4').normalizedRms).toBeGreaterThan(1e-4);

		expect(byId('charlie-balanced-bins-16x8').gatesPass).toBe(false);
		expect(byId('charlie-balanced-bins-16x8').normalizedRms).toBeGreaterThan(gates.compressionNormalizedRmsMax);
		expect(byId('charlie-balanced-bins-32x16').gatesPass).toBe(false);
		expect(byId('charlie-grazing-lowrank-20').gatesPass).toBe(false);
		expect(byId('charlie-grazing-lowrank-20').maxRelativeError).toBeGreaterThan(gates.compressionMaxRelativeErrorMax);
		expect(byId('charlie-balanced-lowrank-24').gatesPass).toBe(true);
		expect(byId('charlie-grazing-lowrank-24').gatesPass).toBe(true);
		expect(byId('charlie-balanced-bins-40x20').gatesPass).toBe(true);
		expect(byId('charlie-grazing-bins-40x20').gatesPass).toBe(true);
		for (const id of spectralIds) {
			const entry = byId(id);
			expect(entry.boundHolds).toBe(true);
			expect(entry.maxAbsoluteError).toBeLessThanOrEqual(entry.maxAbsoluteErrorBound + 1e-12);
		}
		expect(byId('coupled-spectral-lowrank-1').maxRelativeError).toBeLessThan(1e-12);
		expect(byId('charlie-spectral-lowrank-24').gatesPass).toBe(false);
		expect(byId('charlie-spectral-lowrank-24').normalizedRms).toBeGreaterThan(
			gates.compressionNormalizedRmsMax,
		);
		expect(byId('charlie-spectral-lowrank-24').maxRelativeError).toBeGreaterThan(
			gates.compressionMaxRelativeErrorMax,
		);
		expect(byId('charlie-spectral-bins-40x20').gatesPass).toBe(true);
		expect(byId('charlie-spectral-bins-40x20').maxRelativeError).toBeLessThanOrEqual(
			gates.compressionMaxRelativeErrorMax,
		);

		expect(selected.lambert.id).toBe('lambert-balanced-lowrank-1');
		expect(selected.coupled.id).toBe('coupled-balanced-lowrank-1');
		expect(selected.charlie.id).toBe('charlie-balanced-lowrank-24');
		expect(selected.charlie.idGrazing).toBe('charlie-grazing-lowrank-24');
		expect(selected.charlieComparator?.id).toBe('charlie-balanced-bins-40x20');
		expect(selected.charlieComparator?.idGrazing).toBe('charlie-grazing-bins-40x20');
		expect(selected.passingPaired).toEqual([
			'lowrank-24',
			'lowrank-32',
			'lowrank-40',
			'bins-40x20',
			'bins-48x24',
			'bins-64x32',
		]);
		const selectedEntry = byId(selected.charlie.id);
		const comparator = byId(selected.charlieComparator!.id);
		expect(selectedEntry.kind).toBe('low-rank-joint');
		expect(comparator.kind).toBe('directional-bins');
		expect(selectedEntry.storageBytes.totalBytes).toBeLessThan(comparator.storageBytes.totalBytes);
		expect(selectedEntry.kernelCallsPerQuery).toBeLessThan(comparator.kernelCallsPerQuery);
	});

	it('records W4 witnesses, rejected guards, obligations, limits and downstream handoff', () => {
		const witness = report.w4Witnesses.equalFluxNormalGrazingCoupledDielectric;
		expect(witness.ratio).toBeGreaterThan(1);
		expect(witness.ratio).toBeLessThan(10);
		expect(witness.normalResponse[0]).toBeGreaterThan(0);
		expect(witness.grazingResponse[0]).toBeGreaterThan(0);
		expect(witness.note).toContain('not a claimed exact reconstruction');
		expect(report.w4Witnesses.oppositeAzimuthCharlieAndCoat.charlieRelativeGap).toBeGreaterThan(0.5);
		expect(report.w4Witnesses.oppositeAzimuthCharlieAndCoat.charlieCoatRelativeGap).toBeGreaterThan(0.5);
		expect(report.w4Witnesses.coatOnOff.coupledDryVsCoatedRelativeGap).toBeGreaterThan(0.1);
		expect(report.w4Witnesses.coatOnOff.charlieDryVsCoatedRelativeGap).toBeGreaterThan(0.01);
		expect(report.w4Witnesses.anisotropicRotation.relativeGap).toBeGreaterThan(0.01);
		const wetDry = report.w4Witnesses.wetDryFilm;
		expect(wetDry.porousRelativeGap).toBeGreaterThan(0.1);
		expect(wetDry.nonporousFilmRelativeGap).toBeGreaterThan(0.01);
		expect(wetDry.note).toContain('G3 SurfaceShading does not carry film coverage');

		expect(report.guards.every((entry) => entry.rejected)).toBe(true);
		const guardCodes = Object.fromEntries(report.guards.map((entry) => [entry.name, entry.code]));
		expect(guardCodes['missing-span-moments']).toBe('missing-span-moments');
		expect(guardCodes['family-material-mismatch']).toBe('coupled-missing-dielectric');
		expect(guardCodes['compression-without-bounded-basis']).toBe('compression-without-basis');
		expect(guardCodes['rgb-event-for-spectral-descriptor']).toBe('rgb-event-for-spectral-descriptor');
		expect(guardCodes['spectral-event-for-rgb-descriptor']).toBe('spectral-event-for-rgb-descriptor');
		expect(guardCodes['below-horizon-event']).toBe('below-horizon-direction');
		expect(guardCodes['non-unit-event']).toBe('non-unit-direction');
		expect(guardCodes['wavelength-out-of-range']).toBe('wavelength-out-of-range');
		expect(guardCodes['non-separable-charlie-moments']).toBe('non-separable-response');
		expect(guardCodes['representation-descriptor-mismatch']).toBe('representation-descriptor-mismatch');
		expect(guardCodes['representation-basis-mismatch']).toBe('representation-basis-mismatch');
		expect(guardCodes['descriptor-without-bounded-basis']).toBe('descriptor-no-bounded-basis');
		expect(guardCodes['bin-spec-descriptor-mismatch']).toBe('representation-basis-mismatch');
		expect(guardCodes['moment-descriptor-mismatch']).toBe('moment-descriptor-mismatch');

		for (const key of ['E13', 'F2', 'F3', 'F8', 'F13'] as const) {
			expect(report.obligations[key].length).toBeGreaterThan(20);
		}
		expect(report.obligations.F2).toContain('Charlie separable accumulation fails closed');
		expect(report.obligations.F3).toContain('substrate cap');
		expect(report.obligations.F8).toContain('charlie-balanced-lowrank-24');
		expect(report.obligations.F8).toContain('charlie-balanced-bins-40x20');
		expect(report.obligations.F8).toContain('all bounds hold');
		expect(report.obligations.F13).toContain('marginal controls fail');
		expect(report.descriptors.some((entry) => entry.class === 'Q')).toBe(true);
		expect(report.descriptors.some((entry) => entry.class === 'U')).toBe(true);
		expect(report.descriptors.filter((entry) => entry.family === 'charlie-sheen-layered').length).toBeGreaterThan(2);
		expect(report.limitations.some((entry) => entry.includes('smallest qualified opposite-kind comparator'))).toBe(true);
		expect(report.limitations.some((entry) => entry.includes('Wet film coverage is not present'))).toBe(true);
		expect(report.limitations.some((entry) => entry.includes('not the separately held independent acceptance package'))).toBe(true);
		expect(report.downstreamHandoff.some((entry) => entry.startsWith('Stage 3a/3b:'))).toBe(true);
		expect(report.downstreamHandoff.some((entry) => entry.startsWith('Stage 4b:'))).toBe(true);
		expect(report.downstreamHandoff.some((entry) => entry.startsWith('Stage 4c:'))).toBe(true);
		expect(report.downstreamHandoff.some((entry) => entry.startsWith('Stage 2c:'))).toBe(true);
	});
});
