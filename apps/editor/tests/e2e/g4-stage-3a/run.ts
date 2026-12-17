/**
 * Reproduction entry point for G4 Stage 3a measured qualification.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-3a/run.ts
 */
import { runStage3aQualification } from '../../lib/render/g4/stage-3a-qualification';

const report = await runStage3aQualification();
console.log(JSON.stringify(report, null, 2));
