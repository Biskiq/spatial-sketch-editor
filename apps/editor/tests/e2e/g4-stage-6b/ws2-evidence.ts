/**
 * Reproduction entry point for G4 Stage 6b WS2 production-path evidence.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b/ws2-evidence.ts
 *
 * Writes `docs/qa/g4-stage-6b/evidence/ws2-navigation-illumination.json` and prints a summary.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { runStage6bWs2Evidence } from '../../lib/render/g4/stage-6b-ws2-evidence';

const outDir = resolve(process.cwd(), process.argv[2] ?? 'docs/qa/g4-stage-6b/evidence');
await mkdir(outDir, { recursive: true });
const report = await runStage6bWs2Evidence();
const outPath = resolve(outDir, 'ws2-navigation-illumination.json');
await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
console.log(`wrote ${outPath}`);
