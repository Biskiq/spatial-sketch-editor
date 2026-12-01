#!/usr/bin/env node
/**
 * Duration-balanced sharding.
 *
 * Vitest's `--shard` splits files by position, which oversubscribes a shard
 * whenever the expensive files happen to line up. This planner assigns the
 * canonical file set longest-first to the least-loaded shard, using per-file
 * history from S1's manifests. A file with no history gets its lane's cohort
 * median, so a cold lane still balances by count.
 *
 * The partition is exact by construction: every canonical file is assigned to
 * exactly one shard and `--verify` re-checks the union.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { repoPath, writeJson } from './evidence.mjs';
import { plannedSubset } from './matrix.mjs';

function argument(name) {
	const index = process.argv.indexOf(name);
	return index < 0 ? undefined : process.argv[index + 1];
}

function fail(message) {
	console.error(`shard: ${message}`);
	process.exit(2);
}

const lane = argument('--lane');
if (!['fast', 'arch', 'heavy'].includes(lane ?? '')) fail('--lane fast|arch|heavy is required');
const total = Number(argument('--total'));
if (!Number.isInteger(total) || total < 1) fail('--total must be a positive integer');
const historyPath = argument('--history') ?? 'tools/harness/shard-history.json';

function canonicalFiles() {
	const directory = mkdtempSync(join(tmpdir(), 'biskiq-shard-'));
	const report = join(directory, 'list.json');
	const result = spawnSync(
		process.execPath,
		[
			join(process.cwd(), 'node_modules/vitest/vitest.mjs'),
			'list',
			'--mode',
			lane,
			'--filesOnly',
			'--json',
			report,
		],
		{ stdio: 'inherit' },
	);
	if (result.status !== 0) {
		rmSync(directory, { recursive: true, force: true });
		fail(`canonical discovery failed (exit ${result.status})`);
	}
	const entries = JSON.parse(readFileSync(report, 'utf8'));
	rmSync(directory, { recursive: true, force: true });
	return [...new Set(entries.map((entry) => repoPath(entry.file)))];
}

function history() {
	try {
		const value = JSON.parse(readFileSync(historyPath, 'utf8'));
		const durations = value?.lanes?.[lane] ?? {};
		const known = Object.entries(durations)
			.filter(([, seconds]) => Number.isFinite(seconds) && seconds > 0)
			.sort((a, b) => a[1] - b[1]);
		const median = known.length === 0 ? 1 : known[Math.floor(known.length / 2)][1];
		return { durations, known: known.length, median };
	} catch {
		return { durations: {}, known: 0, median: 1 };
	}
}

const verify = process.argv.includes('--verify');
// A selected integration plan names a subset of the canonical lane. Every
// shard derives its share from that same subset, and a planned file the lane
// does not collect fails the shard instead of being dropped.
const onlyFilesPath = argument('--only-files');
let files = canonicalFiles();
if (onlyFilesPath) {
	try {
		const integration = JSON.parse(readFileSync(onlyFilesPath, 'utf8'));
		const row = integration?.suites?.['npm run test:fast'];
		if (lane !== 'fast' || row?.scope !== 'files') {
			fail(`${onlyFilesPath} schedules no file subset for the ${lane} lane`);
		}
		files = plannedSubset(files, row.files);
	} catch (error) {
		fail(`unusable --only-files ${onlyFilesPath}: ${error.message}`);
	}
}
const { durations, known, median } = history();

if (verify) {
	const inputs = (argument('--inputs') ?? '').split(',').filter(Boolean);
	if (inputs.length === 0) fail('--verify needs --inputs a,b,c');
	const seen = new Map();
	let assigned = 0;
	for (const input of inputs) {
		const value = JSON.parse(readFileSync(input, 'utf8'));
		for (const file of value.files) {
			if (seen.has(file)) fail(`${file} is in shard ${seen.get(file)} and ${value.index}`);
			seen.set(file, value.index);
			assigned += 1;
		}
	}
	if (seen.size !== files.length || assigned !== files.length) {
		fail(`shards cover ${seen.size}/${files.length} canonical files (${assigned} assignments)`);
	}
	for (const file of files) if (!seen.has(file)) fail(`${file} is in no shard`);
	console.log(`shard: ${files.length} files partitioned exactly across ${inputs.length} shards`);
	process.exit(0);
}

const index = Number(argument('--index'));
if (!Number.isInteger(index) || index < 1 || index > total) fail('--index must be within --total');

const weighted = files
	.map((file) => ({ file, seconds: durations[file] ?? median }))
	.sort((a, b) => b.seconds - a.seconds || a.file.localeCompare(b.file));
const shards = Array.from({ length: total }, (_, i) => ({ index: i + 1, files: [], seconds: 0 }));
for (const entry of weighted) {
	let target = shards[0];
	for (const shard of shards) {
		// Lowest load wins; the earlier shard keeps a tie.
		if (shard.seconds < target.seconds) target = shard;
	}
	target.files.push(entry.file);
	target.seconds += entry.seconds;
}
const mine = shards[index - 1];
const output = argument('--out');
if (output) {
	writeJson(output, {
		lane,
		index,
		total,
		files: mine.files.sort(),
		estimatedMs: Math.round(mine.seconds * 1000),
		history: { known, medianMs: Math.round(median * 1000) },
	});
}
console.log(
	`shard: ${lane} ${index}/${total} ${mine.files.length} files, ~${Math.round(mine.seconds * 1000)} ms` +
		` (history: ${known} files, cold median ${Math.round(median * 1000)} ms)`,
);
for (const file of mine.files.sort()) console.log(file);
