/**
 * Reproduction entry point for G4 Stage 2c measured qualification.
 *
 * Run from the repository root:
 *   npx vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-2c/run.ts
 *
 * Spawns the isolated worker probe in its own OS process and combines its
 * heap/latency/waste measurements with the deterministic qualification report.
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStage2cQualification } from '../../lib/render/g4/stage-2c-qualification';

const here = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = resolve(here, '../../../../..');
const viteNode = resolve(repoRoot, 'node_modules/.bin/vite-node');
const probePath = resolve(here, 'worker-probe.ts');
const probe = spawnSync(
	viteNode,
	['--config', 'apps/editor/vitest.config.ts', probePath],
	{
		cwd: repoRoot,
		encoding: 'utf8',
		env: { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS ?? '' },
	},
);
if (probe.status !== 0) {
	console.error(probe.stderr);
	console.error(probe.stdout);
	throw new Error(`Stage 2c isolated worker probe failed with status ${String(probe.status)}`);
}
const marker = 'G4_STAGE_2C_PROBE ';
const line = probe.stdout
	.split('\n')
	.reverse()
	.find((entry) => entry.startsWith(marker));
if (!line) throw new Error('Stage 2c isolated worker probe produced no report line.');
const workerProbe = JSON.parse(line.slice(marker.length)) as unknown;
const qualification = await runStage2cQualification();
console.log(JSON.stringify({ qualification, workerProbe }, null, 2));
