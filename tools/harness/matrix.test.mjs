/**
 * The matrix and gate contract.
 *
 * The same plan must describe Minimal, Lean without extra obligations, Lean with
 * them, and Full. The gate must require exactly the jobs the plan implies and
 * refuse a merge group that is not Full.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildPlan } from './matrix.mjs';

const GATE = join(import.meta.dirname, 'gate.mjs');

function required(plan) {
	return plan.requiredSuites;
}

test('Lean without heavy or API names neither obligation', () => {
	const plan = buildPlan('lean', { heavy: false, api: false });
	assert.equal(plan.fastShards, 2);
	assert.deepEqual(plan.lanes, { fast: 2, arch: 1, heavy: 0, cohort: 1 });
	assert.ok(!required(plan).includes('npm run test:heavy'));
	assert.ok(!required(plan).includes('npm run test:api'));
	assert.equal(
		plan.include.some((entry) => entry.lane === 'heavy'),
		false,
	);
});

test('Lean with heavy and API names both obligations and includes the heavy job', () => {
	const plan = buildPlan('lean', { heavy: true, api: true });
	assert.deepEqual(plan.lanes, { fast: 2, arch: 1, heavy: 1, cohort: 1 });
	assert.ok(required(plan).includes('npm run test:heavy'));
	assert.ok(required(plan).includes('npm run test:api'));
	const heavy = plan.include.find((entry) => entry.lane === 'heavy');
	assert.ok(heavy);
	assert.deepEqual(heavy.suites, ['npm run test:heavy']);
});

test('Lean with API but without heavy keeps only the API obligation', () => {
	const plan = buildPlan('lean', { heavy: false, api: true });
	assert.equal(plan.lanes.heavy, 0);
	assert.ok(required(plan).includes('npm run test:api'));
	assert.ok(!required(plan).includes('npm run test:heavy'));
});

test('Full runs four fast shards and requires every suite', () => {
	const plan = buildPlan('full', { heavy: true, api: true });
	assert.equal(plan.fastShards, 4);
	assert.equal(plan.include.filter((entry) => entry.lane === 'fast').length, 4);
	assert.equal(required(plan).length, 14);
	assert.ok(required(plan).includes('npm run test:api'));
	assert.ok(required(plan).includes('npm run test:heavy'));
	// The static producers are required evidence without being matrix jobs.
	assert.ok(required(plan).includes('npm run test:tooling'));
	assert.ok(required(plan).includes('docs-check'));
	assert.equal(
		plan.include.some((entry) => entry.suites.includes('npm run test:tooling')),
		false,
	);
	assert.equal(
		plan.include.some((entry) => entry.suites.includes('docs-check')),
		false,
	);
});

test('Full refuses to describe itself without heavy or API evidence', () => {
	assert.throws(() => buildPlan('full', { heavy: false, api: true }), /requires heavy and API/);
	assert.throws(() => buildPlan('full', { heavy: true, api: false }), /requires heavy and API/);
});

function jobs(profile, { api = '0', results = {} } = {}) {
	const output = (value) => ({ result: 'success', outputs: { profile, api, ...value } });
	const base = {
		prepare: output({}),
		discover: { result: 'success', outputs: {} },
		lint: { result: 'success', outputs: {} },
		suite: { result: 'success', outputs: {} },
	};
	for (const [id, result] of Object.entries(results)) {
		if (base[id]) base[id].result = result;
		else base[id] = { result, outputs: {} };
	}
	return base;
}

function gate(event, plan, options) {
	const result = spawnSync(process.execPath, [GATE], {
		encoding: 'utf8',
		env: {
			...process.env,
			EVENT_NAME: event,
			CI_GATE_JOBS: JSON.stringify(jobs(plan, options)),
		},
	});
	return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

test('Minimal requires only prepare', () => {
	const result = gate('pull_request', 'minimal');
	assert.equal(result.status, 0, result.output);
});

test('Lean without API requires no API job', () => {
	const result = gate('pull_request', 'lean', { api: '0' });
	assert.equal(result.status, 0, result.output);
});

test('Lean with API requires a successful API job', () => {
	const good = gate('pull_request', 'lean', { api: '1', results: { api: 'success' } });
	assert.equal(good.status, 0, good.output);
	const missing = spawnSync(process.execPath, [GATE], {
		encoding: 'utf8',
		env: {
			...process.env,
			EVENT_NAME: 'pull_request',
			CI_GATE_JOBS: JSON.stringify(jobs('lean', { api: '1' })),
		},
	});
	assert.notEqual(missing.status, 0);
	assert.match(`${missing.stdout}${missing.stderr}`, /expected job api is missing/);
});

test('Full requires every lane and the API job', () => {
	const result = gate('pull_request', 'full', { api: '1', results: { api: 'success' } });
	assert.equal(result.status, 0, result.output);
	const missing = spawnSync(process.execPath, [GATE], {
		encoding: 'utf8',
		env: {
			...process.env,
			EVENT_NAME: 'pull_request',
			CI_GATE_JOBS: JSON.stringify(jobs('full', { api: '1' })),
		},
	});
	assert.notEqual(missing.status, 0);
});

test('a failed, skipped or cancelled required job fails', () => {
	for (const result of ['failure', 'skipped', 'cancelled']) {
		const bad = gate('pull_request', 'lean', { results: { suite: result } });
		assert.notEqual(bad.status, 0, `${result} must fail`);
	}
});

test('a merge group must be Full', () => {
	const lean = gate('merge_group', 'lean', { api: '1', results: { api: 'success' } });
	assert.notEqual(lean.status, 0);
	assert.match(lean.output, /merge group must run the Full profile/);
	const full = gate('merge_group', 'full', { api: '1', results: { api: 'success' } });
	assert.equal(full.status, 0, full.output);
});

test('an unknown event or profile fails', () => {
	const unknownEvent = spawnSync(process.execPath, [GATE], {
		encoding: 'utf8',
		env: { ...process.env, EVENT_NAME: 'push', CI_GATE_JOBS: JSON.stringify(jobs('lean')) },
	});
	assert.notEqual(unknownEvent.status, 0);
	const unknownProfile = gate('pull_request', 'focused');
	assert.notEqual(unknownProfile.status, 0);
});

test('the workflow enables merge-group matrix cancellation and cancel steps', () => {
	const workflow = readFileSync(join('.github', 'workflows', 'merge-gate.yml'), 'utf8');
	assert.match(workflow, /fail-fast: \$\{\{ github\.event_name == 'merge_group' \}\}/);
	assert.match(workflow, /Cancel merge-group siblings on failure/g);
	assert.doesNotMatch(workflow, /name: verification evidence/);
	assert.match(
		workflow,
		/name: .*github\.event\.label\.name != 'verify'.*'unrelated label event' \|\| 'merge gate'/,
	);
});
