#!/usr/bin/env node
/**
 * Run the suites of one matrix job.
 *
 * A pull request runs every suite in the group and reports the first failure,
 * so one broken suite cannot hide the state of the others. A merge group cancels
 * its siblings on the first hard failure: the batch cannot merge anyway, and
 * holding the queue for work that will be discarded buys nothing.
 */
import { spawnSync } from 'node:child_process';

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
const filesFrom = argument('--files-from');

let failed = 0;
for (const suite of suites) {
	const command = [
		process.execPath,
		'tools/harness/run-suite.mjs',
		'--suite',
		suite,
		...(filesFrom ? ['--files-from', filesFrom] : []),
	];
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
