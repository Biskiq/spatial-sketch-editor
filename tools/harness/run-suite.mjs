#!/usr/bin/env node
/**
 * Run one suite from the merge-gate contract, prove it collected tests, and
 * keep the evidence.
 *
 * A Vitest suite writes its JSON report and a derived manifest: exact case IDs,
 * per-file body/collect-and-environment seconds, and skip/todo counts. The
 * report is kept even when the suite fails, so a failure can be inspected
 * without a rerun. Command suites prove their result with the exit status; the
 * DB-backed TAP lane additionally proves its totals and refuses any skip.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { mainBlobs } from '../verify/context.mjs';
import { loadManifest } from '../verify/manifest.mjs';
import { runnerInfo } from '../verify/snapshot.mjs';
import {
	evidenceName,
	manifestForCommand,
	manifestForTap,
	manifestFromReport,
	writeJson,
} from './evidence.mjs';
import { suiteFor } from './suites.mjs';

function argument(name) {
	const index = process.argv.indexOf(name);
	return index < 0 ? undefined : process.argv[index + 1];
}

const name = argument('--suite');
if (!name) {
	console.error('run-suite: --suite <name> is required');
	process.exit(2);
}
let suite;
try {
	suite = suiteFor(name);
} catch (error) {
	console.error(`run-suite: ${error.message}`);
	process.exit(2);
}

const evidenceDirectory = process.env.EVIDENCE_DIR ?? '.harness/evidence';
mkdirSync(evidenceDirectory, { recursive: true });
const shard = process.env.MATRIX_SHARD || undefined;
const base = evidenceName(suite.slug, shard);
// Absolute, because a suite with its own Vitest root would resolve a relative
// output path under that root instead of the repository evidence directory.
const reportPath = resolve(evidenceDirectory, `${base}.report.json`);
const diagnosticsPath = resolve(evidenceDirectory, `${base}.diagnostics.json`);
const manifestPath = join(evidenceDirectory, `${base}.manifest.json`);
function mergeGroupSourceHead() {
	if (process.env.GITHUB_EVENT_NAME !== 'merge_group' || !process.env.GITHUB_EVENT_PATH)
		return null;
	try {
		const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
		const base = event.merge_group?.base_sha;
		if (!base) return null;
		const parents = execFileSync('git', ['rev-list', '--parents', '-n1', 'HEAD'], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		})
			.trim()
			.split(/\s+/)
			.slice(1);
		if (!parents.includes(base)) return null;
		return parents.find((parent) => parent !== base) ?? null;
	} catch {
		// The workflow event is the authority for a synthetic group parent. A
		// missing event leaves the source identity absent rather than guessing.
		return null;
	}
}

const configuredSourceHead = process.env.SOURCE_HEAD || null;
const sourceHead = mergeGroupSourceHead() ?? configuredSourceHead ?? process.env.GITHUB_SHA ?? null;
const executionHead = process.env.GITHUB_SHA ?? null;
const producer = {
	repository: process.env.GITHUB_REPOSITORY ?? 'local/repository',
	workflow: process.env.GITHUB_WORKFLOW ?? 'Merge gate',
	workflowPath: '.github/workflows/merge-gate.yml',
	event: process.env.GITHUB_EVENT_NAME ?? null,
	runId: process.env.GITHUB_RUN_ID ? Number(process.env.GITHUB_RUN_ID) : null,
	attempt: process.env.GITHUB_RUN_ATTEMPT ? Number(process.env.GITHUB_RUN_ATTEMPT) : 1,
	job: process.env.GITHUB_JOB ?? null,
	sourceHead,
	executionHead,
	headSha: sourceHead,
	sourceRepository: process.env.GITHUB_REPOSITORY ?? null,
	headRepository: process.env.GITHUB_REPOSITORY ?? null,
	headBranch: process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || null,
	runner: runnerInfo(),
};
let executionInputs = null;
if (executionHead) {
	try {
		executionInputs = mainBlobs(process.cwd(), loadManifest(process.cwd()));
	} catch {
		// A missing declaration or main ref leaves the required input absent; the
		// admitting verifier refuses rather than reconstructing it elsewhere.
		executionInputs = null;
	}
}
const meta = {
	suite: suite.name,
	slug: suite.slug,
	shard,
	event: process.env.EVENT_NAME ?? process.env.GITHUB_EVENT_NAME ?? null,
	head: executionHead,
	runId: process.env.GITHUB_RUN_ID ?? null,
	producer,
	executionInputs,
	startedAt: new Date().toISOString(),
};

/** Files chosen by the duration-balanced planner (a JSON array of path filters). */
function plannedFiles() {
	const path = argument('--files-from');
	if (!path) return undefined;
	try {
		const value = JSON.parse(readFileSync(path, 'utf8'));
		if (!Array.isArray(value.files) || value.files.some((file) => typeof file !== 'string')) {
			throw new Error('files is not a string array');
		}
		return value.files;
	} catch (error) {
		console.error(`run-suite: unreadable --files-from ${path}: ${error.message}`);
		process.exit(2);
	}
}

const planned = plannedFiles();
const workers = argument('--workers');
if (workers !== undefined && !(Number(workers) >= 1)) {
	console.error('run-suite: --workers must be a positive integer');
	process.exit(2);
}
const started = Date.now();
let result;

if (suite.kind === 'vitest') {
	const command = [
		...suite.args,
		...(planned ?? []),
		...(shard && !planned ? [`--shard=${shard}`] : []),
		...(workers ? [`--maxWorkers=${workers}`] : []),
		'--reporter=default',
		'--reporter=json',
		`--outputFile.json=${reportPath}`,
		`--reporter=${resolve('tools/harness/diagnostic-reporter.mjs')}`,
	];
	console.log(`run-suite: ${command.join(' ')}`);
	result = spawnSync(command[0], command.slice(1), {
		cwd: suite.cwd ? join(process.cwd(), suite.cwd) : process.cwd(),
		stdio: 'inherit',
		env: { ...process.env, HARNESS_DIAGNOSTICS_OUT: diagnosticsPath },
	});
	meta.durationMs = Date.now() - started;
	if (result.error) {
		console.error(`run-suite: ${result.error.message}`);
		process.exit(1);
	}

	let manifest;
	try {
		const report = JSON.parse(readFileSync(reportPath, 'utf8'));
		let diagnostics = {};
		try {
			diagnostics = JSON.parse(readFileSync(diagnosticsPath, 'utf8'));
		} catch {
			// Older Vitest or an interrupted run: fall back to the file window.
		}
		manifest = manifestFromReport(report, meta, undefined, diagnostics);
	} catch (error) {
		console.error(`run-suite: ${name} wrote no readable JSON report (${error.message})`);
		process.exit(result.status && result.status !== 0 ? result.status : 1);
	}
	writeJson(manifestPath, manifest);
	console.log(
		`run-suite: ${name} collected ${manifest.counts.files} files, ${manifest.counts.cases} cases` +
			` (${manifest.counts.passed} passed, ${manifest.counts.skipped} skipped, ${manifest.counts.todo} todo)`,
	);
	if (manifest.counts.files === 0 || manifest.counts.cases === 0) {
		console.error(
			`run-suite: ${name} collected ${manifest.counts.files} test files and ${manifest.counts.cases} tests`,
		);
		process.exit(result.status && result.status !== 0 ? result.status : 1);
	}
	if (result.status !== 0) process.exit(result.status ?? 1);
	if (manifest.counts.skipped > 0 || manifest.counts.todo > 0) {
		console.error(
			`run-suite: ${name} reported ${manifest.counts.skipped} skipped and ${manifest.counts.todo} todo cases`,
		);
		process.exit(1);
	}
} else if (suite.kind === 'tap') {
	// node:test writes TAP on stdout when the reporter is selected; keep the
	// totals as evidence and refuse a skip rather than treating it as green.
	const tapPath = join(evidenceDirectory, `${base}.tap`);
	const command = ['npm', 'run', suite.script];
	console.log(`run-suite: ${command.join(' ')}`);
	const nodeOptions = [process.env.NODE_OPTIONS, '--test-reporter=tap'].filter(Boolean).join(' ');
	result = spawnSync(command[0], command.slice(1), {
		cwd: process.cwd(),
		encoding: 'utf8',
		env: { ...process.env, NODE_OPTIONS: nodeOptions, CI: process.env.CI ?? '1' },
	});
	meta.durationMs = Date.now() - started;
	const text = `${result.stdout ?? ''}${result.stderr ?? ''}`;
	writeFileSync(tapPath, text);
	process.stdout.write(result.stdout ?? '');
	process.stderr.write(result.stderr ?? '');
	if (result.error) {
		console.error(`run-suite: ${result.error.message}`);
		process.exit(1);
	}
	const manifest = manifestForTap({ ...meta, exitCode: result.status ?? 1 }, result.stdout ?? '');
	writeJson(manifestPath, manifest);
	if (!manifest.tap.parsed) {
		console.error(
			`run-suite: ${name} emitted an incomplete TAP summary (${manifest.tap.problems.join('; ')})`,
		);
		process.exit(1);
	}
	console.log(
		`run-suite: ${name} TAP ${manifest.counts.cases} tests, ${manifest.counts.passed} passed, ` +
			`${manifest.counts.failed} failed, ${manifest.counts.skipped} skipped, ${manifest.counts.todo} todo`,
	);
	if (result.status !== 0) process.exit(result.status ?? 1);
	if (
		manifest.counts.failed > 0 ||
		manifest.counts.skipped > 0 ||
		manifest.counts.todo > 0 ||
		manifest.tap.cancelled > 0
	) {
		console.error(`run-suite: ${name} did not report a clean, skip-free TAP run`);
		process.exit(1);
	}
	if (manifest.counts.cases === 0 || manifest.counts.passed !== manifest.counts.cases) {
		console.error(
			`run-suite: ${name} reported ${manifest.counts.passed} passed of zero-or-more tests`,
		);
		process.exit(1);
	}
} else {
	const command = ['npm', 'run', suite.script];
	console.log(`run-suite: ${command.join(' ')}`);
	result = spawnSync(command[0], command.slice(1), {
		cwd: suite.cwd ? join(process.cwd(), suite.cwd) : process.cwd(),
		stdio: 'inherit',
	});
	meta.durationMs = Date.now() - started;
	if (result.error) {
		console.error(`run-suite: ${result.error.message}`);
		process.exit(1);
	}
	writeJson(manifestPath, manifestForCommand({ ...meta, exitCode: result.status ?? 1 }));
	if (result.status !== 0) process.exit(result.status ?? 1);
}
