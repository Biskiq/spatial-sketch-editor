/**
 * Reproduction entry point for G4 Stage 3c measured W7 qualification.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-3c/run.ts
 */
import { runStage3cQualification } from '../../lib/render/g4/stage-3c-qualification';

const report = await runStage3cQualification();
console.log(JSON.stringify(report, null, 2));
if (!report.gates.all) {
	console.error(`Stage 3c qualification gates failed: ${report.gates.failedGates.join(', ')}`);
	process.exitCode = 1;
}
