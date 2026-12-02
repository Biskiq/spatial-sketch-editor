/**
 * Actionable failure reports.
 *
 * A failed suite names what failed and how to reproduce only that, so an agent
 * can fix it from the run instead of re-running whole lanes locally. The report
 * goes to the job summary and to error annotations; it never changes a result.
 */
import { appendFileSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';

const MAX_FAILURES = 20;
const MAX_MESSAGE_LINES = 8;
const MAX_TAIL_LINES = 30;

// Runner frames say nothing about the defect; repository paths read relative.
const RUNNER_FRAME =
	/^\s*at (?:.*node_modules[\\/]|.*node:internal|new Promise|process\.processTicksAndRejections)/;

function firstLines(text, count = MAX_MESSAGE_LINES, root = process.cwd()) {
	return String(text ?? '')
		.replace(/\x1b\[[0-9;]*m/g, '')
		.split('\n')
		.filter((line) => line.trim() !== '' && !RUNNER_FRAME.test(line))
		.map((line) => line.split(`file://${root}/`).join('').split(`${root}/`).join(''))
		.slice(0, count)
		.join('\n');
}

function shellQuote(value) {
	return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** Failed cases and failed files (a collect or setup error) from a Vitest JSON report. */
export function vitestFailures(report, root = process.cwd()) {
	const failures = [];
	for (const file of report?.testResults ?? []) {
		const path = isAbsolute(file.name ?? '') ? relative(root, file.name) : (file.name ?? '');
		const failed = (file.assertionResults ?? []).filter((entry) => entry.status === 'failed');
		for (const entry of failed) {
			failures.push({
				file: path,
				name: entry.fullName ?? entry.title ?? '(unnamed case)',
				title: entry.title ?? null,
				line: entry.location?.line ?? null,
				message: firstLines((entry.failureMessages ?? []).join('\n')),
			});
		}
		if (failed.length === 0 && file.status === 'failed') {
			failures.push({
				file: path,
				name: null,
				title: null,
				line: null,
				message: firstLines(file.message),
			});
		}
	}
	return failures;
}

/** `not ok` points and their Node TAP diagnostic blocks. */
export function tapFailures(text, root = process.cwd()) {
	const lines = String(text ?? '').split('\n');
	const failures = [];
	for (let index = 0; index < lines.length; index += 1) {
		const match = /^([ \t]*)not ok \d+ - (.*?)(?:\s+#.*)?$/.exec(lines[index]);
		if (!match) continue;
		const indent = `${match[1]}  `;
		const detail = [];
		let location = null;
		let assertionLine = null;
		let inError = false;
		for (let next = index + 1; next < lines.length; next += 1) {
			const line = lines[next];
			if (/^\s*(?:(?:not )?ok \d+|\.\.\.\s*$)/.test(line)) break;
			if (!line.startsWith(indent)) continue;
			const field = line.slice(indent.length);
			if (inError && field.startsWith('  ')) {
				detail.push(field.trim());
				continue;
			}
			inError = /^(?:error|message): [|>][-+]?$/.test(field);
			if (!inError && /^(?:error|message|expected|actual):/.test(field)) detail.push(field);
			location ??= /^location: ['"]?(?:file:\/\/)?(.+?):(\d+):\d+['"]?$/.exec(field);
			if (location && field.startsWith('  ')) {
				assertionLine ??= field.split(`${location[1]}:`)[1]?.match(/^\d+/)?.[0];
			}
		}
		const path = location?.[1];
		failures.push({
			file: path && isAbsolute(path) ? relative(root, path) : (path ?? null),
			name: match[2],
			title: null,
			line: location ? Number(assertionLine ?? location[2]) : null,
			message: firstLines(detail.join('\n'), MAX_MESSAGE_LINES, root),
		});
	}
	return failures;
}

/** The narrowest local command that reproduces one failure. */
export function reproduce(suite, failure) {
	if (suite.kind === 'vitest' && failure.file) {
		const command = [...suite.args, failure.file];
		if (failure.title)
			command.push('-t', shellQuote(failure.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
		const prefix = suite.cwd ? `cd ${suite.cwd} && ` : '';
		return prefix + command.join(' ');
	}
	if (suite.kind === 'tap') {
		if (failure.file?.startsWith('apps/api/tests/')) {
			const file = shellQuote(failure.file.slice('apps/api/'.length));
			return `npm run build:api && (cd apps/api && npx vite-node ${file})`;
		}
		return 'npm run test:api:stack';
	}
	return `npm run ${suite.script}`;
}

function escapeData(value) {
	return String(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function escapeProperty(value) {
	return escapeData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

/** GitHub workflow-command annotations, one per failure. */
export function annotations(suite, failures) {
	return failures.slice(0, MAX_FAILURES).map((failure) => {
		const properties = [];
		if (failure.file) properties.push(`file=${escapeProperty(failure.file)}`);
		if (failure.line) properties.push(`line=${failure.line}`);
		properties.push(`title=${escapeProperty(`${suite.name}: ${failure.name ?? 'file failed'}`)}`);
		const message = failure.message || 'failed';
		return `::error ${properties.join(',')}::${escapeData(message)}`;
	});
}

/** The job-summary section for one failed suite. */
export function renderSummary(
	suite,
	{ failures = [], tail = '', exitCode = null, shard = null } = {},
) {
	const heading = `### ${suite.name}${shard ? ` (${shard})` : ''} failed${exitCode === null ? '' : ` (exit ${exitCode})`}`;
	const out = [heading, ''];
	if (failures.length === 0) {
		out.push(
			'No case-level failure was recorded. Output tail:',
			'',
			'```',
			firstLines(tail, MAX_TAIL_LINES) || '(none)',
			'```',
			'',
		);
		out.push(`Reproduce: \`${reproduce(suite, {})}\``, '');
		return `${out.join('\n')}\n`;
	}
	const shown = failures.slice(0, MAX_FAILURES);
	if (suite.kind === 'tap' && shown.some((failure) => failure.file?.startsWith('apps/api/tests/')))
		out.push('Set `DATABASE_URL` to a test database before running the focused command.', '');
	for (const failure of shown) {
		const where = failure.file
			? `\`${failure.file}${failure.line ? `:${failure.line}` : ''}\``
			: '';
		out.push(
			`- ${where}${where && failure.name ? ' — ' : ''}${failure.name ?? 'the file failed to load or set up'}`,
		);
		if (failure.message)
			out.push('  ```', ...failure.message.split('\n').map((line) => `  ${line}`), '  ```');
		out.push(`  Reproduce: \`${reproduce(suite, failure)}\``);
	}
	if (failures.length > shown.length)
		out.push(`- …and ${failures.length - shown.length} more in the job log.`);
	return `${out.join('\n')}\n\n`;
}

/** Write one failed suite's report. Reporting is best-effort and never throws. */
export function reportFailure(suite, details, { env = process.env, log = console.log } = {}) {
	try {
		for (const line of annotations(suite, details.failures ?? [])) log(line);
		if (env.GITHUB_STEP_SUMMARY)
			appendFileSync(env.GITHUB_STEP_SUMMARY, renderSummary(suite, details));
	} catch {
		// The suite's own exit status is the result; a report is only a guide.
	}
}

/** The tail of captured command output, for suites with no case structure. */
export function outputTail(text, count = MAX_TAIL_LINES) {
	const lines = String(text ?? '')
		.replace(/\x1b\[[0-9;]*m/g, '')
		.split('\n');
	return lines.slice(-count).join('\n');
}
