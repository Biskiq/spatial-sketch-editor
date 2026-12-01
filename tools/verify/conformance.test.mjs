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
import { pathToFileURL } from 'node:url';

import { admitReceipt as admitReference, aggregateParts } from './admission.mjs';
import {
	baseEntries,
	casesInventory,
	expectComputation,
	fixtureManifest,
	makePart,
	producerFor,
	producerRunFor,
	REPOSITORY,
} from './testkit.mjs';
import { validateManifest } from './manifest.mjs';

const CANDIDATE = process.env.VERIFY_CANDIDATE_ROOT ?? process.cwd();
const fromCandidate = (name) => import(pathToFileURL(join(CANDIDATE, 'tools/verify', name)).href);
const { verifyDiscoveryRecord } = await fromCandidate('discovery.mjs');
const { verifyReceipt } = await fromCandidate('records.mjs');
const { validateManifest: validateSuccessor } = await fromCandidate('manifest.mjs');
const { admitReceipt } = await fromCandidate('admission.mjs');

function candidateManifest() {
	const value = JSON.parse(readFileSync(join(CANDIDATE, 'tools/verify/obligations.json'), 'utf8'));
	value.path = 'tools/verify/obligations.json';
	return value;
}

test('the successor manifest is admitted by main verifier', () => {
	const manifest = candidateManifest();
	assert.doesNotThrow(() => validateManifest(manifest, { testPaths: [] }));
	assert.doesNotThrow(() => validateSuccessor(manifest, { testPaths: [] }));
});

test('the successor verifier refuses an unowned test file', () => {
	const manifest = candidateManifest();
	assert.throws(
		() => validateSuccessor(manifest, { testPaths: ['apps/editor/tests/lib/unowned/new.test.ts'] }),
		/unowned test file/,
	);
});

test('the successor verifier refuses an unknown suite and a duplicate obligation', () => {
	const unknown = candidateManifest();
	unknown.suites = unknown.suites.map((suite) =>
		suite.name === 'npm run check' ? { ...suite, name: 'npm run invented' } : suite,
	);
	assert.throws(
		() => validateSuccessor(unknown, { testPaths: [] }),
		/no manifest entry|unknown suite/,
	);
	const duplicate = candidateManifest();
	duplicate.obligations = [...duplicate.obligations, { ...duplicate.obligations[0] }];
	assert.throws(() => validateSuccessor(duplicate, { testPaths: [] }), /duplicate obligation/);
});

test('the successor verifier refuses a tampered receipt', () => {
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

test('the successor verifier refuses a discovery that edits its payload', () => {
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
		collection: 'vitest-list-v2',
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

test('the successor agrees with the base on a sealed receipt and refuses inconsistent membership', () => {
	const manifest = fixtureManifest();
	const entries = baseEntries();
	const suite = 'npm run test:fast';
	const producer = producerFor();
	const { verifier, computation } = expectComputation({ entries, manifest, suite });
	const part = makePart({ computation, verifier, producer, suite });
	const { receipt } = aggregateParts([part], { suite, computation, producer, verifier });
	const value = {
		receipt,
		parts: [part],
		suite,
		entries,
		manifest,
		policy: { repository: REPOSITORY, verifierDigest: verifier.digest, epoch: 1 },
		currentVerifier: verifier,
		producerVerifier: verifier,
		producerRun: producerRunFor(producer),
		expectedInventory: casesInventory(),
		runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
	};
	assert.equal(admitReference(value).admitted, true);
	assert.equal(admitReceipt(value).admitted, true);
	const incomplete = { ...value, parts: [] };
	assert.equal(admitReference(incomplete).admitted, false);
	assert.equal(admitReceipt(incomplete).admitted, false);
});
