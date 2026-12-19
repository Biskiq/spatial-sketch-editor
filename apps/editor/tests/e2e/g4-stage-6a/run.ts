/**
 * Reproduction entry point for G4 Stage 6a production integration evidence.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6a/run.ts
 *
 * Writes `docs/qa/g4-stage-6a/stage-6a-evidence.json` and
 * `docs/qa/g4-stage-6a/floor-caustic-sheet.png`, and prints the report.
 */
import { resolve } from 'node:path';
import { runStage6aQualification } from '../../lib/render/g4/stage-6a-qualification';

const outDir = resolve(process.cwd(), process.argv[2] ?? 'docs/qa/g4-stage-6a');
const report = await runStage6aQualification(outDir);
console.log(JSON.stringify(report, null, 2));
