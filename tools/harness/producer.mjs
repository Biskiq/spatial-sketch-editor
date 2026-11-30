/**
 * Producer identity for every execution that writes evidence.
 *
 * The source head, execution head and job are different facts. A pull request
 * executes a synthetic merge commit while its source is the PR head; a merge
 * group executes another synthetic commit whose source is its non-base parent.
 * Evidence must carry both identities so admission can compare the execution
 * against the trusted run and the source against the artifact lookup.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { mainBlobs } from '../verify/context.mjs';
import { loadManifest } from '../verify/manifest.mjs';
import { runnerInfo } from '../verify/snapshot.mjs';

/** The non-base parent of the synthetic merge-group commit, or null. */
export function mergeGroupSourceHead(root = process.cwd()) {
	if (process.env.GITHUB_EVENT_NAME !== 'merge_group' || !process.env.GITHUB_EVENT_PATH)
		return null;
	try {
		const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
		const base = event.merge_group?.base_sha;
		if (!base) return null;
		const parents = execFileSync('git', ['rev-list', '--parents', '-n1', 'HEAD'], {
			cwd: root,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		})
			.trim()
			.split(/\s+/)
			.slice(1);
		if (!parents.includes(base)) return null;
		return parents.find((parent) => parent !== base) ?? null;
	} catch {
		// The workflow event is the authority for a synthetic group parent. A
		// missing event leaves the source identity absent rather than guessing.
		return null;
	}
}

/**
 * The evidence producer for this execution.
 *
 * A merge group has no SOURCE_HEAD: its source is derived from the trusted
 * event and the synthetic commit's parents. If that derivation is unavailable,
 * sourceHead is null and sealing refuses instead of substituting the group
 * commit.
 */
export function producerForExecution({ root = process.cwd(), job = null } = {}) {
	const executionHead = process.env.GITHUB_SHA ?? null;
	const configuredSourceHead = process.env.SOURCE_HEAD || null;
	const mergeGroup = process.env.GITHUB_EVENT_NAME === 'merge_group';
	const sourceHead = mergeGroup
		? (mergeGroupSourceHead(root) ?? configuredSourceHead ?? null)
		: (configuredSourceHead ?? executionHead);
	return {
		repository: process.env.GITHUB_REPOSITORY ?? 'local/repository',
		workflow: process.env.GITHUB_WORKFLOW ?? 'Merge gate',
		workflowPath: '.github/workflows/merge-gate.yml',
		event: process.env.GITHUB_EVENT_NAME ?? null,
		runId: process.env.GITHUB_RUN_ID ? Number(process.env.GITHUB_RUN_ID) : null,
		attempt: process.env.GITHUB_RUN_ATTEMPT ? Number(process.env.GITHUB_RUN_ATTEMPT) : 1,
		job: job ?? process.env.GITHUB_JOB ?? null,
		sourceHead,
		executionHead,
		headSha: sourceHead,
		sourceRepository: process.env.GITHUB_REPOSITORY ?? null,
		headRepository: process.env.GITHUB_REPOSITORY ?? null,
		headBranch: process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || null,
		runner: runnerInfo(),
	};
}

/**
 * Capture the declared main inputs at execution time.
 *
 * A missing main ref or declaration leaves the value null; admission then
 * refuses the required input instead of reconstructing it from the receipt.
 */
export function executionInputsFor(root = process.cwd()) {
	try {
		return mainBlobs(root, loadManifest(root));
	} catch {
		return null;
	}
}
