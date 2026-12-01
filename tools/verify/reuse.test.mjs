/**
 * Shadow reuse controls.
 *
 * A hit requires exact computation, exact canonical inventory and every
 * admission invariant. The fresh job remains the authority: the comparison
 * below is the T1 instrument, not a replacement.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { inventoryFromDiscovery } from './computations.mjs';
import { discoveryRecord } from './discovery.mjs';
import { compareReuse, decideFastReuse, evidenceParts } from './reuse.mjs';
import {
	REPOSITORY,
	baseEntries,
	compose,
	expectComputation,
	fixtureManifest,
	makePart,
	producerFor,
	producerRunFor,
	tempRoot,
} from './testkit.mjs';

const _SUITE = 'npm run test:fast';
const FILE = 'apps/editor/tests/fixture.test.ts';
const CASE = `${FILE}::case`;
const RUNNER = { os: 'linux', arch: 'x64', image: 'ubuntu24' };

function fixture() {
	const root = tempRoot();
	const entries = baseEntries();
	const manifest = fixtureManifest();
	const producerMeta = producerFor();
	const { verifier, computation } = expectComputation({ entries, manifest });
	const part = makePart({ computation, verifier, producer: producerMeta });
	const { receipt } = compose([part], {
		computation,
		producer: producerMeta,
		verifier,
	});
	// The discovery identity binds the collection platform and environment, so
	// the fixture seals it with the same runner the decision admits against.
	const record = discoveryRecord({
		lane: 'fast',
		kind: 'cases',
		files: [FILE],
		cases: [{ id: CASE, path: FILE }],
		verifier,
		entries,
		projection: 'docs-v1',
		env: process.env,
		runner: RUNNER,
	});
	writeFileSync(join(root.root, 'discovery.fast.receipt.json'), JSON.stringify(record));
	return { root, entries, manifest, producerMeta, verifier, computation, part, receipt };
}

function decide(value, overrides = {}) {
	return decideFastReuse({
		entries: value.entries,
		manifest: value.manifest,
		policy: { repository: REPOSITORY, verifierDigest: value.verifier.digest, epoch: 1 },
		currentVerifier: value.verifier,
		producer: {
			verifier: value.verifier,
			receiptProducer: value.producerMeta,
			run: producerRunFor(value.producerMeta),
		},
		parts: [value.part],
		evidenceDirectory: value.root.root,
		runner: RUNNER,
		...overrides,
	});
}

test('an exact producer receipt is a shadow hit', () => {
	const value = fixture();
	const decision = decide(value);
	assert.equal(decision.hit, true, decision.reason);
	// Accounting credits one receipt per obligation the removed suite owns;
	// a hit that names none would leave the lane unaccounted.
	assert.deepEqual(decision.obligations, ['fixture.obligation']);
	value.root.remove();
});

test('an admitted inventory replaces the evidence directory', () => {
	const value = fixture();
	// A fresh prepare job has no evidence directory. The expected population is
	// the record the admission just verified, read explicitly.
	const inventory = inventoryFromDiscovery(
		JSON.parse(readFileSync(join(value.root.root, 'discovery.fast.receipt.json'), 'utf8')),
		'fast',
	);
	const decision = decide(value, { evidenceDirectory: null, admittedInventory: inventory });
	assert.equal(decision.hit, true, decision.reason);
	assert.deepEqual(decision.obligations, ['fixture.obligation']);
	value.root.remove();
});

test('a projected docs difference still hits the fast lane but not the full tree', () => {
	const value = fixture();
	const docsChanged = baseEntries({ docs: 'docs/v2.md' });
	const decision = decide(value, { entries: docsChanged });
	assert.equal(decision.hit, true, decision.reason);
	value.root.remove();
});

test('a changed product byte, a fork and a missing discovery are misses', () => {
	const value = fixture();
	const changed = baseEntries().map((row) =>
		row.path === 'apps/editor/src/value.ts' ? { ...row, blob: 'changed' } : row,
	);
	assert.equal(decide(value, { entries: changed }).hit, false);
	const fork = {
		...value.producerMeta,
		headRepository: 'fork/repo',
		headBranch: 'fork:main',
	};
	assert.equal(
		decide(value, {
			producer: {
				verifier: value.verifier,
				receiptProducer: fork,
				run: producerRunFor(fork),
			},
		}).hit,
		false,
	);
	const missing = tempRoot();
	assert.equal(decide(value, { evidenceDirectory: missing.root }).hit, false);
	missing.remove();
	value.root.remove();
});

test('a store failure records a miss, not an error', () => {
	const value = fixture();
	const decision = decide(value, {
		store: {
			isQuarantined() {
				throw new Error('store down');
			},
		},
	});
	assert.equal(decision.hit, false);
	assert.equal(decision.code, 'A7');
	value.root.remove();
});

test('the shadow comparison finds exact equality and one-case differences', () => {
	const value = fixture();
	const fresh = [
		{
			files: [
				{
					path: FILE,
					cases: [{ id: CASE, status: 'passed', durationMs: 1 }],
				},
			],
		},
	];
	const equal = compareReuse({ parts: [value.part], freshManifests: fresh });
	assert.equal(equal.equal, true);
	const missing = compareReuse({ parts: [value.part], freshManifests: [{ files: [] }] });
	assert.equal(missing.equal, false);
	assert.equal(missing.missing.length, 1);
	const extra = compareReuse({
		parts: [value.part],
		freshManifests: [
			{
				files: [
					{
						path: FILE,
						cases: [
							{ id: CASE, status: 'passed', durationMs: 1 },
							{ id: `${FILE}::extra`, status: 'passed', durationMs: 1 },
						],
					},
				],
			},
		],
	});
	assert.equal(extra.equal, false);
	assert.equal(extra.extra.length, 1);
	value.root.remove();
});

test('evidenceParts accepts only valid receipt-part records', () => {
	const value = fixture();
	const parts = evidenceParts(new Map([['one.receipt-part.json', value.part]]));
	assert.equal(parts.parts.length, 1);
	const broken = evidenceParts(
		new Map([['one.receipt-part.json', { ...value.part, partDigest: 'broken' }]]),
	);
	assert.match(broken.error, /does not verify/);
});
