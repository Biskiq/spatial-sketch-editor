#!/usr/bin/env node
/**
 * Build the T2.3 replay fixture from the measured historical window.
 *
 * This is a developer/evidence tool, not part of the gate. It reads the public
 * Actions API with `gh`, extracts the classifier's changed paths from each
 * prepare log and the failed test file names from failed job logs, and writes a
 * deterministic offline fixture. The fixture is what the tests replay.
 *
 *   node tools/verify/fetch-historical.mjs --out tools/verify/fixtures/historical.json
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const REPO = process.env.GITHUB_REPOSITORY ?? 'Biskiq/spatial-sketch-editor';
const ROOT = process.cwd();

const GROUPS = [
	46386131228, 46383204142, 46376137954, 46345221920, 46343654435, 46320695259, 46320646389,
	46292422641, 46291187860, 46247449375, 46242065611, 46240991355, 46240279998, 46235271831,
	46208122146, 46201180093, 46197463621, 46193342900,
];

const PACKAGE_PREFIX = {
	'@portfolio/editor': 'apps/editor/',
	'@biskiq/api': 'apps/api/',
	'@portfolio/layout-core': 'packages/layout-core/',
	'@portfolio/project-model': 'packages/project-model/',
	'@portfolio/camera-core': 'packages/camera-core/',
	'@portfolio/geometry-core': 'packages/geometry-core/',
	'layout-core': 'packages/layout-core/',
	'project-model': 'packages/project-model/',
	'camera-core': 'packages/camera-core/',
	'geometry-core': 'packages/geometry-core/',
};

function gh(path) {
	return execFileSync('gh', ['api', path], {
		encoding: 'utf8',
		maxBuffer: 256 * 1024 * 1024,
	});
}

function ghLog(jobId) {
	return execFileSync(
		'gh',
		['api', `repos/${REPO}/actions/jobs/${jobId}/logs`, '--allow-escape-sequences'],
		{
			encoding: 'utf8',
			maxBuffer: 256 * 1024 * 1024,
		},
	);
}

function stripLog(text) {
	return (
		text
			// `gh --allow-escape-sequences` leaves ANSI as literal \u001b sequences;
			// real terminal logs use the control character.
			.replace(/\\u001b\[[0-9;]*m/g, '')
			.replace(/\u001b\[[0-9;]*m/g, '')
			.split('\n')
			.map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, ''))
			.join('\n')
	);
}

/** Find the first top-level JSON object after `"profile"` in a prepare log. */
function extractPlan(text) {
	const clean = stripLog(text);
	const start = clean.indexOf('{\n  "profile"');
	if (start < 0) return null;
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let index = start; index < clean.length; index += 1) {
		const char = clean[index];
		if (inString) {
			if (escaped) escaped = false;
			else if (char === '\\') escaped = true;
			else if (char === '"') inString = false;
			continue;
		}
		if (char === '"') inString = true;
		else if (char === '{') depth += 1;
		else if (char === '}') {
			depth -= 1;
			if (depth === 0) {
				try {
					return JSON.parse(clean.slice(start, index + 1));
				} catch {
					return null;
				}
			}
		}
	}
	return null;
}

function normalizeTest(packageName, path) {
	const prefix = PACKAGE_PREFIX[packageName];
	if (!prefix) return null;
	const cleaned = path.replace(/^\.\//, '');
	if (cleaned.startsWith('apps/') || cleaned.startsWith('packages/')) return cleaned;
	return `${prefix}${cleaned}`;
}

function failingTests(log) {
	const clean = stripLog(log);
	const tests = new Set();
	for (const match of clean.matchAll(/FAIL\s+(\S+)\s+(\S+\.(?:test|spec)\.(?:ts|tsx|mjs|js))/g)) {
		const path = normalizeTest(match[1], match[2]);
		if (path) tests.add(path);
	}
	for (const match of clean.matchAll(
		/❯\s+(\S+)\s+(\S+\.(?:test|spec)\.(?:ts|tsx|mjs|js))\s+\(\d+ tests? \|/g,
	)) {
		const path = normalizeTest(match[1], match[2]);
		if (path) tests.add(path);
	}
	return [...tests].sort();
}

function changesFromPlan(plan) {
	return (plan?.changes ?? [])
		.map((change) => ({ status: 'M', path: change.path }))
		.sort((a, b) => a.path.localeCompare(b.path));
}

function runEvidence(runId) {
	const run = JSON.parse(gh(`repos/${REPO}/actions/runs/${runId}`));
	const jobs = JSON.parse(gh(`repos/${REPO}/actions/runs/${runId}/jobs?per_page=100`)).jobs ?? [];
	const prepare = jobs.find((job) => /classify and check static changes/.test(job.name));
	let plan = null;
	if (prepare) {
		try {
			plan = extractPlan(ghLog(prepare.id));
		} catch {
			plan = null;
		}
	}
	const tests = new Set();
	for (const job of jobs) {
		if (job.conclusion !== 'failure') continue;
		if (/merge gate|classify and check static changes/.test(job.name)) continue;
		try {
			for (const test of failingTests(ghLog(job.id))) tests.add(test);
		} catch {
			// A log that has expired is not a failing file; the fixture records
			// the attempt but not an invented test.
		}
	}
	return {
		runId,
		event: run.event,
		headSha: run.head_sha,
		baseSha: plan?.base ?? run.pull_requests?.[0]?.base?.sha ?? null,
		changed: changesFromPlan(plan),
		failingTests: [...tests].sort(),
	};
}

const failed = readFileSync(join(ROOT, '.harness/verify/failed-runs.tsv'), 'utf8')
	.trim()
	.split('\n')
	.map((line) => line.split('\t'))
	.filter(
		([, , event, conclusion, createdAt]) =>
			event === 'pull_request' &&
			conclusion === 'failure' &&
			createdAt >= '2026-11-28T21:41' &&
			createdAt <= '2026-11-30T09:03',
	)
	.slice(0, 23)
	.map(([runId]) => Number(runId));

const red = failed.map(runEvidence);
// The sample's 24th red attempt is the one-shot manual startup failure. It has
// no classifier plan, so it is represented by an empty delta and must force
// Full.
red.push({
	runId: null,
	event: 'workflow_dispatch',
	headSha: null,
	baseSha: null,
	changed: [],
	failingTests: [],
	note: 'manual startup failure; empty delta must force Full',
});

const groups = GROUPS.map(runEvidence);
const fixture = {
	schemaVersion: 1,
	kind: 'historical-replay',
	repository: REPO,
	window: { from: '2026-11-28T21:41:54Z', to: '2026-11-30T09:03:07Z' },
	red,
	groups,
	notes: [
		'23 failed pull_request attempts plus the manual startup failure make the measured 24.',
		'The 18 groups are the successful merge groups in the paired table of measurements.md.',
		'failingTests are extracted from the FAIL lines of failed job logs; static-only failures have none.',
		'Replay uses the current tree graph and the historical changed paths, not a historical checkout.',
	],
};

const out =
	process.argv[process.argv.indexOf('--out') + 1] ?? 'tools/verify/fixtures/historical.json';
mkdirSync(dirname(join(ROOT, out)), { recursive: true });
writeFileSync(join(ROOT, out), `${JSON.stringify(fixture, null, 2)}\n`);
console.log(
	`historical: ${red.length} red attempts (${red.reduce((sum, row) => sum + row.failingTests.length, 0)} failing test files), ` +
		`${groups.length} groups, ${groups.reduce((sum, row) => sum + row.changed.length, 0)} group changed paths`,
);
