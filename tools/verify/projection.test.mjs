/**
 * T1's documentation-projection soundness check.
 *
 * For every projected obligation, deleting every documentation-classified file
 * must leave the computation identity unchanged: the suite then executes the
 * same bytes, command and isolation, so its outcome is identical by
 * construction. A docs-reading obligation must instead see the deletion (its
 * root is the whole tree) or refuse.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { isDocsPath } from './canonical.mjs';
import { loadManifest } from './manifest.mjs';
import { suiteComputation } from './computations.mjs';
import { committedEntries, verifierDigest } from './snapshot.mjs';

const ROOT = process.cwd();
const manifest = loadManifest(ROOT);
const entries = committedEntries(ROOT, 'HEAD').entries;
const withoutDocs = entries.filter((entry) => !isDocsPath(entry.path));
const verifier = verifierDigest({
	// The manifest is not committed before the PR; use the same worktree
	// fallback the CLI uses. CI reads it from the committed tree.
	entries: [
		...entries,
		{
			path: manifest.path,
			mode: '100644',
			blob: 'workspace',
			content: JSON.stringify(manifest),
		},
	],
	manifest,
});

test('deleting every docs file leaves projected obligations with the same computation', () => {
	const checked = [];
	for (const obligation of manifest.obligations) {
		if (obligation.readsDocs) continue;
		// A service obligation must use the whole tree; it is not projected.
		if (['service', 'device'].includes(obligation.freshness)) continue;
		for (const suite of Object.values(obligation.producers)) {
			const before = suiteComputation({
				entries,
				manifest,
				verifier,
				suite,
				runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
			});
			const after = suiteComputation({
				entries: withoutDocs,
				manifest,
				verifier,
				suite,
				runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
			});
			assert.equal(after.id, before.id, `${obligation.id} via ${suite}`);
			checked.push(obligation.id);
		}
	}
	assert.ok(checked.length > 0);
});

test('a docs-reading obligation sees the deletion in its whole-tree root', () => {
	const docsObligations = manifest.obligations.filter((obligation) => obligation.readsDocs);
	assert.ok(docsObligations.length > 0);
	let compared = 0;
	for (const obligation of docsObligations) {
		for (const suite of Object.values(obligation.producers)) {
			const before = suiteComputation({
				entries,
				manifest,
				verifier,
				suite,
				runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
			});
			const after = suiteComputation({
				entries: withoutDocs,
				manifest,
				verifier,
				suite,
				runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
			});
			assert.notEqual(after.id, before.id, `${obligation.id} via ${suite}`);
			compared += 1;
		}
	}
	assert.ok(compared > 0);
});
