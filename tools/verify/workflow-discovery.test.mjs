/**
 * Workflow-facing discovery sealing.
 *
 * The test invokes the same producer the workflow runs (Vitest's canonical
 * listing) and the same CLI the workflow runs. A files-only sibling must never
 * be sealed as the canonical case inventory.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const ROOT = process.cwd();
const EVIDENCE = mkdtempSync(join(tmpdir(), 'biskiq-discovery-cli-'));
// The real fast listing imports every test and takes minutes. Run it explicitly
// with VERIFY_WORKFLOW_INTEGRATION=1; the default harness suite stays bounded.
const RUN_REAL = process.env.VERIFY_WORKFLOW_INTEGRATION === '1';

function runDiscover(lane) {
	const result = spawnSync(
		process.execPath,
		[
			'tools/harness/discover.mjs',
			'--lane',
			lane,
			'--cases',
			'--out',
			join(EVIDENCE, `discover.${lane}.cases.json`),
			'--files-out',
			join(EVIDENCE, `discover.${lane}.json`),
		],
		{ cwd: ROOT, encoding: 'utf8', env: process.env },
	);
	assert.equal(result.status, 0, result.stderr || result.stdout);
}

function writeSynthetic(lane) {
	writeFileSync(
		join(EVIDENCE, `discover.${lane}.cases.json`),
		JSON.stringify({
			schemaVersion: 1,
			lane,
			kind: 'cases',
			files: [],
			cases: [],
			head: 'HEAD',
		}),
	);
}

test('the CLI seals the canonical case inventory produced by the real lane listing', {
	skip: !RUN_REAL,
	timeout: 240_000,
}, () => {
	runDiscover('fast');
	for (const lane of ['arch', 'heavy', 'cohort', 'complete']) writeSynthetic(lane);
	const result = execFileSync(
		process.execPath,
		['tools/verify/cli.mjs', 'discovery-seal', '--evidence', EVIDENCE],
		{
			cwd: ROOT,
			encoding: 'utf8',
			env: { ...process.env, GITHUB_SHA: 'HEAD' },
		},
	);
	assert.match(result, /discovery-seal: 5 canonical identities/);
	const record = JSON.parse(readFileSync(join(EVIDENCE, 'discovery.fast.receipt.json'), 'utf8'));
	assert.equal(record.kind, 'discovery');
	assert.equal(record.lane, 'fast');
	assert.equal(record.inventoryKind, 'cases');
	assert.ok(record.cases.length > 0);
	assert.equal(
		record.cases.every((entry) => entry.id.includes('::')),
		true,
	);
	assert.ok(record.files.length > 0);
});

test('a files-only sibling cannot silently replace the canonical case inventory', {
	timeout: 30_000,
}, () => {
	for (const lane of ['arch', 'heavy', 'cohort', 'complete']) writeSynthetic(lane);
	writeFileSync(
		join(EVIDENCE, 'discover.fast.json'),
		JSON.stringify({
			schemaVersion: 1,
			lane: 'fast',
			kind: 'files',
			files: [{ path: 'apps/editor/tests/fixture.test.ts' }],
		}),
	);
	rmSync(join(EVIDENCE, 'discover.fast.cases.json'), { force: true });
	rmSync(join(EVIDENCE, 'discovery.fast.receipt.json'), { force: true });
	const result = spawnSync(
		process.execPath,
		['tools/verify/cli.mjs', 'discovery-seal', '--evidence', EVIDENCE],
		{
			cwd: ROOT,
			encoding: 'utf8',
			env: { ...process.env, GITHUB_SHA: 'HEAD' },
		},
	);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /fast: .*no canonical case discovery/);
	assert.equal(existsSync(join(EVIDENCE, 'discovery.fast.receipt.json')), false);
});

test.after(() => rmSync(EVIDENCE, { recursive: true, force: true }));
