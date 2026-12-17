#!/usr/bin/env node
/**
 * Fail-closed CI path classifier.
 *
 * Reads changed paths from git and emits four lane flags. Non-runtime changes
 * use an explicit allowlist. Heavy ownership uses explicit coarse prefixes and
 * non-heavy confinement; anything unmatched fails closed into every lane.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const DOC_PREFIXES = ['docs/', 'broad-research/', 'prototypes/', '.agents/', '.claude/'];
const DOC_FILES = new Set([
	'README.md',
	'AGENTS.md',
	'apps/api/AGENTS.md',
	'.git-blame-ignore-revs',
]);
const PROTOTYPE_FAIL_CLOSED = 'prototypes/appearance-ux/shared/';

const NON_HEAVY_PREFIXES = [
	'apps/editor/src/lib/authoring/',
	'apps/editor/src/routes/',
	'apps/editor/src/lib/experience/',
	'apps/editor/src/lib/platform/',
	'apps/editor/src/lib/visitor/',
];

const NON_HEAVY_TEST_PREFIXES = [
	'apps/editor/tests/lib/authoring/',
	'apps/editor/tests/lib/experience/',
	'apps/editor/tests/lib/platform/',
	'apps/editor/tests/lib/visitor/',
];

function isDocsAllowed(path) {
	if (path.startsWith(PROTOTYPE_FAIL_CLOSED)) return false;
	if (DOC_FILES.has(path)) return true;
	return DOC_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * Classify a list of repository-relative changed paths.
 *
 * An empty list fails closed: the caller could not read a diff, so it must
 * not read as a docs-only or no-op change.
 */
export function classify(paths) {
	if (!Array.isArray(paths) || paths.length === 0) {
		return { docs_only: false, run_editor: true, run_api: true, run_heavy: true };
	}
	const docsOnly = paths.every(isDocsAllowed);
	if (docsOnly) {
		return { docs_only: true, run_editor: false, run_api: false, run_heavy: false };
	}

	let runEditor = false;
	let runApi = false;
	let runHeavy = false;
	for (const path of paths) {
		if (isDocsAllowed(path)) continue;
		if (path.startsWith('apps/api/')) {
			runApi = true;
			continue;
		}
		if (path.startsWith('apps/editor/')) {
			runEditor = true;
			// Confined non-heavy areas and their unit tests stay light; heavy
			// tests, shared helpers/kit/configs and unknown paths fail closed.
			const nonHeavySource = NON_HEAVY_PREFIXES.some((prefix) => path.startsWith(prefix));
			const confinedTest = NON_HEAVY_TEST_PREFIXES.some((prefix) => path.startsWith(prefix));
			const heavyTest = path.endsWith('.heavy.test.ts');
			if (!nonHeavySource && (!confinedTest || heavyTest)) runHeavy = true;
			continue;
		}
		if (path.startsWith('packages/')) {
			runEditor = true;
			runApi = true;
			// Every package path is either an explicit heavy owner or unmatched.
			runHeavy = true;
			continue;
		}
		// Root configs, workflows, tools and unknown paths fail closed.
		runEditor = true;
		runApi = true;
		runHeavy = true;
	}
	return { docs_only: false, run_editor: runEditor, run_api: runApi, run_heavy: runHeavy };
}

function changedPaths(base, head) {
	const output = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, head], {
		encoding: 'utf8',
		maxBuffer: 32 * 1024 * 1024,
	});
	return output.split('\0').filter((path) => path !== '');
}

function parseArgs(argv) {
	const args = { full: false, base: null, head: 'HEAD', githubOutput: null };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--full') {
			args.full = true;
			continue;
		}
		if (arg === '--base' || arg === '--head' || arg === '--github-output') {
			const value = argv[index + 1];
			if (!value) throw new Error(`${arg} needs a value`);
			if (arg === '--base') args.base = value;
			else if (arg === '--head') args.head = value;
			else args.githubOutput = value;
			index += 1;
			continue;
		}
		throw new Error(`unknown argument: ${arg}`);
	}
	return args;
}

function main() {
	const args = parseArgs(process.argv.slice(2));
	if (!args.full && !args.base) throw new Error('--base is required unless --full is set');
	const result = args.full
		? { docs_only: false, run_editor: true, run_api: true, run_heavy: true }
		: classify(changedPaths(args.base, args.head));
	process.stdout.write(`${JSON.stringify(result)}\n`);
	if (args.githubOutput) {
		const lines = Object.entries(result)
			.map(([key, value]) => `${key}=${value}`)
			.join('\n');
		appendFileSync(args.githubOutput, `${lines}\n`);
	}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	try {
		main();
	} catch (error) {
		console.error(`classify: ${error.message}`);
		process.exit(1);
	}
}
