/**
 * Gate for commit-message attribution.
 *
 *   node tools/agents/check-commits.mjs <base> [head]   # a pull request range
 *   node tools/agents/check-commits.mjs                 # the last 100 commits
 *
 * The pull-request range is the binding form: CI passes the tested base, so a
 * landed trailer fails on the change that introduces it and never again.
 */
import { attributionFindings, formatFindings, readMessages } from './commit-trailers.mjs';

const base = process.argv[2];
const head = process.argv[3] ?? 'HEAD';
const findings = attributionFindings(readMessages(base, head, 1));
if (findings.length > 0) {
	console.error(formatFindings(findings));
	process.exitCode = 1;
} else {
	console.log(`commit trailers: ok${base ? ` (${base}..${head})` : ''}`);
}
