import { describe, expect, it } from 'vitest';
import { runStage3bQualification } from './stage-3b-qualification';

describe('G4 Stage 3b measured qualification gates', () => {
	it('qualifies the accepted Stage 3b formulation and all explicit controls', async () => {
		const report = await runStage3bQualification();
		const failed = Object.entries(report.gates)
			.filter(([, passed]) => !passed)
			.map(([name]) => name);
		expect(failed).toEqual([]);
		expect(report.contracts.newSolver).toBe(false);
		expect(report.w3.wordSweep.results.length).toBeGreaterThan(0);
		expect(report.custody.uncertainty).toContain('Deterministic single-run');
	});
});
