/**
 * Verification evidence, in one schema.
 *
 * Every suite run writes a manifest beside its raw report. The manifest is the
 * unit the merge gate reasons about: exact case identities, per-file timing,
 * skip/todo counts and the runner the result came from. It is deliberately
 * independent of sharding — a shard contributes files, never a verdict about
 * the whole lane.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';

export const SCHEMA_VERSION = 1;

/** Repository-relative POSIX path for a file the runner reported absolutely. */
export function repoPath(file, root = process.cwd()) {
	const path = relative(root, file);
	return (path.startsWith('..') ? file : path).split(sep).join('/');
}

/** One case identity: file plus the full describe/title chain. */
export function caseId(file, fullName) {
	return `${file}::${fullName}`;
}

export function runnerInfo(env = process.env) {
	return {
		os: process.platform,
		arch: process.arch,
		node: process.version,
		image: env.RUNNER_IMAGE ?? env.ImageOS ?? null,
	};
}

export function canonicalJson(value) {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	if (value !== null && typeof value === 'object') {
		return `{${Object.keys(value)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
			.join(',')}}`;
	}
	return JSON.stringify(value);
}

export function digest(value) {
	return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function statusOf(assertion) {
	if (assertion.status === 'passed') return 'passed';
	if (assertion.status === 'failed') return 'failed';
	if (assertion.status === 'todo') return 'todo';
	if (assertion.status === 'pending' || assertion.status === 'skipped') return 'skipped';
	return assertion.status ?? 'unknown';
}

/**
 * The manifest of one Vitest JSON report.
 *
 * `fileMs` is the reporter's own file window. `bodyMs` is the sum of assertion
 * durations; `collectAndEnvironmentMs` is the remainder (module graph,
 * environment and collection). Vitest reports no finer split, so the remainder
 * is named for what it actually contains.
 */
export function manifestFromReport(report, meta, root = process.cwd(), diagnostics = {}) {
	const files = [];
	const counts = { files: 0, cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0 };
	const skipped = [];
	const todo = [];
	for (const result of report.testResults ?? []) {
		const path = repoPath(result.name, root);
		const cases = [];
		let bodyMs = 0;
		for (const assertion of result.assertionResults ?? []) {
			const status = statusOf(assertion);
			const durationMs = Number(assertion.duration ?? 0);
			bodyMs += Number.isFinite(durationMs) ? durationMs : 0;
			// `vitest list` joins the describe chain with ` > `, while the JSON
			// report's fullName joins it with a space. Rebuild the list form so a
			// canonical case inventory and an executed manifest are comparable.
			const fullName = [...(assertion.ancestorTitles ?? []), assertion.title ?? '']
				.filter((part) => part !== '')
				.join(' > ');
			const id = caseId(path, fullName);
			cases.push({ id, status, durationMs: Math.round(durationMs) });
			counts.cases += 1;
			if (status === 'passed') counts.passed += 1;
			else if (status === 'failed') counts.failed += 1;
			else if (status === 'todo') {
				counts.todo += 1;
				todo.push(id);
			} else {
				counts.skipped += 1;
				skipped.push(id);
			}
		}
		// The JSON window starts after collection; the diagnostic adds the
		// measured environment, prepare, import and setup cost back on top.
		const diagnostic = diagnostics[result.name] ?? diagnostics[resolve(result.name)];
		const accountedMs = diagnostic
			? diagnostic.environmentSetupMs +
				diagnostic.prepareMs +
				diagnostic.collectMs +
				diagnostic.setupMs
			: 0;
		const windowMs = Math.max(0, Number(result.endTime ?? 0) - Number(result.startTime ?? 0));
		const fileMs = windowMs + accountedMs;
		files.push({
			path,
			project: meta.project ?? null,
			cases,
			fileMs: Math.round(fileMs),
			bodyMs: Math.round(bodyMs),
			collectAndEnvironmentMs: Math.round(Math.max(0, fileMs - bodyMs)),
		});
	}
	counts.files = files.length;
	counts.skipped = skipped.length;
	counts.todo = todo.length;
	return {
		schemaVersion: SCHEMA_VERSION,
		kind: 'vitest',
		suite: meta.suite,
		slug: meta.slug,
		shard: meta.shard ?? null,
		event: meta.event ?? null,
		isolation: meta.isolation ?? null,
		head: meta.head ?? null,
		runId: meta.runId ?? null,
		runner: runnerInfo(),
		producer: meta.producer ?? null,
		executionInputs: meta.executionInputs ?? null,
		startedAt: meta.startedAt ?? null,
		durationMs: meta.durationMs ?? null,
		counts,
		files,
		skipped,
		todo,
	};
}

/** A command suite has no case population; its exit status is the evidence. */
export function manifestForCommand(meta) {
	return {
		schemaVersion: SCHEMA_VERSION,
		kind: 'command',
		suite: meta.suite,
		slug: meta.slug,
		shard: meta.shard ?? null,
		event: meta.event ?? null,
		isolation: meta.isolation ?? null,
		head: meta.head ?? null,
		runId: meta.runId ?? null,
		runner: runnerInfo(),
		producer: meta.producer ?? null,
		executionInputs: meta.executionInputs ?? null,
		startedAt: meta.startedAt ?? null,
		durationMs: meta.durationMs ?? null,
		counts: { files: 0, cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0 },
		files: [],
		skipped: [],
		todo: [],
		exitCode: meta.exitCode,
	};
}

const TAP_TOTAL = /^#\s+(tests|pass|fail|skip|skipped|todo|cancelled)\s+(\d+)\s*$/;
const TAP_PLAN = /^1\.\.(\d+)\s*$/;
const TAP_TOTAL_KEYS = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];

/**
 * A complete TAP summary from node:test.
 *
 * "Complete" is the contract: one plan line, all six summary totals, no
 * conflicting repetitions, and every test accounted for exactly once. A single
 * stray `# pass` line is not evidence that a run finished, so a partial summary
 * is unreadable rather than empty.
 */
export function tapSummary(text) {
	const totals = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
	const seen = {};
	const problems = [];
	let plan = null;
	for (const raw of text.split('\n')) {
		const line = raw.trim();
		const planned = TAP_PLAN.exec(line);
		if (planned) {
			const value = Number(planned[1]);
			if (plan !== null && plan !== value) problems.push(`conflicting plan ${plan} and ${value}`);
			plan = value;
			continue;
		}
		const match = TAP_TOTAL.exec(line);
		if (!match) continue;
		const key = match[1] === 'skip' ? 'skipped' : match[1];
		const value = Number(match[2]);
		if (seen[key] !== undefined && seen[key] !== value) {
			problems.push(`conflicting ${key} total ${seen[key]} and ${value}`);
		}
		seen[key] = value;
		totals[key] = value;
	}
	for (const key of TAP_TOTAL_KEYS) {
		if (seen[key] === undefined) problems.push(`missing ${key} total`);
	}
	if (plan === null) problems.push('missing plan line');
	else if (seen.tests !== undefined && plan !== totals.tests) {
		problems.push(`plan ${plan} does not match tests ${totals.tests}`);
	}
	if (seen.tests !== undefined) {
		const accounted = totals.pass + totals.fail + totals.skipped + totals.todo + totals.cancelled;
		if (accounted !== totals.tests) {
			problems.push(`${accounted} accounted tests do not match ${totals.tests} total`);
		}
	}
	const tapSkipLines = (text.match(/^not ok \d+ .*# (?:SKIP|TODO)/gm) ?? []).length;
	return { totals, plan, problems, tapSkipLines, ok: problems.length === 0 };
}

export function manifestForTap(meta, text) {
	const summary = tapSummary(text);
	const { totals, tapSkipLines } = summary;
	return {
		schemaVersion: SCHEMA_VERSION,
		kind: 'tap',
		suite: meta.suite,
		slug: meta.slug,
		shard: meta.shard ?? null,
		event: meta.event ?? null,
		isolation: meta.isolation ?? null,
		head: meta.head ?? null,
		runId: meta.runId ?? null,
		runner: runnerInfo(),
		producer: meta.producer ?? null,
		executionInputs: meta.executionInputs ?? null,
		startedAt: meta.startedAt ?? null,
		durationMs: meta.durationMs ?? null,
		counts: {
			files: 0,
			cases: totals.tests,
			passed: totals.pass,
			failed: totals.fail,
			skipped: totals.skipped,
			todo: totals.todo,
		},
		files: [],
		skipped: tapSkipLines > 0 ? [`tap-skip-lines:${tapSkipLines}`] : [],
		todo: totals.todo > 0 ? [`tap-todo:${totals.todo}`] : [],
		tap: {
			...totals,
			plan: summary.plan,
			parsed: summary.ok,
			problems: summary.problems,
		},
		exitCode: meta.exitCode,
	};
}

export function writeJson(path, value) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function evidenceName(slug, shard) {
	if (!shard) return slug;
	return `${slug}.shard-${String(shard).replace('/', '-')}`;
}
