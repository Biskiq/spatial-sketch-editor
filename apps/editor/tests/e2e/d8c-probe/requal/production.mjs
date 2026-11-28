#!/usr/bin/env node
/**
 * D8c.2 production comparison.
 *
 *   node production.mjs <stage-q-dir> <stage-c-dir> <stage-p-dir>
 *
 * Stage Q renders the exact production GLBs with the qualified configurations.
 * Its hanging pairs are Stage C's `hanging` finalist; its lantern pairs are Stage
 * P's `graph` finalist. This compares the verdict-bearing quantities — surface
 * white share, receiver contribution, fixture luminance and the generated
 * mount/emitter audit — plus the pixel fraction that differs by > 2/255. Writes
 * `production-verification.json` into the Stage Q directory.
 *
 * The verdict itself is `production-verdict.mjs`, which fails closed on missing
 * scenarios, missing comparisons, absent audits and non-finite measurements.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng } from './png.mjs';
import { pixelDiff } from './metrics.mjs';
import { assessProduction } from './production-verdict.mjs';

const [qDir, cDir, pDir] = process.argv.slice(2);
if (!qDir || !cDir || !pDir) throw new Error('usage: production.mjs <q-dir> <c-dir> <p-dir>');
const load = (dir) => JSON.parse(readFileSync(join(dir, 'analysis.json'), 'utf8'));
const rowsOf = (dir) =>
	readFileSync(join(dir, 'results.jsonl'), 'utf8')
		.trim()
		.split('\n')
		.filter(Boolean)
		.map(JSON.parse);
const qRuns = rowsOf(qDir);
const qMeasurements = load(qDir);
const references = new Map([
	['C-hanging-base', load(cDir)],
	['P-graph', load(pDir)]
]);
const referenceDirs = new Map([
	['C-hanging-base', cDir],
	['P-graph', pDir]
]);
const png = (dir, key) => decodePng(readFileSync(join(dir, 'png', `${key.replace('@', '__')}.png`)));

const { summary, pairs } = assessProduction({
	runs: qRuns,
	measurements: qMeasurements,
	references,
	pixelDiffFor: ({ id, refId, backend, referenceTag }) =>
		pixelDiff(png(qDir, `${id}@${backend}`), png(referenceDirs.get(referenceTag), `${refId}@${backend}`))
});

writeFileSync(
	join(qDir, 'production-verification.json'),
	`${JSON.stringify({ ...summary, pairs }, null, 1)}\n`
);
const printable = {
	...summary,
	pairs: summary.counts.pairs,
	reasons: summary.reasons.slice(0, 20),
	reasonCount: summary.reasons.length
};
console.log(JSON.stringify(printable, null, 2));
if (!summary.passed) process.exitCode = 1;
