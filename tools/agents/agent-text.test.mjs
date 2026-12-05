import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
	budgetFailures,
	checkAgentText,
	declaredScripts,
	defaultMode,
	historicalBudget,
	markdownTargets,
	measure,
	missingScripts,
	scriptReferences,
	unreachableInstructions,
	writeBudget,
} from './agent-text.mjs';

function fixture(tree) {
	const root = mkdtempSync(path.join(tmpdir(), 'agent-text-'));
	for (const [file, source] of Object.entries(tree)) {
		mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		writeFileSync(path.join(root, file), source);
	}
	return root;
}

function repository() {
	const root = mkdtempSync(path.join(tmpdir(), 'agent-text-git-'));
	const run = (...args) =>
		execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], {
			cwd: root,
			encoding: 'utf8',
		});
	run('init', '-b', 'main');
	writeFileSync(path.join(root, 'AGENTS.md'), 'x');
	run('add', '-A');
	run('commit', '-m', 'base: start');
	return { root, run };
}

test('a budget entry fails on growth, not on equality', () => {
	const budget = { entries: [{ path: 'AGENTS.md', maxBytes: 100, mode: 'ratchet' }] };
	const ok = budgetFailures([{ path: 'AGENTS.md', bytes: 100 }], budget);
	assert.deepEqual(ok, []);
	const grown = budgetFailures([{ path: 'AGENTS.md', bytes: 101 }], budget);
	assert.equal(grown.length, 1);
	assert.match(grown[0].detail, /grew to 101/);
});

test('a prune fails until its ceiling is lowered, so it cannot drift back', () => {
	const budget = { entries: [{ path: 'AGENTS.md', maxBytes: 100, mode: 'ratchet' }] };
	const shrank = budgetFailures([{ path: 'AGENTS.md', bytes: 60 }], budget);
	assert.equal(shrank.length, 1);
	assert.match(shrank[0].detail, /lower the budget from 100/);
	// A ceiling carries no such obligation: a contract may shrink for free.
	const cap = { entries: [{ path: 'docs/x.md', maxBytes: 100, mode: 'cap' }] };
	assert.deepEqual(budgetFailures([{ path: 'docs/x.md', bytes: 60 }], cap), []);
});

test('a raised ceiling is invisible without a base and refused without a reason', () => {
	const measurement = [{ path: 'AGENTS.md', bytes: 200 }];
	const raised = { entries: [{ path: 'AGENTS.md', maxBytes: 200, mode: 'ratchet' }] };
	// The candidate's own file cannot see its own raise: that is what --base is for.
	assert.deepEqual(budgetFailures(measurement, raised), []);
	const historical = { entries: [{ path: 'AGENTS.md', maxBytes: 100, mode: 'ratchet' }] };
	const refused = budgetFailures(measurement, raised, historical);
	assert.equal(refused.length, 1);
	assert.match(refused[0].detail, /raised its ceiling from 100 to 200 without a reason/);
	const justified = {
		entries: [{ path: 'AGENTS.md', maxBytes: 200, mode: 'ratchet', reason: 'owner pause rule' }],
	};
	assert.deepEqual(budgetFailures(measurement, justified, historical), []);
});

test('an on-demand contract may raise its ceiling in the change that grows it', () => {
	const measurement = [{ path: 'docs/reference/scene.md', bytes: 300 }];
	const budget = { entries: [{ path: 'docs/reference/scene.md', maxBytes: 300, mode: 'cap' }] };
	const historical = {
		entries: [{ path: 'docs/reference/scene.md', maxBytes: 250, mode: 'cap' }],
	};
	assert.deepEqual(budgetFailures(measurement, budget, historical), []);
});

test('an undeclared instruction file and a vanished budget entry both fail', () => {
	const budget = { entries: [{ path: 'gone/AGENTS.md', maxBytes: 10, mode: 'ratchet' }] };
	const failures = budgetFailures([{ path: 'new/AGENTS.md', bytes: 5 }], budget);
	const rules = failures.map((failure) => failure.detail);
	assert.equal(failures.length, 2);
	assert.ok(rules.some((detail) => /not budgeted/.test(detail)));
	assert.ok(rules.some((detail) => /no longer exists/.test(detail)));
});

test('the budget writer lowers a ceiling and never raises one', () => {
	const root = fixture({ 'AGENTS.md': 'x' });
	const budgetPath = path.join(root, 'budget.json');
	const previous = {
		entries: [
			{ path: 'AGENTS.md', maxBytes: 10, mode: 'ratchet' },
			{ path: 'docs/a.md', maxBytes: 10, mode: 'cap' },
		],
	};
	const { entries } = writeBudget(
		[
			{ path: 'AGENTS.md', bytes: 3 },
			{ path: 'docs/a.md', bytes: 50 },
		],
		previous,
		budgetPath,
	);
	// A prune is recorded: the ratchet ceiling follows the text down.
	assert.equal(entries.find((entry) => entry.path === 'AGENTS.md').maxBytes, 3);
	// Growth is not: both keep the tighter ceiling and keep failing.
	assert.equal(entries.find((entry) => entry.path === 'docs/a.md').maxBytes, 10);
	assert.equal(
		writeBudget([{ path: 'AGENTS.md', bytes: 99 }], previous, budgetPath).entries[0].maxBytes,
		10,
	);
});

test('the historical budget is null before the file exists and an error for an unknown base', () => {
	const { root, run } = repository();
	assert.equal(historicalBudget(root, 'HEAD'), null);
	assert.throws(() => historicalBudget(root, 'no-such-revision'), /cannot resolve the base/);
	mkdirSync(path.join(root, 'tools/agents'), { recursive: true });
	writeFileSync(
		path.join(root, 'tools/agents/text-budget.json'),
		JSON.stringify({ entries: [{ path: 'AGENTS.md', maxBytes: 4 }] }),
	);
	run('add', '-A');
	run('commit', '-m', 'budget');
	assert.equal(historicalBudget(root, 'HEAD').entries[0].maxBytes, 4);
});

test('an existing ratchet entry cannot be demoted to a cap', () => {
	// A routed ratchet is not an instruction file by name, so only the
	// historical comparison can notice it becoming a cap.
	const historical = {
		entries: [{ path: 'docs/README.md', maxBytes: 100, mode: 'ratchet', reason: '' }],
	};
	const measurement = [{ path: 'docs/README.md', bytes: 120 }];
	const demoted = { entries: [{ path: 'docs/README.md', maxBytes: 200, mode: 'cap' }] };
	const failures = budgetFailures(measurement, demoted, historical);
	assert.equal(failures.length, 1);
	assert.match(failures[0].detail, /cannot be demoted to the review-free one/);
	// Tightening the other way is not growth and stays legal.
	assert.deepEqual(
		budgetFailures(
			[{ path: 'docs/README.md', bytes: 100 }],
			{ entries: [{ path: 'docs/README.md', maxBytes: 100, mode: 'ratchet' }] },
			{ entries: [{ path: 'docs/README.md', maxBytes: 100, mode: 'cap' }] },
		),
		[],
	);
});

test('an instruction file cannot buy a cap ceiling by declaring one', () => {
	// No history: this is a newly added nested context file choosing `cap`.
	const failures = budgetFailures([{ path: 'apps/api/AGENTS.md', bytes: 50 }], {
		entries: [{ path: 'apps/api/AGENTS.md', maxBytes: 100, mode: 'cap' }],
	});
	assert.equal(failures.length, 1);
	assert.match(failures[0].detail, /must be a ratchet, not cap/);
});

test('a ratchet raise needs a reason newer than the one the entry carried', () => {
	const historical = {
		entries: [{ path: 'AGENTS.md', maxBytes: 100, mode: 'ratchet', reason: 'first exception' }],
	};
	const measurement = [{ path: 'AGENTS.md', bytes: 200 }];
	const reused = {
		entries: [{ path: 'AGENTS.md', maxBytes: 200, mode: 'ratchet', reason: 'first exception' }],
	};
	const failures = budgetFailures(measurement, reused, historical);
	assert.equal(failures.length, 1);
	assert.match(failures[0].detail, /fresh justification/);
	const fresh = {
		entries: [{ path: 'AGENTS.md', maxBytes: 200, mode: 'ratchet', reason: 'second exception' }],
	};
	assert.deepEqual(budgetFailures(measurement, fresh, historical), []);
});

test('a nested instruction file defaults to a ratchet, not a cap', () => {
	assert.equal(defaultMode('AGENTS.md'), 'ratchet');
	assert.equal(defaultMode('apps/api/AGENTS.md'), 'ratchet');
	assert.equal(defaultMode('deep/path/CLAUDE.md'), 'ratchet');
	assert.equal(defaultMode('.agents/skills/x/SKILL.md'), 'ratchet');
	assert.equal(defaultMode('docs/reference/scene.md'), 'cap');
	assert.equal(defaultMode('apps/editor/tests/README.md'), 'cap');
});

test('a malformed historical budget is an error, not an absent file', () => {
	const { root, run } = repository();
	const budgetPath = path.join(root, 'tools/agents/text-budget.json');
	mkdirSync(path.dirname(budgetPath), { recursive: true });
	writeFileSync(budgetPath, '{ not json');
	run('add', '-A');
	run('commit', '-m', 'broken budget');
	assert.throws(() => historicalBudget(root, 'HEAD'), /not valid JSON/);
	writeFileSync(budgetPath, JSON.stringify({ nope: true }));
	run('add', '-A');
	run('commit', '-m', 'wrong shape');
	assert.throws(() => historicalBudget(root, 'HEAD'), /no entries array/);
});

test('routing reaches a nested instruction file through one link chain', () => {
	const root = fixture({
		'AGENTS.md': '# root\n\n[api](apps/api/AGENTS.md)\n',
		'apps/api/AGENTS.md': '# api\n\n[skill](../../.agents/skills/x/SKILL.md)\n',
		'.agents/skills/x/SKILL.md': '# skill\n',
		'orphan/AGENTS.md': '# nobody routes here\n',
	});
	const files = [
		'AGENTS.md',
		'apps/api/AGENTS.md',
		'.agents/skills/x/SKILL.md',
		'orphan/AGENTS.md',
	];
	assert.deepEqual(unreachableInstructions(files, 'AGENTS.md', root), ['orphan/AGENTS.md']);
});

test('routing ignores fragments, external URLs and images with titles', () => {
	assert.deepEqual(
		markdownTargets(
			'[a](docs/a.md#section) [b](https://example.com/x.md) [c](<docs/b.md>) ![d](img.png "t")',
		),
		['docs/a.md', 'docs/b.md', 'img.png'],
	);
});

test('a command resolves at the root, or at the workspace its line names', () => {
	const documents = [
		{ path: 'AGENTS.md', source: 'Run `npm run test:arch`.\n' },
		{ path: 'apps/editor/perf/README.md', source: 'npm run preview -w @portfolio/editor\n' },
		{ path: 'docs/a.md', source: 'npm run preview\n' },
		{ path: 'docs/b.md', source: 'npm run anything -w @nope/editor\n' },
	];
	const packages = new Map([
		['', new Set(['test:arch'])],
		['@portfolio/editor', new Set(['preview'])],
	]);
	const failures = missingScripts(documents, packages);
	assert.deepEqual(
		failures.map((failure) => failure.detail),
		[
			'npm run preview is not a root script',
			'workspace @nope/editor is not a package this repository declares',
		],
	);
	// A workspace script is not valid merely because some workspace declares it.
	assert.deepEqual(scriptReferences('npm run preview -w @portfolio/editor'), [
		{ script: 'preview', workspace: '@portfolio/editor', line: 1 },
	]);
	assert.deepEqual(scriptReferences('npm run test:arch'), [
		{ script: 'test:arch', workspace: '', line: 1 },
	]);
});

test('a custom root resolves its own manifest, not the repository one', () => {
	const source = '# root\n\nRun `npm run present`.\n';
	const root = fixture({
		'AGENTS.md': source,
		'package.json': JSON.stringify({ scripts: { other: 'true' } }),
		'budget.json': JSON.stringify({
			entries: [
				{ path: 'AGENTS.md', maxBytes: Buffer.byteLength(source, 'utf8'), mode: 'ratchet' },
			],
		}),
	});
	const { failures } = checkAgentText({ root, budgetPath: path.join(root, 'budget.json') });
	assert.equal(failures.length, 1);
	assert.match(failures[0].detail, /present is not a root script/);
});

test('the live tree passes its own gate', () => {
	const { failures } = checkAgentText();
	assert.deepEqual(failures, []);
});

test('the live budget covers every instruction file', () => {
	const measurement = measure();
	assert.ok(measurement.length >= 2);
	assert.ok(measurement.some((file) => file.path === 'AGENTS.md'));
	assert.ok(declaredScripts().get('').has('test:arch'));
});

// A workspace script that only `apps/editor/package.json` declares. It is
// reachable through `-w`, and staying invisible at the root is the point.
test('workspace scripts are read under their own package name', () => {
	const packages = declaredScripts();
	assert.ok(packages.get('@portfolio/editor').has('preview'));
	assert.ok(packages.get('@portfolio/editor').has('perf:workloads'));
	assert.ok(!packages.get('').has('preview'));
});
