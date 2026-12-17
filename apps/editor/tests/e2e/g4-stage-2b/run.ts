/**
 * Reproduction entry point for G4 Stage 2b measured qualification.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-2b/run.ts
 */
import { runStage2bQualification } from '../../lib/render/g4/stage-2b-qualification';

const report = runStage2bQualification();
console.log(JSON.stringify(report, null, 2));
