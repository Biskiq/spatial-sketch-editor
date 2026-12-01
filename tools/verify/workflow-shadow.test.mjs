/**
 * The production shadow path with a merge-group-shaped repository and a
 * representative merge_group event.
 *
 * The gate's candidate is a real parent of the synthetic group commit, not the
 * synthetic commit itself. Artifacts are retrieved through the same GitHub
 * store the workflow uses, and a valid hit is named alongside the refusal path.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

import { discoveryRecord } from './discovery.mjs';
import { suiteComputation } from './computations.mjs';
import { committedEntries, projectedTreeDigest, runnerInfo, verifierAt } from './snapshot.mjs';
import { producerFor, makePart, storedZip } from './testkit.mjs';

const ROOT = process.cwd();
const REPOSITORY = 'Biskiq/spatial-sketch-editor';
const FAST = 'npm run test:fast';
const TEST = 'apps/editor/tests/fixture.test.ts';
const execFileAsync = promisify(execFile);

function git(root, ...args) {
	return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function buildRepository() {
	const root = mkdtempSync(join(tmpdir(), 'biskiq-shadow-group-'));
	cpSync(join(ROOT, 'tools'), join(root, 'tools'), { recursive: true });
	cpSync(join(ROOT, '.github'), join(root, '.github'), { recursive: true });
	cpSync(join(ROOT, 'package-lock.json'), join(root, 'package-lock.json'));
	const manifest = JSON.parse(readFileSync(join(ROOT, 'tools/verify/obligations.json'), 'utf8'));
	const fixture = {
		...manifest,
		path: 'tools/verify/obligations.json',
		verifierPaths: ['tools/harness/**'],
		domains: { fixture: { label: 'Fixture' } },
		obligations: [
			{
				id: 'fixture.obligation',
				owner: 'fixture',
				domain: 'fixture',
				harmClass: 'consequential',
				freshness: 'tree',
				readsDocs: false,
				producers: { fast: FAST },
				tests: [TEST],
				envelope: ['apps/editor/src/**'],
				edges: [],
			},
		],
	};
	writeFileSync(join(root, 'tools/verify/obligations.json'), JSON.stringify(fixture));
	for (const directory of ['docs', 'apps/editor/src', 'apps/editor/tests/helpers']) {
		// Create directories without depending on the product checkout's fixture
		// files; only the synthetic fixture is needed for this path.
		mkdirSync(join(root, directory), { recursive: true });
	}
	writeFileSync(join(root, 'docs/README.md'), '# docs\n');
	writeFileSync(join(root, 'apps/editor/src/value.ts'), 'export const value = 1;\n');
	writeFileSync(join(root, TEST), "import { value } from '../src/value';\n");
	writeFileSync(
		join(root, 'apps/editor/tests/helpers/isolation-cohort.ts'),
		'export default [];\n',
	);
	git(root, 'init', '-q');
	git(root, 'config', 'user.email', 'verify@example.invalid');
	git(root, 'config', 'user.name', 'verify');
	git(root, 'add', '-A');
	git(root, 'commit', '-qm', 'base');
	const base = git(root, 'rev-parse', 'HEAD');
	const baseBranch = git(root, 'branch', '--show-current');
	git(root, 'branch', 'candidate');
	git(root, 'checkout', '-q', 'candidate');
	writeFileSync(join(root, 'apps/editor/src/value.ts'), 'export const value = 2;\n');
	git(root, 'add', '-A');
	git(root, 'commit', '-qm', 'candidate');
	const candidate = git(root, 'rev-parse', 'HEAD');
	// The PR workflow executes a synthetic commit distinct from the source
	// head. The merge group executes a third commit, also distinct. Keep the
	// PR execution commit on a side branch so the group's candidate parent is
	// the actual source head. All three have the same projected fast tree.
	git(root, 'checkout', '-q', '-b', 'pr-execution', 'candidate');
	git(root, 'commit', '--allow-empty', '-qm', 'PR execution');
	const prExecution = git(root, 'rev-parse', 'HEAD');
	git(root, 'checkout', '-q', 'candidate');
	// A third execution tree is deliberately different from the source. It
	// is used only by the execution-tree negative control.
	git(root, 'checkout', '-q', '-b', 'wrong-execution', base);
	writeFileSync(join(root, 'apps/editor/src/value.ts'), 'export const value = 9;\n');
	git(root, 'add', '-A');
	git(root, 'commit', '-qm', 'wrong execution');
	const wrongExecution = git(root, 'rev-parse', 'HEAD');
	git(root, 'checkout', '-q', baseBranch);
	git(root, 'merge', '--no-ff', '-qm', 'synthetic merge group', 'candidate');
	const group = git(root, 'rev-parse', 'HEAD');
	git(root, 'update-ref', 'refs/remotes/origin/main', base);
	return { root, base, candidate, prExecution, wrongExecution, group };
}

test('merge-group candidate -> GitHub artifact lookup -> shadow admission', {
	timeout: 60_000,
}, async (t) => {
	const repo = buildRepository();
	t.after(() => rmSync(repo.root, { recursive: true, force: true }));
	const evidence = join(repo.root, '.harness/evidence');
	const { verifier } = verifierAt(repo.root, { revision: repo.prExecution });
	const groupEntries = committedEntries(repo.root, repo.group).entries;
	const executionEntries = committedEntries(repo.root, repo.prExecution).entries;
	assert.notEqual(repo.candidate, repo.prExecution);
	assert.notEqual(repo.candidate, repo.group);
	assert.notEqual(repo.prExecution, repo.group);
	assert.equal(projectedTreeDigest(executionEntries), projectedTreeDigest(groupEntries));
	const computation = suiteComputation({
		entries: executionEntries,
		manifest: JSON.parse(readFileSync(join(repo.root, 'tools/verify/obligations.json'))),
		suite: FAST,
		verifier,
		env: process.env,
		mainBlobs: {},
		runner: runnerInfo(),
	});
	const producer = producerFor({
		event: 'pull_request',
		runId: 9001,
		headSha: repo.prExecution,
		sourceHead: repo.candidate,
		executionHead: repo.prExecution,
	});
	const part = makePart({
		computation,
		verifier,
		producer,
		files: [TEST],
		ids: [`${TEST}::case`],
	});
	const discovery = discoveryRecord({
		lane: 'fast',
		kind: 'cases',
		files: [TEST],
		cases: [{ id: `${TEST}::case`, path: TEST }],
		verifier,
		entries: groupEntries,
		projection: 'docs-v1',
	});
	execFileSync('mkdir', ['-p', evidence]);
	writeFileSync(join(evidence, 'discovery.fast.receipt.json'), JSON.stringify(discovery));
	const zip = storedZip({
		'evidence-test-fast/fast.receipt-part.json': JSON.stringify(part),
	});
	const zipDigest = createHash('sha256').update(zip).digest('hex');
	const wrongPart = makePart({
		computation,
		verifier,
		producer: { ...producer, executionHead: repo.wrongExecution },
		files: [TEST],
		ids: [`${TEST}::case`],
	});
	const wrongZip = storedZip({
		'evidence-test-fast/fast.receipt-part.json': JSON.stringify(wrongPart),
	});
	const wrongZipDigest = createHash('sha256').update(wrongZip).digest('hex');
	// GitHub reports a pull_request run's head_sha as the PR source head, and
	// frequently returns no pull-request metadata at all. The execution head is
	// a separate fact that only the receipt names.
	let runHeadSha = repo.candidate;
	let pullRequestHead = repo.candidate;
	let activeZip = zip;
	let activeZipDigest = zipDigest;
	const server = createServer((request, response) => {
		const url = request.url;
		if (url.includes('/actions/runs?')) {
			response.setHeader('content-type', 'application/json');
			response.end(
				JSON.stringify({
					workflow_runs: [
						{
							id: 9001,
							event: 'pull_request',
							head_sha: runHeadSha,
							conclusion: 'success',
							path: '.github/workflows/merge-gate.yml',
							name: 'Merge gate',
							head_repository: { full_name: REPOSITORY },
							head_branch: 'candidate',
							run_attempt: 1,
							pull_requests: pullRequestHead
								? [{ head: { sha: pullRequestHead }, base: { sha: repo.base } }]
								: [],
						},
					],
				}),
			);
			return;
		}
		if (url.includes('/actions/runs/9001/artifacts')) {
			response.setHeader('content-type', 'application/json');
			response.end(
				JSON.stringify({
					artifacts: [
						{
							id: 7,
							name: 'evidence-test-fast',
							digest: `sha256:${activeZipDigest}`,
							expired: false,
						},
					],
				}),
			);
			return;
		}
		if (url.includes('/actions/artifacts/7/zip')) {
			response.end(activeZip);
			return;
		}
		response.statusCode = 404;
		response.end('{}');
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	// A failed assertion must not leave the listener holding the event loop.
	t.after(() => server.close());
	const port = server.address().port;
	const eventPath = join(repo.root, 'event.json');
	writeFileSync(
		eventPath,
		JSON.stringify({ merge_group: { base_sha: repo.base, head_sha: repo.group } }),
	);
	const output = join(repo.root, 'shadow.json');
	try {
		await execFileAsync(
			process.execPath,
			['tools/verify/cli.mjs', 'shadow-reuse', '--evidence', evidence, '--out', output],
			{
				cwd: repo.root,
				encoding: 'utf8',
				env: {
					...process.env,
					GITHUB_REPOSITORY: REPOSITORY,
					GITHUB_TOKEN: 'test-token',
					GITHUB_API_URL: `http://127.0.0.1:${port}`,
					GITHUB_EVENT_NAME: 'merge_group',
					GITHUB_EVENT_PATH: eventPath,
					GITHUB_SHA: repo.group,
					GITHUB_HEAD_REF: 'candidate',
				},
			},
		);
	} catch (error) {
		server.close();
		throw error;
	}
	const record = JSON.parse(readFileSync(output));
	assert.equal(record.decision.hit, true, JSON.stringify(record));
	assert.equal(record.comparisonStatus, 'mismatch');
	assert.equal(record.comparison.equal, false);
	assert.equal(record.identities.sourceHead, repo.candidate);
	assert.equal(record.identities.executionHead, repo.group);
	assert.equal(record.identities.producerExecutionHead, repo.prExecution);
	assert.equal(record.identities.producerExecutionTree, projectedTreeDigest(executionEntries));
	const admitted = JSON.parse(readFileSync(join(repo.root, 'admitted-receipts.json')));
	assert.equal(admitted.length, 1);
	assert.equal(admitted[0].admitted, true);
	const planPath = join(repo.root, 'plan.json');
	writeFileSync(planPath, JSON.stringify({ obligations: [{ id: 'fixture.obligation' }] }));
	const accounting = await execFileAsync(
		process.execPath,
		[
			'tools/verify/cli.mjs',
			'account',
			'--plan',
			planPath,
			'--evidence',
			evidence,
			'--admitted',
			join(repo.root, 'admitted-receipts.json'),
			'--out',
			join(repo.root, 'accounting.json'),
		],
		{
			cwd: repo.root,
			encoding: 'utf8',
			env: {
				...process.env,
				GITHUB_REPOSITORY: REPOSITORY,
				GITHUB_SHA: repo.group,
				GITHUB_EVENT_NAME: 'merge_group',
			},
		},
	);
	assert.match(accounting.stdout, /account: complete/);
	assert.equal(JSON.parse(readFileSync(join(repo.root, 'accounting.json'))).ok, true);

	// A synthetic group whose declared base is not a parent is refused by
	// name before any artifact lookup.
	writeFileSync(
		eventPath,
		JSON.stringify({ merge_group: { base_sha: 'not-a-parent', head_sha: repo.group } }),
	);
	await execFileAsync(
		process.execPath,
		['tools/verify/cli.mjs', 'shadow-reuse', '--evidence', evidence, '--out', output],
		{
			cwd: repo.root,
			encoding: 'utf8',
			env: {
				...process.env,
				GITHUB_REPOSITORY: REPOSITORY,
				GITHUB_EVENT_NAME: 'merge_group',
				GITHUB_EVENT_PATH: eventPath,
				GITHUB_SHA: repo.group,
			},
		},
	);
	assert.equal(JSON.parse(readFileSync(output)).decision.code, 'A3');

	// If main's verifier cannot be resolved, a candidate verifier is not a
	// fallback. The refusal is A2 even with valid artifacts available.
	writeFileSync(
		eventPath,
		JSON.stringify({ merge_group: { base_sha: repo.base, head_sha: repo.group } }),
	);
	await execFileAsync(
		process.execPath,
		['tools/verify/cli.mjs', 'shadow-reuse', '--evidence', evidence, '--out', output],
		{
			cwd: repo.root,
			encoding: 'utf8',
			env: {
				...process.env,
				GITHUB_REPOSITORY: REPOSITORY,
				GITHUB_EVENT_NAME: 'merge_group',
				GITHUB_EVENT_PATH: eventPath,
				GITHUB_SHA: repo.group,
				VERIFY_POLICY_REF: 'refs/remotes/origin/does-not-exist',
			},
		},
	);
	assert.equal(JSON.parse(readFileSync(output)).decision.code, 'A2');

	// An artifact whose claimed execution commit has the wrong tree is refused
	// independently, even when its receipt digest is otherwise valid.
	activeZip = wrongZip;
	activeZipDigest = wrongZipDigest;
	writeFileSync(
		eventPath,
		JSON.stringify({ merge_group: { base_sha: repo.base, head_sha: repo.group } }),
	);
	await execFileAsync(
		process.execPath,
		['tools/verify/cli.mjs', 'shadow-reuse', '--evidence', evidence, '--out', output],
		{
			cwd: repo.root,
			encoding: 'utf8',
			env: {
				...process.env,
				GITHUB_REPOSITORY: REPOSITORY,
				GITHUB_TOKEN: 'test-token',
				GITHUB_API_URL: `http://127.0.0.1:${port}`,
				GITHUB_EVENT_NAME: 'merge_group',
				GITHUB_EVENT_PATH: eventPath,
				GITHUB_SHA: repo.group,
			},
		},
	);
	const treeRefusal = JSON.parse(readFileSync(output));
	assert.equal(treeRefusal.decision.code, 'A3');
	assert.match(treeRefusal.decision.reason, /execution tree does not match/);

	// A producer execution commit that cannot be fetched is a named A3 refusal,
	// not an unhandled shadow error. The synthetic repository has no remote, so
	// the fetch cannot succeed; the verifier must never be read first.
	const absentPart = makePart({
		computation,
		verifier,
		producer: { ...producer, executionHead: 'f'.repeat(40) },
		files: [TEST],
		ids: [`${TEST}::case`],
	});
	const absentZip = storedZip({
		'evidence-test-fast/fast.receipt-part.json': JSON.stringify(absentPart),
	});
	activeZip = absentZip;
	activeZipDigest = createHash('sha256').update(absentZip).digest('hex');
	await execFileAsync(
		process.execPath,
		['tools/verify/cli.mjs', 'shadow-reuse', '--evidence', evidence, '--out', output],
		{
			cwd: repo.root,
			encoding: 'utf8',
			env: {
				...process.env,
				GITHUB_REPOSITORY: REPOSITORY,
				GITHUB_TOKEN: 'test-token',
				GITHUB_API_URL: `http://127.0.0.1:${port}`,
				GITHUB_EVENT_NAME: 'merge_group',
				GITHUB_EVENT_PATH: eventPath,
				GITHUB_SHA: repo.group,
			},
		},
	);
	const absent = JSON.parse(readFileSync(output));
	assert.equal(absent.error, null, JSON.stringify(absent));
	assert.equal(absent.decision.code, 'A3');
	assert.match(absent.decision.reason, /unavailable/);

	// Pull-request metadata that names another head is a contradiction and is
	// refused, even when head_sha matches the candidate.
	activeZip = zip;
	activeZipDigest = zipDigest;
	pullRequestHead = 'e'.repeat(40);
	await execFileAsync(
		process.execPath,
		['tools/verify/cli.mjs', 'shadow-reuse', '--evidence', evidence, '--out', output],
		{
			cwd: repo.root,
			encoding: 'utf8',
			env: {
				...process.env,
				GITHUB_REPOSITORY: REPOSITORY,
				GITHUB_TOKEN: 'test-token',
				GITHUB_API_URL: `http://127.0.0.1:${port}`,
				GITHUB_EVENT_NAME: 'merge_group',
				GITHUB_EVENT_PATH: eventPath,
				GITHUB_SHA: repo.group,
			},
		},
	);
	const sourceRefusal = JSON.parse(readFileSync(output));
	assert.equal(sourceRefusal.decision.code, 'A1');
	assert.match(sourceRefusal.decision.reason, /source head/);

	// A run whose head_sha is another commit is not this candidate's producer.
	pullRequestHead = repo.candidate;
	runHeadSha = 'e'.repeat(40);
	await execFileAsync(
		process.execPath,
		['tools/verify/cli.mjs', 'shadow-reuse', '--evidence', evidence, '--out', output],
		{
			cwd: repo.root,
			encoding: 'utf8',
			env: {
				...process.env,
				GITHUB_REPOSITORY: REPOSITORY,
				GITHUB_TOKEN: 'test-token',
				GITHUB_API_URL: `http://127.0.0.1:${port}`,
				GITHUB_EVENT_NAME: 'merge_group',
				GITHUB_EVENT_PATH: eventPath,
				GITHUB_SHA: repo.group,
			},
		},
	);
	const mismatched = JSON.parse(readFileSync(output));
	assert.equal(mismatched.decision.code, 'A1');
	assert.match(mismatched.decision.reason, /does not name the candidate/);

	// With no pull-request metadata at all, a run whose head_sha is another
	// commit is not even a candidate producer.
	runHeadSha = 'e'.repeat(40);
	pullRequestHead = null;
	await execFileAsync(
		process.execPath,
		['tools/verify/cli.mjs', 'shadow-reuse', '--evidence', evidence, '--out', output],
		{
			cwd: repo.root,
			encoding: 'utf8',
			env: {
				...process.env,
				GITHUB_REPOSITORY: REPOSITORY,
				GITHUB_TOKEN: 'test-token',
				GITHUB_API_URL: `http://127.0.0.1:${port}`,
				GITHUB_EVENT_NAME: 'merge_group',
				GITHUB_EVENT_PATH: eventPath,
				GITHUB_SHA: repo.group,
			},
		},
	);
	const absentRun = JSON.parse(readFileSync(output));
	assert.equal(absentRun.decision.code, 'A1');
	assert.match(absentRun.decision.reason, /no successful producer run/);
});
