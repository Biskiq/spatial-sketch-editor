/**
 * G4 Stage 4c · qualification gates for the deterministic harness on real V1
 * optical fixtures. The harness is run once; every guard must reject.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { runStage4cQualification, type Stage4cReport } from './stage-4c-qualification';
import { buildStage4cVisualEvidence } from './stage-4c-visual-data';

let report: Stage4cReport;

beforeAll(async () => {
	report = await runStage4cQualification();
}, 180_000);

describe('G4 Stage 4c qualification', () => {
	it('rejects every negative/fail-closed guard', () => {
		const failed = report.guards.filter((guard) => !guard.rejected);
		expect(failed).toEqual([]);
	});

	it('covers every required obligation with measured evidence', () => {
		for (const key of ['E9', 'E11', 'E12', 'E14', 'F3', 'F4', 'F8', 'F13', 'H2', 'U1', 'U3', 'U4']) {
			expect(report.obligations[key]?.length ?? 0).toBeGreaterThan(40);
		}
	});

	it('E14 real V1 dispersive replay eliminates boundary fail-closed and converges', () => {
		const e14 = report.e14 as Record<string, any>;
		expect(e14.eyeTransport.absentReplay.hasBoundaryFailClosed).toBe(true);
		expect(e14.eyeTransport.absentReplay.qualified).toBe(false);
		expect(e14.eyeTransport.invalidReplay.hasInvalidLabel).toBe(true);
		expect(e14.eyeTransport.invalidReplay.hasBoundaryFailClosed).toBe(true);
		expect(e14.eyeTransport.validReplay.qualified).toBe(true);
		expect(e14.eyeTransport.validReplay.hasReplayLabels).toBe(true);
		expect(e14.eyeTransport.validReplay.labels).toContain('wavelength-continuous-suffix');
		expect(e14.eyeTransport.validReplay.hasBoundaryFailClosed).toBe(false);
		expect(e14.eyeTransport.escapingReplay.contributionCount).toBe(0);
		expect(e14.eyeTransport.escapingReplay.hasReplayLabels).toBe(false);
		expect(e14.prismSweepMonotonic).toBe(true);
		expect(e14.prismSweep.every((entry: any) => Number.isFinite(entry.deviationRad))).toBe(true);
		expect(e14.replayStratifiedQuadratureParity.samples).toBe(4096);
		expect(e14.replayStratifiedQuadratureParity.strata).toBe(64);
		expect(e14.replayStratifiedQuadratureParity.qualified).toBe(true);
		expect(e14.replayStratifiedQuadratureParity.zeroContributionDraws).toBe(0);
		expect(e14.replayStratifiedQuadratureParity.relativeErrorToJoin).toBeLessThan(1e-12);
		expect(e14.replayStratifiedQuadratureParity.relativeErrorToBoundary).toBeGreaterThan(0.05);
		expect(e14.replayStratifiedQuadratureParity.method).toContain('stratified quadrature parity');
		expect(e14.replayMonteCarlo.samples).toBe(4096);
		expect(e14.replayMonteCarlo.qualified).toBe(true);
		expect(e14.replayMonteCarlo.zeroContributionDraws).toBe(0);
		expect(e14.replayMonteCarlo.relativeErrorToJoin).toBeLessThan(0.1);
		expect(e14.replayMonteCarlo.relativeErrorToJoin).toBeLessThan(
			3 * e14.replayMonteCarlo.relativeStandardError,
		);
		expect(e14.replayMonteCarlo.relativeErrorToBoundary).toBeGreaterThan(0.05);
		expect(e14.replayMonteCarlo.differsFromBoundary).toBe(true);
		expect(e14.replayMonteCarlo.standardError).toHaveLength(3);
		expect(e14.replayMonteCarlo.standardError.every((value: number) => value > 0)).toBe(true);
		expect(e14.replayMonteCarlo.relativeStandardError).toBeGreaterThan(0);
		expect(Math.abs(e14.replayMonteCarlo.zScore)).toBeLessThanOrEqual(4);
		expect(e14.replayMonteCarlo.method).toContain('unstratified');
		expect(e14.eyeTransport.zeroRadianceReceiver.radiance).toEqual([0, 0, 0]);
		expect(e14.eyeTransport.zeroRadianceReceiver.contributionRgb).toEqual([0, 0, 0]);
		expect(e14.eyeTransport.zeroRadianceReceiver.hasReplayLabels).toBe(false);
		expect(e14.eyeTransport.zeroRadianceReceiver.contributionLabels).not.toContain('dispersive-eye-suffix-replayed');
		expect(e14.eyeTransport.multiContributionReplay.contributionCount).toBe(2);
		expect(e14.eyeTransport.multiContributionReplay.qualified).toBe(false);
		expect(e14.eyeTransport.multiContributionReplay.reuseLabel).toBe(true);
		expect(e14.eyeTransport.multiContributionReplay.singleReplayParity).toBeLessThanOrEqual(1e-12);
		expect(e14.eyeTransport.multiContributionReplay.notMultiplied).toBe(true);
		expect(e14.join.dualProjectionCount).toBe(1);
		expect(e14.boundaryControl.dualProjectionCount).toBe(2);
		expect(e14.jointHueOrderInversions).toBe(0);
		expect(e14.boundaryHueOrderInversions).toBeGreaterThan(1000);
		expect(e14.prismOrder.circularOrderInversions).toBe(e14.boundaryHueOrderInversions);
		const convergence = e14.quadratureConvergence as { relativeError: number }[];
		expect(convergence).toHaveLength(3);
		expect(convergence[0]!.relativeError).toBeGreaterThan(convergence[1]!.relativeError);
		expect(convergence[1]!.relativeError).toBeGreaterThan(convergence[2]!.relativeError);
		expect(e14.comparison.relativeError).toBeGreaterThan(0.05);
	});

	it('wet admission rejects invalid descriptors and dry stays bit-identical', () => {
		const wet = report.wetFilm as Record<string, any>;
		expect(wet.admission.dry).toMatchObject({ admitted: false, dryDescriptor: true, reason: 'dry-descriptor-not-wet' });
		expect(wet.admission.porous.admitted).toBe(true);
		expect(wet.admission.porous.state).toBe('porous');
		expect(wet.admission.nonporous.admitted).toBe(true);
		expect(wet.admission.nonporous.state).toBe('nonporous');
		expect(wet.drySurfaceHasNoWetFilm).toBe(true);
		expect(wet.wetExact.porousKernelVsExact).toBeLessThan(1e-12);
		expect(wet.wetExact.nonporousKernelVsExact).toBeLessThan(1e-12);
		expect(wet.wetSpectral.porousMomentVsExact).toBeLessThan(1e-12);
		expect(wet.wetSpectral.nonporousMomentVsExact).toBeLessThan(1e-12);
		expect(wet.wetExact.porousVsDryRelativeGap).toBeGreaterThan(0.1);
		expect(wet.wetExact.porousVsNonporousRelativeGap).toBeGreaterThan(0.05);
	});

	it('field-matched Charlie selection uses lowrank-24 on RGB and bins-40x20 on narrowband', () => {
		const f8 = report.f8 as Record<string, any>;
		expect(f8.rgbRepresentationKind).toBe('low-rank-joint');
		expect(f8.monoRepresentationKind).toBe('directional-bins');
		expect(f8.rgbMetrics.passed).toBe(true);
		expect(f8.monoMetrics.passed).toBe(true);
		expect(f8.guards.wrongBasis).toBe('field-representation-mismatch');
		expect(f8.guards.wrongFieldFamily).toBe('field-family-mismatch');
		expect(f8.guards.errorGate).toBe('representation-error-bound-exceeded');
	});

	it('E11 local and propagated caustic colour use the same response policy', () => {
		const e11 = report.e11 as Record<string, any>;
		expect(e11.neutral.rhsOk).toBe(true);
		expect(e11.neutral.responsePolicyConsistent).toBe(true);
		expect(e11.neutral.localExitanceVsRhs.ok).toBe(true);
		expect(e11.neutral.localExitanceVsRhs.maxAbsDiff).toBeLessThanOrEqual(1e-12);
		expect(e11.coloured.rhsOk).toBe(true);
		expect(e11.coloured.responseByCellMatchesPolicy).toBe(true);
		expect(e11.coloured.localExitanceVsRhs.ok).toBe(true);
		expect(e11.coloured.localExitanceVsRhs.maxAbsDiff).toBeLessThanOrEqual(1e-12);
		expect(e11.metamer.powerGap).toBeLessThanOrEqual(1e-12);
		expect(e11.metamer.incidentRgbGap).toBeLessThanOrEqual(1e-12);
		expect(e11.metamer.maxAbsGap).toBeGreaterThan(1e-6);
		expect(e11.metamer.localVsSpectralFirstA).toBeLessThanOrEqual(1e-12);
		expect(e11.metamer.localVsSpectralFirstB).toBeLessThanOrEqual(1e-12);
		expect(e11.metamer.spectralFirstGap).toBeGreaterThan(1e-6);
		expect(Math.abs(e11.metamer.spectralFirstGap - e11.metamer.maxAbsGap)).toBeLessThanOrEqual(1e-12);
		expect(e11.metamer.postProjectionGap).toBeLessThanOrEqual(1e-12);
		expect(e11.narrowband.signedLobesPresent).toBe(true);
		expect(e11.narrowband.propagatedRhsAccepted).toBe(false);
	});

	it('E12 preserves signed linear spectral channels and labels display projection', () => {
		const e12 = report.e12 as Record<string, any>;
		expect(e12.signedNegativeLobePreserved).toBe(true);
		expect(e12.clampedControl.lostNegativeLobeMagnitude).toBeGreaterThan(0);
		expect(e12.compositionLabels).toContain('linear-spectral-first');
		expect(e12.compositionLabels).toContain('signed-negative-lobe-preserved');
		expect(e12.compositionLabels).toContain('display-projection-e2');
		expect(e12.displayProjection.yPreservedResidualValue).toBeLessThan(1e-12);
		expect(e12.spectralFirstVsPostProjection.relativeGap).toBeGreaterThan(0.05);
		expect(e12.publication.spectralFlag).toBe(true);
		expect(e12.publication.versionChanged).toBe(true);
		expect(e12.publication.signedRoundTrip.spectralFirstPublicationOk).toBe(true);
		expect(e12.publication.signedRoundTrip.spectralFirstQueryOk).toBe(true);
		expect(e12.publication.signedRoundTrip.spectralFirstSignedLobePreserved).toBe(true);
		expect(e12.publication.signedRoundTrip.spectralFirstLabels).toContain('signed-negative-lobe-preserved');
		expect(e12.publication.signedRoundTrip.spectralFirstRadiance.some((value: number) => value < 0)).toBe(true);
		expect(e12.publication.signedRoundTrip.nonSpectralFirstRejectedFailClosed).toBe(true);
		expect(e12.publication.signedRoundTrip.nonSpectralFirstPublicationOk).toBe(false);
		expect(e12.publication.signedRoundTrip.nonSpectralFirstPublicationReason).toBe('invalid-cell-response');
		expect(e12.publication.signedRoundTrip.nonSpectralFirstDirectQueryReason).toBe('invalid-cell-response');
		expect(e12.publication.signedRoundTrip.nonSpectralFirstQueryReason).toBe('invalid-cell-response');
	});

	it('H2 propagates coupled covariance and exact gain transforms', () => {
		const h2 = report.h2 as Record<string, any>;
		expect(h2.coupledBundleVariance).toBeGreaterThan(h2.naiveDiagonalVariance);
		expect(h2.naiveUnderestimateFraction).toBeGreaterThan(0.5);
		expect(h2.gainTransform.ok).toBe(true);
		expect(h2.gainTransform.maxParityError).toBeLessThanOrEqual(1e-12);
		expect(h2.gainTransform.parityWithinTolerance).toBe(true);
		expect(h2.gainTransform.coupledGainVariance[0]).toBeGreaterThan(0);
		expect(h2.gainTransform.gainVarianceDiagonalParity).toBeLessThanOrEqual(1e-12);
		expect(h2.gainTransform.coupledGainVariance).toHaveLength(3);
		expect(
			h2.gainTransform.coupledGainVariance.every(
				(value: number, channel: number) =>
					Math.abs(value - h2.gainTransform.transformedDiagonalVariance[channel]) <= 1e-12,
			),
		).toBe(true);
		expect(h2.gainTransform.coupledGainVariance[0]).toBeGreaterThan(h2.gainTransform.naiveGainVariance[0]);
	});

	it('U1 factorial has 54 cells and U3/U4 record fallback and attribution', () => {
		const u1 = report.u1 as Record<string, any>;
		expect(u1.cellCount).toBe(54);
		expect(u1.cells).toHaveLength(54);
		expect(new Set(u1.cells.map((cell: any) => `${cell.angular}|${cell.spectral}|${cell.suffix}|${cell.gain}`)).size).toBe(54);
		expect(u1.cells.every((cell: any) => cell.failClosed === false && Number.isFinite(cell.physicalError))).toBe(true);
		const referenceCell = u1.cells.find(
			(cell: any) =>
				cell.angular === 'exact' &&
				cell.spectral === 'spectral-first' &&
				cell.suffix === 'physical-dispersive-replay' &&
				cell.gain === '1x',
		);
		for (const gain of ['1x', '2x', 'spectral-gain']) {
			const cell = u1.cells.find(
				(candidate: any) =>
					candidate.angular === 'exact' &&
					candidate.spectral === 'spectral-first' &&
					candidate.suffix === 'physical-dispersive-replay' &&
					candidate.gain === gain,
			);
			expect(cell.physicalError).toBeLessThan(1e-12);
		}
		expect(referenceCell.physicalError).toBeLessThan(1e-12);
		const collapsedCell = u1.cells.find(
			(cell: any) =>
				cell.angular === 'exact' &&
				cell.spectral === 'rgb-collapsed' &&
				cell.suffix === 'physical-dispersive-replay' &&
				cell.gain === '1x',
		);
		expect(collapsedCell.physicalError).toBeGreaterThan(1e-6);
		expect(u1.cells.every((cell: any) => cell.covariance.total > 0 && cell.covariance.matrix.length === 3 && cell.attribution.combined.length === 3)).toBe(true);
		expect(u1.cells.every((cell: any) => Array.isArray(cell.covariance.channelGain) && cell.covariance.channelGain.every((value: number) => Number.isFinite(value)))).toBe(true);
		expect(u1.reference.covarianceH2Parity).toBeLessThanOrEqual(1e-12);
		expect(u1.angularCosts.lowrank24.bytes).toBeGreaterThan(0);
		expect(u1.angularCosts.bins40x20.bytes).toBeGreaterThan(0);
		const u3 = report.u3 as Record<string, any>;
		expect(u3.explicitU.mode).toBe('full-explicit');
		expect(u3.explicitU.radiance).toHaveLength(3);
		expect(u3.explicitU.payloadBytes).toBeGreaterThan(0);
		expect(u3.gatedHybrid.mode).toBe('gated-hybrid');
		expect(u3.gatedHybrid.radiance).toHaveLength(3);
		expect(u3.gatedHybrid.explicitU).toHaveLength(3);
		expect(u3.gatedHybrid.payloadBytes).toBeGreaterThan(0);
		expect(u3.dispersiveReplay.boundaryFailureRejected).toBe(true);
		expect(u3.dispersiveReplay.radiance).toHaveLength(3);
		expect(u3.dispersiveReplay.ownership.retainedQ).toHaveLength(3);
		expect(u3.dispersiveReplay.stats).toBeDefined();
		expect(u3.terminal.terminalFallback).toBe(true);
		expect(u3.terminal.labels).toContain('terminal-depth-cap');
		expect(u3.terminal.radiance).toHaveLength(3);
		expect(u3.terminal.omittedMassBound).toBeGreaterThan(0);
		expect(u3.timing.fullReplayMedianMs).toBeGreaterThan(0);
		expect(u3.timing.terminalMedianMs).toBeGreaterThan(0);
		expect(u3.memory.fullReplayPayloadBytes).toBeGreaterThan(u3.memory.terminalPayloadBytes);
		expect(u3.memory.uStorePayloadBytes).toBeGreaterThan(0);
		const u4 = report.u4 as Record<string, any>;
		for (const key of [
			'lambert',
			'lambertSpectral',
			'coupledDry',
			'coupledSpectral',
			'coupledWetPorous',
			'coupledWetNonporous',
			'charlie',
			'charlieSpectral',
			'dispersive',
		]) {
			expect(u4.samples[key]).toBeDefined();
			expect(u4.samples[key].additiveOk).toBe(true);
			expect(u4.samples[key].qualified).toBe(true);
			expect(u4.samples[key].gradedSrgb8).toHaveLength(3);
		}
		expect(u4.fixture).toContain('crossed 450/520/620 nm spectral fields');
	});

	it('visual evidence stays matched, gated and explicitly pending owner acceptance', () => {
		const evidence = buildStage4cVisualEvidence(report);
		expect(evidence.u1.scenes).toHaveLength(4);
		expect(evidence.u1.scenes.every((scene) => scene.panels.length === 4)).toBe(true);
		expect(evidence.u1.matches.prismSpectralFirstVsReportMaxAbs).toBeLessThanOrEqual(1e-12);
		expect(evidence.u1.matches.prismRgbCollapsedVsReportMaxAbs).toBeLessThanOrEqual(1e-12);
		expect(evidence.u1.matches.bounceJointVsReportCombinedMaxAbs).toBeLessThanOrEqual(1e-12);
		expect(evidence.u3.panels).toHaveLength(3);
		expect(evidence.u3.missing.omittedMassBound).toBeGreaterThan(0);
		expect(evidence.u3.missing.relativeDisplayLuminanceGap).toBeGreaterThan(0.01);
		expect(evidence.u4.panels).toHaveLength(9);
		expect(evidence.u4.panels.filter((panel) => panel.crossedSpectral)).toHaveLength(3);
		expect(evidence.u4.panels.every((panel) => panel.qualified)).toBe(true);
		expect(evidence.gates.filter((gate) => !gate.passed)).toEqual([]);
		expect(evidence.status.ownerAcceptance).toContain('pending');
		expect(evidence.status.implementation).toContain('complete');
		expect(evidence.recommendations.u1).toContain('owner acceptance pending');
		expect(evidence.recommendations.u3).toContain('owner acceptance pending');
		expect(Object.values(evidence.recommendations.u4).every((entry) => entry.includes('owner acceptance pending'))).toBe(true);
		const u1Panels = evidence.u1.scenes.flatMap((scene) => scene.panels);
		expect(
			u1Panels
				.filter((panel) => panel.policy === 'separate-rgb-projection')
				.every((panel) => !panel.labels.includes('linear-spectral-first')),
		).toBe(true);
		expect(
			u1Panels
				.filter((panel) => panel.policy === 'spectral-first' || panel.policy === 'joint-composition')
				.every((panel) => panel.labels.includes('linear-spectral-first')),
		).toBe(true);
		const allTerms = [
			...u1Panels.map((panel) => panel.attribution),
			...evidence.u3.panels.map((panel) => panel.terms),
			...evidence.u4.panels.map((panel) => panel.terms),
		];
		for (const terms of allTerms) {
			for (let channel = 0; channel < 3; channel += 1) {
				const sum =
					terms.ordinary[channel]! +
					terms.retainedQ[channel]! +
					terms.explicitU[channel]! +
					terms.spectral[channel]!;
				expect(Math.abs(sum - terms.combined[channel]!)).toBeLessThanOrEqual(1e-12);
			}
		}
		const gated = evidence.u3.panels.find((panel) => panel.id === 'gated-hybrid')!;
		expect(gated.terms.explicitU).toEqual([0, 0, 0]);
		expect(gated.labels).not.toContain('explicit-u-fallback');
		expect(gated.note).not.toContain('Explicit U fallback');
		const charlie = evidence.u4.panels.find((panel) => panel.id === 'charlie')!;
		expect(charlie.policy).toBe('field-matched lowrank-24');
		expect(charlie.material.sheen.some((value) => value > 0)).toBe(true);
		expect(evidence.gates.some((gate) => gate.name === 'u1-separate-rgb-labels-no-spectral-first')).toBe(true);
		expect(evidence.gates.some((gate) => gate.name === 'attribution-additive-terms')).toBe(true);
	});

	it('E9 keeps ordinary D1 RGB and ordinary G3 bit-identical', () => {
		const e9 = report.e9 as Record<string, any>;
		expect(e9.bitIdentical).toBe(true);
		expect(e9.d1.productionOptionsHasAssemblies).toBe(false);
		expect(e9.g3.ownedPixels).toBeGreaterThan(0);
		expect(e9.d1.repeatDelta).toBe(0);
		expect(e9.d1.assembliesOffDelta).toBe(0);
		expect(e9.g3.repeatDelta).toBe(0);
		expect(e9.g3.causticOffDelta).toBe(0);
		expect(e9.d1.causticAbsent).toBe(true);
	});

	it('states limitations and Stage 5c/6a handoff honestly', () => {
		expect(report.limitations.some((entry) => entry.includes('smallest') || entry.includes('production D1'))).toBe(true);
		expect(report.limitations.some((entry) => entry.includes('software-rendered contact-sheet'))).toBe(true);
		expect(report.downstreamHandoff.every((entry) => entry.startsWith('Stage '))).toBe(true);
		expect(report.downstreamHandoff.some((entry) => entry.includes('Stage 5c'))).toBe(true);
		expect(report.downstreamHandoff.some((entry) => entry.includes('Stage 6a'))).toBe(true);
	});
});
