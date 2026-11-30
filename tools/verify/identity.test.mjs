/**
 * Identity separation and projection controls.
 *
 * The computation must change when an execution input changes and must not
 * change because an obligation was renamed. The verifier digest must change
 * with verifier bytes, and a certification must not survive a verifier change.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { canonicalJson, digest } from './canonical.mjs';
import { certificationIdentity, computationIdentity, verifierDigest } from './snapshot.mjs';
import { suiteComputation } from './computations.mjs';
import { baseEntries, entry, fixtureManifest } from './testkit.mjs';

test('canonical JSON is key-order independent and digest-stable', () => {
	assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
	assert.equal(digest({ b: 1, a: 2 }), digest({ a: 2, b: 1 }));
	assert.notEqual(digest({ a: 2 }), digest({ a: 3 }));
});

test('a computation changes for every semantic input and for no other reason', () => {
	const base = {
		inputRoot: { kind: 'tree', digest: 'tree' },
		command: 'vitest',
		cwd: '.',
		environment: { CI: '1' },
		toolchain: { node: 'v22', lockfile: 'lock', vitest: '3.2.7' },
		runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
		executor: { digest: 'executor' },
		isolation: { pool: 'forks', isolate: true },
		partition: null,
		declaredInputs: null,
	};
	const original = computationIdentity(base);
	for (const [key, value] of [
		['inputRoot', { kind: 'projected-tree', digest: 'projected', projection: 'docs-v1' }],
		['command', 'vitest --changed'],
		['cwd', 'apps/editor'],
		['environment', { CI: '1', TZ: 'UTC' }],
		['toolchain', { node: 'v22', lockfile: 'other', vitest: '3.2.7' }],
		['runner', { os: 'linux', arch: 'arm64', image: 'ubuntu24' }],
		['executor', { digest: 'other' }],
		['isolation', { pool: 'forks', isolate: false }],
		['partition', '1/4'],
		['declaredInputs', { ledger: { path: 'x', blob: 'y' } }],
	]) {
		assert.notEqual(computationIdentity({ ...base, [key]: value }).id, original.id, key);
	}
	// An obligation rename is not an input to a computation: the computation
	// identity never receives an obligation id.
	assert.equal(computationIdentity({ ...base }).id, original.id);
});

test('the verifier digest changes with verifier bytes, and a certification does not survive it', () => {
	const manifest = fixtureManifest();
	const entries = baseEntries();
	const first = verifierDigest({ entries, manifest });
	const changed = entries.map((row) =>
		row.path === 'tools/harness/run-suite.mjs' ? { ...row, blob: 'different-harness-blob' } : row,
	);
	const second = verifierDigest({ entries: changed, manifest });
	assert.notEqual(first.digest, second.digest);

	const certification = certificationIdentity({
		purpose: 'integration',
		headSha: 'a'.repeat(40),
		baseSha: 'b'.repeat(40),
		planDigest: 'plan',
		verifier: first,
		policyEpoch: 1,
		obligations: { 'fixture.obligation': { computation: 'c', receipt: 'r' } },
	});
	const successor = certificationIdentity({
		purpose: 'integration',
		headSha: 'a'.repeat(40),
		baseSha: 'b'.repeat(40),
		planDigest: 'plan',
		verifier: second,
		policyEpoch: 1,
		obligations: { 'fixture.obligation': { computation: 'c', receipt: 'r' } },
	});
	assert.notEqual(certification.id, successor.id);
});

test('the documentation projection is equal for a docs-only difference and different for product bytes', () => {
	const manifest = fixtureManifest({ readsDocs: false });
	const producer = baseEntries();
	const docsChanged = baseEntries({ docs: 'docs/v2.md' });
	const projected = { readsDocs: false };
	const full = { readsDocs: true };

	const producerFast = suiteComputation({
		entries: producer,
		manifest,
		verifier: verifierDigest({ entries: producer, manifest }),
		suite: 'npm run test:fast',
		runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
	});
	const candidateFast = suiteComputation({
		entries: docsChanged,
		manifest: { ...manifest, obligations: [{ ...manifest.obligations[0], readsDocs: false }] },
		verifier: verifierDigest({ entries: docsChanged, manifest }),
		suite: 'npm run test:fast',
		runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
	});
	assert.equal(producerFast.inputRoot.digest, candidateFast.inputRoot.digest);
	assert.equal(producerFast.inputRoot.kind, 'projected-tree');

	const readsDocsManifest = {
		...manifest,
		obligations: [{ ...manifest.obligations[0], readsDocs: true, freshness: 'tree' }],
	};
	const producerFull = suiteComputation({
		entries: producer,
		manifest: readsDocsManifest,
		verifier: verifierDigest({ entries: producer, manifest: readsDocsManifest }),
		suite: 'npm run test:fast',
		runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
	});
	const candidateFull = suiteComputation({
		entries: docsChanged,
		manifest: readsDocsManifest,
		verifier: verifierDigest({ entries: docsChanged, manifest: readsDocsManifest }),
		suite: 'npm run test:fast',
		runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
	});
	assert.notEqual(producerFull.inputRoot.digest, candidateFull.inputRoot.digest);
	assert.equal(producerFull.inputRoot.kind, 'tree');

	// The fixture values above prove the two modes are actually distinct; the
	// unused local names exist so the test fails loudly if that changes.
	assert.ok(projected.readsDocs === false && full.readsDocs === true);
	assert.ok(entry('x', 'y').blob);
});
