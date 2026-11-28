#!/usr/bin/env node
/**
 * Probe inputs from the retained 1K glTF sets (pinned @gltf-transform/cli):
 *
 *   node prepare.mjs <retention>/acquisition
 *
 * - `<slug>/probe-source.glb`  `gltf-transform copy` (byte-identical to the retained files)
 * - `<slug>/budget-trial.glb`  `gltf-transform optimize --compress meshopt
 *                              --texture-compress webp --texture-size 512` (size check only;
 *                              production derivation belongs to normalize-asset.sh in D8c.2)
 *
 * Then run `../derive.mjs` (D8C_RETENTION=<retention>/acquisition) for probe-stripped.glb.
 */
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.argv[2];
if (!ROOT) throw new Error('usage: prepare.mjs <retention>/acquisition');
// The pinned CLI, wherever npm hoisted it (apps/editor or the workspace root).
let dir = dirname(fileURLToPath(import.meta.url));
while (!existsSync(join(dir, 'node_modules/.bin/gltf-transform'))) {
	if (dirname(dir) === dir) throw new Error('@gltf-transform/cli is not installed');
	dir = dirname(dir);
}
const CLI = join(dir, 'node_modules/.bin/gltf-transform');
const run = (args) => execFileSync(CLI, args, { stdio: 'ignore' });
const SLUGS = ['hanging_industrial_lamp', 'modern_ceiling_lamp_01', 'lantern_chandelier_01', 'industrial_wall_sconce'];
for (const slug of SLUGS) {
	const gltf = join(ROOT, slug, '1k', `${slug}_1k.gltf`);
	run(['copy', gltf, join(ROOT, slug, 'probe-source.glb')]);
	const trial = join(ROOT, slug, 'budget-trial.glb');
	run(['optimize', gltf, trial, '--compress', 'meshopt', '--texture-compress', 'webp', '--texture-size', '512']);
	console.log(`${slug}: probe-source.glb ${statSync(join(ROOT, slug, 'probe-source.glb')).size} B, budget-trial.glb ${statSync(trial).size} B`);
}
