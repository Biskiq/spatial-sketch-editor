/**
 * Gate for commit-message attribution.
 *
 *   node tools/agents/check-commits.mjs <base> [head]   # a pull request range
 *   node tools/agents/check-commits.mjs                 # the last 100 commits
 *
 * The pull-request range is the binding form: CI passes the tested base, so a
 * landed trailer fails on the change that introduces it and never again. A range
 * that cannot be read fails, because "no commits found" and "no trailers found"
 * must not be the same answer.
 */
import {
	attributionFindings,
	CommitRangeError,
	formatFindings,
	readMessages,
} from './commit-trailers.mjs';

try {
	const base = process.argv[2] ?? '';
	const head = process.argv[3] ?? 'HEAD';
	const findings = attributionFindings(readMessages({ base, head }));
	if (findings.length > 0) {
		console.error(formatFindings(findings));
		process.exitCode = 1;
	} else {
		console.log(`commit trailers: ok${base ? ` (${base}..${head})` : ''}`);
	}
} catch (error) {
	if (!(error instanceof CommitRangeError)) throw error;
	console.error(`commit trailers: ${error.message}`);
	process.exitCode = 1;
}
