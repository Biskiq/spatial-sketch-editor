/**
 * The matrix and gate contract.
 *
 * The profile is Minimal or Full; the planner, not the profile, narrows what a
 * pull request runs. The gate must require exactly the jobs the plan implies,
 * admit a selected plan only at a certification boundary and refuse a merge
 * group that is not Full.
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

test('Lean is not a profile', () => {
	assert.throws(() => buildPlan('lean', { heavy: false, api: false }), /profile must be full/);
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
		const bad = gate('pull_request', 'full', {
			api: '1',
			results: { api: 'success', suite: result },
		});
		assert.notEqual(bad.status, 0, `${result} must fail`);
	}
});

test('a merge group must be Full', () => {
	const minimal = gate('merge_group', 'minimal');
	assert.notEqual(minimal.status, 0);
	assert.match(minimal.output, /merge group must run the Full profile/);
	const full = gate('merge_group', 'full', { api: '1', results: { api: 'success' } });
	assert.equal(full.status, 0, full.output);
});

test('an unknown event or profile fails', () => {
	const unknownEvent = spawnSync(process.execPath, [GATE], {
		encoding: 'utf8',
		env: { ...process.env, EVENT_NAME: 'push', CI_GATE_JOBS: JSON.stringify(jobs('full')) },
	});
	assert.notEqual(unknownEvent.status, 0);
	for (const profile of ['focused', 'lean']) {
		const unknownProfile = gate('pull_request', profile);
		assert.notEqual(unknownProfile.status, 0, profile);
		assert.match(unknownProfile.output, /unknown profile/);
	}
});

test('a selected plan is admitted only at a certification boundary', () => {
	const selected = (event, mode) => {
		const value = jobs('full');
		value.prepare.outputs = {
			...value.prepare.outputs,
			mode,
			integration_mode: 'selected',
			matrix: '{"include":[{"job":"fast 1/2"}]}',
		};
		const result = spawnSync(process.execPath, [GATE], {
			encoding: 'utf8',
			env: { ...process.env, EVENT_NAME: event, CI_GATE_JOBS: JSON.stringify(value) },
		});
		return { status: result.status, output: `${result.stdout}${result.stderr}` };
	};
	const group = selected('merge_group', 'certification');
	assert.equal(group.status, 0, group.output);
	for (const [event, mode] of [
		['pull_request', 'certification'],
		['pull_request', 'diagnostic'],
		['merge_group', 'preflight'],
	]) {
		const refused = selected(event, mode);
		assert.notEqual(refused.status, 0, `${event} ${mode}`);
		assert.match(refused.output, /selected plan requires/);
	}
	// A preflight is admitted only with its explicit readiness record, which
	// the readiness tests drive end to end.
	const preflight = selected('pull_request', 'preflight');
	assert.match(
		preflight.output,
		/preflight requires an explicit readiness request|readiness preflight record/,
	);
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
