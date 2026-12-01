/**
 * Audit controls.
 *
 * The audit is the only place where a cached, shared or inherited answer must
 * never appear. Every control removes one property of a genuine fresh run.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { auditPlan, certifyAudit } from './audit.mjs';
import {
	BASE,
	HEAD,
	VERIFIER,
	fixtureDiscoveries,
	fixtureExecution,
	fixtureManifest,
	fixtureMembership,
} from './pr3-fixtures.mjs';

const RUN = '100';

function completeInput(overrides = {}) {
	const manifest = fixtureManifest();
	return {
		manifest,
		plan: auditPlan({ manifest, head: HEAD, base: BASE, createdAt: '2026-12-01T00:00:00.000Z' }),
		headSha: HEAD,
		baseSha: BASE,
		verifier: VERIFIER,
		runId: RUN,
		executions: ['fast', 'arch', 'heavy', 'cohort'].map((lane) =>
			fixtureExecution({
				lane,
				runId: RUN,
				event: 'schedule',
				isolation: 'isolated',
				startedAt: '2026-12-01T00:10:00.000Z',
			}),
		),
		membership: fixtureMembership(),
		discoveries: fixtureDiscoveries({ runId: RUN, event: 'schedule' }),
		...overrides,
	};
}

test('the audit plan is fresh, isolated and complete', () => {
	const plan = auditPlan({
		manifest: fixtureManifest(),
		head: HEAD,
		createdAt: '2026-12-01T00:00:00.000Z',
	});
	assert.equal(plan.purpose, 'audit');
	assert.equal(plan.reuse, 'never');
	assert.equal(plan.collect, 'fresh');
	assert.equal(plan.isolation, 'isolated');
	assert.equal(plan.obligations.length, 4);
	assert.equal(plan.requiredSuites.length, 4);
});

test('a fresh, isolated, complete run certifies', () => {
	const result = certifyAudit(completeInput());
	assert.equal(result.ok, true);
	assert.equal(result.certification.purpose, 'audit');
	assert.equal(result.certification.status, 'complete');
	assert.equal(result.certification.producer.isolation, 'isolated');
});

test('the audit never consumes an admitted receipt', () => {
	const result = certifyAudit(
		completeInput({
			admittedReceipts: [{ admitted: true, obligation: 'core.fast', suite: 'npm run test:fast' }],
		}),
	);
	assert.equal(result.ok, false);
	assert.match(result.failures.join(' '), /consumed admitted receipts/);
});

test('an execution from another run is stale', () => {
	const input = completeInput();
	input.executions = input.executions.map((execution, index) =>
		index === 0
			? { ...execution, producer: { ...execution.producer, runId: '999' } }
			: execution,
	);
	const result = certifyAudit(input);
	assert.equal(result.ok, false);
	assert.match(result.failures.join(' '), /not this audit/);
});

test('a shared-isolation execution fails the audit', () => {
	const input = completeInput();
	input.executions = input.executions.map((execution, index) =>
		index === 3 ? { ...execution, isolation: 'lane' } : execution,
	);
	const result = certifyAudit(input);
	assert.equal(result.ok, false);
	assert.match(result.failures.join(' '), /did not run fully isolated/);
});

test('an execution that started before the plan is not fresh', () => {
	const input = completeInput();
	input.executions = input.executions.map((execution) => ({
		...execution,
		startedAt: '2026-11-30T23:00:00.000Z',
	}));
	const result = certifyAudit(input);
	assert.equal(result.ok, false);
	assert.match(result.failures.join(' '), /started before the audit plan/);
});

test('an execution report is never the expected population', () => {
	const input = completeInput();
	input.discoveries = input.discoveries.filter((entry) => entry.lane !== 'fast');
	const result = certifyAudit(input);
	assert.equal(result.ok, false);
	assert.match(result.failures.join(' '), /no fresh canonical discovery for fast/);
});

test('admitted discovery is not fresh discovery', () => {
	const input = completeInput();
	input.discoveries = input.discoveries.map((entry) =>
		entry.lane === 'fast' ? { ...entry, admitted: { identity: 'x' } } : entry,
	);
	const result = certifyAudit(input);
	assert.equal(result.ok, false);
	assert.match(result.failures.join(' '), /admitted, not collected/);
});

test('a missing obligation fails the audit', () => {
	const input = completeInput();
	input.executions = input.executions.filter((execution) => execution.suite !== 'npm run test:cohort');
	const result = certifyAudit(input);
	assert.equal(result.ok, false);
	assert.match(result.failures.join(' '), /core\.cohort/);
});
