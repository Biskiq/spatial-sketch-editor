/**
 * Reproduction entry point for G4 Stage 5a measured sampling qualification.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-5a/run.ts
 */
import { runStage5aQualification } from '../../lib/render/g4/stage-5a-qualification';

const report = runStage5aQualification();
console.log(JSON.stringify(report, null, 2));
