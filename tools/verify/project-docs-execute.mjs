#!/usr/bin/env node
/**
 * T1 projection execution control.
 *
 * Deletes every docs-classified Markdown file, runs the projected test lanes,
 * and restores the files in a finally block. This is local evidence only; it
 * never writes a trusted receipt and is not a merge-gate step. The identity
 * proof is in projection.test.mjs; this script is the executable cross-check
 * required by slices.md.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const ROOT = process.cwd();
const DOCS = /^(?:(?:docs|broad-research)\/.*\.md|README\.md)$/i;
const LANES = [
	['fast', 'test:fast'],
	['arch', 'test:arch'],
	['heavy', 'test:heavy'],
	['cohort', 'test:cohort'],
];

function walk(directory) {
	const result = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.svelte-kit') {
			continue;
		}
		const path = join(directory, entry.name);
		if (entry.isDirectory()) result.push(...walk(path));
		else if (entry.isFile()) result.push(relative(ROOT, path));
	}
	return result;
}

const docs = [];
for (const path of [...walk(join(ROOT, 'docs')), ...walk(join(ROOT, 'broad-research'))]) {
	if (DOCS.test(path)) docs.push(path);
}
if (existsSync(join(ROOT, 'README.md'))) docs.push('README.md');

const backup = join(ROOT, '.harness', 'verify', 'projection-docs-backup');
if (existsSync(backup)) {
	throw new Error(`${backup} already exists; restore it before running this check`);
}
const moved = [];
const removeEmptyParents = (path) => {
	let parent = dirname(path);
	while (parent !== ROOT && parent.startsWith(ROOT)) {
		try {
			rmdirSync(parent);
		} catch {
			return;
		}
		parent = dirname(parent);
	}
};

try {
	for (const path of docs) {
		const source = join(ROOT, path);
		const target = join(backup, path);
		mkdirSync(dirname(target), { recursive: true });
		renameSync(source, target);
		moved.push(path);
		removeEmptyParents(source);
	}
	console.log(`project-docs-execute: deleted ${moved.length} docs-classified files`);
	const results = [];
	for (const [lane, script] of LANES) {
		const started = performance.now();
		let status = 0;
		try {
			execFileSync('npm', ['run', script], { cwd: ROOT, stdio: 'inherit' });
		} catch (error) {
			status = typeof error.status === 'number' ? error.status : 1;
		}
		results.push({ lane, status, ms: Math.round(performance.now() - started) });
	}
	console.log(JSON.stringify({ docs: moved.length, results }, null, 2));
	if (results.some((result) => result.status !== 0)) process.exitCode = 1;
} finally {
	for (const path of moved.reverse()) {
		const source = join(backup, path);
		const target = join(ROOT, path);
		mkdirSync(dirname(target), { recursive: true });
		renameSync(source, target);
	}
	console.log(`project-docs-execute: restored ${moved.length} files`);
}
