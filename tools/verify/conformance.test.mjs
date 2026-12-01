/**
 * Conformance fixtures for the verifier-change path.
 *
 * The successor verifier's fixtures are evaluated by *main's* code: the anchor
 * job runs this file from the base worktree with `VERIFY_CANDIDATE_ROOT`
 * pointing at the candidate. Known-bad inputs must be refused and the
 * known-good manifest must be admitted. A verifier change that weakens a rule
 * fails here before it can certify anything.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { verifyDiscoveryRecord } from './discovery.mjs';
import { verifyReceipt } from './records.mjs';
import { validateManifest } from './manifest.mjs';

const CANDIDATE = process.env.VERIFY_CANDIDATE_ROOT ?? process.cwd();

function candidateManifest() {
	const value = JSON.parse(readFileSync(join(CANDIDATE, 'tools/verify/obligations.json'), 'utf8'));
	value.path = 'tools/verify/obligations.json';
	return value;
}

test('the successor manifest is admitted by main verifier', () => {
	const manifest = candidateManifest();
	assert.doesNotThrow(() => validateManifest(manifest, { testPaths: [] }));
});

test('main verifier still refuses an unowned test file', () => {
	const manifest = candidateManifest();
	assert.throws(
		() => validateManifest(manifest, { testPaths: ['apps/editor/tests/lib/unowned/new.test.ts'] }),
		/unowned test file/,
	);
});

test('main verifier still refuses an unknown suite and a duplicate obligation', () => {
	const unknown = candidateManifest();
	unknown.suites = unknown.suites.map((suite) =>
		suite.name === 'npm run check' ? { ...suite, name: 'npm run invented' } : suite,
	);
	assert.throws(
		() => validateManifest(unknown, { testPaths: [] }),
		/no manifest entry|unknown suite/,
	);
	const duplicate = candidateManifest();
	duplicate.obligations = [...duplicate.obligations, { ...duplicate.obligations[0] }];
	assert.throws(() => validateManifest(duplicate, { testPaths: [] }), /duplicate obligation/);
});

test('main verifier still refuses a tampered receipt', () => {
	const receipt = {
		schemaVersion: 1,
		kind: 'receipt',
		computation: { id: 'a'.repeat(64) },
		producer: {},
		verifier: { digest: 'b'.repeat(64) },
		suite: 'npm run test:fast',
		parts: [],
		inventory: { kind: 'command', files: [] },
		outcome: { ok: true },
		receiptDigest: 'c'.repeat(64),
	};
	assert.match(verifyReceipt(receipt) ?? '', /digest does not verify/);
});

test('main verifier still refuses a discovery that edits its payload', () => {
	const record = {
		schemaVersion: 1,
		kind: 'discovery',
		lane: 'fast',
		inventoryKind: 'cases',
		files: ['apps/editor/tests/a.test.ts'],
		cases: [{ id: 'apps/editor/tests/a.test.ts::one', path: 'apps/editor/tests/a.test.ts' }],
		head: null,
		identity: 'a'.repeat(64),
		projection: null,
		verifier: { digest: 'b'.repeat(64), policyEpoch: 1 },
		collection: 'vitest-list-v1',
		producer: null,
		admitted: null,
		digest: 'c'.repeat(64),
	};
	const verified = verifyDiscoveryRecord(record, {
		lane: 'fast',
		entries: [],
		verifier: { digest: 'b'.repeat(64) },
		root: CANDIDATE,
	});
	assert.equal(verified.ok, false);
	assert.match(verified.reason, /identity|digest|projection|collection/);
});
