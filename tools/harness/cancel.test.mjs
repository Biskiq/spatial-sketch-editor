/**
 * Merge-group cancellation controls.
 *
 * A pull request never cancels its siblings; a failed merge group cancels the
 * run through the Actions API. An already-completed run (409) is tolerated.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { cancelRun } from './cancel-run.mjs';

function fakeFetch(status = 202) {
	const calls = [];
	const fetchImpl = async (url, options) => {
		calls.push({ url, options });
		return { status };
	};
	return { calls, fetchImpl };
}

const ENV = {
	GITHUB_EVENT_NAME: 'merge_group',
	GITHUB_REPOSITORY: 'Biskiq/spatial-sketch-editor',
	GITHUB_RUN_ID: '12345',
	GH_TOKEN: 'token',
};

test('a merge group cancels its own run', async () => {
	const { calls, fetchImpl } = fakeFetch(202);
	const result = await cancelRun({ env: ENV, fetchImpl });
	assert.equal(result.cancelled, true);
	assert.equal(calls.length, 1);
	assert.equal(
		calls[0].url,
		'https://api.github.com/repos/Biskiq/spatial-sketch-editor/actions/runs/12345/cancel',
	);
	assert.equal(calls[0].options.method, 'POST');
	assert.equal(calls[0].options.headers.Authorization, 'Bearer token');
});

test('a pull request never cancels', async () => {
	const { calls, fetchImpl } = fakeFetch();
	const result = await cancelRun({ env: { ...ENV, GITHUB_EVENT_NAME: 'pull_request' }, fetchImpl });
	assert.equal(result.cancelled, false);
	assert.equal(calls.length, 0);
});

test('an already completed run is tolerated', async () => {
	const { fetchImpl } = fakeFetch(409);
	const result = await cancelRun({ env: ENV, fetchImpl });
	assert.equal(result.cancelled, false);
	assert.match(result.reason, /already completed/);
});

test('an unexpected API status is an error', async () => {
	const { fetchImpl } = fakeFetch(500);
	await assert.rejects(() => cancelRun({ env: ENV, fetchImpl }), /HTTP 500/);
});

test('cancellation refuses to guess its identity', async () => {
	const { fetchImpl } = fakeFetch();
	await assert.rejects(
		() => cancelRun({ env: { ...ENV, GITHUB_RUN_ID: 'not-a-run' }, fetchImpl }),
		/GITHUB_RUN_ID/,
	);
	await assert.rejects(
		() => cancelRun({ env: { ...ENV, GITHUB_REPOSITORY: 'not-a-repo' }, fetchImpl }),
		/GITHUB_REPOSITORY/,
	);
	await assert.rejects(() => cancelRun({ env: { ...ENV, GH_TOKEN: '' }, fetchImpl }), /GH_TOKEN/);
});
