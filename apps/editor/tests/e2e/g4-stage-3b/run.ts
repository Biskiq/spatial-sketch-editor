/**
 * Reproduction entry point for G4 Stage 3b measured qualification.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-3b/run.ts
 */
import { runStage3bQualification } from '../../lib/render/g4/stage-3b-qualification';

const report = await runStage3bQualification();
console.log(JSON.stringify(report, null, 2));
