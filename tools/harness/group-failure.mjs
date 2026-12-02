/**
 * Report the gate run's recorded failures after fail-fast cancellation.
 * The job conclusion can be cancelled even when one of its steps failed.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const HARD_FAILURES = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);

function text(value) {
	return String(value)
		.replace(/[\r\n]/g, ' ')
		.replace(/[&<>\[\]*_`\\]/g, (char) => `&#${char.charCodeAt(0)};`);
}

export function renderGroupFailure({ jobs, runUrl, conclusion }) {
	const failed = jobs
		.map((job) => ({
			...job,
			failedSteps: (job.steps ?? []).filter((step) => HARD_FAILURES.has(step.conclusion)),
		}))
		.filter(
			(job) =>
				HARD_FAILURES.has(job.conclusion) ||
				(job.conclusion === 'cancelled' && job.failedSteps.length > 0),
		);
	const producers = failed.filter((job) => job.name !== 'merge gate');
	const primary = producers.length > 0 ? producers : failed;
	const downstream = failed.filter((job) => !primary.includes(job));
	const cancelled = jobs.filter(
		(job) => job.conclusion === 'cancelled' && !failed.some((entry) => entry.id === job.id),
	);
	const rows = [
		'### Merge-group failure',
		'',
		`[Merge gate run](${runUrl}) concluded **${text(conclusion)}**.`,
		'',
		'#### Primary failure evidence',
		'',
	];
	const link = (job) => `[${text(job.name)}](${runUrl}/job/${Number(job.id)})`;
	const detail = (job) => [
		`- ${link(job)} (job: ${text(job.conclusion)})`,
		...job.failedSteps.map((step) => `  - ${text(step.name)} (${text(step.conclusion)})`),
	];
	if (primary.length === 0) rows.push('No hard job or step failure was recorded.');
	for (const job of primary) rows.push(...detail(job));
	if (downstream.length > 0) {
		rows.push('', '#### Downstream gate', '');
		for (const job of downstream) rows.push(...detail(job));
	}
	if (cancelled.length > 0) {
		rows.push('', '#### Other cancelled jobs', '', ...cancelled.map((job) => `- ${link(job)}`));
	}
	return `${rows.join('\n')}\n`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	const [runUrl, conclusion] = process.argv.slice(2);
	const jobs = JSON.parse(readFileSync(0, 'utf8')).flatMap((page) => page.jobs);
	process.stdout.write(renderGroupFailure({ jobs, runUrl, conclusion }));
}
