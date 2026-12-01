/**
 * Postsubmit end to end: group artifacts -> plan -> fresh misses -> certify ->
 * red-main routing, through the real CLI, suite producer and GitHub store.
 *
 * The controls prove the chain the workflow runs, not a mock record: a real
 * failing producer becomes a structured `failed` row that routes a revert; an
 * absent result becomes an infrastructure failure that pauses its domain
 * without a revert; and group evidence is credited only when its membership is
 * complete and never lands in the fresh evidence directory.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
	artifactFrom,
	ciEnv,
	cli,
	commit,
	git,
	githubDouble,
	readJsonFile,
	runSuite,
	scratchRepository,
	script,
} from './scratch.mjs';

function groupRun(id, sha) {
	return { id, event: 'merge_group', conclusion: 'success', status: 'completed', head_sha: sha };
}

async function produceGroupEvidence(repo, { sha, runId, suites, directory }) {
	mkdirSync(directory, { recursive: true });
	for (const suite of suites) {
		const result = await runSuite(
			repo.root,
			suite,
			ciEnv({ event: 'merge_group', sha, runId, evidence: directory }),
		);
		assert.equal(result.status, 0, result.stderr);
	}
	return artifactFrom(directory);
}

test('a failed postsubmit routes structured failure evidence end to end', {
	timeout: 120_000,
}, async (t) => {
	const repo = scratchRepository({ prefix: 'biskiq-postsubmit-chain-' });
	t.after(() => repo.remove());
	const root = repo.root;
	const base = repo.head();
	// The red commit is red by its bytes: `npm run check` exits 1 at this tree.
	const head = commit(root, { 'state/check.txt': 'fail\n' }, 'red commit');
	const groupEvidence = join(root, '.scratch/group-501');
	// The group's check evidence was lost; only docs-check reached the store.
	const lint = await produceGroupEvidence(repo, {
		sha: head,
		runId: 501,
		suites: ['docs-check'],
		directory: groupEvidence,
	});
	const github = await githubDouble({
		runs: { 501: groupRun(501, head) },
		artifacts: { 501: { 'evidence-lint': lint } },
	});
	t.after(() => github.close());
	const pushEnv = (extra = {}) =>
		ciEnv({
			event: 'push',
			sha: head,
			runId: 601,
			extra: { GITHUB_API_URL: github.url, ...extra },
		});

	const outputs = join(root, '.scratch/github-output');
	const plan = await cli(
		root,
		[
			'postsubmit',
			'--head',
			head,
			'--base',
			base,
			'--group-run',
			'501',
			'--group-dir',
			'.harness/group',
			'--verify-dir',
			'.harness/verify',
			'--github-output',
			outputs,
		],
		pushEnv(),
	);
	assert.equal(plan.status, 0, plan.stderr + plan.stdout);
	const state = readJsonFile(join(root, '.harness/verify/postsubmit.json'));
	assert.deepEqual(
		state.credited.map((entry) => entry.suite),
		['docs-check'],
	);
	assert.deepEqual(state.schedule.requiredSuites, ['npm run check']);
	assert.equal(state.schedule.api, false);
	assert.deepEqual(state.schedule.staticSuites, []);
	// Group artifacts live in their own directory; the fresh directory is
	// untouched by the fetch.
	assert.equal(existsSync(join(root, '.harness/group/evidence/docs-check.manifest.json')), true);
	assert.equal(existsSync(join(root, '.harness/evidence')), false);

	// The matrix the workflow builds from the plan schedules exactly the miss.
	const matrix = await script(
		root,
		'tools/harness/matrix.mjs',
		[
			'--profile',
			'full',
			'--heavy',
			'1',
			'--api',
			'1',
			'--only-file',
			'.harness/verify/postsubmit-plan.json',
		],
		pushEnv(),
	);
	assert.equal(matrix.status, 0, matrix.stderr);
	assert.deepEqual(
		JSON.parse(matrix.stdout).include.flatMap((entry) => entry.suites),
		['npm run check'],
	);

	// The push run executes the miss fresh, into its own directory.
	const fresh = await runSuite(root, 'npm run check', pushEnv());
	assert.notEqual(fresh.status, 0, 'the red tree must fail its producer');
	assert.deepEqual(
		readdirSync(join(root, '.harness/evidence')).filter((name) => name.endsWith('.manifest.json')),
		['check.manifest.json'],
	);

	const certify = await cli(
		root,
		[
			'postsubmit',
			'--certify',
			'--head',
			head,
			'--state',
			'.harness/verify/postsubmit.json',
			'--group-dir',
			'.harness/group',
			'--evidence',
			'.harness/evidence',
			'--out',
			'.harness/verify/postsubmit-certification.json',
		],
		pushEnv(),
	);
	assert.equal(certify.status, 1, certify.stdout);
	const certification = readJsonFile(join(root, '.harness/verify/postsubmit-certification.json'));
	assert.equal(certification.status, 'failed');
	assert.equal(certification.cause, 'obligation');
	assert.equal(certification.headSha, head);
	const rows = Object.fromEntries(certification.obligations.map((row) => [row.id, row]));
	assert.equal(rows['fixture.checks'].status, 'failed');
	assert.equal(rows['fixture.docs'].status, 'satisfied');

	const route = await cli(
		root,
		[
			'red-main',
			'--head',
			head,
			'--purpose',
			'postsubmit',
			'--conclusion',
			'failure',
			'--certification',
			'.harness/verify/postsubmit-certification.json',
			'--out',
			'.harness/verify/red-main.json',
		],
		pushEnv(),
	);
	assert.equal(route.status, 0, route.stderr);
	const record = readJsonFile(join(root, '.harness/verify/red-main.json'));
	assert.equal(record.red, true);
	assert.equal(record.route, 'revert');
	assert.deepEqual(record.domains, [{ id: 'checks', state: 'paused' }]);
	assert.deepEqual(
		record.failed.map((entry) => entry.id),
		['fixture.checks'],
	);
	assert.equal(record.revert.required, true);
	assert.equal(record.revert.authorized, false, 'C4 stays dormant');

	// The same commit with its fresh result absent is an infrastructure
	// failure: the domain pauses, nothing is reverted.
	rmSync(join(root, '.harness/evidence'), { recursive: true, force: true });
	await cli(
		root,
		[
			'postsubmit',
			'--certify',
			'--head',
			head,
			'--state',
			'.harness/verify/postsubmit.json',
			'--group-dir',
			'.harness/group',
			'--out',
			'.harness/verify/infra-certification.json',
		],
		pushEnv(),
	);
	const infra = readJsonFile(join(root, '.harness/verify/infra-certification.json'));
	assert.equal(infra.cause, 'infrastructure');
	await cli(
		root,
		[
			'red-main',
			'--head',
			head,
			'--certification',
			'.harness/verify/infra-certification.json',
			'--out',
			'.harness/verify/infra-route.json',
		],
		pushEnv(),
	);
	const infraRoute = readJsonFile(join(root, '.harness/verify/infra-route.json'));
	assert.equal(infraRoute.red, true);
	assert.equal(infraRoute.route, 'rerun');
	assert.equal(infraRoute.revert, null);
	assert.deepEqual(infraRoute.domains, [{ id: 'checks', state: 'paused' }]);

	// A job that produced no certification at all, or a plan job that never
	// ran, is routed conservatively across every domain.
	for (const args of [
		[
			'red-main',
			'--head',
			head,
			'--certification',
			'.harness/verify/absent.json',
			'--out',
			'.harness/verify/absent-route.json',
		],
	]) {
		await cli(root, args, pushEnv());
	}
	const absent = readJsonFile(join(root, '.harness/verify/absent-route.json'));
	assert.equal(absent.red, true);
	assert.equal(absent.route, 'rerun');
	assert.deepEqual(
		absent.domains.map((entry) => entry.id),
		['checks', 'tooling'],
	);
	const prepareFailed = await cli(
		root,
		[
			'postsubmit',
			'--certify',
			'--head',
			head,
			'--infrastructure',
			'the postsubmit plan job concluded failure',
			'--out',
			'.harness/verify/prepare-certification.json',
		],
		pushEnv(),
	);
	assert.equal(prepareFailed.status, 1);
	assert.equal(
		readJsonFile(join(root, '.harness/verify/prepare-certification.json')).cause,
		'infrastructure',
	);

	// A complete record from a job that did not succeed is not trusted.
	const forged = readJsonFile(join(root, '.harness/verify/postsubmit-certification.json'));
	writeFileSync(
		join(root, '.harness/verify/other-head.json'),
		JSON.stringify({ ...forged, headSha: base }),
	);
	await cli(
		root,
		[
			'red-main',
			'--head',
			head,
			'--certification',
			'.harness/verify/other-head.json',
			'--out',
			'.harness/verify/other-route.json',
		],
		pushEnv(),
	);
	assert.equal(readJsonFile(join(root, '.harness/verify/other-route.json')).route, 'rerun');
});

test('postsubmit credits only complete group membership and certifies a green commit', {
	timeout: 120_000,
}, async (t) => {
	const repo = scratchRepository({ prefix: 'biskiq-postsubmit-credit-' });
	t.after(() => repo.remove());
	const root = repo.root;
	const base = repo.head();
	const head = commit(root, { 'src/value.txt': '2\n' }, 'green commit');
	const complete = await produceGroupEvidence(repo, {
		sha: head,
		runId: 503,
		suites: ['npm run check', 'docs-check'],
		directory: join(root, '.scratch/group-503'),
	});
	// A group whose docs-check manifest was reported twice has no proven
	// membership for that suite; it must be refused and executed fresh.
	const duplicated = {
		...complete,
		'docs-check.copy.manifest.json': complete['docs-check.manifest.json'],
	};
	const github = await githubDouble({
		runs: { 503: groupRun(503, head), 504: groupRun(504, head) },
		artifacts: { 503: { 'evidence-all': complete }, 504: { 'evidence-all': duplicated } },
	});
	t.after(() => github.close());
	const env = ciEnv({
		event: 'push',
		sha: head,
		runId: 603,
		extra: { GITHUB_API_URL: github.url },
	});

	await cli(
		root,
		[
			'postsubmit',
			'--head',
			head,
			'--base',
			base,
			'--group-run',
			'504',
			'--group-dir',
			'.harness/group-504',
			'--state',
			'.harness/verify/dup.json',
			'--plan-out',
			'.harness/verify/dup-plan.json',
			'--github-output',
			join(root, '.scratch/dup-output'),
		],
		env,
	);
	const dup = readJsonFile(join(root, '.harness/verify/dup.json'));
	assert.deepEqual(
		dup.credited.map((entry) => entry.suite),
		['npm run check'],
	);
	assert.match(dup.refusals[0].reason, /reported twice/);
	assert.deepEqual(dup.schedule.staticSuites, ['docs-check']);

	const plan = await cli(
		root,
		[
			'postsubmit',
			'--head',
			head,
			'--base',
			base,
			'--group-run',
			'503',
			'--group-dir',
			'.harness/group',
		],
		env,
	);
	assert.equal(plan.status, 0, plan.stderr);
	const state = readJsonFile(join(root, '.harness/verify/postsubmit.json'));
	assert.deepEqual(state.misses, []);
	// The certify step re-reads the group run itself when its directory is
	// absent (a fresh job), still into the group directory.
	rmSync(join(root, '.harness/group'), { recursive: true, force: true });
	const certify = await cli(
		root,
		['postsubmit', '--certify', '--head', head, '--group-dir', '.harness/group'],
		env,
	);
	assert.equal(certify.status, 0, certify.stdout + certify.stderr);
	const certification = readJsonFile(join(root, '.harness/verify/postsubmit-certification.json'));
	assert.equal(certification.status, 'complete');
	assert.equal(existsSync(join(root, '.harness/evidence')), false);
	const route = await cli(
		root,
		[
			'red-main',
			'--head',
			head,
			'--conclusion',
			'success',
			'--certification',
			'.harness/verify/postsubmit-certification.json',
			'--out',
			'.harness/verify/red-main.json',
		],
		env,
	);
	assert.equal(route.status, 0);
	assert.equal(readJsonFile(join(root, '.harness/verify/red-main.json')).red, false);
	assert.equal(git(root, 'rev-parse', 'HEAD'), head);
});
