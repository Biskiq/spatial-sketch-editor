#!/usr/bin/env node
/**
 * Canonical discovery for one lane.
 *
 * The expected inventory comes from Vitest's own project resolution, so a file
 * cannot be required by the checker and invisible to the runner (or the other
 * way round). Files are cheap to enumerate (`--filesOnly` does not transform a
 * module); the full case inventory is opt-in because it imports every file, and
 * is used where exact case-ID equivalence is the point.
 *
 * Discovery is independent of sharding: it describes the lane, not a part of it.
 *
 * The fast lane's cases are listed without per-file isolation. Listing only
 * registers cases; it runs none, and every execution still runs isolated, so a
 * collection that diverged from execution fails exact membership instead of
 * passing. On 2026-12-01 the two listings were identical (6,848 cases) and the
 * non-isolated one took 24 s instead of 85 s locally. `--verify-isolation`
 * also lists the lane isolated and fails on any difference; the fresh audit
 * runs it, so the equivalence is re-proven rather than assumed.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SCHEMA_VERSION, repoPath, writeJson } from './evidence.mjs';
import { inventoryDifferences } from './inventory.mjs';

function argument(name) {
	const index = process.argv.indexOf(name);
	return index < 0 ? undefined : process.argv[index + 1];
}

const lane = argument('--lane');
if (!['fast', 'arch', 'heavy', 'cohort', 'tooling', 'complete'].includes(lane ?? '')) {
	console.error('discover: --lane fast|arch|heavy|cohort|tooling|complete is required');
	process.exit(2);
}
const cases = process.argv.includes('--cases');
const output =
	argument('--out') ?? join('.harness/evidence', `discover.${lane}${cases ? '.cases' : ''}.json`);
const filesOutput = argument('--files-out');
const verifyIsolation = process.argv.includes('--verify-isolation');
/** Lanes whose case listing runs without per-file isolation. */
const NON_ISOLATED_LISTING = new Set(['fast']);

function list({ isolated }) {
	const directory = mkdtempSync(join(tmpdir(), 'biskiq-discover-'));
	const report = join(directory, 'list.json');
	const command = [
		join(process.cwd(), 'node_modules/vitest/vitest.mjs'),
		'list',
		// `complete` is the default config: every project and every lane. The
		// cohort has its own root and config.
		...(lane === 'complete'
			? []
			: lane === 'cohort'
				? ['--config', 'apps/editor/vitest.cohort.config.ts']
				: lane === 'tooling'
					? ['--config', 'apps/editor/vitest.tooling.config.ts']
					: ['--mode', lane]),
		...(cases ? [] : ['--filesOnly']),
		...(cases && !isolated && NON_ISOLATED_LISTING.has(lane) ? ['--no-isolate'] : []),
		'--json',
		report,
	];
	console.log(`discover: ${command.join(' ')}`);
	const result = spawnSync(process.execPath, command, { stdio: 'inherit' });
	if (result.error || result.status !== 0) {
		rmSync(directory, { recursive: true, force: true });
		console.error(
			`discover: vitest list failed (${result.error?.message ?? `exit ${result.status}`})`,
		);
		process.exit(result.status && result.status !== 0 ? result.status : 1);
	}

	let entries;
	try {
		entries = JSON.parse(readFileSync(report, 'utf8'));
	} catch (error) {
		rmSync(directory, { recursive: true, force: true });
		console.error(`discover: unreadable list report (${error.message})`);
		process.exit(1);
	}
	if (!Array.isArray(entries) || entries.length === 0) {
		rmSync(directory, { recursive: true, force: true });
		console.error('discover: the list report is not a nonempty array');
		process.exit(1);
	}

	const files = new Map();
	const caseEntries = [];
	for (const entry of entries) {
		if (
			entry === null ||
			typeof entry !== 'object' ||
			typeof entry.file !== 'string' ||
			entry.file.length === 0 ||
			(cases && (typeof entry.name !== 'string' || entry.name.length === 0))
		) {
			rmSync(directory, { recursive: true, force: true });
			console.error('discover: a list entry has no file or case name');
			process.exit(1);
		}
		const path = repoPath(entry.file);
		// A flat config has no Vitest projects. Its lane is the project, so the
		// identity still names the runner that produced the inventory.
		const project =
			typeof entry.projectName === 'string' && entry.projectName.length > 0
				? entry.projectName
				: lane;
		files.set(`${project}\0${path}`, { path, project });
		if (cases)
			caseEntries.push({
				path,
				project,
				name: entry.name,
				id: `${path}::${entry.name}`,
			});
	}
	rmSync(directory, { recursive: true, force: true });
	return {
		schemaVersion: SCHEMA_VERSION,
		lane,
		kind: cases ? 'cases' : 'files',
		head: process.env.GITHUB_SHA ?? null,
		generatedAt: new Date().toISOString(),
		files: [...files.values()].sort(
			(a, b) => a.path.localeCompare(b.path) || a.project.localeCompare(b.project),
		),
		...(cases
			? {
					cases: caseEntries.sort(
						(a, b) => a.path.localeCompare(b.path) || a.name.localeCompare(b.name),
					),
				}
			: {}),
	};
}

const value = list({ isolated: false });
if (verifyIsolation && cases && NON_ISOLATED_LISTING.has(lane)) {
	const differences = inventoryDifferences(value, list({ isolated: true }));
	if (differences.length > 0) {
		console.error(`discover: the ${lane} listing differs from the isolated listing:`);
		for (const difference of differences) console.error(`  ${difference}`);
		process.exit(1);
	}
	console.log(`discover: ${lane} listing equals the isolated listing`);
}
writeJson(output, value);
if (cases && filesOutput) {
	// The same listing proves both the file and the case inventory: write the
	// files-only sibling instead of collecting the lane a second time.
	writeJson(filesOutput, { ...value, kind: 'files', cases: undefined });
}
console.log(
	`discover: ${value.files.length} files${cases ? `, ${value.cases.length} cases` : ''} -> ${output}`,
);
