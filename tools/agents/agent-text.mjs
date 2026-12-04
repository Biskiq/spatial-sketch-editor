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
 *   3. it names a `npm run` script that has been renamed or deleted;
 *   4. it states a rule (commit hygiene) that the repository's own history
 *      violates, because discipline is not a mechanism.
 *
 * Each is checked here rather than restated. The budget is the same ratchet as
 * `tools/metrics/budgets.json`: an entry that shrank fails until its ceiling is
 * lowered, so a deletion lands with its budget rather than being undone by the
 * next edit. That is what makes pruning permanent instead of stylistic.
 *
 * Scope: instruction text only. The `docs/reference/` contracts are on-demand
 * authority, so they carry a growth ceiling but no shrink requirement.
 */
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

export function defaultMode(repoRelative) {
	return INSTRUCTION_NAME.test(repoRelative) || repoRelative.includes('.agents/')
		? 'ratchet'
		: 'cap';
}

/**
 * Rewrites the ceilings from a measurement. A `ratchet` entry takes the
 * measured size; a `cap` entry keeps the tighter of the two, because
 * regenerating a ceiling would silently license the growth it exists to
 * prevent.
 */
export function writeBudget(measurement, previous, budgetPath = BUDGET_PATH) {
	const prior = new Map((previous?.entries ?? []).map((entry) => [entry.path, entry]));
	const entries = measurement
		.map((file) => {
			const old = prior.get(file.path);
			const mode = old?.mode ?? defaultMode(file.path);
			const maxBytes =
				mode === 'cap' && old ? Math.min(old.maxBytes, file.bytes) : Math.max(file.bytes, 0);
			return { path: file.path, maxBytes, mode, reason: old?.reason ?? '' };
		})
		.sort((a, b) => a.path.localeCompare(b.path));
	writeFileSync(budgetPath, `${JSON.stringify({ entries }, null, '\t')}\n`);
	return { entries };
}

/**
 * Budget failures. A missing entry means a new instruction file arrived without
 * a declared cost; an overrun means prose regrew; an underrun means a prune was
 * not recorded and the size will drift back up.
 */
export function budgetFailures(measurement, budget) {
	const failures = [];
	const declared = new Map((budget.entries ?? []).map((entry) => [entry.path, entry]));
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

/** Script names declared by the root and every workspace `package.json`. */
export function declaredScripts(repoRoot = REPO_ROOT) {
	const names = new Set();
	const read = (file) => {
		try {
			return JSON.parse(readFileSync(file, 'utf8'));
		} catch {
			return null;
		}
	};
	const root = read(path.join(repoRoot, 'package.json'));
	if (root) for (const name of Object.keys(root.scripts ?? {})) names.add(name);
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
			if (workspace) for (const name of Object.keys(workspace.scripts ?? {})) names.add(name);
		}
	}
	return names;
}

/** `npm run <script>` mentions, with the line they appear on. */
export function scriptReferences(source) {
	const references = [];
	const lines = source.split('\n');
	for (let index = 0; index < lines.length; index += 1) {
		for (const match of lines[index].matchAll(/\bnpm run ([a-zA-Z0-9:_-]+)/g)) {
			references.push({ script: match[1], line: index + 1 });
		}
	}
	return references;
}

/** Documented commands that no `package.json` declares. */
export function missingScripts(documents, scripts = declaredScripts()) {
	const failures = [];
	for (const document of documents) {
		for (const reference of scriptReferences(document.source)) {
			if (scripts.has(reference.script)) continue;
			failures.push({
				rule: 'scripts',
				path: document.path,
				line: reference.line,
				detail: `npm run ${reference.script} is not a declared script`,
			});
		}
	}
	return failures;
}

/** The full check: budget, routing and documented commands over the live tree. */
export function checkAgentText({ root = REPO_ROOT, budgetPath = BUDGET_PATH } = {}) {
	const budget = (() => {
		try {
			return readBudget(budgetPath);
		} catch {
			return { entries: [] };
		}
	})();
	const files = agentTextFiles(root, budget);
	const discovered = instructionFiles(root);
	const documents = readDocuments(files, root);
	const measurement = documents.map(({ source: _source, ...file }) => file);
	const failures = [
		...budgetFailures(measurement, budget),
		...unreachableInstructions(discovered, 'AGENTS.md', root).map((file) => ({
			rule: 'routing',
			path: file,
			detail: 'no Markdown route reaches this instruction file from AGENTS.md',
		})),
		...missingScripts(documents),
	];
	return { files, discovered, measurement, failures };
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
