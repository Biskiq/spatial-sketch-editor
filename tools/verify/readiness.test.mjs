/**
 * Readiness trigger controls.
 *
 * A diagnostic push must never collect the canonical case inventory once C5 is
 * on, and an explicit request must be the only thing that starts certification.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
	READINESS_LABEL,
	diagnosticSelection,
	labelAction,
	readinessPreflight,
	readinessRequest,
} from './readiness.mjs';
import { fixtureManifest } from './pr3-fixtures.mjs';

test('only an explicit per-SHA request starts certification', () => {
	assert.deepEqual(readinessRequest({ eventName: 'workflow_dispatch' }), {
		requested: true,
		trigger: 'workflow_dispatch',
	});
	assert.deepEqual(
		readinessRequest({ eventName: 'pull_request', action: 'labeled', label: READINESS_LABEL }),
		{
			requested: true,
			trigger: 'label',
		},
	);
	assert.deepEqual(readinessRequest({ eventName: 'pull_request', action: 'ready_for_review' }), {
		requested: true,
		trigger: 'ready_for_review',
	});
	assert.equal(
		readinessRequest({ eventName: 'pull_request', action: 'synchronize' }).requested,
		false,
	);
	assert.equal(readinessRequest({ eventName: 'merge_group' }).requested, false);
	assert.equal(readinessRequest({ eventName: 'pull_request', draft: true }).requested, false);
});

test('the readiness label is cleared on a new push', () => {
	assert.deepEqual(
		labelAction({ eventName: 'pull_request', action: 'synchronize', labels: [READINESS_LABEL] }),
		{ remove: true, label: READINESS_LABEL },
	);
	assert.equal(
		labelAction({ eventName: 'pull_request', action: 'opened', labels: [READINESS_LABEL] }).remove,
		false,
	);
	assert.equal(
		labelAction({ eventName: 'pull_request', action: 'synchronize', labels: [] }).remove,
		false,
	);
});

test('a diagnostic push selects only the cheap lanes and collects nothing', () => {
	const manifest = fixtureManifest();
	const selection = diagnosticSelection({
		manifest,
		changed: [{ path: 'apps/x/tests/b.arch.test.ts' }, { path: 'apps/x/src/a.ts' }],
	});
	assert.equal(selection.collect, 'none');
	assert.equal(selection.discovery, 'deferred');
	assert.equal(selection.purpose, 'diagnostic');
	assert.deepEqual(selection.suites.sort(), ['npm run check', 'npm run test:arch']);
});

test('a documentation-only diagnostic push selects nothing expensive', () => {
	const manifest = fixtureManifest();
	const selection = diagnosticSelection({
		manifest,
		changed: [{ path: 'docs/reference/notes.md' }],
	});
	assert.equal(selection.collect, 'none');
	assert.deepEqual(selection.suites, []);
});

test('a readiness request is a preflight that produces receipts', () => {
	const plan = { digest: 'p'.repeat(64), obligations: [{ id: 'core.fast' }], suites: {} };
	const preflight = readinessPreflight({ plan, trigger: 'label' });
	assert.equal(preflight.purpose, 'preflight');
	assert.equal(preflight.collect, 'admitted-or-fresh');
	assert.equal(preflight.receipts, 'produce');
	assert.equal(preflight.requestedBy, 'label');
	assert.equal(preflight.digest, plan.digest, 'the plan identity is unchanged');
});

test('readiness CLI binds a preflight to the source, execution and base that gate checks', async (t) => {
	const { ciEnv, cli, commit, readJsonFile, scratchRepository, script } = await import(
		'./scratch.mjs'
	);
	const { join } = await import('node:path');
	const repo = scratchRepository();
	t.after(repo.remove);
	const base = repo.head();
	const source = commit(repo.root, { 'src/value.txt': '2\n' }, 'source');
	const execution = commit(repo.root, { 'src/value.txt': '3\n' }, 'synthetic execution');
	const env = ciEnv({
		event: 'pull_request',
		sha: execution,
		runId: 1,
		extra: { SOURCE_HEAD: source, VERIFY_READINESS: '1' },
	});
	for (const action of ['opened', 'synchronize', 'reopened', 'labeled', 'ready_for_review']) {
		const args = [
			'readiness',
			'--base',
			base,
			'--action',
			action,
			'--labels',
			'verify,unrelated',
			'--label',
			'unrelated',
		];
		const result = await cli(repo.root, args, env);
		assert.equal(result.status, 0, result.stderr);
		const { mode } = readJsonFile(join(repo.root, '.harness/verify/readiness.json'));
		assert.equal(mode, action === 'ready_for_review' ? 'preflight' : 'diagnostic', action);
	}
	const planned = await cli(
		repo.root,
		['plan', '--base', base, '--head', execution, '--shadow', '--out', '.harness/verify/plan.json'],
		env,
	);
	assert.equal(planned.status, 0, planned.stderr);
	const bound = await cli(
		repo.root,
		[
			'readiness',
			'--base',
			base,
			'--action',
			'ready_for_review',
			'--plan',
			'.harness/verify/plan.json',
		],
		env,
	);
	assert.equal(bound.status, 0, bound.stderr);
	const record = readJsonFile(join(repo.root, '.harness/verify/readiness-preflight.json'));
	assert.ok(record.digest, 'the preflight carries the real plan, not a placeholder');
	assert.deepEqual([record.headSha, record.executionHead, record.base], [source, execution, base]);
	const success = { result: 'success' };
	const jobs = {
		prepare: { ...success, outputs: { profile: 'lean', mode: 'preflight' } },
		discover: success,
		lint: success,
		suite: success,
	};
	const gate = (extra = {}) =>
		script(repo.root, 'tools/harness/gate.mjs', [], {
			...env,
			EVENT_NAME: 'pull_request',
			READINESS_BASE: base,
			CI_GATE_JOBS: JSON.stringify(jobs),
			...extra,
		});
	{
		const g = await gate();
		assert.equal(g.status, 0, `${g.stderr}${g.stdout}`);
	}
	for (const mismatch of [
		{ VERIFY_READINESS: '0' },
		{ SOURCE_HEAD: base },
		{ GITHUB_SHA: source },
		{ READINESS_BASE: source },
	]) {
		assert.equal((await gate(mismatch)).status, 1);
	}
	const labelResult = await cli(
		repo.root,
		['readiness', '--base', base, '--action', 'labeled', '--label', 'verify'],
		env,
	);
	assert.equal(labelResult.status, 0, labelResult.stderr);
	assert.equal((await gate()).status, 0);
});

test('the plan records the fast shard layout the event schedules', async (t) => {
	const { ciEnv, cli, commit, readJsonFile, scratchRepository } = await import('./scratch.mjs');
	const { join } = await import('node:path');
	const repo = scratchRepository();
	t.after(repo.remove);
	const base = repo.head();
	const head = commit(repo.root, { 'src/value.txt': '2\n' }, 'ordinary change');
	const layout = async (event, extra = []) => {
		const env = event
			? ciEnv({ event, sha: head, runId: 1 })
			: { ...process.env, GITHUB_EVENT_NAME: '' };
		const out = '.harness/verify/layout-plan.json';
		const result = await cli(
			repo.root,
			['plan', '--base', base, '--head', head, ...extra, '--out', out],
			env,
		);
		assert.equal(result.status, 0, result.stderr);
		return readJsonFile(join(repo.root, out));
	};
	// An ordinary merge group runs the Full profile, so its claim and the
	// anchor both expect four fast shards whatever the delta selects. A pull
	// request runs Lean, even when the planner falls back to Full.
	assert.equal((await layout('merge_group')).lanes.fast, 4);
	assert.equal((await layout('push')).lanes.fast, 4);
	assert.equal((await layout('workflow_dispatch')).lanes.fast, 4);
	assert.equal((await layout('pull_request')).lanes.fast, 2);
	assert.equal((await layout('pull_request', ['--base-policy'])).lanes.fast, 4);
	assert.equal((await layout(null)).lanes, undefined, 'outside CI the plan keeps its own rule');
});
