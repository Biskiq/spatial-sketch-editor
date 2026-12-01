/**
 * End-to-end control for upstream admission and activation.
 *
 * Every scenario starts from a clean temporary checkout with an empty evidence
 * directory and drives the actual CLIs: `verify admit`, `harness/matrix`,
 * `verify discovery-materialize` and `harness/check-manifest`. The producer's
 * artifacts are built by the real sealing functions from the checkout's own git
 * objects, so nothing is prepopulated from a replay and nothing is trusted that
 * a live prepare job would not produce.
 *
 * The matrix is the one the workflow emits. With both switches off it must be
 * identical to a plan with no admission; each switch alone must change only its
 * own decision; and a qualified hit must remove the fast shards while the
 * evidence checker still proves the exact population they would have executed.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { API_SHARDS } from '../harness/api-shards.mjs';
import { digest } from './canonical.mjs';
import { storedZip } from './testkit.mjs';

const TOOLS = join(import.meta.dirname, '..', '..', 'tools');
const REPOSITORY = 'Biskiq/spatial-sketch-editor';
const RUN_ID = 7001;
const CONSUMER_RUN_ID = 8001;

const FAST = ['a', 'b', 'c', 'd'].map((name) => `apps/editor/tests/fast-${name}.test.ts`);
const ARCH = ['apps/editor/tests/a.arch.test.ts'];
const COHORT = ['apps/editor/tests/cohort-a.test.ts'];
const HEAVY = ['apps/editor/tests/h.heavy.test.ts'];
const ALL = [...FAST, ...ARCH, ...COHORT, ...HEAVY];
const COMMANDS = [
	'npm run check',
	'npm run build',
	'npm run check:api',
	'npm run check:camera-core',
	'npm run check:layout-core',
	'npm run check:geometry-core',
	'npm run check:project-model',
	// The static job's documentation reference check is a command suite too.
	'docs-check',
];

function write(root, path, content) {
	const target = join(root, path);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, content);
}

function writeJson(root, path, value) {
	write(root, path, `${JSON.stringify(value, null, 2)}\n`);
}

function git(root, ...args) {
	const result = spawnSync('git', args, {
		cwd: root,
		encoding: 'utf8',
		env: {
			...process.env,
			GIT_AUTHOR_NAME: 'verify',
			GIT_AUTHOR_EMAIL: 'verify@example.com',
			GIT_COMMITTER_NAME: 'verify',
			GIT_COMMITTER_EMAIL: 'verify@example.com',
		},
	});
	if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
	return result.stdout.trim();
}

function manifest() {
	const obligation = (id, lane, tests) => ({
		id,
		owner: `owner-${lane}`,
		domain: 'fixture',
		harmClass: 'consequential',
		freshness: 'tree',
		readsDocs: false,
		producers: { [lane]: `npm run test:${lane}` },
		tests,
		envelope: ['apps/editor/src/**'],
		edges: [],
	});
	return {
		schemaVersion: 1,
		manifestVersion: 1,
		policyEpoch: 1,
		path: 'tools/verify/obligations.json',
		domains: { fixture: { label: 'Fixture domain' } },
		verifierPaths: ['tools/harness/**', 'tools/verify/**'],
		docsProjection: { id: 'docs-v1', paths: ['^docs/.*\\.md$'] },
		// The real suite registry, so the manifest validates exactly as the
		// production one does; only the obligations are fixtures.
		suites: JSON.parse(readFileSync(join(TOOLS, 'verify', 'obligations.json'), 'utf8')).suites,
		obligations: [
			obligation('fixture.fast', 'fast', FAST),
			obligation('fixture.arch', 'arch', ARCH),
			obligation('fixture.cohort', 'cohort', COHORT),
			obligation('fixture.heavy', 'heavy', HEAVY),
			{
				...obligation('fixture.api', 'tap', Object.keys(API_SHARDS).map(apiFile)),
				producers: { tap: 'npm run test:api' },
				freshness: 'service',
			},
		],
	};
}

function apiFile(shard) {
	return `apps/api/tests/${shard}.test.mjs`;
}

/** A clean checkout: the real tooling, a minimal tree, a synthetic merge group. */
function checkout(t) {
	const root = mkdtempSync(join(tmpdir(), 'biskiq-activation-'));
	const baseDirectory = join(root, 'base-verifier');
	t.after(() => rmSync(root, { recursive: true, force: true }));
	cpSync(TOOLS, join(root, 'tools'), { recursive: true });
	writeJson(root, 'tools/verify/obligations.json', manifest());
	write(root, 'package-lock.json', '{"lockfileVersion":3}\n');
	write(root, 'apps/editor/vitest.fast.config.ts', 'export default {};\n');
	// The cohort lane is a declared partition, not a filename convention.
	write(
		root,
		'apps/editor/tests/helpers/isolation-cohort.ts',
		"export const COHORT = ['tests/cohort-a.test.ts'];\n",
	);
	write(root, 'apps/editor/src/value.ts', 'export const value = 1;\n');
	for (const path of ALL) write(root, path, '// fixture test\n');
	for (const [shard, runner] of Object.entries(API_SHARDS)) {
		write(root, apiFile(shard), '// fixture test\n');
		write(root, `apps/api/tests/${runner}`, `import './${shard}.test.mjs';\n`);
	}
	write(
		root,
		'apps/api/tests/run.mjs',
		Object.keys(API_SHARDS)
			.map((shard) => `import './${shard}.test.mjs';\n`)
			.join(''),
	);
	write(root, 'docs/README.md', '# Docs\n');

	git(root, 'init', '-q', '-b', 'main');
	git(root, 'add', '-A');
	git(root, 'commit', '-q', '-m', 'base');
	const base = git(root, 'rev-parse', 'HEAD');
	git(root, 'checkout', '-q', '-b', 'candidate');
	write(root, 'apps/editor/src/value.ts', 'export const value = 2;\n');
	git(root, 'add', '-A');
	git(root, 'commit', '-q', '-m', 'candidate');
	const candidate = git(root, 'rev-parse', 'HEAD');
	git(root, 'checkout', '-q', 'main');
	git(root, 'merge', '-q', '--no-ff', 'candidate', '-m', 'merge group');
	const group = git(root, 'rev-parse', 'HEAD');
	git(root, 'update-ref', 'refs/remotes/origin/main', base);
	git(root, 'remote', 'add', 'origin', root);
	// The producer executed its own synthetic merge commit: same tree, other sha.
	const execution = git(root, 'commit-tree', `${group}^{tree}`, '-m', 'producer execution');
	const event = join(root, 'event.json');
	writeJson(root, 'event.json', { merge_group: { base_sha: base, head_sha: group } });
	return { root, base, baseDirectory, candidate, group, execution, event };
}

const ENV = (repo, extra = {}) => {
	const value = {
		...process.env,
		CI: '1',
		RUNNER_OS: 'Linux',
		RUNNER_ARCH: 'X64',
		ImageOS: 'ubuntu24',
		GITHUB_REPOSITORY: REPOSITORY,
		GITHUB_EVENT_NAME: 'merge_group',
		GITHUB_EVENT_PATH: repo.event,
		GITHUB_SHA: repo.group,
		VERIFY_POLICY_REF: repo.base,
		GITHUB_RUN_ID: String(CONSUMER_RUN_ID),
		GITHUB_RUN_ATTEMPT: '2',
		...extra,
	};
	delete value.NODE_ENV;
	delete value.TZ;
	delete value.VITEST_SEED;
	return value;
};

/** Build the producer's artifacts with the real sealing functions. */
function producer(repo, artifacts) {
	const script = `
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { committedManifest } from './tools/verify/manifest.mjs';
import { committedEntries, runnerInfo, verifierAt } from './tools/verify/snapshot.mjs';
import { suiteComputation, suiteProjection } from './tools/verify/computations.mjs';
import { discoveryRecord } from './tools/verify/discovery.mjs';
import { makePart } from './tools/verify/testkit.mjs';

const [execution, source, out, runId] = process.argv.slice(2);
const lanes = ${JSON.stringify({ fast: FAST, arch: ARCH, cohort: COHORT, heavy: HEAVY })};
const entries = committedEntries(process.cwd(), execution).entries;
const manifest = committedManifest(process.cwd(), execution);
const { verifier } = verifierAt(process.cwd(), { revision: execution });
const runner = runnerInfo();
const producer = {
  repository: ${JSON.stringify(REPOSITORY)},
  workflow: 'Merge gate',
  workflowPath: '.github/workflows/merge-gate.yml',
  event: 'pull_request',
  runId: Number(runId),
  attempt: 1,
  job: 'suite',
  sourceHead: source,
  headSha: source,
  executionHead: execution,
  sourceRepository: ${JSON.stringify(REPOSITORY)},
  headRepository: ${JSON.stringify(REPOSITORY)},
  headBranch: 'feature',
};
const write = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
};
const computation = suiteComputation({ entries, manifest, suite: 'npm run test:fast', runner });
for (const [index, files] of [[lanes.fast[0], lanes.fast[1]], lanes.fast.slice(2)].entries()) {
  const part = makePart({
    computation,
    verifier,
    producer,
    shard: (index + 1) + '/2',
    files,
    ids: files.map((path) => path + '::case'),
  });
  write(join(out, runId, 'evidence-test-fast-' + (index + 1), 'fast.receipt-part.json'), part);
}
for (const [lane, listed] of Object.entries(lanes)) {
  const suite = 'npm run test:' + lane;
  const record = discoveryRecord({
    lane,
    kind: 'cases',
    files: listed,
    cases: listed.map((path) => ({ id: path + '::case', path })),
    verifier,
    entries,
    projection: suiteProjection(manifest, suite),
    producer: { ...producer, job: 'discover' },
    head: execution,
    runner,
  });
  write(join(out, runId, 'evidence-discover', 'discovery.' + lane + '.receipt.json'), record);
}
write(join(out, 'runs.json'), {
  workflow_runs: [
    {
      id: Number(runId),
      head_sha: source,
      event: 'pull_request',
      status: 'completed',
      conclusion: 'success',
      path: '.github/workflows/merge-gate.yml',
      name: 'Merge gate',
      run_attempt: 1,
      head_repository: { full_name: ${JSON.stringify(REPOSITORY)} },
      head_branch: 'feature',
      created_at: '2026-12-01T00:00:00Z',
    },
  ],
});
`;
	write(repo.root, 'producer.mjs', script);
	const result = spawnSync(
		process.execPath,
		['producer.mjs', repo.execution, repo.candidate, artifacts, String(RUN_ID)],
		{ cwd: repo.root, encoding: 'utf8', env: ENV(repo) },
	);
	assert.equal(result.status, 0, result.stderr);
}

function run(root, script, args, env) {
	const result = spawnSync(process.execPath, [script, ...args], {
		cwd: root,
		encoding: 'utf8',
		env,
	});
	return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** Drive the Full merge-group classifier and the upstream admission. */
async function group(repo, { discovery, fast, hosted = false }) {
	const evidence = join(repo.root, '.harness', 'evidence');
	const admitted = join(repo.root, '.harness', 'verify', 'admitted');
	const admission = join(repo.root, '.harness', 'verify', 'admission.json');
	const plan = join(repo.root, '.harness', 'verify', 'plan.json');
	mkdirSync(evidence, { recursive: true });
	const env = ENV(repo, {
		GITHUB_OUTPUT: join(repo.root, 'outputs'),
		VERIFY_DISCOVERY_ADMISSION: discovery ? '1' : undefined,
		VERIFY_FAST_REUSE: fast ? '1' : undefined,
	});
	const classify = run(repo.root, 'tools/harness/plan.mjs', [], env);
	assert.equal(classify.status, 0, classify.output);
	const classified = JSON.parse(classify.output);
	assert.equal(classified.profile, 'full');
	assert.equal(classified.heavy, true);
	assert.equal(classified.api, true);
	git(repo.root, 'worktree', 'add', '-q', '--detach', repo.baseDirectory, repo.base);
	const artifacts = join(repo.root, 'artifacts');
	const cli = join(repo.baseDirectory, 'tools/verify/cli.mjs');
	const args = ['admit', '--evidence', evidence, '--out', admission, '--admitted-out', admitted];
	if (hosted) await admitThroughGitHubStore(repo, cli, args, env, artifacts);
	else {
		const admit = run(repo.root, cli, [...args, '--artifacts', artifacts], env);
		assert.equal(admit.status, 0, admit.output);
	}
	const matrix = run(
		repo.root,
		'tools/harness/matrix.mjs',
		[
			'--profile',
			classified.profile,
			'--heavy',
			'1',
			'--api',
			'1',
			'--admission',
			admission,
			'--plan',
			plan,
		],
		env,
	);
	assert.equal(matrix.status, 0, matrix.output);
	if (discovery) {
		const materialize = run(
			repo.root,
			'tools/verify/cli.mjs',
			['discovery-materialize', '--admitted', admitted, '--evidence', evidence],
			env,
		);
		assert.equal(materialize.status, 0, materialize.output);
	}
	return { evidence, admitted, admission, plan, env, matrix: JSON.parse(matrix.output) };
}

async function admitThroughGitHubStore(repo, cli, args, env, artifacts) {
	const runDirectory = join(artifacts, String(RUN_ID));
	const archives = readdirSync(runDirectory)
		.sort()
		.map((name, index) => {
			const directory = join(runDirectory, name);
			const zip = storedZip(
				Object.fromEntries(
					readdirSync(directory).map((file) => [file, readFileSync(join(directory, file), 'utf8')]),
				),
			);
			return {
				zip,
				metadata: {
					name,
					id: index + 1,
					digest: `sha256:${createHash('sha256').update(zip).digest('hex')}`,
				},
			};
		});
	const requested = [];
	const server = createServer((request, response) => {
		const url = new URL(request.url, 'http://localhost');
		if (url.pathname.endsWith('/actions/runs')) {
			response.end(readFileSync(join(artifacts, 'runs.json')));
		} else if (url.pathname.endsWith(`/runs/${RUN_ID}/artifacts`)) {
			response.end(JSON.stringify({ artifacts: archives.map(({ metadata }) => metadata) }));
		} else {
			const artifact = archives.find(({ metadata }) =>
				url.pathname.endsWith(`/artifacts/${metadata.id}/zip`),
			);
			if (!artifact) {
				response.writeHead(404).end();
				return;
			}
			requested.push(artifact.metadata.name);
			response.end(artifact.zip);
		}
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	try {
		await promisify(execFile)(process.execPath, [cli, ...args], {
			cwd: repo.root,
			env: {
				...env,
				GITHUB_TOKEN: 'test-token',
				GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
			},
		});
		assert.deepEqual(
			requested.sort(),
			archives.map(({ metadata }) => metadata.name),
		);
	} finally {
		server.close();
	}
}

/** The discover job's own output for a lane it collects, plus the other suites. */
function freshEvidence(evidence, { fast, head }) {
	const clear = (name) => {
		if (existsSync(join(evidence, name))) return false;
		return true;
	};
	const discovery = (lane, files) => ({
		schemaVersion: 1,
		kind: 'cases',
		lane,
		head,
		files: files.map((path) => ({ path })),
		cases: files.map((path) => ({ path, name: 'case', id: `${path}::case` })),
	});
	for (const [lane, files] of Object.entries({
		fast: FAST,
		arch: ARCH,
		cohort: COHORT,
		heavy: HEAVY,
	})) {
		// A lane admitted upstream was materialized; the discover job skips it.
		if (!clear(`discover.${lane}.cases.json`)) continue;
		writeJson(evidence, `discover.${lane}.cases.json`, discovery(lane, files));
		writeJson(evidence, `discover.${lane}.json`, {
			...discovery(lane, files),
			kind: 'files',
			cases: undefined,
		});
	}
	writeJson(evidence, 'discover.complete.json', {
		schemaVersion: 1,
		kind: 'files',
		lane: 'complete',
		head,
		files: ALL.map((path) => ({ path })),
	});
	const shard = (index) => ({
		schemaVersion: 1,
		kind: 'vitest',
		suite: 'npm run test:fast',
		shard: `${index}/4`,
		head,
		runner: { os: 'linux', arch: 'x64', node: 'v22' },
		counts: { files: 1, cases: 1, passed: 1, failed: 0, skipped: 0, todo: 0 },
		files: [
			{
				path: FAST[index - 1],
				cases: [{ id: `${FAST[index - 1]}::case`, status: 'passed', durationMs: 1 }],
			},
		],
		skipped: [],
		todo: [],
	});
	if (fast) {
		for (let index = 1; index <= FAST.length; index += 1) {
			writeJson(evidence, `test-fast.shard-${index}-4.manifest.json`, shard(index));
		}
	}
	const lane = (suite, files) => ({
		schemaVersion: 1,
		kind: 'vitest',
		suite,
		head,
		runner: { os: 'linux', arch: 'x64', node: 'v22' },
		counts: {
			files: files.length,
			cases: files.length,
			passed: files.length,
			failed: 0,
			skipped: 0,
			todo: 0,
		},
		files: files.map((path) => ({
			path,
			cases: [{ id: `${path}::case`, status: 'passed', durationMs: 1 }],
		})),
		skipped: [],
		todo: [],
	});
	writeJson(evidence, 'arch.manifest.json', lane('npm run test:arch', ARCH));
	writeJson(evidence, 'cohort.manifest.json', lane('npm run test:cohort', COHORT));
	writeJson(evidence, 'heavy.manifest.json', lane('npm run test:heavy', HEAVY));
	// The tooling suite runs in the static job, outside the lane partition, but
	// its manifest is required evidence like every other suite.
	writeJson(
		evidence,
		'test-tooling.manifest.json',
		lane('npm run test:tooling', ['apps/editor/tooling-tests/fixture.test.ts']),
	);
	for (const shard of Object.keys(API_SHARDS)) {
		writeJson(evidence, `test-api-${shard}.manifest.json`, {
			schemaVersion: 1,
			kind: 'tap',
			suite: 'npm run test:api',
			shard,
			head,
			exitCode: 0,
			runner: { os: 'linux', arch: 'x64', node: 'v22' },
			counts: { files: 1, cases: 1, passed: 1, failed: 0, skipped: 0, todo: 0 },
			files: [{ path: apiFile(shard) }],
			skipped: [],
			todo: [],
			tap: { parsed: true, tests: 1, plan: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 },
		});
	}
	for (const suite of COMMANDS) {
		writeJson(evidence, `${suite.replace(/\W+/g, '-')}.manifest.json`, {
			schemaVersion: 1,
			kind: 'command',
			suite,
			head,
			counts: { files: 0, cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0 },
			files: [],
			skipped: [],
			todo: [],
			exitCode: 0,
		});
	}
}

function check(repo, plan, evidence, admission, env) {
	const population = run(
		repo.root,
		'tools/harness/check-manifest.mjs',
		[
			'--plan',
			plan,
			'--evidence',
			evidence,
			'--admission',
			admission,
			'--manifest',
			join(repo.root, 'tools/verify/obligations.json'),
		],
		env,
	);
	if (population.status !== 0) return population;
	const jobs = Object.fromEntries(
		['prepare', 'discover', 'lint', 'suite', 'api'].map((job) => [job, { result: 'success' }]),
	);
	jobs.prepare.outputs = { profile: 'full', heavy: '1', api: '1' };
	return run(repo.root, 'tools/harness/gate.mjs', [], {
		...env,
		EVENT_NAME: 'merge_group',
		CI_GATE_JOBS: JSON.stringify(jobs),
	});
}

test('both switches off: every suite runs and the admission applies nothing', async (t) => {
	const repo = checkout(t);
	producer(repo, join(repo.root, 'artifacts'));
	const result = await group(repo, { discovery: false, fast: false });
	const admission = JSON.parse(readFileSync(result.admission, 'utf8'));
	assert.equal(admission.fast.hit, true, admission.fast.reason);
	assert.deepEqual(admission.applied, { discovery: [], fast: false });
	const plan = JSON.parse(readFileSync(result.plan, 'utf8'));
	assert.deepEqual(plan.admitted, []);
	assert.deepEqual(plan.lanes, { fast: 4, arch: 1, heavy: 1, cohort: 1 });
	const baseline = run(repo.root, 'tools/harness/matrix.mjs', ['--profile', 'full'], result.env);
	assert.equal(baseline.status, 0, baseline.output);
	assert.deepEqual(result.matrix, JSON.parse(baseline.output));
	const directOutput = join(repo.root, 'candidate-admission.json');
	const direct = run(
		repo.root,
		'tools/verify/cli.mjs',
		['admit', '--out', directOutput],
		result.env,
	);
	assert.equal(direct.status, 0, direct.output);
	assert.equal(JSON.parse(readFileSync(directOutput, 'utf8')).code, 'A8');
	freshEvidence(result.evidence, { fast: true, head: repo.group });
	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.equal(gate.status, 0, gate.output);
});

test('discovery only: the inventory is materialized and the shards still run', async (t) => {
	const repo = checkout(t);
	producer(repo, join(repo.root, 'artifacts'));
	const result = await group(repo, { discovery: true, fast: false });
	const admission = JSON.parse(readFileSync(result.admission, 'utf8'));
	assert.deepEqual(admission.applied, {
		discovery: ['fast', 'arch', 'heavy', 'cohort'],
		fast: false,
	});
	const plan = JSON.parse(readFileSync(result.plan, 'utf8'));
	assert.equal(plan.lanes.fast, 4);
	const materialized = JSON.parse(
		readFileSync(join(result.evidence, 'discover.fast.cases.json'), 'utf8'),
	);
	// Provenance: the payload names the run that listed it, not this one.
	assert.equal(materialized.producer.runId, RUN_ID);
	assert.equal(materialized.admitted.identity, admission.discovery.fast.identity);
	freshEvidence(result.evidence, { fast: true, head: repo.group });
	const seal = run(
		repo.root,
		'tools/verify/cli.mjs',
		['discovery-seal', '--evidence', result.evidence, '--admitted', result.admitted],
		result.env,
	);
	assert.equal(seal.status, 0, seal.output);
	const artifacts = join(repo.root, 'artifacts');
	const name = 'discovery.fast.receipt.json';
	const resealed = readFileSync(join(result.evidence, name), 'utf8');
	const originalPath = join(String(RUN_ID), 'evidence-discover', name);
	assert.deepEqual(
		JSON.parse(resealed),
		JSON.parse(readFileSync(join(artifacts, originalPath), 'utf8')),
	);

	const readmit = () => {
		const output = join(repo.root, 'readmission.json');
		const result = run(
			repo.root,
			join(repo.baseDirectory, 'tools/verify/cli.mjs'),
			['admit', '--out', output, '--artifacts', artifacts],
			ENV(repo, { VERIFY_DISCOVERY_ADMISSION: '1', VERIFY_FAST_REUSE: '0' }),
		);
		assert.equal(result.status, 0, result.output);
		return JSON.parse(readFileSync(output, 'utf8'));
	};
	write(artifacts, originalPath, resealed);
	assert.equal(readmit().discovery.fast.hit, true);

	const { digest: _originalDigest, ...wrongExecution } = JSON.parse(resealed);
	wrongExecution.head = repo.group;
	wrongExecution.producer.executionHead = repo.group;
	writeJson(artifacts, originalPath, { ...wrongExecution, digest: digest(wrongExecution) });
	const wrongHead = readmit();
	assert.equal(wrongHead.discovery.fast.code, 'A1');
	assert.match(wrongHead.discovery.fast.reason, /execution head/);

	// Publishing the same receipt under a consumer's run cannot make the
	// consumer its producer. The run metadata and original producer must agree.
	const runs = JSON.parse(readFileSync(join(artifacts, 'runs.json'), 'utf8'));
	runs.workflow_runs[0].id = CONSUMER_RUN_ID;
	writeJson(artifacts, 'runs.json', runs);
	write(artifacts, join(String(CONSUMER_RUN_ID), 'evidence-discover', name), resealed);
	const borrowed = readmit();
	assert.equal(borrowed.discovery.fast.code, 'A1');
	assert.match(borrowed.discovery.fast.reason, /run id/);
	assert.deepEqual(borrowed.applied.discovery, []);
	const badSeal = run(
		repo.root,
		'tools/verify/cli.mjs',
		['discovery-seal', '--evidence', result.evidence, '--admitted', join(repo.root, 'missing')],
		result.env,
	);
	assert.equal(badSeal.status, 1, badSeal.output);

	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.equal(gate.status, 0, gate.output);
});

test('fast only: the shards are removed and the receipt proves their population', async (t) => {
	const repo = checkout(t);
	producer(repo, join(repo.root, 'artifacts'));
	const result = await group(repo, { discovery: false, fast: true });
	const admission = JSON.parse(readFileSync(result.admission, 'utf8'));
	assert.equal(admission.applied.fast, true);
	assert.equal(admission.fast.obligations.includes('fixture.fast'), true);
	const plan = JSON.parse(readFileSync(result.plan, 'utf8'));
	assert.equal(plan.lanes.fast, 0);
	assert.equal(plan.requiredSuites.includes('npm run test:fast'), false);
	assert.deepEqual(plan.admitted, ['npm run test:fast']);
	freshEvidence(result.evidence, { fast: false, head: repo.group });
	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.equal(gate.status, 0, gate.output);
	const shadowPath = join(repo.root, 'shadow.json');
	const shadow = run(
		repo.root,
		'tools/verify/cli.mjs',
		[
			'shadow-reuse',
			'--evidence',
			result.evidence,
			'--admission',
			result.admission,
			'--out',
			shadowPath,
		],
		result.env,
	);
	assert.equal(shadow.status, 0, shadow.output);
	const report = JSON.parse(readFileSync(shadowPath, 'utf8'));
	assert.equal(report.decision.hit, true);
	assert.equal(report.comparison, null);
	assert.equal(report.comparisonStatus, 'skipped-applied');
});

test('both enabled: the admitted inventory and the admitted receipt agree exactly', async (t) => {
	const repo = checkout(t);
	producer(repo, join(repo.root, 'artifacts'));
	const result = await group(repo, { discovery: true, fast: true, hosted: true });
	const admission = JSON.parse(readFileSync(result.admission, 'utf8'));
	assert.deepEqual(admission.applied.discovery, ['fast', 'arch', 'heavy', 'cohort']);
	assert.equal(admission.applied.fast, true);
	const plan = JSON.parse(readFileSync(result.plan, 'utf8'));
	assert.equal(plan.lanes.fast, 0);
	freshEvidence(result.evidence, { fast: false, head: repo.group });
	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.equal(gate.status, 0, gate.output);
	for (const [name, message] of [
		['discover.heavy.cases.json', /heavy has no canonical case inventory/],
		['discover.complete.json', /complete has no canonical discovery artifact/],
		['test-api-core.manifest.json', /API lane produced 2 shard manifests/],
	]) {
		const path = join(result.evidence, name);
		const original = readFileSync(path);
		rmSync(path);
		const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
		assert.equal(gate.status, 1, gate.output);
		assert.match(gate.output, message);
		writeFileSync(path, original);
	}
});

test('a corrupted materialized payload is refused', async (t) => {
	const repo = checkout(t);
	producer(repo, join(repo.root, 'artifacts'));
	const result = await group(repo, { discovery: true, fast: true });
	freshEvidence(result.evidence, { fast: false, head: repo.group });
	const path = join(result.evidence, 'discover.fast.cases.json');
	const value = JSON.parse(readFileSync(path, 'utf8'));
	writeJson(result.evidence, 'discover.fast.cases.json', {
		...value,
		cases: value.cases.slice(1),
	});
	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.notEqual(gate.status, 0);
	assert.match(gate.output, /does not match the admitted payload/);
});

test('missing producer evidence falls back to every suite', async (t) => {
	const repo = checkout(t);
	const result = await group(repo, { discovery: true, fast: true });
	const admission = JSON.parse(readFileSync(result.admission, 'utf8'));
	assert.deepEqual(admission.applied, { discovery: [], fast: false });
	assert.equal(admission.fast.hit, false);
	const plan = JSON.parse(readFileSync(result.plan, 'utf8'));
	assert.deepEqual(plan.lanes, { fast: 4, arch: 1, heavy: 1, cohort: 1 });
	producer(repo, join(repo.root, 'artifacts'));
	const name = 'discovery.fast.receipt.json';
	mkdirSync(result.admitted, { recursive: true });
	cpSync(
		join(repo.root, 'artifacts', String(RUN_ID), 'evidence-discover', name),
		join(result.admitted, name),
	);
	rmSync(result.admission);
	const materialize = run(
		repo.root,
		'tools/verify/cli.mjs',
		['discovery-materialize', '--admitted', result.admitted, '--evidence', result.evidence],
		result.env,
	);
	assert.equal(materialize.status, 0, materialize.output);
	assert.equal(existsSync(join(result.evidence, 'discover.fast.cases.json')), false);
	writeJson(dirname(result.admission), 'admission.json', admission);
	freshEvidence(result.evidence, { fast: true, head: repo.group });
	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.equal(gate.status, 0, gate.output);
});

test('a candidate verifier is never allowed to activate itself', async (t) => {
	const repo = checkout(t);
	// Give the candidate CLI a distinct, failing entry point. A8 must come
	// from the base CLI while A2 still sees the producer's changed verifier.
	git(repo.root, 'checkout', '-q', 'candidate');
	const candidateCli = 'tools/verify/cli.mjs';
	write(
		repo.root,
		candidateCli,
		readFileSync(join(repo.root, candidateCli), 'utf8').replace(
			'async function commandAdmit() {',
			'async function commandAdmit() { throw new Error("candidate admission must not run");',
		),
	);
	git(repo.root, 'add', candidateCli);
	git(repo.root, 'commit', '-q', '-m', 'change the verifier');
	repo.candidate = git(repo.root, 'rev-parse', 'HEAD');
	git(repo.root, 'checkout', '-q', 'main');
	repo.base = git(repo.root, 'rev-parse', 'HEAD');
	git(repo.root, 'merge', '-q', '--no-ff', 'candidate', '-m', 'merge group');
	repo.group = git(repo.root, 'rev-parse', 'HEAD');
	repo.execution = git(
		repo.root,
		'commit-tree',
		`${repo.group}^{tree}`,
		'-m',
		'producer execution',
	);
	git(repo.root, 'update-ref', 'refs/remotes/origin/main', repo.base);
	writeJson(repo.root, 'event.json', {
		merge_group: { base_sha: repo.base, head_sha: repo.group },
	});
	producer(repo, join(repo.root, 'artifacts'));
	const result = await group(repo, { discovery: true, fast: true });
	const admission = JSON.parse(readFileSync(result.admission, 'utf8'));
	assert.equal(admission.activation.allowed, false);
	assert.equal(admission.activation.code, 'A8');
	assert.equal(admission.discovery.fast.code, 'A2');
	assert.deepEqual(admission.applied, { discovery: [], fast: false });
	const plan = JSON.parse(readFileSync(result.plan, 'utf8'));
	assert.deepEqual(plan.lanes, { fast: 4, arch: 1, heavy: 1, cohort: 1 });
	assert.deepEqual(plan.admitted, []);
	freshEvidence(result.evidence, { fast: true, head: repo.group });
	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.equal(gate.status, 0, gate.output);
});

/**
 * A readiness preflight: the pull request's synthetic merge commit, admitted by
 * the base verifier from the event itself.
 */
function preflight(repo, { event = {}, env = {}, runs = null } = {}) {
	const artifacts = join(repo.root, 'artifacts');
	if (runs) writeJson(artifacts, 'runs.json', runs(readJsonFile(join(artifacts, 'runs.json'))));
	writeJson(repo.root, 'pr-event.json', {
		action: 'labeled',
		label: { name: 'verify' },
		pull_request: { base: { sha: repo.base }, head: { sha: repo.candidate } },
		...event,
	});
	if (!existsSync(repo.baseDirectory)) {
		git(repo.root, 'worktree', 'add', '-q', '--detach', repo.baseDirectory, repo.base);
	}
	const output = join(repo.root, '.harness', 'verify', 'admission.json');
	const admitted = join(repo.root, '.harness', 'verify', 'admitted');
	const values = ENV(repo, {
		GITHUB_EVENT_NAME: 'pull_request',
		GITHUB_EVENT_PATH: join(repo.root, 'pr-event.json'),
		SOURCE_HEAD: repo.candidate,
		VERIFY_READINESS: '1',
		VERIFY_DISCOVERY_ADMISSION: '1',
		VERIFY_FAST_REUSE: '1',
		...env,
	});
	const result = run(
		repo.root,
		join(repo.baseDirectory, 'tools/verify/cli.mjs'),
		['admit', '--out', output, '--admitted-out', admitted, '--artifacts', artifacts],
		values,
	);
	assert.equal(result.status, 0, result.output);
	return { admission: readJsonFile(output), output, admitted, env: values };
}

function readJsonFile(path) {
	return JSON.parse(readFileSync(path, 'utf8'));
}

test('a readiness preflight admits discovery before collection and never applies B1', (t) => {
	const repo = checkout(t);
	producer(repo, join(repo.root, 'artifacts'));
	const result = preflight(repo);
	assert.equal(result.admission.purpose, 'preflight');
	assert.equal(result.admission.identities.sourceHead, repo.candidate);
	assert.deepEqual(result.admission.applied.discovery, ['fast', 'arch', 'heavy', 'cohort']);
	// The fast receipt qualifies, but reuse is the approved merge-group
	// decision only: the preflight executes and produces its own receipts.
	assert.equal(result.admission.fast.hit, true, result.admission.fast.reason);
	assert.equal(result.admission.applied.fast, false);

	const evidence = join(repo.root, '.harness', 'evidence');
	const materialize = run(
		repo.root,
		'tools/verify/cli.mjs',
		['discovery-materialize', '--admitted', result.admitted, '--evidence', evidence],
		result.env,
	);
	assert.equal(materialize.status, 0, materialize.output);
	assert.equal(
		readJsonFile(join(evidence, 'discover.fast.cases.json')).admitted.identity,
		result.admission.discovery.fast.identity,
	);

	// The identities are recorded with the bound preflight plan.
	writeJson(repo.root, '.harness/verify/plan.json', { schemaVersion: 1, full: false });
	const bind = run(
		repo.root,
		'tools/verify/cli.mjs',
		[
			'readiness',
			'--event',
			'pull_request',
			'--action',
			'labeled',
			'--label',
			'verify',
			'--head',
			repo.group,
			'--base',
			repo.base,
			'--plan',
			join(repo.root, '.harness/verify/plan.json'),
			'--admission',
			result.output,
			'--out',
			join(repo.root, '.harness/verify/readiness.json'),
		],
		result.env,
	);
	assert.equal(bind.status, 0, bind.output);
	const record = readJsonFile(join(repo.root, '.harness/verify/readiness-preflight.json'));
	assert.equal(record.discovery.attempted, true);
	assert.equal(record.discovery.producerRunId, RUN_ID);
	assert.equal(record.discovery.admitted.fast.identity, result.admission.discovery.fast.identity);
	assert.deepEqual(record.discovery.misses, {});
});

test('a newer diagnostic success cannot mask the preflight producer', (t) => {
	const repo = checkout(t);
	producer(repo, join(repo.root, 'artifacts'));
	const result = preflight(repo, {
		runs: (value) => ({
			workflow_runs: [
				{ ...value.workflow_runs[0], id: 7999, created_at: '2026-12-01T01:00:00Z' },
				...value.workflow_runs,
			],
		}),
	});
	assert.equal(result.admission.identities.producerRunId, RUN_ID);
	assert.deepEqual(result.admission.applied.discovery, ['fast', 'arch', 'heavy', 'cohort']);
});

test('a run that republished admitted discovery is not taken as its producer', (t) => {
	const repo = checkout(t);
	const artifacts = join(repo.root, 'artifacts');
	producer(repo, artifacts);
	// A second preflight at the same head admitted the first run's discovery
	// and republished it. Its receipts still name the collecting run.
	cpSync(join(artifacts, String(RUN_ID)), join(artifacts, '8001'), { recursive: true });
	const runs = (value) => ({
		workflow_runs: [
			{ ...value.workflow_runs[0], id: 8001, created_at: '2026-12-01T02:00:00Z' },
			...value.workflow_runs,
		],
	});
	const result = preflight(repo, { runs });
	assert.equal(result.admission.identities.producerRunId, RUN_ID);
	assert.deepEqual(result.admission.applied.discovery, ['fast', 'arch', 'heavy', 'cohort']);
	assert.equal(result.admission.fast.hit, true, result.admission.fast.reason);
});

test('only an explicit readiness request on a bound pull request is a preflight', (t) => {
	const repo = checkout(t);
	producer(repo, join(repo.root, 'artifacts'));
	const cases = [
		[{ event: { action: 'synchronize', label: undefined } }, null, /neither a merge group/],
		[{ env: { VERIFY_READINESS: '0' } }, null, /neither a merge group/],
		[{ event: { action: 'labeled', label: { name: 'bug' } } }, null, /neither a merge group/],
		[{ env: { GITHUB_EVENT_NAME: 'workflow_dispatch' } }, 'A8', /declares no base/],
		[{ env: { SOURCE_HEAD: repo.base } }, 'A3', /do not bind/],
		[
			{ event: { pull_request: { base: { sha: repo.base }, head: { sha: repo.group } } } },
			'A3',
			/do not bind/,
		],
	];
	for (const [options, code, reason] of cases) {
		const { admission } = preflight(repo, options);
		assert.equal(admission.code, code, JSON.stringify(options));
		assert.match(admission.reason, reason);
		assert.deepEqual(admission.applied, { discovery: [], fast: false });
	}
	const ready = preflight(repo, { event: { action: 'ready_for_review', label: undefined } });
	assert.equal(ready.admission.purpose, 'preflight');
	assert.equal(ready.admission.discovery.fast.hit, true);
});
