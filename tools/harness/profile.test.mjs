/**
 * The CI profile classifier and the job-level gate, driven as the workflow
 * drives them: in a real git checkout with a real event payload.
 *
 * The profile is Minimal or Full; the planner, not the path, narrows a Full
 * population. This test belongs to the verifier, so a verifier-changing run
 * exercises the candidate's own classifier rather than the base overlay.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { afterEach } from 'node:test';

const PLAN = join(import.meta.dirname, 'plan.mjs');
const GATE = join(import.meta.dirname, 'gate.mjs');
const temp = [];

afterEach(() => {
	for (const path of temp.splice(0)) rmSync(path, { recursive: true, force: true });
});

function repo() {
	const root = mkdtempSync(join(tmpdir(), 'verification-profile-'));
	temp.push(root);
	const git = (...args) =>
		execFileSync('git', args, {
			cwd: root,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
		}).trim();
	git('init', '-q');
	git('config', 'user.name', 'Profile fixture');
	git('config', 'user.email', 'profile@example.test');
	const commit = (files) => {
		for (const [path, text] of Object.entries(files)) {
			const file = join(root, path);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, text);
		}
		git('add', '.');
		git('commit', '-qm', 'fixture');
		return git('rev-parse', 'HEAD');
	};
	const base = commit({ 'README.md': 'baseline' });
	const run = (script, options = {}) => {
		const head = git('rev-parse', 'HEAD');
		const baseSha = options.baseSha ?? base;
		const eventFile = join(root, '.git', 'event.json');
		writeFileSync(
			eventFile,
			JSON.stringify({
				pull_request: { base: { sha: baseSha } },
				merge_group: { base_sha: baseSha, head_sha: head },
			}),
		);
		return spawnSync(process.execPath, [script], {
			cwd: root,
			encoding: 'utf8',
			env: {
				...process.env,
				GITHUB_SHA: head,
				GITHUB_EVENT_NAME: options.event ?? 'pull_request',
				EVENT_NAME: options.event ?? 'pull_request',
				GITHUB_EVENT_PATH: eventFile,
				GITHUB_OUTPUT: join(root, '.git', 'output'),
				...(options.jobs ? { CI_GATE_JOBS: JSON.stringify(options.jobs) } : {}),
				...(options.env ?? {}),
			},
		});
	};
	return {
		base,
		commit,
		run,
		readOutputs: () =>
			Object.fromEntries(
				readFileSync(join(root, '.git', 'output'), 'utf8')
					.trim()
					.split('\n')
					.map((line) => line.split('=')),
			),
	};
}

function pick(value, shape) {
	return Object.fromEntries(Object.keys(shape).map((key) => [key, value[key]]));
}

const CASES = [
	['docs/design-system.md', 'minimal'],
	['docs/reference/architecture.md', 'minimal'],
	['broad-research/notes.md', 'minimal'],
	['README.md', 'minimal'],
	['apps/editor/src/lib/design/layout.css', 'minimal'],
	['AGENTS.md', 'full'],
	['docs/README.md', 'full'],
	['apps/api/AGENTS.md', 'full'],
	['apps/editor/src/lib/authoring/Panel.svelte', 'full'],
	['apps/editor/src/lib/authoring/camera/dial.ts', 'full'],
	['apps/editor/src/lib/unknown.extension', 'full'],
	['apps/editor/src/lib/layout/new-kernel.ts', 'full'],
	['packages/geometry-core/src/core.ts', 'full'],
	['apps/editor/src/routes/p/[id]/+page.ts', 'full'],
	['apps/editor/src/lib/authoring/save/payload.ts', 'full'],
	['apps/editor/src/contract.json', 'full'],
	['apps/editor/tests/lib/changed.test.ts', 'full'],
	['.github/workflows/merge-gate.yml', 'full'],
	['tools/harness/new.extension', 'full'],
	['apps/editor/vitest.config.ts', 'full'],
	['broad-research/probe.json', 'full'],
];

for (const [path, profile] of CASES) {
	test(`classifies ${path} as ${profile}`, () => {
		const fixture = repo();
		fixture.commit({ [path]: 'fixture' });
		const result = fixture.run(PLAN);
		assert.equal(result.stderr, '');
		assert.equal(JSON.parse(result.stdout).profile, profile);
	});
}

test('never narrows a Full pull request by path; the planner selects what runs', () => {
	for (const path of ['apps/api/AGENTS.md', 'apps/api/src/index.ts', 'apps/editor/src/lib/a.ts']) {
		const fixture = repo();
		fixture.commit({ [path]: 'export const ok = true;\n' });
		assert.equal(fixture.run(PLAN).status, 0);
		assert.deepEqual(pick(fixture.readOutputs(), { profile: 'full', heavy: '1', api: '1' }), {
			profile: 'full',
			heavy: '1',
			api: '1',
		});
	}
	const docs = repo();
	docs.commit({ 'docs/note.md': 'notes' });
	assert.equal(docs.run(PLAN).status, 0);
	assert.deepEqual(pick(docs.readOutputs(), { profile: 'minimal', heavy: '0', api: '0' }), {
		profile: 'minimal',
		heavy: '0',
		api: '0',
	});
});

test('keeps ordinary CSS edits Minimal when existing resource references are unchanged', () => {
	const fixture = repo();
	const path = 'apps/editor/src/lib/design/tokens.css';
	const css = '@font-face { src: url(/fonts/ui.ttf); }\n:root { --accent: blue; }\n';
	const baseSha = fixture.commit({ [path]: css });
	fixture.commit({ [path]: css.replace('blue', 'red') });
	assert.equal(JSON.parse(fixture.run(PLAN, { baseSha }).stdout).profile, 'minimal');
	fixture.commit({ [path]: css.replace('/fonts/ui.ttf', '/fonts/new.ttf') });
	assert.equal(JSON.parse(fixture.run(PLAN, { baseSha }).stdout).profile, 'full');
});

test('requires identical non-CSS bytes and a plain terminal Svelte style block', () => {
	const component = '<button>Close</button>\n<style>button { color: blue; }</style>\n';
	const fixture = repo();
	const path = 'apps/editor/src/lib/authoring/Panel.svelte';
	const baseSha = fixture.commit({ [path]: component });
	fixture.commit({ [path]: component.replace('blue', 'red') });
	assert.equal(JSON.parse(fixture.run(PLAN, { baseSha }).stdout).profile, 'minimal');
	fixture.commit({ [path]: component.replace('Close', 'Open') });
	assert.equal(JSON.parse(fixture.run(PLAN, { baseSha }).stdout).profile, 'full');
});

test('fails closed on an unavailable comparison', () => {
	const fixture = repo();
	assert.notEqual(fixture.run(PLAN, { baseSha: 'b'.repeat(40) }).status, 0);
});

test('certifies Minimal only with a successful prepare job', () => {
	const fixture = repo();
	fixture.commit({ 'docs/note.md': 'notes' });
	const jobs = {
		prepare: { result: 'success', outputs: { profile: 'minimal' } },
		lint: { result: 'skipped' },
		suite: { result: 'skipped' },
		api: { result: 'skipped' },
		goldens: { result: 'skipped' },
	};
	assert.equal(fixture.run(GATE, { jobs }).status, 0);
	assert.equal(fixture.run(GATE, { jobs: { ...jobs, prepare: { result: 'failure' } } }).status, 1);
	assert.equal(fixture.run(GATE, { jobs: { ...jobs, lint: { result: 'success' } } }).status, 0);
});

test('uses Full for a documentation-only merge group', () => {
	const fixture = repo();
	fixture.commit({ 'docs/note.md': 'notes' });
	assert.equal(fixture.run(PLAN, { event: 'merge_group' }).status, 0);
	assert.deepEqual(pick(fixture.readOutputs(), { profile: 'full', base: fixture.base }), {
		profile: 'full',
		base: fixture.base,
	});
});

test('refuses the retired Lean profile', () => {
	const fixture = repo();
	const lean = {
		prepare: { result: 'success', outputs: { profile: 'lean', heavy: '0', api: '0' } },
		discover: { result: 'success' },
		lint: { result: 'success' },
		suite: { result: 'success' },
	};
	assert.equal(fixture.run(GATE, { jobs: lean }).status, 1);
});

test('requires every Full job and refuses a non-Full merge group', () => {
	const fixture = repo();
	const full = {
		prepare: { result: 'success' },
		discover: { result: 'success' },
		lint: { result: 'success' },
		suite: { result: 'success' },
		api: { result: 'success' },
	};
	assert.equal(fixture.run(GATE, { jobs: full }).status, 1);
	assert.equal(
		fixture.run(GATE, {
			jobs: {
				...full,
				prepare: { result: 'success', outputs: { profile: 'full' } },
			},
		}).status,
		0,
	);
	assert.equal(
		fixture.run(GATE, {
			jobs: {
				...full,
				prepare: { result: 'success', outputs: { profile: 'full' } },
				api: { result: 'skipped' },
			},
			event: 'merge_group',
		}).status,
		1,
	);
	assert.equal(fixture.run(GATE, { jobs: full, event: 'push' }).status, 1);
});

test('passing diagnostics leave the current implementation head blocked for preflight', () => {
	const fixture = repo();
	const diagnostic = {
		prepare: { result: 'success', outputs: { profile: 'full', mode: 'diagnostic' } },
		discover: { result: 'skipped' },
		lint: { result: 'skipped' },
		suite: { result: 'skipped' },
		api: { result: 'skipped' },
	};
	const env = { VERIFY_READINESS: '1' };
	const result = fixture.run(GATE, { jobs: diagnostic, env });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Diagnostic checks passed.*verify label.*required preflight/);
	const minimal = {
		...diagnostic,
		prepare: { result: 'success', outputs: { profile: 'minimal', mode: 'diagnostic' } },
	};
	assert.equal(fixture.run(GATE, { jobs: minimal, env }).status, 0);
	assert.equal(fixture.run(GATE, { jobs: diagnostic, env: { VERIFY_READINESS: '0' } }).status, 1);
	assert.equal(fixture.run(GATE, { jobs: diagnostic, env, event: 'merge_group' }).status, 1);
	assert.equal(
		fixture.run(GATE, { jobs: { ...diagnostic, prepare: { result: 'failure' } }, env }).status,
		1,
	);
	// A verifier change keeps fresh Full verification in its own jobs.
	const verifier = {
		...diagnostic,
		prepare: {
			result: 'success',
			outputs: { profile: 'full', mode: 'diagnostic', verifier_changed: '1' },
		},
	};
	assert.equal(fixture.run(GATE, { jobs: verifier, env }).status, 1);
	const success = { result: 'success' };
	assert.equal(
		fixture.run(GATE, {
			jobs: {
				...verifier,
				discover: success,
				lint: success,
				suite: success,
				api: success,
				qualify: success,
			},
			env,
		}).status,
		0,
	);
});
