/**
 * Red-main routing controls.
 *
 * These are the scratch-branch drill's assertions, expressed against the pure
 * routing record: a failing obligation must produce an issue, a paused domain,
 * a bisect window and (for a consequential failure) a revert PR plan.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { applyRedFlags, bisectRange, classifyFailure, redMainRoute } from './redmain.mjs';
import { HEAD, fixtureCertification, fixtureManifest } from './pr3-fixtures.mjs';

function redCertification(failedIds, { harmClass = 'consequential' } = {}) {
	const manifest = fixtureManifest();
	const rows = manifest.obligations.map((obligation) => ({
		id: obligation.id,
		status: failedIds.includes(obligation.id) ? 'failed' : 'satisfied',
		cause: failedIds.includes(obligation.id) ? 'obligation' : null,
		reason: failedIds.includes(obligation.id) ? 'npm run test:arch reported a failure' : null,
	}));
	return {
		manifest,
		certification: fixtureCertification({ status: 'failed', rows }),
		harmClass,
	};
}

test('a red certification classifies every failed obligation', () => {
	const { manifest, certification } = redCertification(['core.arch']);
	const classified = classifyFailure({ certification, manifest });
	assert.deepEqual(
		classified.failed.map((entry) => entry.id),
		['core.arch'],
	);
	assert.deepEqual(classified.domains, ['core']);
	assert.equal(classified.consequential.length, 1);
});

test('a consequential failure routes an issue, a paused domain, a bisect and a revert', () => {
	const { manifest, certification } = redCertification(['core.arch']);
	const commits = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40), HEAD];
	const route = redMainRoute({
		head: HEAD,
		base: 'a'.repeat(40),
		certification,
		manifest,
		history: { commits, good: 'a'.repeat(40) },
		automation: false,
	});
	assert.equal(route.red, true);
	assert.deepEqual(route.domains, [{ id: 'core', state: 'paused' }]);
	assert.match(route.issue.title, /Red main/);
	assert.match(route.issue.body, /core\.arch/);
	assert.equal(route.revert.required, true);
	assert.equal(route.revert.authorized, false, 'C4 is not authorized in this drill');
	assert.match(route.revert.body, /Bisect window/);
	assert.match(route.issue.body, /automatic preparation is off/);
	assert.equal(route.revert.pullUrl, null, 'no repository, no link');
	assert.deepEqual(route.bisect.suspects, [commits[1], commits[2], commits[3]]);
	assert.equal(route.bisect.next, commits[2]);
	assert.equal(route.fixForwardUntil, null);
});

test('a recoverable-only failure fixes forward without a revert', () => {
	const manifest = fixtureManifest();
	manifest.obligations[0].harmClass = 'recoverable';
	const rows = manifest.obligations.map((obligation, index) => ({
		id: obligation.id,
		status: index === 0 ? 'failed' : 'satisfied',
		cause: index === 0 ? 'obligation' : null,
	}));
	const route = redMainRoute({
		head: HEAD,
		certification: fixtureCertification({ status: 'failed', rows }),
		manifest,
		history: { commits: ['a'.repeat(40), HEAD], good: 'a'.repeat(40) },
	});
	assert.equal(route.red, true);
	assert.equal(route.revert, null);
	assert.match(route.fixForwardUntil, /^\d{4}-\d{2}-\d{2}T/);
	assert.match(route.issue.body, /Fix forward/);
});

test('an unproven failure pauses its domain but authorizes no revert', () => {
	const manifest = fixtureManifest();
	const rows = manifest.obligations.map((obligation, index) => ({
		id: obligation.id,
		status: index === 0 ? 'missing' : 'satisfied',
		cause: index === 0 ? 'infrastructure' : null,
		reason: index === 0 ? 'npm run test:fast: missing apps/x/tests/a.test.ts' : null,
	}));
	const route = redMainRoute({
		head: HEAD,
		certification: { ...fixtureCertification({ status: 'failed', rows }), cause: 'infrastructure' },
		manifest,
	});
	assert.equal(route.red, true);
	assert.equal(route.route, 'rerun');
	assert.equal(route.cause, 'infrastructure');
	assert.deepEqual(route.failed, []);
	assert.deepEqual(
		route.unproven.map((entry) => entry.id),
		['core.fast'],
	);
	assert.deepEqual(route.domains, [{ id: 'core', state: 'paused' }]);
	assert.equal(route.revert, null);
	assert.equal(route.fixForwardUntil, null);
	assert.match(route.issue.body, /Unproven obligations/);
});

test('a failed certification without rows pauses every domain it cannot prove', () => {
	const manifest = fixtureManifest();
	for (const certification of [
		null,
		{ kind: 'certification', status: 'incomplete', failures: ['no group run'] },
		{ ...fixtureCertification({ status: 'failed' }), cause: 'unknown', failures: ['not FF'] },
	]) {
		const route = redMainRoute({ head: HEAD, certification, manifest });
		assert.equal(route.red, true);
		assert.equal(route.route, 'rerun');
		assert.equal(route.unproven.length, manifest.obligations.length);
		assert.deepEqual(route.domains, [{ id: 'core', state: 'paused' }]);
		assert.equal(route.revert, null);
	}
	// A "complete" record that omits an obligation is not green either.
	const omitted = fixtureCertification();
	omitted.obligations = omitted.obligations.slice(1);
	const route = redMainRoute({ head: HEAD, certification: omitted, manifest });
	assert.equal(route.red, true);
	assert.deepEqual(
		route.unproven.map((entry) => entry.id),
		['core.fast'],
	);
});

test('a green certification routes nothing', () => {
	const manifest = fixtureManifest();
	const route = redMainRoute({
		head: HEAD,
		certification: fixtureCertification({ purpose: 'postsubmit' }),
		manifest,
	});
	assert.equal(route.red, false);
	assert.deepEqual(route.domains, []);
	assert.equal(route.revert, null);
});

test('a contradiction quarantines the whole key family', () => {
	const { manifest, certification } = redCertification(['core.fast']);
	const route = redMainRoute({
		head: HEAD,
		certification,
		manifest,
		contradiction: {
			computationId: 'd'.repeat(64),
			reason: 'contradictory outcomes for one computation',
		},
	});
	assert.equal(route.quarantine.length, 1);
	assert.equal(route.quarantine[0].computationId, 'd'.repeat(64));
	assert.match(route.issue.body, /quarantined/);
});

test('the bisect window halves from the last green commit', () => {
	const commits = Array.from({ length: 8 }, (_, index) => `${index}`.padEnd(40, '0'));
	const range = bisectRange({ commits, good: commits[0] });
	assert.equal(range.suspects.length, 7);
	assert.equal(range.next, commits[4], 'the midpoint of seven suspects');
	assert.equal(range.steps, 3);
	assert.deepEqual(bisectRange({ commits: [], good: null }).suspects, []);
	assert.equal(bisectRange({ commits: [commits[0]], good: commits[0] }).next, null);
});

test('a paused domain forces the full population in the planner', () => {
	const manifest = fixtureManifest();
	const plan = {
		digest: 'p'.repeat(64),
		full: false,
		obligations: [{ id: 'core.fast', files: ['apps/x/tests/a.test.ts'], reasons: [] }],
		suites: { 'npm run test:fast': { files: ['apps/x/tests/a.test.ts'] } },
	};
	const testPaths = [
		'apps/x/tests/a.test.ts',
		'apps/x/tests/b.arch.test.ts',
		'apps/x/tests/c.heavy.test.ts',
		'apps/x/tests/d.test.ts',
	];
	const { plan: flagged, flagged: ids } = applyRedFlags({
		plan,
		manifest,
		redDomains: ['core'],
		testPaths,
	});
	assert.deepEqual(ids, ['core.fast']);
	assert.equal(flagged.redFlagged.length, 1);
	assert.deepEqual(flagged.obligations[0].files, ['apps/x/tests/a.test.ts']);
	assert.match(flagged.obligations[0].reasons.join(' '), /domain core is red/);
	assert.notEqual(flagged.digest, plan.digest);
});

test('under C4 the revert branch is prepared and a person opens the linked PR', () => {
	const { manifest, certification } = redCertification(['core.arch']);
	const route = redMainRoute({
		head: HEAD,
		certification,
		manifest,
		history: { commits: [HEAD], good: null },
		automation: true,
		repository: 'owner/repo',
	});
	assert.equal(route.revert.authorized, true);
	const branch = route.revert.branch;
	assert.equal(
		route.revert.pullUrl,
		`https://github.com/owner/repo/compare/main...${branch}?quick_pull=1&title=${encodeURIComponent(route.revert.title)}`,
	);
	assert.match(route.issue.body, /prepared on `revert\/[0-9a-f]{12}`/);
	assert.match(route.issue.body, /human-authorized recovery step/);
});
