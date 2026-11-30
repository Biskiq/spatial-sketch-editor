/**
 * Complete obligation accounting.
 *
 * Every manifest obligation must be satisfied by an admitted receipt, executed
 * fresh, or explicitly declared not applicable for an admitted trigger.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { account } from './accounting.mjs';
import { fixtureManifest } from './testkit.mjs';

const FAST = 'npm run test:fast';

function manifestWith(extra) {
	const base = fixtureManifest();
	return {
		...base,
		obligations: [
			...base.obligations,
			{
				id: 'fixture.second',
				owner: 'second',
				harmClass: 'consequential',
				freshness: 'tree',
				readsDocs: false,
				producers: { fast: FAST },
				tests: ['apps/editor/tests/fixture.test.ts'],
				envelope: ['apps/editor/src/**'],
				edges: [],
				...extra,
			},
		],
	};
}

test('an admitted receipt satisfies every required lane', () => {
	const manifest = manifestWith({});
	const result = account({
		manifest,
		plan: { obligations: manifest.obligations },
		certifications: [
			{
				obligation: 'fixture.obligation',
				suite: FAST,
				computationId: 'c1',
				receiptDigest: 'r1',
				verifierDigest: 'v1',
				policyEpoch: 1,
			},
			{
				obligation: 'fixture.second',
				suite: FAST,
				computationId: 'c2',
				receiptDigest: 'r2',
				verifierDigest: 'v1',
				policyEpoch: 1,
			},
		],
		verifierDigest: 'v1',
	});
	assert.equal(result.ok, true);
});

test('an omitted obligation fails, a fresh execution satisfies it', () => {
	const manifest = manifestWith({});
	const missing = account({
		manifest,
		plan: { obligations: manifest.obligations },
		certifications: [
			{
				obligation: 'fixture.obligation',
				suite: FAST,
				computationId: 'c1',
				receiptDigest: 'r1',
				verifierDigest: 'v1',
				policyEpoch: 1,
			},
		],
		verifierDigest: 'v1',
	});
	assert.equal(missing.ok, false);
	assert.match(missing.failures.join(';'), /fixture\.second/);
	const fresh = account({
		manifest,
		plan: { obligations: manifest.obligations },
		certifications: [],
		executed: [FAST],
	});
	assert.equal(fresh.ok, true);
});

test('a narrower plan makes an unselected obligation not applicable', () => {
	const manifest = manifestWith({});
	const result = account({
		manifest,
		plan: { obligations: [{ id: 'fixture.obligation' }] },
		certifications: [
			{
				obligation: 'fixture.obligation',
				suite: FAST,
				computationId: 'c1',
				receiptDigest: 'r1',
				verifierDigest: 'v1',
				policyEpoch: 1,
			},
		],
		verifierDigest: 'v1',
	});
	assert.equal(result.ok, true);
	const row = result.rows.find((entry) => entry.id === 'fixture.second');
	assert.equal(row.status, 'not-applicable');
	assert.equal(row.trigger, 'not-selected');
});

test('a malformed trigger declaration is invalid, not silently accepted', () => {
	const manifest = manifestWith({});
	const result = account({
		manifest,
		plan: { obligations: manifest.obligations },
		certifications: [
			{
				obligation: 'fixture.obligation',
				suite: FAST,
				computationId: 'c1',
				receiptDigest: 'r1',
				verifierDigest: 'v1',
				policyEpoch: 1,
			},
		],
		verifierDigest: 'v1',
		notApplicable: {
			'fixture.second': { trigger: 'because-i-said-so', reason: 'no' },
		},
	});
	assert.equal(result.ok, false);
	assert.match(result.failures.join(';'), /unknown trigger/);
});

test('a verifier change leaves earlier certifications unsatisfied', () => {
	const manifest = manifestWith({});
	const result = account({
		manifest,
		plan: { obligations: manifest.obligations },
		certifications: [
			{
				obligation: 'fixture.obligation',
				suite: FAST,
				computationId: 'c1',
				receiptDigest: 'r1',
				verifierDigest: 'old',
				policyEpoch: 1,
			},
		],
		verifierDigest: 'new',
	});
	assert.equal(result.ok, false);
});
