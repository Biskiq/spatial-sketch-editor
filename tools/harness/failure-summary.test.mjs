/**
 * Failure reports name the failing case and its narrowest reproduction, and
 * never change a suite's result.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	annotations,
	renderSummary,
	reportFailure,
	reproduce,
	tapFailures,
	vitestFailures,
} from './failure-summary.mjs';
import { renderGroupFailure } from './group-failure.mjs';

const FAST = {
	name: 'npm run test:fast',
	kind: 'vitest',
	args: ['npx', 'vitest', 'run', '--mode', 'fast'],
};
const CHECK = { name: 'npm run check', kind: 'command', script: 'check' };
const API = { name: 'npm run test:api', kind: 'tap' };

const REPORT = {
	testResults: [
		{
			name: '/repo/apps/editor/src/lib/a.test.ts',
			status: 'failed',
			assertionResults: [
				{ fullName: 'a > passes', title: 'passes', status: 'passed', failureMessages: [] },
				{
					fullName: "a > keeps the user's pose",
					title: "keeps the user's pose",
					status: 'failed',
					location: { line: 12, column: 3 },
					failureMessages: [
						'\x1b[31mAssertionError: expected 1 to be 2\x1b[39m\n    at a.test.ts:12:3',
					],
				},
			],
		},
		{
			name: '/repo/packages/x/b.test.ts',
			status: 'failed',
			message: 'SyntaxError: bad import',
			assertionResults: [],
		},
		{ name: '/repo/c.test.ts', status: 'passed', assertionResults: [] },
	],
};

test('a Vitest report yields failed cases and files that failed to load', () => {
	const failures = vitestFailures(REPORT, '/repo');
	assert.deepEqual(
		failures.map(({ file, name, line }) => ({ file, name, line })),
		[
			{ file: 'apps/editor/src/lib/a.test.ts', name: "a > keeps the user's pose", line: 12 },
			{ file: 'packages/x/b.test.ts', name: null, line: null },
		],
	);
	assert.match(failures[0].message, /^AssertionError: expected 1 to be 2/);
	assert.doesNotMatch(failures[0].message, /\x1b/);
});

test('the reproduction is the one file and case, shell-quoted', () => {
	const [failure] = vitestFailures(REPORT, '/repo');
	assert.equal(
		reproduce(FAST, failure),
		`npx vitest run --mode fast apps/editor/src/lib/a.test.ts -t 'keeps the user'\\''s pose'`,
	);
	assert.equal(reproduce(CHECK, {}), 'npm run check');
	// `-t` is a pattern, so a literal title is escaped.
	assert.equal(
		reproduce(FAST, { file: 'a.test.ts', title: 'keeps (x) at 1.5' }),
		`npx vitest run --mode fast a.test.ts -t 'keeps \\(x\\) at 1\\.5'`,
	);
});

test('TAP failures carry their diagnostic', () => {
	const failures = tapFailures(
		[
			'ok 1 - fine',
			'not ok 2 - refuses a stale writer',
			'  ---',
			'  error: expected 409',
			'  ...',
			'ok 3 - fine',
		].join('\n'),
	);
	assert.deepEqual(
		failures.map(({ name, message }) => ({ name, message })),
		[{ name: 'refuses a stale writer', message: 'error: expected 409' }],
	);
});

test('Node TAP preserves the Scene assertion and the reproducible test file', () => {
	const [failure] = tapFailures(
		[
			'not ok 43 - a Scene unit carrying a native form saves canonically and reloads identically',
			'  ---',
			"  location: '/repo/apps/api/tests/save-units.test.mjs:205:34'",
			'  error: |-',
			'    Expected values to be strictly equal:',
			'',
			'    14 !== 13',
			'  expected: 13',
			'  actual: 14',
			'  stack: |-',
			'    TestContext.<anonymous> (/repo/apps/api/tests/save-units.test.mjs:220:9)',
			'  ...',
			'ok 44 - another case',
		].join('\n'),
		'/repo',
	);
	assert.equal(failure.file, 'apps/api/tests/save-units.test.mjs');
	assert.equal(failure.line, 220);
	assert.match(failure.message, /14 !== 13\nexpected: 13\nactual: 14/);
	assert.equal(
		reproduce(API, failure),
		"npm run build:api && (cd apps/api && npx vite-node 'tests/save-units.test.mjs')",
	);
	assert.match(
		renderSummary(API, { failures: [failure], shard: 'lifecycle' }),
		/Set `DATABASE_URL`/,
	);
	assert.match(
		annotations(API, [failure])[0],
		/file=apps\/api\/tests\/save-units.test.mjs,line=220/,
	);
});

test('merge-group evidence separates the failed API step from the cancelled siblings', () => {
	const runUrl = 'https://github.com/Biskiq/spatial-sketch-editor/actions/runs/46828589893';
	const summary = renderGroupFailure({
		runUrl,
		conclusion: 'cancelled',
		jobs: [
			{ id: 1, name: 'fast 1/4', conclusion: 'cancelled', steps: [{ conclusion: 'cancelled' }] },
			{
				id: 2,
				name: 'merge gate',
				conclusion: 'failure',
				steps: [{ name: 'Require the exact population', conclusion: 'failure' }],
			},
			{
				id: 3,
				name: 'npm run test:api',
				conclusion: 'cancelled',
				steps: [
					{
						name: 'Run three isolated DB shards from one migrated template',
						conclusion: 'failure',
					},
				],
			},
			{ id: 4, name: 'classify and plan', conclusion: 'success' },
		],
	});
	const [primary, rest] = summary.split('#### Downstream gate');
	const [downstream, cancelled] = rest.split('#### Other cancelled jobs');
	assert.ok(primary.includes(`[npm run test:api](${runUrl}/job/3) (job: cancelled)`));
	assert.match(primary, /Run three isolated DB shards from one migrated template \(failure\)/);
	assert.doesNotMatch(primary, /Require the exact population|fast 1\/4/);
	assert.match(downstream, /Require the exact population/);
	assert.match(cancelled, /fast 1\/4/);
	assert.doesNotMatch(cancelled, /test:api/);
	assert.doesNotMatch(summary, /classify and plan/);
});

test('a gate-only failure is primary and cancellation alone gives no origin', () => {
	const runUrl = 'https://example.com/run';
	const jobs = [{ id: 1, name: 'merge gate', conclusion: 'failure' }];
	const summary = renderGroupFailure({ runUrl, conclusion: 'failure', jobs });
	assert.match(summary, /Primary failure evidence\n\n- \[merge gate\]/);
	assert.doesNotMatch(summary, /Downstream gate/);
	jobs[0].conclusion = 'cancelled';
	assert.match(
		renderGroupFailure({ runUrl, conclusion: 'cancelled', jobs }),
		/No hard job or step failure was recorded/,
	);
});

test('annotations escape workflow-command syntax', () => {
	const [line] = annotations(FAST, [
		{ file: 'a,b.ts', line: 3, name: 'x: y', message: '50%\nnext' },
	]);
	assert.equal(
		line,
		'::error file=a%2Cb.ts,line=3,title=npm run test%3Afast%3A x%3A y::50%25%0Anext',
	);
});

test('a summary without cases quotes the output tail', () => {
	const text = renderSummary(CHECK, { tail: 'src/a.ts:1:1 Error: nope', exitCode: 2 });
	assert.match(text, /### npm run check failed \(exit 2\)/);
	assert.match(text, /src\/a\.ts:1:1 Error: nope/);
	assert.match(text, /Reproduce: `npm run check`/);
});

test('reporting appends to the job summary and never throws', () => {
	const directory = mkdtempSync(join(tmpdir(), 'biskiq-failure-summary-'));
	const summary = join(directory, 'summary.md');
	const lines = [];
	reportFailure(
		FAST,
		{ failures: vitestFailures(REPORT, '/repo'), shard: '1/2' },
		{
			env: { GITHUB_STEP_SUMMARY: summary },
			log: (line) => lines.push(line),
		},
	);
	assert.equal(lines.length, 2);
	assert.match(readFileSync(summary, 'utf8'), /### npm run test:fast \(1\/2\) failed/);
	assert.doesNotThrow(() =>
		reportFailure(
			FAST,
			{ failures: [] },
			{ env: { GITHUB_STEP_SUMMARY: join(directory, 'missing', 'x.md') }, log() {} },
		),
	);
});
