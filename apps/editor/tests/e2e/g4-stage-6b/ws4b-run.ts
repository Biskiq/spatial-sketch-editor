/**
 * Reproduction entry point for G4 Stage 6b WS4b relightable retention qualification.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b/ws4b-run.ts [output-dir]
 *
 * Default output directory: docs/qa/g4-stage-6b/evidence/ws4b
 */
import { resolve } from 'node:path';
import { runStage6bWs4bQualification } from '../../lib/render/g4/stage-6b-ws4b-qualification';

const outDir = resolve(process.cwd(), process.argv[2] ?? 'docs/qa/g4-stage-6b/evidence/ws4b');
const report = await runStage6bWs4bQualification(outDir);
console.log(JSON.stringify(report.summary, null, 2));
console.log(`wrote ${outDir}/ws4b-qualification.json`);
