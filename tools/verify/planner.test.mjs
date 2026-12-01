/**
 * Planner selection controls.
 *
 * T2 items 1, 2 and 4: every catalog canary is selected, every consequential
 * sound envelope selects a mutant no test imports, and every broad fallback
 * selects Full.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { catalogTestPath, isTestPath } from './canonical.mjs';
import { loadManifest } from './manifest.mjs';
import { planDelta } from './planner.mjs';
import { committedEntries } from './snapshot.mjs';
import { entry, fixtureManifest, tempRoot } from './testkit.mjs';

const ROOT = process.cwd();
const manifest = loadManifest(ROOT);
const entries = committedEntries(ROOT, 'HEAD').entries;
const testPaths = entries.filter((row) => isTestPath(row.path)).map((row) => row.path);
const cohort = new Set(
	[
		...readFileSync('apps/editor/tests/helpers/isolation-cohort.ts', 'utf8').matchAll(
			/'(tests\/[^']+\.test\.ts)'/g,
		),
	].map((match) => `apps/editor/${match[1]}`),
);

function plan(changed, treeEntries = entries) {
	return planDelta({
		root: ROOT,
		manifest,
		base: null,
		head: 'HEAD',
		changed,
		testPaths,
		cohort,
		treeEntries,
	});
}

test('all 46 catalog canaries select every named test', () => {
	const catalog = JSON.parse(readFileSync('tools/canaries/catalog.json', 'utf8'));
	const misses = [];
	for (const row of catalog) {
		const planValue = plan([{ status: 'M', path: row.file }]);
		const selected = new Set(Object.values(planValue.suites).flatMap((suite) => suite.files));
		const targets = row.tests.flatMap((target) => {
			const path = catalogTestPath(target);
			if (target.endsWith('/navigation')) {
				return testPaths.filter((candidate) => candidate.startsWith(`${path}/`));
			}
			return [path];
		});
		for (const target of targets) {
			if (!selected.has(target)) misses.push(`${row.id}: ${target}`);
		}
	}
	assert.deepEqual(misses, []);
});

test('a mutant inside a consequential envelope but outside every import closure is selected', () => {
	const failures = [];
	for (const obligation of manifest.obligations) {
		if (obligation.harmClass !== 'consequential' || obligation.tests.length === 0) continue;
		const bases = obligation.envelope.filter((pattern) => pattern.endsWith('/**'));
		let mutant;
		if (bases.length > 0) {
			mutant = `${bases[0].slice(0, -3)}/unreferenced-mutant.ts`;
			if (entries.some((row) => row.path === mutant)) continue;
		} else {
			// Exact-file envelopes (for example a shipped ledger) are not imported
			// at all, so the mutant is the declared file itself.
			mutant = obligation.envelope[0];
		}
		if (!mutant) continue;
		// A synthetic mutant has no source bytes in the checkout. That is a test
		// fixture, not an unavailable execution input, so pass an empty tree
		// graph and exercise envelope selection directly.
		const value = plan([{ status: 'M', path: mutant }], bases.length > 0 ? null : entries);
		if (value.full) {
			failures.push(`${obligation.id}: fell back to Full`);
			continue;
		}
		const selected = Object.values(value.suites).flatMap((suite) => suite.files);
		if (selected.length === 0) failures.push(`${obligation.id}: selected no test`);
	}
	assert.deepEqual(failures, []);
});

function fixturePlan({ changed, readsDocs = false, source, omitSource = false }) {
	const fixture = tempRoot();
	const fixtureManifestValue = fixtureManifest({ readsDocs });
	fixture.write('tools/verify/obligations.json', JSON.stringify(fixtureManifestValue));
	fixture.write('apps/editor/tests/fixture.test.ts', "import { value } from '../src/value';\n");
	if (!omitSource) fixture.write('apps/editor/src/value.ts', source ?? 'export const value = 1;\n');
	fixture.write('docs/guide.md', '# Guide\n');
	const tree = [
		entry('tools/verify/obligations.json', '{}'),
		entry('apps/editor/tests/fixture.test.ts', "import { value } from '../src/value';\n"),
		entry('apps/editor/src/value.ts', source ?? 'export const value = 1;\n'),
		entry('docs/guide.md', '# Guide\n'),
	];
	const value = planDelta({
		root: fixture.root,
		manifest: fixtureManifestValue,
		base: null,
		head: 'HEAD',
		changed,
		testPaths: ['apps/editor/tests/fixture.test.ts'],
		treeEntries: tree,
	});
	fixture.remove();
	return value;
}

test('broad fallback controls select Full', () => {
	const cases = [
		['lockfile', [{ status: 'M', path: 'package-lock.json' }]],
		['config', [{ status: 'M', path: 'apps/editor/vitest.fast.config.ts' }]],
		['harness', [{ status: 'M', path: 'tools/verify/planner.mjs' }]],
		[
			'unresolved dynamic import',
			[{ status: 'M', path: 'apps/editor/src/value.ts' }],
			"const name = './other'; import(name);\n",
		],
		['delete', [{ status: 'D', path: 'apps/editor/src/value.ts' }]],
		['rename', [{ status: 'R', path: 'apps/editor/src/value.ts', from: 'apps/editor/src/old.ts' }]],
		['empty delta', []],
		['unknown owner', [{ status: 'M', path: 'mystery/file.ts' }]],
		[
			'unresolved dependency edge',
			[{ status: 'M', path: 'apps/editor/src/value.ts' }],
			"import { missing } from './not-present';\n",
		],
		[
			'unsupported syntax',
			[{ status: 'M', path: 'apps/editor/src/value.ts' }],
			"export const value = new Function('return 1');\n",
		],
		['unavailable source bytes', [{ status: 'M', path: 'apps/editor/src/value.ts' }], null, true],
	];
	for (const [name, changed, source, omitSource = false] of cases) {
		const value = fixturePlan({ changed, source, omitSource });
		assert.equal(value.full, true, name);
		assert.ok(value.fallbacks.length > 0, name);
	}
	const unresolved = fixturePlan({
		changed: [{ status: 'M', path: 'apps/editor/src/value.ts' }],
		source: "import { missing } from './not-present';\n",
	});
	assert.ok(unresolved.fallbacks.some((fallback) => fallback.code === 'unresolved-dependency'));
	const unsupported = fixturePlan({
		changed: [{ status: 'M', path: 'apps/editor/src/value.ts' }],
		source: "export const value = new Function('return 1');\n",
	});
	assert.ok(unsupported.fallbacks.some((fallback) => fallback.code === 'unsupported-syntax'));
	const unavailable = fixturePlan({
		changed: [{ status: 'M', path: 'apps/editor/src/value.ts' }],
		omitSource: true,
	});
	assert.ok(unavailable.fallbacks.some((fallback) => fallback.code === 'unavailable-source'));
});

test('a docs-only change selects docs/tooling and not the product population', () => {
	const value = fixturePlan({
		changed: [{ status: 'M', path: 'docs/guide.md' }],
		readsDocs: true,
	});
	assert.equal(value.full, false);
	assert.ok(value.obligations.some((obligation) => obligation.id === 'fixture.obligation'));
	assert.equal(value.suites['npm run test:fast'].files.length, 1);
});
