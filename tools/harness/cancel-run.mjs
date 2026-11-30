#!/usr/bin/env node
/**
 * Cancel the remaining verification jobs of a failed merge group.
 *
 * A merge group is one batch: once any required lane fails, the batch cannot
 * merge and its remaining diagnostics are discarded work. GitHub has no
 * per-sibling cancellation API, so the failing job cancels its own run. Pull
 * requests never take this path; their diagnostics are kept and reported.
 *
 * Cancellation is best effort by design. The job is already failing, which
 * fixes the merge-group verdict; a failed cancellation call must not hide the
 * original failure behind a second error.
 */
export async function cancelRun({ env = process.env, fetchImpl = fetch } = {}) {
	const event = env.GITHUB_EVENT_NAME ?? env.EVENT_NAME ?? null;
	if (event !== 'merge_group') return { cancelled: false, reason: 'not a merge group' };
	const token = env.GH_TOKEN ?? env.GITHUB_TOKEN;
	const repository = env.GITHUB_REPOSITORY;
	const runId = env.GITHUB_RUN_ID;
	if (!token) throw new Error('merge group cancellation needs GH_TOKEN or GITHUB_TOKEN');
	if (typeof repository !== 'string' || !/^[^/]+\/[^/]+$/.test(repository)) {
		throw new Error('merge group cancellation needs GITHUB_REPOSITORY owner/name');
	}
	if (typeof runId !== 'string' || !/^\d+$/.test(runId)) {
		throw new Error('merge group cancellation needs GITHUB_RUN_ID');
	}
	const response = await fetchImpl(
		`https://api.github.com/repos/${repository}/actions/runs/${runId}/cancel`,
		{
			method: 'POST',
			headers: {
				Accept: 'application/vnd.github+json',
				Authorization: `Bearer ${token}`,
				'X-GitHub-Api-Version': '2022-11-28',
			},
		},
	);
	// 202: cancellation accepted. 409: the run already completed; nothing to
	// cancel, and the original job result still stands.
	if (response.status === 202) return { cancelled: true, reason: 'cancel accepted' };
	if (response.status === 409) return { cancelled: false, reason: 'run already completed' };
	throw new Error(`GitHub refused the cancellation (HTTP ${response.status})`);
}

if (process.argv[1] && import.meta.url.endsWith('/cancel-run.mjs')) {
	try {
		const result = await cancelRun();
		console.log(`cancel-run: ${result.reason}`);
	} catch (error) {
		// The job has already failed; surface the cancellation problem without
		// replacing that failure with an exit-code-only stack trace.
		console.error(`cancel-run: ${error.message}`);
		process.exitCode = 0;
	}
}
