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
		status: failedIds.includes(obligation.id) ? 'missing' : 'satisfied',
		reason: failedIds.includes(obligation.id)
			? 'no admitted receipt and no verified execution'
			: null,
	}));
	return {
		manifest,
		certification: fixtureCertification({ status: 'incomplete', rows }),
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
	assert.deepEqual(route.bisect.suspects, [commits[1], commits[2], commits[3]]);
	assert.equal(route.bisect.next, commits[2]);
	assert.equal(route.fixForwardUntil, null);
});

test('a recoverable-only failure fixes forward without a revert', () => {
	const manifest = fixtureManifest();
	manifest.obligations[0].harmClass = 'recoverable';
	const rows = manifest.obligations.map((obligation, index) => ({
		id: obligation.id,
		status: index === 0 ? 'missing' : 'satisfied',
	}));
	const route = redMainRoute({
		head: HEAD,
		certification: fixtureCertification({ status: 'incomplete', rows }),
		manifest,
		history: { commits: ['a'.repeat(40), HEAD], good: 'a'.repeat(40) },
	});
	assert.equal(route.red, true);
	assert.equal(route.revert, null);
	assert.match(route.fixForwardUntil, /^\d{4}-\d{2}-\d{2}T/);
	assert.match(route.issue.body, /Fix forward/);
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
