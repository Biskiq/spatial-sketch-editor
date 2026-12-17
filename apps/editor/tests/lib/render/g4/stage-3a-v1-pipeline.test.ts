/**
 * G4 Stage 3a · real V1 → Stage 2c bounded worker → packed pages → Q-only
 * caustic RHS → live D1 solve → World/Lab readback pipeline witness.
 */
import { describe, expect, it } from 'vitest';
import { runStage3aV1Pipeline } from './stage-3a-v1-harness';

describe('G4 Stage 3a real V1 worker pipeline', () => {
	it('runs V1 contact-cut geometry through Stage 2c worker pages into a single D1 solve with full release', async () => {
		const metrics = await runStage3aV1Pipeline();
		expect(metrics.cells).toBeGreaterThan(0);
		expect(metrics.patches).toBeGreaterThan(0);
		expect(metrics.pages).toBeGreaterThan(0);
		expect(metrics.fieldKey).toMatch(/^milestone-/);
		expect(metrics.rhsStatus).toBe('qualified');
		for (const total of metrics.rhsTotal) expect(total).toBeGreaterThan(0);
		for (const total of metrics.rhsIncidentTotal) expect(total).toBeGreaterThan(0);
		for (const error of metrics.rhsTotalFluxRelativeError ?? []) expect(error).toBeLessThan(1e-9);
		expect(metrics.combinedStatus).toBe('converged');
		expect(metrics.combinedQuality).toBe('qualified');
		expect(metrics.solve.status).toBe('converged');
		expect(metrics.solve.contraction).toBeLessThan(1);
		expect(Math.abs(metrics.solve.residual)).toBeLessThanOrEqual(metrics.solve.bound * 1.000001);
		expect(metrics.causticReadback.worldQualified).toBe(true);
		expect(metrics.causticReadback.labDomain).toBe('lab');
		expect(metrics.causticReadback.causticStatus).toBe('qualified');
		expect(metrics.causticReadback.certificateKind).toBe('d1-physical');
		expect(metrics.causticReadback.maxCausticTotal).toBeGreaterThan(0);
		expect(metrics.causticReadback.maxCausticBounce).toBeGreaterThan(0);
		expect(metrics.memory.residentBytes).toBeGreaterThan(0);
		expect(metrics.memory.stagingBytes).toBeGreaterThan(0);
		expect(metrics.memory.usedWhileHeld.cpu).toBeGreaterThanOrEqual(
			metrics.memory.residentBytes + metrics.memory.stagingBytes,
		);
		expect(metrics.memory.peak.cpu).toBeGreaterThanOrEqual(metrics.memory.usedWhileHeld.cpu);
		expect(metrics.memory.peak.cpu).toBeLessThanOrEqual(metrics.memory.limits.cpu);
		expect(metrics.memory.peak.gpu).toBeLessThanOrEqual(metrics.memory.limits.gpu);
		expect(metrics.memory.overruns).toBe(0);
		expect(metrics.memory.releaseClearedResident).toBe(true);
		expect(metrics.memory.releaseClearedStaging).toBe(true);
		expect(metrics.memory.releasedGetRhs).toMatchObject({ ok: false, reason: 'store-released' });
		expect(metrics.memory.releasedGetPages).toMatchObject({ ok: false, reason: 'store-released' });
		expect(metrics.memory.liveHandlesAfterDispose).toBe(0);
		expect(metrics.memory.residentHoldingsAfterDispose).toBe(0);
		expect(metrics.memory.usedAfterDispose).toEqual({ cpu: 0, gpu: 0 });
	});
});
