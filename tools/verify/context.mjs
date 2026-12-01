/**
 * Git context for the CLI: policy refs, declared history inputs and fetching a
 * producer commit when the gate checkout does not contain it.
 */
import { execFileSync } from 'node:child_process';

import { verifierAt } from './snapshot.mjs';

function git(root, ...args) {
	return execFileSync('git', args, {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
		stdio: ['ignore', 'pipe', 'pipe'],
	});
}

export function commitIsPresent(root, sha) {
	try {
		git(root, 'cat-file', '-e', `${sha}^{commit}`);
		return true;
	} catch {
		return false;
	}
}

export function fetchCommit(root, sha) {
	git(root, 'fetch', '--no-tags', '--depth=1', 'origin', sha);
}

/** Main's verifier: workflow blob, harness tree, engine tree and manifest. */
export function verifierForRef(root, ref = 'origin/main') {
	return verifierAt(root, { revision: ref });
}

/**
 * The blob of every declared history input at main.
 *
 * A missing main ref yields null rather than a fabricated digest; admission
 * then refuses the history obligation instead of guessing.
 */
export function mainBlobs(root, manifest, ref = 'origin/main') {
	const value = {};
	for (const obligation of manifest.obligations) {
		for (const input of obligation.declaredInputs ?? []) {
			try {
				value[input.path] = git(root, 'rev-parse', `${ref}:${input.path}`).trim();
			} catch {
				value[input.path] = null;
			}
		}
	}
	return value;
}
