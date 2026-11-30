#!/usr/bin/env node
/**
 * Fold suite manifests into the per-file history the shard planner reads.
 *
 * This is the only place history comes from: S1's own per-file timing, never a
 * guess. A file absent from history is cold and gets its lane's cohort median.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeJson } from './evidence.mjs';

const directory = process.env.EVIDENCE_DIR ?? '.harness/evidence';
const output =
	process.argv.find((_value, index) => index > 1 && process.argv[index - 1] === '--out') ??
	'tools/harness/shard-history.json';
const LANES = {
	'npm run test:fast': 'fast',
	'npm run test:arch': 'arch',
	'npm run test:heavy': 'heavy',
	'npm run test:cohort': 'cohort',
};

const lanes = {};
const sources = [];
for (const name of readdirSync(directory).filter((entry) => entry.endsWith('.manifest.json'))) {
	const manifest = JSON.parse(readFileSync(join(directory, name), 'utf8'));
	const lane = LANES[manifest.suite];
	if (!lane || manifest.kind !== 'vitest') continue;
	sources.push(name);
	lanes[lane] ??= {};
	for (const file of manifest.files) {
		const seconds = Number(file.fileMs) / 1000;
		if (!Number.isFinite(seconds) || seconds <= 0) continue;
		// A file measured more than once keeps its slowest observation: shard
		// balance should not be optimistic about a flaky expensive file.
		lanes[lane][file.path] = Math.max(lanes[lane][file.path] ?? 0, Number(seconds.toFixed(3)));
	}
}
if (sources.length === 0) {
	console.error(`history: no suite manifests in ${directory}`);
	process.exit(2);
}
for (const lane of Object.keys(lanes)) {
	const sorted = Object.fromEntries(
		Object.entries(lanes[lane]).sort(([a], [b]) => a.localeCompare(b)),
	);
	lanes[lane] = sorted;
}
writeJson(output, {
	schemaVersion: 1,
	generatedAt: new Date().toISOString(),
	source: sources.sort(),
	lanes,
});
const total = Object.values(lanes).reduce((sum, files) => sum + Object.keys(files).length, 0);
console.log(`history: ${total} files across ${Object.keys(lanes).length} lanes -> ${output}`);
