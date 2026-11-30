/**
 * Complete obligation accounting.
 *
 * Only admitted receipts and verified fresh executions satisfy a lane. Manifest
 * presence is not evidence. Integration may defer the unselected complement;
 * postsubmit and audit may not, and a deferred row is never "not applicable".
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

function receipt(obligation, extra = {}) {
	return {
		admitted: true,
		obligation,
		suite: FAST,
		computationId: `c-${obligation}`,
		receiptDigest: `r-${obligation}`,
		verifierDigest: 'v1',
		policyEpoch: 1,
		...extra,
	};
}

function execution(extra = {}) {
	return {
		verified: true,
		suite: FAST,
		manifestDigest: 'm1',
		...extra,
	};
}

test('admitted receipts satisfy every required lane', () => {
	const manifest = manifestWith({});
	const result = account({
		manifest,
		plan: { obligations: manifest.obligations },
		admittedReceipts: [receipt('fixture.obligation'), receipt('fixture.second')],
		verifierDigest: 'v1',
	});
	assert.equal(result.ok, true);
	assert.equal(
		result.rows.every((row) => row.status === 'satisfied'),
		true,
	);
});

test('a raw receipt or an unverified manifest does not satisfy a lane', () => {
	const manifest = manifestWith({});
	const raw = account({
		manifest,
		plan: { obligations: manifest.obligations },
		admittedReceipts: [
			receipt('fixture.obligation', { admitted: false }),
			receipt('fixture.second'),
		],
		verifierDigest: 'v1',
	});
	assert.equal(raw.ok, false);
	const manifestOnly = account({
		manifest,
		plan: { obligations: manifest.obligations },
		executions: [execution({ verified: false })],
	});
	assert.equal(manifestOnly.ok, false);
});

test('verified fresh executions satisfy the lanes they actually ran', () => {
	const manifest = manifestWith({});
	const result = account({
		manifest,
		plan: { obligations: manifest.obligations },
		executions: [execution()],
	});
	assert.equal(result.ok, true);
});

test('integration defers the unselected complement; postsubmit requires it', () => {
	const manifest = manifestWith({});
	const integration = account({
		manifest,
		plan: { obligations: [{ id: 'fixture.obligation' }] },
		admittedReceipts: [receipt('fixture.obligation')],
		verifierDigest: 'v1',
	});
	assert.equal(integration.ok, true);
	const row = integration.rows.find((entry) => entry.id === 'fixture.second');
	assert.equal(row.status, 'deferred');
	assert.equal(row.trigger, 'not-selected');
	assert.equal(integration.deferred.includes('fixture.second'), true);

	const postsubmit = account({
		mode: 'postsubmit',
		manifest,
		plan: { obligations: [{ id: 'fixture.obligation' }] },
		admittedReceipts: [receipt('fixture.obligation')],
		verifierDigest: 'v1',
	});
	assert.equal(postsubmit.ok, false);
	assert.match(postsubmit.failures.join(';'), /fixture\.second/);
});

test('a malformed trigger declaration is invalid, not silently accepted', () => {
	const manifest = manifestWith({});
	const result = account({
		manifest,
		plan: { obligations: manifest.obligations },
		admittedReceipts: [receipt('fixture.obligation')],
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
		admittedReceipts: [
			receipt('fixture.obligation', { verifierDigest: 'old' }),
			receipt('fixture.second', { verifierDigest: 'old' }),
		],
		verifierDigest: 'new',
	});
	assert.equal(result.ok, false);
});
