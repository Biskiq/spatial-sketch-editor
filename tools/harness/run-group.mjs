#!/usr/bin/env node
/**
 * Run the suites of one matrix job.
 *
 * A pull request runs every suite in the group and reports the first failure,
 * so one broken suite cannot hide the state of the others. A merge group cancels
 * its siblings on the first hard failure: the batch cannot merge anyway, and
 * holding the queue for work that will be discarded buys nothing.
 *
 * `--parallel 1` runs the suites concurrently and prints each suite's output as
 * one block when it finishes. An ordinary diagnostic push uses it: its suites
 * are independent, each writes only its own evidence files, and one runner
 * finishing them together costs less than a job per suite.
 */
import { spawn, spawnSync } from 'node:child_process';

function argument(name) {
	const index = process.argv.indexOf(name);
	return index < 0 ? undefined : process.argv[index + 1];
}

const suites = (argument('--suites') ?? '').split('|').filter(Boolean);
if (suites.length === 0) {
	console.error('run-group: --suites "a|b" is required');
	process.exit(2);
}
const failFast = argument('--fail-fast') === '1';
const parallel = argument('--parallel') === '1';
const filesFrom = argument('--files-from');
if (parallel && failFast) {
	console.error('run-group: --parallel and --fail-fast are exclusive');
	process.exit(2);
}

const commandFor = (suite) => [
	process.execPath,
	'tools/harness/run-suite.mjs',
	'--suite',
	suite,
	...(filesFrom ? ['--files-from', filesFrom] : []),
];

/** One suite's exit status and its combined output, captured in order. */
function runCaptured(suite) {
	return new Promise((resolve) => {
		const [command, ...args] = commandFor(suite);
		const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
		const chunks = [];
		child.stdout.on('data', (chunk) => chunks.push(chunk));
		child.stderr.on('data', (chunk) => chunks.push(chunk));
		child.on('error', (error) => resolve({ status: 1, output: `${error.message}\n` }));
		child.on('close', (status) => resolve({ status, output: Buffer.concat(chunks).toString() }));
	});
}

if (parallel) {
	const started = Date.now();
	const results = await Promise.all(
		suites.map(async (suite) => {
			const result = await runCaptured(suite);
			const seconds = ((Date.now() - started) / 1000).toFixed(0);
			process.stdout.write(`::group::${suite} (exit ${result.status ?? 1}, ${seconds}s)\n`);
			process.stdout.write(result.output);
			process.stdout.write('::endgroup::\n');
			return { suite, status: result.status };
		}),
	);
	const failures = results.filter((result) => result.status !== 0);
	for (const failure of failures) {
		console.error(`run-group: ${failure.suite} failed (exit ${failure.status ?? 1})`);
	}
	if (failures.length > 0) {
		console.error(`run-group: ${failures.length} of ${suites.length} suites failed`);
		process.exit(1);
	}
	console.log(`run-group: ${suites.length} suites passed`);
	process.exit(0);
}

let failed = 0;
for (const suite of suites) {
	const command = commandFor(suite);
	const result = spawnSync(command[0], command.slice(1), { stdio: 'inherit' });
	if (result.status === 0) continue;
	failed += 1;
	console.error(`run-group: ${suite} failed (exit ${result.status ?? 1})`);
	if (failFast) {
		console.error(
			`run-group: merge group cancels ${suites.length - suites.indexOf(suite) - 1} remaining suites`,
		);
		break;
	}
}
if (failed > 0) {
	console.error(`run-group: ${failed} of ${suites.length} suites failed`);
	process.exit(1);
}
console.log(`run-group: ${suites.length} suites passed`);
