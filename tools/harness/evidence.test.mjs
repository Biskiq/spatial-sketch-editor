/**
 * Negative controls for the evidence checker.
 *
 * Each case is constructed deliberately: a dropped shard, a skipped DB test, a
 * file duplicated across shards, an empty lane, a missing grouped suite and a
 * case-ID mismatch. Every one must fail; the complete population must pass.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHECKER = join(import.meta.dirname, 'check-manifest.mjs');

function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'biskiq-evidence-test-'));
	const evidence = join(root, 'evidence');
	mkdirSync(evidence, { recursive: true });
	return { root, evidence };
}

function write(directory, name, value) {
	writeFileSync(join(directory, name), `${JSON.stringify(value, null, 2)}\n`);
}

function manifest({
	suite = 'npm run test:fast',
	shard = null,
	files = [],
	counts,
	kind = 'vitest',
	tap,
} = {}) {
	const base = {
		suite,
		shard,
		kind,
		files: files.map((file) => ({
			path: file.path,
			project: 'editor',
			cases: (file.cases ?? [1]).map((index) => ({
				id: `${file.path}::case ${index}`,
				status: 'passed',
				durationMs: 1,
			})),
		})),
		skipped: [],
		todo: [],
	};
	base.counts = counts ?? {
		files: base.files.length,
		cases: base.files.reduce((sum, file) => sum + file.cases.length, 0),
		passed: base.files.reduce((sum, file) => sum + file.cases.length, 0),
		failed: 0,
		skipped: 0,
		todo: 0,
	};
	if (tap) base.tap = tap;
	return base;
}

function run(plan, evidence) {
	const planPath = join(evidence, '..', 'plan.json');
	write(join(evidence, '..'), 'plan.json', plan);
	const result = spawnSync(
		process.execPath,
		[CHECKER, '--plan', planPath, '--evidence', evidence],
		{
			encoding: 'utf8',
		},
	);
	return { status: result.status, stderr: `${result.stderr}${result.stdout}` };
}

const FAST = ['apps/editor/tests/a.test.ts', 'apps/editor/tests/b.test.ts'];
const PLAN = {
	profile: 'full',
	requiredSuites: ['npm run test:fast', 'npm run test:api'],
	lanes: { fast: 2 },
};

function complete(evidence, { skipped = 0 } = {}) {
	write(evidence, 'discover.fast.json', {
		files: FAST.map((path) => ({ path, project: 'editor' })),
	});
	write(evidence, 'a.manifest.json', manifest({ shard: '1/2', files: [{ path: FAST[0] }] }));
	write(evidence, 'b.manifest.json', manifest({ shard: '2/2', files: [{ path: FAST[1] }] }));
	write(
		evidence,
		'c.manifest.json',
		manifest({
			suite: 'npm run test:api',
			kind: 'tap',
			counts: { files: 0, cases: 177, passed: 177 - skipped, failed: 0, skipped, todo: 0 },
			tap: {
				tests: 177,
				pass: 177 - skipped,
				fail: 0,
				skipped,
				todo: 0,
				cancelled: 0,
				parsed: true,
			},
		}),
	);
}

test('the complete population passes', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	const result = run(PLAN, evidence);
	assert.equal(result.status, 0, result.stderr);
	rmSync(root, { recursive: true, force: true });
});

test('a dropped shard fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	write(evidence, 'a.manifest.json', manifest({ shard: '1/2', files: [{ path: FAST[0] }] }));
	rmSync(join(evidence, 'b.manifest.json'));
	const result = run(PLAN, evidence);
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /produced 1 shard manifests|missing/);
	rmSync(root, { recursive: true, force: true });
});

test('a skipped DB test fails', () => {
	const { root, evidence } = fixture();
	complete(evidence, { skipped: 1 });
	const result = run(PLAN, evidence);
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /skipped/);
	rmSync(root, { recursive: true, force: true });
});

test('a file duplicated across shards fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	write(
		evidence,
		'a.manifest.json',
		manifest({ shard: '1/2', files: [{ path: FAST[0] }, { path: FAST[1] }] }),
	);
	const result = run(PLAN, evidence);
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /more than once|both/);
	rmSync(root, { recursive: true, force: true });
});

test('an empty lane fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	write(
		evidence,
		'a.manifest.json',
		manifest({
			shard: '1/2',
			files: [],
			counts: { files: 0, cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0 },
		}),
	);
	const result = run(PLAN, evidence);
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /empty lane|missing/);
	rmSync(root, { recursive: true, force: true });
});

test('a missing grouped suite manifest fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	const plan = { ...PLAN, requiredSuites: [...PLAN.requiredSuites, 'npm run check:geometry-core'] };
	const result = run(plan, evidence);
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /produced no manifest/);
	rmSync(root, { recursive: true, force: true });
});

test('a canonical case inventory mismatch fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	write(evidence, 'discover.fast.cases.json', {
		cases: [
			{ path: FAST[0], name: 'case 1', id: `${FAST[0]}::case 1` },
			{ path: FAST[0], name: 'case 2', id: `${FAST[0]}::case 2` },
			{ path: FAST[1], name: 'case 1', id: `${FAST[1]}::case 1` },
		],
	});
	const result = run(PLAN, evidence);
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /did not execute/);
	rmSync(root, { recursive: true, force: true });
});
