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
import { digest } from './canonical.mjs';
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
import { safetyNetState } from './safetynet.mjs';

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

/**
 * The safety net for BASE: main's push run for exactly that commit succeeded
 * and uploaded a complete certification whose id names its bytes and whose
 * rows prove every obligation in `manifest`.
 */
function safetyNet(
	manifest,
	{ later = [], issues = [], certification = {}, run = {}, verifier = VERIFIER } = {},
) {
	const value = {
		...fixtureCertification({
			rows: manifest.obligations.map((obligation) => ({ id: obligation.id, status: 'satisfied' })),
		}),
		headSha: BASE,
		...certification,
	};
	return safetyNetState({
		manifest,
		base: BASE,
		verifier,
		run: { id: 700, event: 'push', head_sha: BASE, conclusion: 'success', ...run },
		certification: { ...value, id: certification.id ?? digest(value) },
		later,
		issues,
	});
}

function plan(manifest, extra = {}) {
	return integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: { VERIFY_INTEGRATION_DOMAINS: 'core' },
		safetyNet: safetyNet(manifest),
		base: BASE,
		verifier: VERIFIER,
		...extra,
	});
}

test('with no domain enabled the integration gate is Full', () => {
	const manifest = fixtureManifest();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: {},
		safetyNet: safetyNet(manifest),
		base: BASE,
		verifier: VERIFIER,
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
		base: BASE,
		verifier: VERIFIER,
	});
	assert.equal(plan.mode, 'full');
	assert.equal(plan.code, 'S5-not-operational');
	assert.match(plan.reason, /no safety-net state/);
});

test('an unknown domain keeps every domain Full', () => {
	const manifest = fixtureManifest();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: { VERIFY_INTEGRATION_DOMAINS: 'core,typo' },
		safetyNet: safetyNet(manifest),
		base: BASE,
		verifier: VERIFIER,
	});
	assert.equal(plan.mode, 'full');
	assert.equal(plan.code, 'unknown-domain');
	assert.deepEqual(plan.refused, ['typo']);
});

test('a planner or store error falls back to Full', () => {
	const manifest = fixtureManifest();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: { VERIFY_INTEGRATION_DOMAINS: 'core' },
		safetyNet: safetyNet(manifest),
		base: BASE,
		verifier: VERIFIER,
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
		safetyNet: safetyNet(manifest),
		base: BASE,
		verifier: VERIFIER,
	});
	assert.equal(plan.mode, 'selected');
	assert.deepEqual(plan.selected, ['core.fast']);
	assert.deepEqual(plan.deferred, ['core.arch', 'core.cohort', 'core.heavy']);
	assert.deepEqual(plan.forcedFull, ['api.checks']);
	assert.deepEqual(plan.requiredSuites, [SUITE_BY_LANE.fast, 'npm run check:api'].sort());
	assert.equal(plan.expectedInventory, 'admitted-discovery');
	// The plan is a schedule: the consequential selection runs its envelope as
	// a file subset, the forced-Full command suite runs whole.
	assert.deepEqual(plan.suites[SUITE_BY_LANE.fast], {
		lane: 'fast',
		scope: 'files',
		files: ['apps/x/tests/a.test.ts'],
	});
	assert.deepEqual(plan.suites['npm run check:api'], { lane: 'checks', scope: 'lane', files: [] });
	assert.deepEqual(plan.lanes, { fast: 1, arch: 0, heavy: 0, cohort: 0 });
	assert.equal(plan.base, BASE);
	assert.equal(plan.verifierDigest, VERIFIER.digest);
});

test('a red domain is never narrowed', () => {
	const manifest = manifestWithApi();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: { VERIFY_INTEGRATION_DOMAINS: 'core' },
		safetyNet: safetyNet(manifest),
		base: BASE,
		verifier: VERIFIER,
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
		safetyNet: safetyNet(manifest),
		base: BASE,
		verifier: VERIFIER,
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
		safetyNet: safetyNet(manifest),
		base: BASE,
		verifier: VERIFIER,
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

test('a declared deferral that is satisfied anyway still certifies', () => {
	// B1 admits the preflight's whole fast-lane receipt, which can cover
	// obligations the plan deferred. Covering more than planned is not a gap.
	const manifest = manifestWithApi();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: { VERIFY_INTEGRATION_DOMAINS: 'core' },
		safetyNet: safetyNet(manifest),
		base: BASE,
		verifier: VERIFIER,
	});
	assert.deepEqual(plan.deferred, ['core.arch', 'core.cohort', 'core.heavy']);
	const executions = [
		...['fast', 'arch', 'heavy', 'cohort'].map((lane) => fixtureExecution({ lane })),
		{ ...fixtureExecution({ lane: 'fast' }), suite: 'npm run check:api', files: [], cases: [] },
	];
	const result = certifyIntegration({
		manifest,
		plan,
		executions,
		membership: { ...fixtureMembership(), 'npm run check:api': { shards: [null], files: [] } },
		policyEpoch: VERIFIER.policyEpoch,
		verifier: VERIFIER,
		headSha: HEAD,
		baseSha: BASE,
		account,
	});
	assert.equal(result.ok, true, result.reason);
	const statuses = Object.fromEntries(
		result.certification.obligations.map((row) => [row.id, row.status]),
	);
	assert.equal(statuses['core.arch'], 'satisfied');
	assert.equal(statuses['core.heavy'], 'satisfied');
});

test('a Full integration plan is not certified as selected', () => {
	const manifest = fixtureManifest();
	const plan = integrationPlan({
		manifest,
		plan: PLAN,
		testPaths: TEST_PATHS,
		env: {},
		safetyNet: safetyNet(manifest),
		base: BASE,
		verifier: VERIFIER,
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

test('a consequential selection runs its whole envelope, not the refined subset', () => {
	const manifest = fixtureManifest();
	manifest.obligations[0].tests = ['apps/x/tests/a.test.ts', 'apps/x/tests/d.test.ts'];
	const narrow = {
		...PLAN,
		obligations: [{ ...PLAN.obligations[0], files: ['apps/x/tests/a.test.ts'] }],
	};
	const result = plan(manifest, { plan: narrow });
	assert.deepEqual(result.suites[SUITE_BY_LANE.fast].files, [
		'apps/x/tests/a.test.ts',
		'apps/x/tests/d.test.ts',
	]);
	manifest.obligations[0].harmClass = 'recoverable';
	const recoverable = plan(manifest, { plan: narrow, safetyNet: safetyNet(manifest) });
	assert.deepEqual(recoverable.suites[SUITE_BY_LANE.fast].files, ['apps/x/tests/a.test.ts']);
});

test('a forced-Full complement in a file-scoped lane runs the whole lane', () => {
	const manifest = fixtureManifest({ domains: { core: { label: 'Core' }, ui: { label: 'UI' } } });
	manifest.obligations.push({
		...manifest.obligations[0],
		id: 'ui.fast',
		domain: 'ui',
		tests: [],
	});
	const result = plan(manifest, { safetyNet: safetyNet(manifest) });
	assert.equal(result.mode, 'selected');
	assert.ok(result.forcedFull.includes('ui.fast'));
	// ui.fast owns no test file pattern, so its complement cannot be a subset.
	assert.deepEqual(result.suites[SUITE_BY_LANE.fast], { lane: 'fast', scope: 'lane', files: [] });
	assert.equal(result.lanes.fast, 4);
	manifest.obligations.at(-1).tests = ['apps/x/tests/d.test.ts'];
	const subset = plan(manifest, { safetyNet: safetyNet(manifest) });
	assert.deepEqual(subset.suites[SUITE_BY_LANE.fast].files, [
		'apps/x/tests/a.test.ts',
		'apps/x/tests/d.test.ts',
	]);
	assert.equal(subset.lanes.fast, 2);
});

test('an admitted suite is accounted from its receipt, not scheduled', () => {
	const manifest = manifestWithApi();
	const result = plan(manifest, { admittedSuites: [SUITE_BY_LANE.fast] });
	assert.equal(result.suites[SUITE_BY_LANE.fast].scope, 'admitted');
	assert.deepEqual(result.scheduledSuites, ['npm run check:api']);
	assert.deepEqual(result.admittedSuites, [SUITE_BY_LANE.fast]);
	assert.equal(result.lanes.fast, 0);
});

test('the safety net binds the exact base, verifier and epoch', () => {
	const manifest = fixtureManifest();
	const other = plan(manifest, { base: 'd'.repeat(40) });
	assert.equal(other.mode, 'full');
	assert.match(other.reason, /not d{40}/);
	const epoch = plan(manifest, { verifier: { ...VERIFIER, policyEpoch: 4 } });
	assert.equal(epoch.mode, 'full');
	assert.match(epoch.reason, /another verifier or epoch/);
	const gatheredUnderOther = plan(manifest, {
		safetyNet: safetyNet(manifest, { verifier: { digest: 'e'.repeat(64), policyEpoch: 3 } }),
	});
	assert.equal(gatheredUnderOther.mode, 'full');
});

test('identity fields alone do not make a certification operational', () => {
	const manifest = fixtureManifest();
	const forged = plan(manifest, {
		safetyNet: safetyNet(manifest, { certification: { id: 'f'.repeat(64) } }),
	});
	assert.equal(forged.mode, 'full');
	assert.match(forged.reason, /id does not verify/);
	const partial = plan(manifest, {
		safetyNet: safetyNet(manifest, {
			certification: { obligations: [{ id: 'core.fast', status: 'satisfied' }] },
		}),
	});
	assert.equal(partial.mode, 'full');
	assert.match(partial.reason, /does not prove core.arch/);
	const failedRun = plan(manifest, {
		safetyNet: safetyNet(manifest, { run: { conclusion: 'failure' } }),
	});
	assert.equal(failedRun.mode, 'full');
	// A state whose operational flag was flipped is re-checked, not trusted.
	const flipped = { ...safetyNet(manifest, { run: { conclusion: 'failure' } }), operational: true };
	assert.equal(plan(manifest, { safetyNet: flipped }).mode, 'selected');
	const flippedForged = {
		...safetyNet(manifest, { certification: { id: 'f'.repeat(64) } }),
		operational: true,
	};
	assert.equal(plan(manifest, { safetyNet: flippedForged }).mode, 'full');
});

test('an older green certification cannot authorize narrowing after a newer failure', () => {
	const manifest = manifestWithApi();
	const later = (record) => [
		{ run: { id: 701, event: 'schedule', conclusion: 'failure' }, record },
	];
	const paused = plan(manifest, {
		safetyNet: safetyNet(manifest, {
			later: later({ kind: 'red-main', red: true, domains: [{ id: 'core', state: 'paused' }] }),
		}),
	});
	assert.equal(paused.mode, 'selected');
	assert.deepEqual(paused.paused, ['core']);
	assert.deepEqual(paused.selected, []);
	const unreadable = plan(manifest, { safetyNet: safetyNet(manifest, { later: later(null) }) });
	assert.deepEqual(unreadable.paused, ['api', 'core']);
	assert.deepEqual(unreadable.selected, []);
	const issue = plan(manifest, {
		safetyNet: safetyNet(manifest, {
			issues: [{ number: 9, body: 'Domains paused: core\n' }],
		}),
	});
	assert.deepEqual(issue.paused, ['core']);
});

test('a quarantined key family returns Full', () => {
	const manifest = fixtureManifest();
	const result = plan(manifest, {
		safetyNet: safetyNet(manifest, {
			later: [
				{
					run: { id: 702, event: 'push', conclusion: 'failure' },
					record: { kind: 'red-main', domains: [], quarantine: [{ keyFamily: 'vitest:fast' }] },
				},
			],
		}),
	});
	assert.equal(result.mode, 'full');
	assert.equal(result.code, 'quarantine');
});
