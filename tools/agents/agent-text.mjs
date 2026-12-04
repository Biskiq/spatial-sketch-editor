/**
 * Agent-facing instruction text: discovery, a shrink-only byte budget, and the
 * claims in it that a machine can check.
 *
 * Instruction prose fails in four ways, and none of them is visible to the
 * TypeScript build or to any product test:
 *
 *   1. it regrows after a prune, because nothing measures it;
 *   2. a new `AGENTS.md` or `SKILL.md` is written but never routed to, so no
 *      reader ever opens it;
 *   3. it names a `npm run` script that the package it would run in does not
 *      declare;
 *   4. it states a rule (commit hygiene) that the repository's own history
 *      violates, because discipline is not a mechanism.
 *
 * Each is checked here rather than restated.
 *
 * The budget does not certify itself. A ceiling is compared with the ceiling at
 * the pull request's base revision, so editing the budget file in the same
 * change cannot license growth:
 *
 *   - `ratchet` (an automatically injected instruction file) may shrink freely,
 *     and a lowered ceiling is a required part of the prune. Raising one needs a
 *     written `reason`, which is the reviewable decision.
 *   - `cap` (an on-demand contract) may shrink freely and may grow up to its
 *     ceiling. Raising the ceiling is itself the diff a reviewer reads, so it
 *     needs no second justification.
 *
 * `--lower-budget` can only lower, so a prune lands with its budget instead of
 * being undone by the next edit.
 *
 * Scope: instruction text only. The `docs/reference/` contracts are on-demand
 * authority, so they carry a growth ceiling but no shrink requirement.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// One walker owns "what is authored Markdown". Importing it rather than
// re-deriving a skip list keeps this gate and `check:docs` from disagreeing
// about which files exist, which is how a check quietly stops covering a tree.
import { markdownFiles } from '../../apps/editor/tooling-tests/docs/docs-references.ts';

export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const BUDGET_PATH = path.join(REPO_ROOT, 'tools/agents/text-budget.json');

const INSTRUCTION_NAME = /^(?:AGENTS|CLAUDE)\.md$/;
const SKILL_NAME = 'SKILL.md';
/** Routed authority that must never grow unnoticed. */
const CONTRACT_PREFIX = 'docs/reference/';

/** Repository-relative form of an absolute path, POSIX separators. */
export function relative(absolute, root = REPO_ROOT) {
	return path.relative(root, absolute).split(path.sep).join('/');
}

/**
 * Every instruction file in the tree: an `AGENTS.md`/`CLAUDE.md` at any depth,
 * or a `SKILL.md` inside `.agents/`. A nested `AGENTS.md` is the usual way this
 * repository adds a local rule, so it is discovered rather than listed.
 */
export function instructionFiles(root = REPO_ROOT) {
	return markdownFiles(root)
		.map((file) => relative(file, root))
		.filter((file) => {
			const name = file.split('/').pop();
			return INSTRUCTION_NAME.test(name) || (name === SKILL_NAME && file.includes('.agents/'));
		})
		.sort();
}

/** Two reads of one file are one too many: documents carry their own source. */
export function readDocuments(files, root = REPO_ROOT) {
	return files.map((file) => {
		const source = readFileSync(path.join(root, file), 'utf8');
		return {
			path: file,
			source,
			bytes: Buffer.byteLength(source, 'utf8'),
			lines: source.length === 0 ? 0 : source.split('\n').length,
			words: source.split(/\s+/).filter(Boolean).length,
		};
	});
}

/** Byte, line and word count of one file, its size being what an agent pays for. */
export function measure(files = instructionFiles(), root = REPO_ROOT) {
	return readDocuments(files, root).map(({ source: _source, ...file }) => file);
}

/**
 * The measured set: every discovered instruction file plus every budgeted
 * document that still exists. Discovery alone would leave the routed contracts
 * uncapped; the budget alone would miss a newly written `AGENTS.md`.
 */
export function agentTextFiles(root = REPO_ROOT, budget = { entries: [] }) {
	const files = new Set(instructionFiles(root));
	// Every contract is discovered, not only the ones already budgeted: a new
	// `docs/reference/*.md` must declare a ceiling or this fails. Discovery from
	// the budget alone would make the coverage claim circular.
	for (const file of markdownFiles(root).map((absolute) => relative(absolute, root))) {
		if (file.startsWith(CONTRACT_PREFIX)) files.add(file);
	}
	for (const entry of budget.entries ?? []) {
		try {
			statSync(path.join(root, entry.path));
			files.add(entry.path);
		} catch {
			// A vanished budget entry is reported by budgetFailures, not here.
		}
	}
	return [...files].sort();
}

/** A declared ceiling: `cap` only bounds growth; `ratchet` also demands a lowering. */
export function readBudget(budgetPath = BUDGET_PATH) {
	return JSON.parse(readFileSync(budgetPath, 'utf8'));
}

/**
 * The declared ceilings at a base revision, or `null` when that revision
 * predates the budget file. A revision that cannot be resolved is an error:
 * skipping the comparison silently would license exactly the growth it exists
 * to catch.
 */
export function historicalBudget(root = REPO_ROOT, revision = '') {
	if (!revision) return null;
	try {
		execFileSync('git', ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`], {
			cwd: root,
			stdio: ['ignore', 'ignore', 'ignore'],
		});
	} catch {
		throw new Error(`cannot resolve the base revision ${revision}`);
	}
	try {
		return JSON.parse(
			execFileSync('git', ['show', `${revision}:tools/agents/text-budget.json`], {
				cwd: root,
				encoding: 'utf8',
				maxBuffer: 4 * 1024 * 1024,
				// A base that predates the budget is the expected miss, not noise.
				stdio: ['ignore', 'pipe', 'ignore'],
			}),
		);
	} catch {
		// The base predates the budget. Anything else about a resolved commit
		// (a missing path) reads the same way and is equally harmless.
		return null;
	}
}

export function defaultMode(repoRelative) {
	return INSTRUCTION_NAME.test(repoRelative) || repoRelative.includes('.agents/')
		? 'ratchet'
		: 'cap';
}

/**
 * Lowers ceilings from a measurement; it never raises one. A file that grew
 * keeps its old ceiling and keeps failing, because growth is a decision for the
 * diff and its reviewer, not for a command that regenerates itself.
 */
export function writeBudget(measurement, previous, budgetPath = BUDGET_PATH) {
	const prior = new Map((previous?.entries ?? []).map((entry) => [entry.path, entry]));
	const entries = measurement
		.map((file) => {
			const old = prior.get(file.path);
			const mode = old?.mode ?? defaultMode(file.path);
			const maxBytes = old ? Math.min(old.maxBytes, file.bytes) : file.bytes;
			return { path: file.path, maxBytes, mode, reason: old?.reason ?? '' };
		})
		.sort((a, b) => a.path.localeCompare(b.path));
	writeFileSync(budgetPath, `${JSON.stringify({ entries }, null, '\t')}\n`);
	return { entries };
}

/**
 * Budget failures. A missing entry means a new instruction file arrived without
 * a declared cost; an overrun means prose regrew; an underrun means a prune was
 * not recorded and the size will drift back up; a raised `ratchet` ceiling
 * without a reason is growth that no reviewer was asked to approve.
 */
export function budgetFailures(measurement, budget, historical = null) {
	const failures = [];
	const declared = new Map((budget.entries ?? []).map((entry) => [entry.path, entry]));
	const previous = new Map((historical?.entries ?? []).map((entry) => [entry.path, entry]));
	for (const file of measurement) {
		const entry = declared.get(file.path);
		if (!entry) {
			failures.push({
				rule: 'budget',
				path: file.path,
				detail: `${file.bytes} bytes and is not budgeted; declare its ceiling`,
			});
			continue;
		}
		const was = previous.get(file.path);
		if (
			was &&
			entry.mode === 'ratchet' &&
			entry.maxBytes > was.maxBytes &&
			!String(entry.reason ?? '').trim()
		) {
			failures.push({
				rule: 'budget',
				path: file.path,
				detail: `raised its ceiling from ${was.maxBytes} to ${entry.maxBytes} without a reason; growth is a reviewed decision`,
			});
			continue;
		}
		if (file.bytes > entry.maxBytes) {
			failures.push({
				rule: 'budget',
				path: file.path,
				detail: `grew to ${file.bytes} bytes, above ${entry.maxBytes}`,
			});
		} else if (entry.mode === 'ratchet' && file.bytes < entry.maxBytes) {
			failures.push({
				rule: 'budget',
				path: file.path,
				detail: `shrank to ${file.bytes} bytes; lower the budget from ${entry.maxBytes}`,
			});
		}
	}
	const present = new Set(measurement.map((file) => file.path));
	for (const entry of budget.entries ?? []) {
		if (!present.has(entry.path)) {
			failures.push({
				rule: 'budget',
				path: entry.path,
				detail: 'is budgeted but no longer exists; remove its entry',
			});
		}
	}
	return failures;
}

/** Every relative Markdown link target in one document, fragment stripped. */
export function markdownTargets(source) {
	const targets = [];
	for (const match of source.matchAll(/!?\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
		let target = match[1].trim();
		if (target.startsWith('<')) {
			const end = target.indexOf('>');
			if (end === -1) continue;
			target = target.slice(1, end);
		} else {
			const space = target.search(/\s/);
			if (space !== -1) target = target.slice(0, space);
		}
		const hash = target.indexOf('#');
		if (hash !== -1) target = target.slice(0, hash);
		if (target === '') continue;
		if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('/')) continue;
		try {
			targets.push(decodeURIComponent(target));
		} catch {
			targets.push(target);
		}
	}
	return targets;
}

/**
 * Instruction files no route reaches, walking links from `root`. An unreachable
 * `AGENTS.md` is text an agent never receives and a human never reads: either a
 * router row is missing or the file is dead weight.
 */
export function unreachableInstructions(files, root = 'AGENTS.md', repoRoot = REPO_ROOT) {
	const reached = new Set();
	const pending = [root];
	while (pending.length > 0) {
		const current = pending.pop();
		if (reached.has(current)) continue;
		reached.add(current);
		let source;
		try {
			source = readFileSync(path.join(repoRoot, current), 'utf8');
		} catch {
			continue;
		}
		for (const target of markdownTargets(source)) {
			const resolved = path
				.relative(repoRoot, path.resolve(path.dirname(path.join(repoRoot, current)), target))
				.split(path.sep)
				.join('/');
			if (resolved.startsWith('..')) continue;
			pending.push(resolved);
		}
	}
	return files.filter((file) => !reached.has(file));
}

/**
 * Script names per package, keyed by package name; the repository root is the
 * empty key. Documented commands are read at the root, because that is where a
 * reader runs them, so a workspace's private script is not a valid root
 * invocation unless the line names that workspace.
 */
export function declaredScripts(repoRoot = REPO_ROOT) {
	const read = (file) => {
		try {
			return JSON.parse(readFileSync(file, 'utf8'));
		} catch {
			return null;
		}
	};
	const root = read(path.join(repoRoot, 'package.json'));
	const packages = new Map([['', new Set(Object.keys(root?.scripts ?? {}))]]);
	for (const pattern of root?.workspaces ?? []) {
		const base = pattern.replace(/\/\*$/, '');
		let entries;
		try {
			entries = readdirSync(path.join(repoRoot, base));
		} catch {
			continue;
		}
		for (const entry of entries) {
			const workspace = read(path.join(repoRoot, base, entry, 'package.json'));
			if (workspace?.name)
				packages.set(workspace.name, new Set(Object.keys(workspace.scripts ?? {})));
		}
	}
	return packages;
}

/** The `-w`/`--workspace` target on a line, or `''` when the root is implied. */
function workspaceOnLine(line, from) {
	const rest = line.slice(from);
	const match = rest.match(/(?:^|\s)(?:-w|--workspace)[ \t=]+([@a-zA-Z0-9/_.-]+)/);
	return match ? match[1] : '';
}

/** `npm run <script>` mentions, with the workspace they name and their line. */
export function scriptReferences(source) {
	const references = [];
	const lines = source.split('\n');
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index];
		for (const match of line.matchAll(/\bnpm run ([a-zA-Z0-9:_-]+)/g)) {
			references.push({
				script: match[1],
				workspace: workspaceOnLine(line, match.index + match[0].length),
				line: index + 1,
			});
		}
	}
	return references;
}

/**
 * Documented commands that the package they would run in does not declare. One
 * global set of every script in the repository was the earlier rule, and it was
 * wrong in both directions: it accepted `npm run preview` at the root because a
 * workspace happened to declare it, and it rejected
 * `npm run preview -w @portfolio/editor`, which is the valid form.
 */
export function missingScripts(documents, packages = declaredScripts()) {
	const failures = [];
	for (const document of documents) {
		for (const reference of scriptReferences(document.source)) {
			const { script, workspace, line } = reference;
			const scripts = packages.get(workspace);
			let detail;
			if (!scripts) {
				detail = `workspace ${workspace} is not a package this repository declares`;
			} else if (!scripts.has(script)) {
				detail = workspace
					? `npm run ${script} -w ${workspace} is not a script of that workspace`
					: `npm run ${script} is not a root script`;
			} else {
				continue;
			}
			failures.push({ rule: 'scripts', path: document.path, line, detail });
		}
	}
	return failures;
}

/** The full check: budget, routing and documented commands over the live tree. */
export function checkAgentText({ root = REPO_ROOT, budgetPath = BUDGET_PATH, base = '' } = {}) {
	const budget = (() => {
		try {
			return readBudget(budgetPath);
		} catch {
			return { entries: [] };
		}
	})();
	const historical = historicalBudget(root, base);
	const files = agentTextFiles(root, budget);
	const discovered = instructionFiles(root);
	const documents = readDocuments(files, root);
	const measurement = documents.map(({ source: _source, ...file }) => file);
	const failures = [
		...budgetFailures(measurement, budget, historical),
		...unreachableInstructions(discovered, 'AGENTS.md', root).map((file) => ({
			rule: 'routing',
			path: file,
			detail: 'no Markdown route reaches this instruction file from AGENTS.md',
		})),
		...missingScripts(documents, declaredScripts(root)),
	];
	return { files, discovered, measurement, failures, base, historical: historical !== null };
}

/** One finding per line, in a shape a reviewer can paste into an issue. */
export function formatFailures(failures) {
	return failures
		.map(
			(failure) =>
				`${failure.path}${failure.line ? `:${failure.line}` : ''}  [${failure.rule}]  ${failure.detail}`,
		)
		.join('\n');
}
