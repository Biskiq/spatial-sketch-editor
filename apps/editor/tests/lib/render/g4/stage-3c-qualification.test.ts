import { describe, expect, it } from 'vitest';
import { runStage3cQualification } from './stage-3c-qualification';

describe('G4 Stage 3c measured W7 qualification gates', () => {
	it('qualifies the W7 Cabinet cases, controls, edits, preservation and honest backend probe', async () => {
		const report = await runStage3cQualification();
		const failed = Object.entries(report.gates).filter(([key, passed]) => key !== 'failedGates' && passed === false).map(([key]) => key);
		expect(failed).toEqual([]);
		expect(report.gates.failedGates).toEqual([]);
		expect(report.contracts.newSolver).toBe(false);
		expect(report.contracts.savedSchemaChanged).toBe(false);
		expect(report.controls.linearVsGraded.physicalVersionUnchanged).toBe(true);
		expect(report.backend.webgl2.available).toBe(false);
		expect(report.backend.webgl2.reason).toBe('webgpu-required');
		expect(
			report.backend.webgpu.available || Boolean(report.backend.webgpu.limitation),
		).toBe(true);
	}, 120_000);
});
