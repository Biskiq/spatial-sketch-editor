/**
 * Selective integration controls.
 *
 * A domain narrows only when it is enabled, main is green with a complete
 * postsubmit certification, and the plan is sound. Every other case keeps the
 * Full population, including the fail-closed ones.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { account } from './accounting.mjs';
import { certifyIntegration, integrationPlan } from './integration.mjs';
import {
	BASE,
	HEAD,
	SUITE_BY_LANE,
	VERIFIER,
	fixtureCertification,
	fixtureExecution,
	fixtureManifest,
	fixtureMembership,
} from './pr3-fixtures.mjs';

const TEST_PATHS = [
	'apps/x/tests/a.test.ts',
	'apps/x/tests/b.arch.test.ts',
	'apps/x/tests/c.heavy.test.ts',
	'apps/x/tests/d.test.ts',
];

const PLAN = {
	schemaVersion: 1,
	kind: 'plan',
	digest: 'p'.repeat(64),
	full: false,
	obligations: [
		{
			id: 'core.fast',
			mode: 'envelope',
			files: ['apps/x/tests/a.test.ts'],
			reasons: ['apps/x/src/a.ts is inside core.fast'],
		},
	],
	suites: {
		[SUITE_BY_LANE.fast]: { files: ['apps/x/tests/a.test.ts'] },
	},
};

function manifestWithApi() {
	const manifest = fixtureManifest();
	manifest.suites.push({
		name: 'npm run check:api',
		lane: 'checks',
		inventory: 'command',
		required: true,
	});
	manifest.obligations.push({
		id: 'api.checks',
		owner: 'api',
		domain: 'api',
		harmClass: 'consequential',
		freshness: 'tree',
		readsDocs: false,
		producers: { checks: 'npm run check:api' },
		tests: [],
		envelope: ['apps/api/**'],
	});
	return manifest;
}

const SAFETY_NET = fixtureCertification({ purpose: 'postsubmit' });

test('with no domain enabled the integration gate is Full', () => {
	const manifest = fixtureManifest();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: {},
		safetyNet: SAFETY_NET,
	});
	assert.equal(plan.mode, 'full');
	assert.match(plan.reason, /no integration domain/);
	assert.deepEqual(plan.enabled, []);
});

test('no postsubmit safety net keeps every domain Full', () => {
	const manifest = fixtureManifest();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: { VERIFY_INTEGRATION_DOMAINS: 'core' },
		safetyNet: null,
	});
	assert.equal(plan.mode, 'full');
	assert.match(plan.reason, /no postsubmit certification/);
});

test('an unknown domain keeps every domain Full', () => {
	const manifest = fixtureManifest();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: { VERIFY_INTEGRATION_DOMAINS: 'core,typo' },
		safetyNet: SAFETY_NET,
	});
	assert.equal(plan.mode, 'full');
	assert.equal(plan.code, 'unknown-domain');
	assert.deepEqual(plan.refused, ['typo']);
});

test('a planner or store error falls back to Full', () => {
	const plan = integrationPlan({
		manifest: fixtureManifest(),
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: { VERIFY_INTEGRATION_DOMAINS: 'core' },
		safetyNet: SAFETY_NET,
		error: 'artifact download failed',
	});
	assert.equal(plan.mode, 'full');
	assert.equal(plan.code, 'A7');
});

test('an enabled domain narrows only itself and keeps the rest Full', () => {
	const manifest = manifestWithApi();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: { VERIFY_INTEGRATION_DOMAINS: 'core' },
		safetyNet: SAFETY_NET,
	});
	assert.equal(plan.mode, 'selected');
	assert.deepEqual(plan.selected, ['core.fast']);
	assert.deepEqual(plan.deferred, ['core.arch', 'core.cohort', 'core.heavy']);
	assert.deepEqual(plan.forcedFull, ['api.checks']);
	assert.deepEqual(plan.requiredSuites, [SUITE_BY_LANE.fast, 'npm run check:api'].sort());
	assert.equal(plan.expectedInventory, 'admitted-discovery');
});

test('a red domain is never narrowed', () => {
	const manifest = manifestWithApi();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: { VERIFY_INTEGRATION_DOMAINS: 'core' },
		safetyNet: SAFETY_NET,
		redDomains: ['core'],
	});
	assert.equal(plan.mode, 'selected');
	assert.deepEqual(plan.paused, ['core']);
	assert.deepEqual(plan.selected, []);
	assert.deepEqual(plan.deferred, []);
	assert.ok(plan.forcedFull.includes('core.fast'));
});

test('an integration certification covers the plan exactly', () => {
	const manifest = manifestWithApi();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: { VERIFY_INTEGRATION_DOMAINS: 'core' },
		safetyNet: SAFETY_NET,
	});
	const membership = {
		...fixtureMembership(),
		'npm run check:api': { shards: [null], files: [] },
	};
	const executions = [
		fixtureExecution({ lane: 'fast' }),
		{
			...fixtureExecution({ lane: 'fast' }),
			suite: 'npm run check:api',
			files: [],
			cases: [],
		},
	];
	const result = certifyIntegration({
		manifest,
		plan,
		executions,
		membership,
		policyEpoch: VERIFIER.policyEpoch,
		verifier: VERIFIER,
		headSha: HEAD,
		baseSha: BASE,
		account,
	});
	assert.equal(result.ok, true, result.reason);
	assert.equal(result.certification.purpose, 'integration');
	assert.equal(result.certification.status, 'complete');
});

test('a deferred set that differs from the plan is refused', () => {
	const manifest = manifestWithApi();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: { VERIFY_INTEGRATION_DOMAINS: 'core' },
		safetyNet: SAFETY_NET,
	});
	const tampered = { ...plan, deferred: [] };
	const result = certifyIntegration({
		manifest,
		plan: tampered,
		executions: [fixtureExecution({ lane: 'fast' })],
		membership: fixtureMembership(),
		policyEpoch: VERIFIER.policyEpoch,
		verifier: VERIFIER,
		headSha: HEAD,
		baseSha: BASE,
		account,
	});
	assert.equal(result.ok, false);
	assert.match(result.reason, /declared/);
});

test('a Full integration plan is not certified as selected', () => {
	const manifest = fixtureManifest();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: {},
		safetyNet: SAFETY_NET,
	});
	const result = certifyIntegration({
		manifest,
		plan,
		executions: [],
		membership: {},
		policyEpoch: VERIFIER.policyEpoch,
		verifier: VERIFIER,
		account,
	});
	assert.equal(result.ok, false);
	assert.match(result.reason, /no integration domain is enabled/);
});
