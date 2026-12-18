/**
 * Reproduction entry point for G4 Stage 5b measured adaptive exchange qualification.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-5b/run.ts
 */
import { runStage5bQualification } from '../../lib/render/g4/stage-5b-qualification';

const report = await runStage5bQualification();
console.log(JSON.stringify(report, null, 2));
