/**
 * Git context for the CLI: policy refs, declared history inputs and fetching a
 * producer commit when the gate checkout does not contain it.
 *
 * A merge group executes a synthetic commit whose parents are the declared base
 * and the PR source head. A depth-1 checkout grafts that commit with no parents,
 * so the source identity is derived where the parents are actually present
 * (the depth-2 prepare job) and passed down as `SOURCE_HEAD`. Deriving it from a
 * shallow commit is never allowed to guess.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { verifierAt } from './snapshot.mjs';

const SHA = /^[0-9a-f]{40}$/;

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

/**
 * Fetch one commit and its trees, never its history.
 *
 * A public repository fetches anonymously; a token is only used as a fallback
 * so a private mirror or a rate-limited runner can still resolve the producer.
 * The token is passed to git through the environment, never through argv or a
 * URL, so it cannot appear in a log or a reflog.
 */
export function fetchCommit(root, sha, { token = null } = {}) {
	if (token) {
		execFileSync(
			'git',
			['-c', 'credential.helper=', 'fetch', '--no-tags', '--depth=1', 'origin', sha],
			{
				cwd: root,
				encoding: 'utf8',
				maxBuffer: 64 * 1024 * 1024,
				stdio: ['ignore', 'pipe', 'pipe'],
				env: {
					...process.env,
					GIT_CONFIG_COUNT: '1',
					GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
					GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
				},
			},
		);
		return;
	}
	git(root, 'fetch', '--no-tags', '--depth=1', 'origin', sha);
}

/**
 * Make a commit available locally, or report that it is not.
 *
 * Ordering matters: every caller resolves the verifier and the tree only after
 * this returns true. A producer commit that cannot be fetched is a named
 * refusal, never an unhandled error.
 */
export function ensureCommit(root, sha, { token = process.env.GITHUB_TOKEN } = {}) {
	if (typeof sha !== 'string' || !SHA.test(sha)) return false;
	if (commitIsPresent(root, sha)) return true;
	try {
		fetchCommit(root, sha);
	} catch {
		// Anonymous fetch refused; try the job token before giving up.
	}
	if (commitIsPresent(root, sha)) return true;
	if (token) {
		try {
			fetchCommit(root, sha, { token });
		} catch {
			// The refusal below is the answer; the reason is reported by the caller.
		}
	}
	return commitIsPresent(root, sha);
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

/**
 * The two parents of a merge-group commit, from the trusted event.
 *
 * Only a checkout that actually contains the parents can answer this. A
 * shallow graft has no parents and returns null, so the caller must use the
 * identity derived by the depth-2 prepare job instead of guessing.
 */
export function groupParents(root, base, { revision = 'HEAD' } = {}) {
	if (typeof base !== 'string' || !SHA.test(base)) return null;
	let parents;
	try {
		parents = git(root, 'rev-list', '--parents', '-n1', revision).trim().split(/\s+/).slice(1);
	} catch {
		return null;
	}
	if (!parents.includes(base)) return null;
	const candidate = parents.find((parent) => parent !== base) ?? null;
	return candidate ? { base, candidate } : null;
}

/**
 * The source head of this run, from the trusted event metadata.
 *
 * `pull_request` names it directly. `merge_group` names it only through the
 * synthetic commit's parents, which is why prepare computes it once and the
 * shallow suite jobs receive it.
 */
export function eventSourceHead(root, { revision = 'HEAD' } = {}) {
	const name = process.env.GITHUB_EVENT_NAME;
	const path = process.env.GITHUB_EVENT_PATH;
	if (!name || !path) return null;
	let event;
	try {
		event = JSON.parse(readFileSync(path, 'utf8'));
	} catch {
		return null;
	}
	if (name === 'pull_request') return event.pull_request?.head?.sha ?? null;
	if (name === 'merge_group') {
		const parents = groupParents(root, event.merge_group?.base_sha, { revision });
		return parents?.candidate ?? null;
	}
	return null;
}
