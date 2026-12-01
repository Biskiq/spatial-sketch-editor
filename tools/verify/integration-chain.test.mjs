import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { certificationIdVerifies, certificationRecord } from './records.mjs';
import {
	ciEnv,
	commit,
	git,
	githubDouble,
	readJsonFile,
	runSuite,
	scratchRepository,
	script,
} from './scratch.mjs';
import { verifierAt } from './snapshot.mjs';

test('base tools read safety-net history, schedule a selected population and certify its execution', async (t) => {
	const { root, head: revision, remove } = scratchRepository();
	t.after(remove);
	const base = revision();
	const head = commit(root, { 'src/value.ts': 'export const value = 2;\n' }, 'candidate');
	const worktree = join(root, '.base');
	git(root, 'worktree', 'add', '--detach', worktree, base);
	const baseCli = join(worktree, 'tools/verify/cli.mjs');
	const verify = '.harness/verify';
	const green = {
		id: 1,
		event: 'push',
		head_branch: 'main',
		head_sha: base,
		status: 'completed',
		conclusion: 'success',
		created_at: '2026-10-01T01:00:00Z',
	};
	const red = {
		...green,
		id: 2,
		event: 'schedule',
		conclusion: 'failure',
		created_at: '2026-10-01T02:00:00Z',
	};
	const certification = certificationRecord({
		purpose: 'postsubmit',
		headSha: base,
		baseSha: null,
		planDigest: 'complete-postsubmit',
		verifier: verifierAt(root, { revision: base }).verifier,
		obligations: ['fixture.checks', 'fixture.docs'].map((id) => ({ id, status: 'satisfied' })),
	});
	const artifacts = {
		1: { 'verify-postsubmit': { 'postsubmit-certification.json': JSON.stringify(certification) } },
	};
	const route = { kind: 'red-main', red: true, domains: [{ id: 'checks', state: 'paused' }] };
	const makeRedArtifact = (data) => ({
		...artifacts,
		2: { 'verify-red-main': { 'red-main.json': JSON.stringify(data) } },
	});
	const env = ciEnv({
		event: 'merge_group',
		sha: head,
		runId: 3,
		extra: { VERIFY_INTEGRATION_DOMAINS: 'checks' },
	});
	const invoke = async (args, extra = {}, status = 0) => {
		const result = await script(root, baseCli, args, { ...env, ...extra });
		assert.equal(result.status, status, result.stdout + result.stderr);
		return result;
	};
	const read = (file) => readJsonFile(join(root, verify, file));
	const integrate = (against = base) =>
		invoke([
			'integration',
			'--head',
			head,
			'--base',
			against,
			'--plan',
			`${verify}/input.json`,
			'--safety-net',
			`${verify}/safety-net.json`,
			'--github-output',
			`${verify}/output`,
		]);
	await invoke(['plan', '--head', head, '--base', base, '--out', `${verify}/input.json`]);

	const cases = [
		{ runs: { 1: green }, artifacts, mode: 'selected' },
		{
			runs: { 1: green, 2: red },
			artifacts: makeRedArtifact(route),
			mode: 'selected',
			paused: true,
		},
		{
			runs: { 1: green, 2: red },
			artifacts: makeRedArtifact({ ...route, quarantine: [{ keyFamily: 'key' }] }),
			mode: 'full',
		},
		{
			runs: { 1: green },
			artifacts,
			issues: [
				{
					number: 7,
					state: 'open',
					labels: [{ name: 'red-main' }],
					body: '- Key family `key` is quarantined: contradiction.',
				},
			],
			mode: 'full',
		},
	];
	for (const [index, control] of cases.entries()) {
		const server = await githubDouble(control);
		try {
			await invoke(['safety-net', '--base', base], { GITHUB_API_URL: server.url });
			assert.equal(read('safety-net.json').operational, true);
			await integrate();
			const plan = read('integration-plan.json');
			assert.equal(
				plan.mode,
				control.mode,
				plan.reason + JSON.stringify(read('input.json').fallbacks),
			);
			if (control.paused) {
				assert.deepEqual(plan.selected, []);
				assert.deepEqual(plan.forcedFull, ['fixture.checks', 'fixture.docs']);
			}
			if (control.mode === 'full') assert.equal(plan.code, 'quarantine');
			if (index !== 0) continue;
			assert.deepEqual(plan.selected, ['fixture.checks']);
			assert.deepEqual(plan.forcedFull, ['fixture.docs']);
			assert.equal(plan.suites['npm run check'].scope, 'lane');
			assert.match(
				readFileSync(join(root, verify, 'output'), 'utf8'),
				/mode=selected\napi=0\nstatic_suites=docs-check/,
			);
			const matrix = await script(
				root,
				'tools/harness/matrix.mjs',
				['--integration-plan', `${verify}/integration-plan.json`],
				env,
			);
			assert.equal(matrix.status, 0, matrix.stderr);
			assert.deepEqual(
				JSON.parse(matrix.stdout).include.flatMap((job) => job.suites),
				['npm run check'],
			);
			for (const suite of plan.scheduledSuites) {
				const result = await runSuite(root, suite, env);
				assert.equal(result.status, 0, result.stderr);
			}
			const certify = [
				'integration',
				'--certify',
				'--require-selected',
				'--head',
				head,
				'--base',
				base,
			];
			await invoke(certify);
			const claim = read('certification.json');
			assert.equal(claim.status, 'complete');
			assert.equal(certificationIdVerifies(claim), true);
			writeFileSync(
				join(root, verify, 'integration-plan.json'),
				JSON.stringify({ ...plan, verifierDigest: 'unbound' }),
			);
			await invoke(certify, {}, 1);
			assert.match(read('certification.json').reason, /not bound/);
			await integrate(head);
			assert.equal(read('integration-plan.json').mode, 'full');
		} finally {
			await server.close();
		}
	}
});

test('merge gate requires the scheduled selected jobs and successor qualification', async (t) => {
	const repo = scratchRepository();
	t.after(repo.remove);
	const success = { result: 'success' };
	const prepare = {
		...success,
		outputs: {
			profile: 'full',
			integration_mode: 'selected',
			integration_api: '0',
			matrix: '{"include":[]}',
		},
	};
	const jobs = { prepare, discover: success, lint: success };
	const gate = (needs) =>
		script(repo.root, 'tools/harness/gate.mjs', [], {
			EVENT_NAME: 'merge_group',
			CI_GATE_JOBS: JSON.stringify(needs),
		});
	assert.equal((await gate(jobs)).status, 0);
	assert.match(
		(
			await gate({
				...jobs,
				prepare: { ...prepare, outputs: { ...prepare.outputs, integration_api: '1' } },
			})
		).stderr,
		/expected job api/,
	);
	assert.match(
		(
			await gate({
				...jobs,
				prepare: {
					...prepare,
					outputs: { ...prepare.outputs, matrix: '{"include":[{"job":"one"}]}' },
				},
			})
		).stderr,
		/expected job suite/,
	);
	const change = {
		...jobs,
		suite: success,
		api: success,
		prepare: { ...prepare, outputs: { profile: 'full', verifier_changed: '1' } },
	};
	assert.match((await gate(change)).stderr, /expected job qualify/);
	assert.equal((await gate({ ...change, qualify: success })).status, 0);
});
