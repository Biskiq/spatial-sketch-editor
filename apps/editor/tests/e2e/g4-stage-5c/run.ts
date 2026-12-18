/**
 * Reproduction entry point for G4 Stage 5c combined adaptive replay qualification.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-5c/run.ts
 */
import { runStage5cQualification } from '../../lib/render/g4/stage-5c-qualification';

const report = await runStage5cQualification();
console.log(JSON.stringify(report, null, 2));
