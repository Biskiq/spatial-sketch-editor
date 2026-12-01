/**
 * Discovery reuse identities.
 *
 * Discovery is a computation whose answer can be reused only under the same
 * lane, tree or projection and verifier. A file-only record never satisfies an
 * exact-case question.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
	admittedDiscovery,
	discoveryIdentity,
	discoveryRecord,
	verifyDiscoveryRecord,
} from './discovery.mjs';
import { verifierDigest } from './snapshot.mjs';
import { baseEntries, fixtureManifest, tempRoot } from './testkit.mjs';

function fixture() {
	const entries = baseEntries();
	const manifest = fixtureManifest();
	const verifier = verifierDigest({ entries, manifest });
	return { entries, manifest, verifier };
}

test('a discovery record round-trips for its exact identity', () => {
	const { entries, verifier } = fixture();
	const record = discoveryRecord({
		lane: 'fast',
		kind: 'cases',
		files: [{ path: 'apps/editor/tests/fixture.test.ts' }],
		cases: [
			{ id: 'apps/editor/tests/fixture.test.ts::case', path: 'apps/editor/tests/fixture.test.ts' },
		],
		verifier,
		entries,
	});
	assert.equal(verifyDiscoveryRecord(record, { lane: 'fast', entries, verifier }).ok, true);
	assert.equal(verifyDiscoveryRecord(record, { lane: 'arch', entries, verifier }).ok, false);
	const tampered = { ...record, digest: 'tampered' };
	assert.equal(verifyDiscoveryRecord(tampered, { lane: 'fast', entries, verifier }).ok, false);
});

test('the identity changes for a lane, a tree byte or a verifier change', () => {
	const { entries, manifest, verifier } = fixture();
	const base = discoveryIdentity({ lane: 'fast', entries, verifier });
	assert.notEqual(base, discoveryIdentity({ lane: 'arch', entries, verifier }));
	const changed = entries.map((row) =>
		row.path === 'apps/editor/src/value.ts' ? { ...row, blob: 'changed' } : row,
	);
	assert.notEqual(base, discoveryIdentity({ lane: 'fast', entries: changed, verifier }));
	const otherVerifier = verifierDigest({
		entries: entries.map((row) =>
			row.path === 'tools/harness/run-suite.mjs' ? { ...row, blob: 'changed' } : row,
		),
		manifest,
	});
	assert.notEqual(base, discoveryIdentity({ lane: 'fast', entries, verifier: otherVerifier }));
});

/**
 * Every collection input the advisor addendum names is bound.
 *
 * A change to the toolchain, the platform, the configuration, the
 * registration-affecting environment or the collection semantics is a new
 * identity, so a stale answer can never be admitted.
 */
test('the identity binds toolchain, platform, configuration and environment', () => {
	const { entries, verifier } = fixture();
	const base = discoveryIdentity({ lane: 'fast', entries, verifier, env: {} });
	const lockChanged = entries.map((row) =>
		row.path === 'package-lock.json' ? { ...row, blob: 'other-lock' } : row,
	);
	assert.notEqual(
		base,
		discoveryIdentity({ lane: 'fast', entries: lockChanged, verifier, env: {} }),
	);
	assert.notEqual(
		base,
		discoveryIdentity({
			lane: 'fast',
			entries,
			verifier,
			env: {},
			runner: { os: 'linux', arch: 'arm64', image: 'ubuntu24' },
		}),
	);
	const configChanged = entries.map((row) =>
		row.path === 'apps/editor/vitest.fast.config.ts' ? { ...row, blob: 'other-config' } : row,
	);
	assert.notEqual(
		base,
		discoveryIdentity({ lane: 'fast', entries: configChanged, verifier, env: {} }),
	);
	assert.notEqual(base, discoveryIdentity({ lane: 'fast', entries, verifier, env: { CI: '1' } }));
	assert.notEqual(
		base,
		discoveryIdentity({ lane: 'fast', entries, verifier, env: {}, collection: 'vitest-list-v2' }),
	);
	assert.notEqual(
		base,
		discoveryIdentity({ lane: 'cohort', entries, verifier, env: { VITEST_SEED: '7' } }),
	);
});

test('a discovery sealed for another platform or toolchain is refused', () => {
	const root = tempRoot();
	const directory = join(root.root, 'evidence');
	mkdirSync(directory, { recursive: true });
	const { entries, verifier } = fixture();
	const record = discoveryRecord({
		lane: 'fast',
		kind: 'cases',
		files: ['apps/editor/tests/fixture.test.ts'],
		cases: [
			{ id: 'apps/editor/tests/fixture.test.ts::case', path: 'apps/editor/tests/fixture.test.ts' },
		],
		verifier,
		entries,
		env: {},
		runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
	});
	assert.equal(
		verifyDiscoveryRecord(record, {
			lane: 'fast',
			entries,
			verifier,
			env: {},
			runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
		}).ok,
		true,
	);
	const otherPlatform = verifyDiscoveryRecord(record, {
		lane: 'fast',
		entries,
		verifier,
		env: {},
		runner: { os: 'linux', arch: 'arm64', image: 'ubuntu24' },
	});
	assert.equal(otherPlatform.ok, false);
	assert.match(otherPlatform.reason, /identity/);
	assert.equal(
		verifyDiscoveryRecord(record, { lane: 'fast', entries, verifier, env: { CI: '1' } }).ok,
		false,
	);
	root.remove();
});

test('the docs projection makes a docs-only discovery identity reusable', () => {
	const { entries, verifier } = fixture();
	const docsChanged = baseEntries({ docs: 'docs/v2.md' });
	const projected = discoveryIdentity({
		lane: 'fast',
		entries,
		verifier,
		projection: 'docs-v1',
	});
	assert.equal(
		projected,
		discoveryIdentity({ lane: 'fast', entries: docsChanged, verifier, projection: 'docs-v1' }),
	);
	assert.notEqual(
		projected,
		discoveryIdentity({ lane: 'fast', entries: docsChanged, verifier, projection: null }),
	);
});

test('a raw discovery is never admitted as an exact-case inventory', () => {
	const root = tempRoot();
	const directory = join(root.root, 'evidence');
	mkdirSync(directory, { recursive: true });
	writeFileSync(
		join(directory, 'discover.fast.cases.json'),
		JSON.stringify({ kind: 'cases', lane: 'fast', files: [], cases: [] }),
	);
	const result = admittedDiscovery({
		evidenceDirectory: directory,
		lane: 'fast',
		entries: baseEntries(),
		verifier: { digest: 'x', policyEpoch: 1 },
	});
	assert.equal(result.ok, false);
	assert.match(result.reason, /sealed/);
	root.remove();
});

test('exact-case admission refuses a file-only discovery', () => {
	const root = tempRoot();
	const directory = join(root.root, 'evidence');
	mkdirSync(directory, { recursive: true });
	const { entries, verifier } = fixture();
	const record = discoveryRecord({
		lane: 'fast',
		kind: 'files',
		files: ['apps/editor/tests/fixture.test.ts'],
		verifier,
		entries,
	});
	writeFileSync(join(directory, 'discovery.fast.receipt.json'), JSON.stringify(record));
	const refused = admittedDiscovery({
		evidenceDirectory: directory,
		lane: 'fast',
		entries,
		verifier,
		requireCases: true,
	});
	assert.equal(refused.ok, false);
	assert.match(refused.reason, /file-only/);
	const files = admittedDiscovery({
		evidenceDirectory: directory,
		lane: 'fast',
		entries,
		verifier,
		requireCases: false,
	});
	assert.equal(files.ok, true);
	assert.equal(files.kind, 'files');
	root.remove();
});

test('exact-case discovery counts duplicate ids', () => {
	const root = tempRoot();
	const directory = join(root.root, 'evidence');
	mkdirSync(directory, { recursive: true });
	const { entries, verifier } = fixture();
	const record = discoveryRecord({
		lane: 'fast',
		kind: 'cases',
		files: ['apps/editor/tests/fixture.test.ts'],
		cases: [
			{ id: 'apps/editor/tests/fixture.test.ts::case', path: 'apps/editor/tests/fixture.test.ts' },
			{ id: 'apps/editor/tests/fixture.test.ts::case', path: 'apps/editor/tests/fixture.test.ts' },
		],
		verifier,
		entries,
	});
	writeFileSync(join(directory, 'discovery.fast.receipt.json'), JSON.stringify(record));
	const result = admittedDiscovery({
		evidenceDirectory: directory,
		lane: 'fast',
		entries,
		verifier,
	});
	assert.equal(result.ok, true);
	assert.equal(result.cases.get('apps/editor/tests/fixture.test.ts::case'), 2);
	root.remove();
});
