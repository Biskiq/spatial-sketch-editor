#!/usr/bin/env node
/**
 * Say why a CI run failed: infrastructure, a cancelled job, or verification.
 *
 * The merge gate runs this only after it has already failed. It reports and
 * never decides: no output here can turn a failed gate into a passing one.
 *
 * Workflow steps that only prepare a job are named `infra: ...`; the runner owns
 * the names in RUNNER_STEPS. Everything else is verification, so an unknown step
 * is never excused as infrastructure.
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const INFRA_PREFIX = 'infra: ';
const RUNNER_STEPS = new Set([
	'Set up job',
	'Initialize containers',
	'Stop containers',
	'Complete job',
]);
const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);

const VERDICTS = {
	infrastructure: 'Infrastructure or setup failure: no verification verdict from this job',
	cancelled: 'Cancelled (job timeout, fail-fast or superseded run): no verdict from this job',
	verification: 'Verification failure: read this job log',
};

export function explainJob(job) {
	const failedJob = FAILED.has(job.conclusion);
	if (!failedJob && job.conclusion !== 'cancelled') return null;
	const steps = job.steps ?? [];
	const failed = steps.find((step) => FAILED.has(step.conclusion));
	const interrupted = steps.find((step) => step.conclusion === 'cancelled');
	let kind;
	if (failed) {
		const infra =
			failed.name.startsWith(INFRA_PREFIX) ||
			failed.name.startsWith(`Post ${INFRA_PREFIX}`) ||
			RUNNER_STEPS.has(failed.name);
		kind = infra ? 'infrastructure' : 'verification';
	} else if (failedJob && !interrupted) {
		// The runner was lost or never started: no step reported a failure.
		kind = 'infrastructure';
	} else {
		kind = 'cancelled';
	}
	return {
		job: job.name,
		kind,
		step: (failed ?? interrupted)?.name ?? 'no failed step (runner lost or never started)',
		url: job.html_url,
		message: VERDICTS[kind],
	};
}

export function explain(jobs, self = 'merge gate') {
	return jobs
		.filter((job) => job.name !== self)
		.map(explainJob)
		.filter((entry) => entry !== null);
}

async function main() {
	const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_TOKEN } =
		process.env;
	const url = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100`;
	const response = await fetch(url, {
		headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json' },
		signal: AbortSignal.timeout(20_000),
	});
	if (!response.ok) throw new Error(`the jobs API answered ${response.status}`);
	const entries = explain((await response.json()).jobs);
	const lines = ['### Why the merge gate failed', ''];
	for (const entry of entries) {
		console.log(`::error title=${entry.job}::${entry.message} (step: ${entry.step})`);
		lines.push(`- **[${entry.job}](${entry.url})**: ${entry.message}. Step: \`${entry.step}\``);
	}
	if (entries.length === 0) {
		lines.push('No job failed; a job result did not match the routing the gate expects.');
	}
	console.log(lines.join('\n'));
	if (process.env.GITHUB_STEP_SUMMARY) {
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
	}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	try {
		await main();
	} catch (error) {
		console.log(`::warning::explain-failures: ${error.message}; open the failed job instead`);
	}
}
