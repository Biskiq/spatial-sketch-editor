/**
 * Manifest ownership controls.
 *
 * A test file that no obligation owns fails. A suite the harness requires but
 * the manifest omits fails. The seven catalog canaries outside the static
 * closure have an explicit edge or a declared envelope.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { loadManifest, validateManifest, obligationForTest } from './manifest.mjs';
import { committedEntries } from './snapshot.mjs';
import { catalogTestPath, isTestPath } from './canonical.mjs';

const ROOT = process.cwd();
const manifest = loadManifest(ROOT);
const entries = committedEntries(ROOT, 'HEAD').entries;
const testPaths = entries.filter((entry) => isTestPath(entry.path)).map((entry) => entry.path);
const cohort = new Set(
	[
		...readFileSync('apps/editor/tests/helpers/isolation-cohort.ts', 'utf8').matchAll(
			/'(tests\/[^']+\.test\.ts)'/g,
		),
	].map((match) => `apps/editor/${match[1]}`),
);

test('every current test file is owned exactly once', () => {
	const result = validateManifest(manifest, { testPaths, cohort });
	assert.equal(result.testCount, testPaths.length);
	assert.ok(result.testCount > 600);
});

test('an unowned test file fails the manifest', () => {
	assert.throws(
		() =>
			validateManifest(manifest, {
				testPaths: [...testPaths, 'apps/editor/tests/orphan.test.ts'],
				cohort,
			}),
		/unowned test file/,
	);
});

test('a duplicate obligation id fails', () => {
	const broken = {
		...manifest,
		obligations: [...manifest.obligations, { ...manifest.obligations[0] }],
	};
	assert.throws(() => validateManifest(broken, { testPaths, cohort }), /duplicate obligation/);
});

test('a harness suite without a manifest entry fails', () => {
	const broken = {
		...manifest,
		suites: manifest.suites.filter((suite) => suite.name !== 'npm run test:api'),
	};
	assert.throws(() => validateManifest(broken, { testPaths, cohort }), /has no manifest entry/);
});

test('a suite in the wrong lane fails', () => {
	const broken = {
		...manifest,
		suites: manifest.suites.map((suite) =>
			suite.name === 'npm run test:fast' ? { ...suite, lane: 'arch' } : suite,
		),
	};
	assert.throws(
		() => validateManifest(broken, { testPaths, cohort }),
		/unknown lane arch|maps lane/,
	);
});

test('the seven canaries outside the static closure have explicit edges', () => {
	const missing = [
		'27-api-origin-guard',
		'28-api-cors-guard',
		'29-api-material-owner',
		'32-camera-ramp-clamp',
		'33-camera-enter-exit-weight',
		'39-visitor-editor-import',
		'40-stage-second-camera-authority',
	];
	const catalog = JSON.parse(readFileSync('tools/canaries/catalog.json', 'utf8'));
	for (const row of catalog) {
		if (!missing.includes(row.id)) continue;
		const targets = row.tests.flatMap((target) => {
			const path = catalogTestPath(target);
			if (target.endsWith('/navigation')) {
				return testPaths.filter((candidate) => candidate.startsWith(`${path}/`));
			}
			return [path];
		});
		const covered = manifest.obligations.some((obligation) =>
			(obligation.edges ?? []).some((edge) => {
				const from = edge.from.endsWith('/**') ? edge.from.slice(0, -3) : edge.from;
				const hit = edge.from.endsWith('/**')
					? row.file.startsWith(`${from}/`) || row.file === from
					: row.file === edge.from;
				if (!hit) return false;
				return targets.every((target) =>
					edge.to.some((to) =>
						to.endsWith('/**') ? target.startsWith(`${to.slice(0, -3)}/`) : target === to,
					),
				);
			}),
		);
		assert.ok(covered, `${row.id} has no explicit edge`);
	}
});

test('an arch test under a package is owned by the architecture obligation', () => {
	const obligation = obligationForTest(
		manifest,
		'packages/layout-core/tests/subject-base.arch.test.ts',
	);
	assert.equal(obligation.id, 'editor.arch');
});
