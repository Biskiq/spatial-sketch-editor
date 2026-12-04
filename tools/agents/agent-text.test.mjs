import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
	budgetFailures,
	checkAgentText,
	declaredScripts,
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

test('an undeclared instruction file and a vanished budget entry both fail', () => {
	const budget = { entries: [{ path: 'gone/AGENTS.md', maxBytes: 10, mode: 'ratchet' }] };
	const failures = budgetFailures([{ path: 'new/AGENTS.md', bytes: 5 }], budget);
	const rules = failures.map((failure) => failure.detail);
	assert.equal(failures.length, 2);
	assert.ok(rules.some((detail) => /not budgeted/.test(detail)));
	assert.ok(rules.some((detail) => /no longer exists/.test(detail)));
});

test('writeBudget regenerates a ratchet ceiling and never raises a cap', () => {
	const root = fixture({ 'AGENTS.md': 'x' });
	const budgetPath = path.join(root, 'budget.json');
	const previous = {
		entries: [
			{ path: 'AGENTS.md', maxBytes: 1, mode: 'ratchet' },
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
	assert.equal(entries.find((entry) => entry.path === 'AGENTS.md').maxBytes, 3);
	// The cap keeps its tighter ceiling: regenerating it would license the growth.
	assert.equal(entries.find((entry) => entry.path === 'docs/a.md').maxBytes, 10);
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

test('a documented command that no package.json declares fails', () => {
	const documents = [
		{ path: 'AGENTS.md', source: 'Run `npm run test:arch` then `npm run test:nope`.\n' },
	];
	const scripts = new Set(['test:arch']);
	const failures = missingScripts(documents, scripts);
	assert.equal(failures.length, 1);
	assert.match(failures[0].detail, /test:nope/);
	assert.equal(failures[0].line, 1);
	// Script names carry colons; a second mention later in the same line is found.
	assert.deepEqual(scriptReferences('x `npm run test:arch` then `npm run test:api`'), [
		{ script: 'test:arch', line: 1 },
		{ script: 'test:api', line: 1 },
	]);
});

test('the live tree passes its own gate', () => {
	const { failures } = checkAgentText();
	assert.deepEqual(failures, []);
});

test('the live budget covers every instruction file', () => {
	const measurement = measure();
	assert.ok(measurement.length >= 2);
	assert.ok(measurement.some((file) => file.path === 'AGENTS.md'));
	assert.ok(declaredScripts().has('test:arch'));
});

// A workspace script that only `apps/editor/package.json` declares. Without it
// the workspace walk can throw and the script check passes vacuously.
test('workspace scripts are read, not only the root package', () => {
	assert.ok(declaredScripts().has('preview'));
	assert.ok(declaredScripts().has('perf:workloads'));
});
