/**
 * Reproduction entry point for G4 Stage 6b WS3 production-path evidence.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b/ws3-evidence.ts
 *
 * Writes `docs/qa/g4-stage-6b/evidence/ws3-production-path.json` and prints a summary.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { runStage6bWs3Evidence } from '../../lib/render/g4/stage-6b-ws3-evidence';

const outDir = resolve(process.cwd(), process.argv[2] ?? 'docs/qa/g4-stage-6b/evidence');
await mkdir(outDir, { recursive: true });
const report = await runStage6bWs3Evidence();
const outPath = resolve(outDir, 'ws3-production-path.json');
await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
console.log(`wrote ${outPath}`);
