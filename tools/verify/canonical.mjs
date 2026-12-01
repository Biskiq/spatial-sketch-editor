/**
 * Canonical primitives shared by every verification record.
 *
 * Records are schema-versioned canonical JSON: key order is sorted, arrays keep
 * their order, and a digest always names the same bytes. Path classes live here
 * so the planner, the projection and the manifest checker cannot disagree about
 * what a documentation file is.
 */
import { createHash } from 'node:crypto';

export const SCHEMA_VERSION = 1;
export const DOCS_PROJECTION = 'docs-v1';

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

export function sha256(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}

function globToRegExp(glob) {
	let source = '^';
	for (let index = 0; index < glob.length; index += 1) {
		const char = glob[index];
		if (char === '*') {
			if (glob[index + 1] === '*') {
				index += 1;
				if (glob[index + 1] === '/') {
					index += 1;
					source += '(?:.*/)?';
				} else {
					source += '.*';
				}
			} else {
				source += '[^/]*';
			}
		} else if (char === '?') {
			source += '[^/]';
		} else if (char === '{') {
			const close = glob.indexOf('}', index);
			if (close < 0) throw new Error(`unclosed glob alternative in ${glob}`);
			const alternatives = glob
				.slice(index + 1, close)
				.split(',')
				.map((part) => part.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'));
			source += `(?:${alternatives.join('|')})`;
			index = close;
		} else {
			source += char.replace(/[.+^$()|[\]\\]/g, '\\$&');
		}
	}
	return new RegExp(`${source}$`);
}

const globCache = new Map();

/** Conservative path-glob matcher: `**`, `*`, `?` and one-level `{a,b}`. */
export function matchesGlob(path, glob) {
	let expression = globCache.get(glob);
	if (!expression) {
		expression = globToRegExp(glob);
		globCache.set(glob, expression);
	}
	return expression.test(path);
}

export function matchesAny(path, patterns = []) {
	return patterns.some((pattern) => matchesGlob(path, pattern));
}

const DOCS = /^(?:(?:docs|broad-research)\/.*\.md|README\.md)$/i;

/** The classifier's documentation class: Markdown under docs/broad-research, plus the root README. */
export function isDocsPath(path) {
	return DOCS.test(path);
}

export function isTestPath(path) {
	if (!/\.(?:test|spec)\.(?:ts|js|mjs)$/.test(path)) return false;
	if (path.startsWith('node_modules/') || path.startsWith('.svelte-kit/')) return false;
	return (
		path.startsWith('apps/editor/tests/') ||
		path.startsWith('apps/editor/tooling-tests/') ||
		path.startsWith('apps/api/tests/') ||
		path.startsWith('packages/')
	);
}

export function isCohortFile(path, cohort = new Set()) {
	return cohort.has(path);
}

/** A test file's lane from its path, never from a registry that can drift. */
export function laneOfTest(path, cohort = new Set()) {
	if (path.startsWith('apps/api/tests/')) return 'tap';
	if (path.startsWith('apps/editor/tooling-tests/')) return 'tooling';
	if (/\.arch\.test\.ts$/.test(path)) return 'arch';
	if (/\.heavy\.test\.ts$/.test(path)) return 'heavy';
	if (cohort.has(path)) return 'cohort';
	return 'fast';
}

/** The canonical test path for a catalog entry, whose API entries are basenames. */
export function catalogTestPath(path) {
	if (path.startsWith('apps/') || path.startsWith('packages/')) return path;
	// Editor catalog entries are relative to apps/editor; API entries are
	// basenames in apps/api/tests.
	if (path.startsWith('tests/')) return `apps/editor/${path}`;
	if (path.endsWith('.test.mjs')) return `apps/api/tests/${path}`;
	return path;
}

/** A dependency-free quality check for a repository-relative POSIX path. */
export function isRepositoryPath(path) {
	return (
		typeof path === 'string' &&
		path.length > 0 &&
		!path.startsWith('/') &&
		!path.includes('\\') &&
		!path.split('/').includes('..')
	);
}
