/**
 * Reproduction entry point for G4 Stage 4a measured diffuse-response qualification.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-4a/run.ts
 */
import { runStage4aQualification } from '../../lib/render/g4/stage-4a-qualification';

const report = runStage4aQualification();
console.log(JSON.stringify(report, null, 2));
