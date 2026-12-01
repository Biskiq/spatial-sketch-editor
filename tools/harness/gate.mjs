#!/usr/bin/env node
/**
 * Fail-closed merge gate.
 *
 * The gate re-derives the job set from the classifier profile and requires a
 * `success` result from every expected job. A missing, skipped, cancelled or
 * failed job fails the gate, as does an unknown event or profile.
 *
 * The evidence checks run in this same job, before the job-level gate, so a
 * missing manifest, dropped shard, skipped case or empty lane fails the one
 * required status directly. A job result alone is never the whole proof, and
 * the gate still refuses a merge group that is not Full.
 *
 * A diagnostic push is the one non-certifying mode. It exists only once the
 * readiness trigger is active, only on a pull request, and it never reports a
 * merge group.
 */
import { appendFileSync, readFileSync } from 'node:fs';

const EVENTS = new Set(['pull_request', 'merge_group', 'workflow_dispatch']);
const EXPECTED = {
	minimal: ['prepare'],
	diagnostic: ['prepare', 'lint', 'suite'],
	lean: ['prepare', 'discover', 'lint', 'suite'],
	full: ['prepare', 'discover', 'lint', 'suite', 'api'],
};

function fail(message) {
	console.error(`merge gate: ${message}`);
	console.log(`::error title=merge gate::${message.replace(/%/g, '%25').replace(/\n/g, '%0A')}`);
	if (process.env.GITHUB_STEP_SUMMARY) {
		let failed = [];
		try {
			failed = Object.entries(JSON.parse(process.env.CI_GATE_JOBS ?? '{}'))
				.filter(([, job]) => job?.result && !['success', 'skipped'].includes(job.result))
				.map(([id, job]) => `- \`${id}\` ${job.result}: its own summary names the failing cases`);
		} catch {
			// The message above is the report.
		}
		appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			[`### merge gate failed`, '', message, '', ...failed, ''].join('\n'),
		);
	}
	process.exit(1);
}

const event = process.env.EVENT_NAME ?? '';
if (!EVENTS.has(event)) fail(`unknown event ${JSON.stringify(event)}`);

let jobs;
try {
	jobs = JSON.parse(process.env.CI_GATE_JOBS ?? '');
} catch {
	fail('CI_GATE_JOBS is not valid JSON');
}
if (jobs === null || typeof jobs !== 'object') fail('CI_GATE_JOBS is not an object');

const profile = jobs?.prepare?.outputs?.profile ?? process.env.PROFILE ?? '';
if (!Object.hasOwn(EXPECTED, profile)) fail(`unknown profile ${JSON.stringify(profile)}`);
if (event === 'merge_group' && profile !== 'full') fail('a merge group must run the Full profile');

const mode = jobs?.prepare?.outputs?.mode ?? 'certification';
const outputs = jobs?.prepare?.outputs ?? {};
const integrationMode = outputs.integration_mode;
if (integrationMode === 'selected' && (event !== 'merge_group' || mode !== 'certification')) {
	fail('selected integration requires merge-group certification');
}
if (mode === 'preflight') {
	if (
		!['pull_request', 'workflow_dispatch'].includes(event) ||
		process.env.VERIFY_READINESS !== '1'
	) {
		fail('preflight requires an explicit readiness request');
	}
	let record;
	try {
		record = JSON.parse(readFileSync('.harness/verify/readiness-preflight.json', 'utf8'));
	} catch {
		fail('the readiness preflight record is missing or unreadable');
	}
	const allowed =
		event === 'workflow_dispatch' ? ['workflow_dispatch'] : ['label', 'ready_for_review'];
	if (
		record.kind !== 'preflight' ||
		!allowed.includes(record.requestedBy) ||
		!process.env.GITHUB_SHA ||
		record.executionHead !== process.env.GITHUB_SHA ||
		record.headSha !== (process.env.SOURCE_HEAD || process.env.GITHUB_SHA) ||
		record.base !== (process.env.READINESS_BASE || null)
	)
		fail('the readiness preflight record does not match this request, head and base');
}
let expected;
if (outputs.verifier_changed === '1') {
	if (profile !== 'full' || integrationMode === 'selected')
		fail('verifier changes require fresh Full verification');
	expected = [...EXPECTED.full, 'qualify'];
} else if (profile === 'minimal') {
	// A documentation-only delta keeps its Minimal path whatever the readiness
	// decision says; there is no matrix and no diagnostic population to run.
	expected = [...EXPECTED.minimal];
} else if (integrationMode === 'selected') {
	expected = ['prepare', 'discover', 'lint'];
	if (outputs.matrix && outputs.matrix !== '{"include":[]}') expected.push('suite');
	if (outputs.integration_api === '1') expected.push('api');
} else if (mode === 'diagnostic') {
	if (event !== 'pull_request') fail('a diagnostic run is only a pull request signal');
	if ((process.env.VERIFY_READINESS ?? process.env.READINESS) !== '1') {
		fail('a diagnostic population requires the readiness switch to be active');
	}
	if (profile === 'full') fail('a diagnostic run cannot claim the Full profile');
	expected = ['prepare', 'lint'];
	if (outputs.matrix && outputs.matrix !== '{"include":[]}') expected.push('suite');
} else {
	if (!['certification', 'preflight'].includes(mode))
		fail(`unknown prepare mode ${JSON.stringify(mode)}`);
	expected = [...EXPECTED[profile]];
	// Heavy runs inside the suite matrix; only the DB lane can add a job.
	if (profile === 'lean' && (outputs.api ?? process.env.API) === '1') expected.push('api');
}
for (const id of expected) {
	const job = jobs[id];
	if (!job) fail(`expected job ${id} is missing`);
	if (job.result !== 'success') fail(`expected job ${id} is ${job.result}`);
}

console.log(
	`merge gate: ${event} ${profile}${mode === 'diagnostic' ? ' (diagnostic)' : ''} passed (${expected.join(', ')})`,
);
