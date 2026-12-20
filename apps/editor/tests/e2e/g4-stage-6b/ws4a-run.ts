/**
 * Reproduction entry point for G4 Stage 6b WS4a lifecycle qualification.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b/ws4a-run.ts [output-dir]
 *
 * Default output directory: docs/qa/g4-stage-6b/evidence/ws4a
 */
import { resolve } from 'node:path';
import { runStage6bWs4aQualification } from '../../lib/render/g4/stage-6b-ws4a-qualification';

const outDir = resolve(process.cwd(), process.argv[2] ?? 'docs/qa/g4-stage-6b/evidence/ws4a');
const report = await runStage6bWs4aQualification(outDir);
console.log(JSON.stringify(report.summary, null, 2));
console.log(`wrote ${outDir}/ws4a-qualification.json`);
