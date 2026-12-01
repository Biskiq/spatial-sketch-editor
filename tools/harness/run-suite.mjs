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
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
	evidenceName,
	manifestForCommand,
	manifestForTap,
	manifestFromReport,
	writeJson,
} from './evidence.mjs';
import { outputTail, reportFailure, tapFailures, vitestFailures } from './failure-summary.mjs';
import { executionInputsFor, producerForExecution } from './producer.mjs';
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
const producer = producerForExecution({ job: process.env.GITHUB_JOB ?? null });
const executionHead = producer.executionHead;
const executionInputs = executionInputsFor();
// The audit declares isolated execution; every other lane uses its own
// configuration. The value is recorded so a certification can require it.
const isolation = process.env.EVIDENCE_ISOLATION === 'isolated' ? 'isolated' : 'lane';
const meta = {
	suite: suite.name,
	slug: suite.slug,
	shard,
	event: process.env.EVENT_NAME ?? process.env.GITHUB_EVENT_NAME ?? null,
	head: executionHead,
	runId: process.env.GITHUB_RUN_ID ?? null,
	producer,
	executionInputs,
	isolation,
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
	const configured = isolation === 'isolated' && suite.auditArgs ? suite.auditArgs : suite.args;
	const command = [
		...configured,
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
	let report = null;
	try {
		report = JSON.parse(readFileSync(reportPath, 'utf8'));
		let diagnostics = {};
		try {
			diagnostics = JSON.parse(readFileSync(diagnosticsPath, 'utf8'));
		} catch {
			// Older Vitest or an interrupted run: fall back to the file window.
		}
		manifest = manifestFromReport(report, meta, undefined, diagnostics);
	} catch (error) {
		console.error(`run-suite: ${name} wrote no readable JSON report (${error.message})`);
		reportFailure(suite, {
			failures: report ? vitestFailures(report) : [],
			tail: `no readable JSON report: ${error.message}`,
			exitCode: result.status,
			shard,
		});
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
	if (result.status !== 0) {
		reportFailure(suite, { failures: vitestFailures(report), exitCode: result.status, shard });
		process.exit(result.status ?? 1);
	}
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
	if (result.status !== 0 || manifest.counts.failed > 0) {
		reportFailure(suite, {
			failures: tapFailures(result.stdout),
			tail: outputTail(text),
			exitCode: result.status,
		});
	}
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
	// Captured so a failure can quote its tail; echoed whole for the log.
	result = spawnSync(command[0], command.slice(1), {
		cwd: suite.cwd ? join(process.cwd(), suite.cwd) : process.cwd(),
		stdio: ['inherit', 'pipe', 'pipe'],
		encoding: 'utf8',
		maxBuffer: 256 * 1024 * 1024,
	});
	process.stdout.write(result.stdout ?? '');
	process.stderr.write(result.stderr ?? '');
	meta.durationMs = Date.now() - started;
	if (result.error) {
		console.error(`run-suite: ${result.error.message}`);
		process.exit(1);
	}
	writeJson(manifestPath, manifestForCommand({ ...meta, exitCode: result.status ?? 1 }));
	if (result.status !== 0) {
		reportFailure(suite, {
			tail: outputTail(`${result.stdout ?? ''}${result.stderr ?? ''}`),
			exitCode: result.status,
		});
		process.exit(result.status ?? 1);
	}
}
