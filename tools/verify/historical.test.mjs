/**
 * T2 item 3: replay the measured historical red attempts and merge groups.
 *
 * The fixture is built once by fetch-historical.mjs from the public Actions
 * logs. Replay is offline: the historical changed paths are fed to the current
 * planner, and every test file named in a failed job log must be selected.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { isTestPath } from './canonical.mjs';
import { loadManifest } from './manifest.mjs';
import { planDelta } from './planner.mjs';
import { committedEntries } from './snapshot.mjs';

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
const fixture = JSON.parse(readFileSync('tools/verify/fixtures/historical.json', 'utf8'));

function plan(changed) {
	return planDelta({
		root: ROOT,
		manifest,
		base: null,
		head: 'HEAD',
		changed,
		testPaths,
		cohort,
		treeEntries: entries,
	});
}

test('the fixture has the measured 24 red attempts and 18 groups', () => {
	assert.equal(fixture.red.length, 24);
	assert.equal(fixture.groups.length, 18);
	assert.equal(fixture.red.filter((row) => row.failingTests.length > 0).length > 0, true);
});

test('every logged failing file in the red replay is selected', () => {
	const misses = [];
	const full = [];
	for (const row of fixture.red) {
		const value = plan(row.changed);
		if (value.full) full.push(row.runId);
		const selected = new Set(Object.values(value.suites).flatMap((suite) => suite.files));
		for (const path of row.failingTests) {
			if (!selected.has(path)) misses.push({ runId: row.runId, path });
		}
	}
	assert.deepEqual(misses, []);
	// The manual startup failure has no delta: Full is the only sound answer.
	assert.equal(full.includes(null), true);
});

test('every changed test in the 18 group replays is selected', () => {
	const misses = [];
	for (const row of fixture.groups) {
		const value = plan(row.changed);
		const selected = new Set(Object.values(value.suites).flatMap((suite) => suite.files));
		for (const change of row.changed) {
			if (!isTestPath(change.path)) continue;
			if (!testPaths.includes(change.path)) continue;
			if (!selected.has(change.path)) misses.push({ runId: row.runId, path: change.path });
		}
	}
	assert.deepEqual(misses, []);
});
