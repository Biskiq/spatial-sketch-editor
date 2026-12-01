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
import { spawnSync } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const TOOLS = join(import.meta.dirname, '..', '..', 'tools');
const REPOSITORY = 'Biskiq/spatial-sketch-editor';
const RUN_ID = 7001;

const FAST = ['apps/editor/tests/fast-a.test.ts', 'apps/editor/tests/fast-b.test.ts'];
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
		verifierPaths: ['tools/harness/**'],
		docsProjection: { id: 'docs-v1', paths: ['^docs/.*\\.md$'] },
		// The real suite registry, so the manifest validates exactly as the
		// production one does; only the obligations are fixtures.
		suites: JSON.parse(readFileSync(join(TOOLS, 'verify', 'obligations.json'), 'utf8')).suites,
		obligations: [
			obligation('fixture.fast', 'fast', FAST),
			obligation('fixture.arch', 'arch', ARCH),
			obligation('fixture.cohort', 'cohort', COHORT),
			obligation('fixture.heavy', 'heavy', HEAVY),
		],
	};
}

/** A clean checkout: the real tooling, a minimal tree, a synthetic merge group. */
function checkout() {
	const root = mkdtempSync(join(tmpdir(), 'biskiq-activation-'));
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
	return { root, base, candidate, group, execution, event };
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
		VERIFY_POLICY_REF: 'origin/main',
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
const { verifier } = verifierAt(process.cwd(), { revision: 'origin/main' });
const runner = runnerInfo();
const producer = {
  repository: ${JSON.stringify(REPOSITORY)},
  workflow: 'Merge gate',
  workflowPath: '.github/workflows/merge-gate.yml',
  event: 'pull_request',
  runId: Number(runId),
  attempt: 1,
  job: 'fast 1/2',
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
const files = lanes.fast;
const part = makePart({
  computation,
  verifier,
  producer,
  shard: '1/2',
  files,
  ids: files.map((path) => path + '::case'),
});
write(join(out, runId, 'evidence-test-fast', 'part-1.receipt-part.json'), part);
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
    producer,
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

/** Everything one merge group does after `prepare`. */
function group(repo, { discovery, fast }) {
	const evidence = join(repo.root, '.harness', 'evidence');
	const admitted = join(repo.root, '.harness', 'verify', 'admitted');
	const admission = join(repo.root, '.harness', 'verify', 'admission.json');
	const plan = join(repo.root, '.harness', 'verify', 'plan.json');
	mkdirSync(evidence, { recursive: true });
	const env = ENV(repo, {
		VERIFY_DISCOVERY_ADMISSION: discovery ? '1' : undefined,
		VERIFY_FAST_REUSE: fast ? '1' : undefined,
	});
	const artifacts = join(repo.root, 'artifacts');
	const admit = run(
		repo.root,
		'tools/verify/cli.mjs',
		[
			'admit',
			'--evidence',
			evidence,
			'--out',
			admission,
			'--admitted-out',
			admitted,
			'--artifacts',
			artifacts,
		],
		env,
	);
	assert.equal(admit.status, 0, admit.output);
	const matrix = run(
		repo.root,
		'tools/harness/matrix.mjs',
		['--profile', 'lean', '--admission', admission, '--plan', plan],
		env,
	);
	assert.equal(matrix.status, 0, matrix.output);
	const materialize = run(
		repo.root,
		'tools/verify/cli.mjs',
		['discovery-materialize', '--admitted', admitted, '--evidence', evidence],
		env,
	);
	assert.equal(materialize.status, 0, materialize.output);
	return { evidence, admitted, admission, plan, env, admit: admit.output };
}

/** The discover job's own output for a lane it collects, plus the other suites. */
function freshEvidence(evidence, { fast }) {
	const clear = (name) => {
		if (existsSync(join(evidence, name))) return false;
		return true;
	};
	const discovery = (lane, files) => ({
		schemaVersion: 1,
		kind: 'cases',
		lane,
		head: null,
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
		head: null,
		files: ALL.map((path) => ({ path })),
	});
	const shard = (index) => ({
		schemaVersion: 1,
		kind: 'vitest',
		suite: 'npm run test:fast',
		shard: `${index}/2`,
		head: null,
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
		writeJson(evidence, 'fast-1.manifest.json', shard(1));
		writeJson(evidence, 'fast-2.manifest.json', shard(2));
	}
	const lane = (suite, files) => ({
		schemaVersion: 1,
		kind: 'vitest',
		suite,
		head: null,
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
	for (const suite of COMMANDS) {
		writeJson(evidence, `${suite.replace(/\W+/g, '-')}.manifest.json`, {
			schemaVersion: 1,
			kind: 'command',
			suite,
			head: null,
			counts: { files: 0, cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0 },
			files: [],
			skipped: [],
			todo: [],
			exitCode: 0,
		});
	}
}

function check(repo, plan, evidence, admission, env) {
	return run(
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
}

function clean(repo) {
	rmSync(repo.root, { recursive: true, force: true });
}

test('both switches off: every suite runs and the admission applies nothing', () => {
	const repo = checkout();
	producer(repo, join(repo.root, 'artifacts'));
	const result = group(repo, { discovery: false, fast: false });
	const admission = JSON.parse(readFileSync(result.admission, 'utf8'));
	assert.equal(admission.fast.hit, true, admission.fast.reason);
	assert.deepEqual(admission.applied, { discovery: [], fast: false });
	const plan = JSON.parse(readFileSync(result.plan, 'utf8'));
	assert.deepEqual(plan.admitted, []);
	assert.deepEqual(plan.lanes, { fast: 2, arch: 1, heavy: 0, cohort: 1 });
	freshEvidence(result.evidence, { fast: true });
	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.equal(gate.status, 0, gate.output);
	clean(repo);
});

test('discovery only: the inventory is materialized and the shards still run', () => {
	const repo = checkout();
	producer(repo, join(repo.root, 'artifacts'));
	const result = group(repo, { discovery: true, fast: false });
	const admission = JSON.parse(readFileSync(result.admission, 'utf8'));
	assert.deepEqual(admission.applied, {
		discovery: ['fast', 'arch', 'heavy', 'cohort'],
		fast: false,
	});
	const plan = JSON.parse(readFileSync(result.plan, 'utf8'));
	assert.equal(plan.lanes.fast, 2);
	const materialized = JSON.parse(
		readFileSync(join(result.evidence, 'discover.fast.cases.json'), 'utf8'),
	);
	// Provenance: the payload names the run that listed it, not this one.
	assert.equal(materialized.producer.runId, RUN_ID);
	assert.equal(materialized.admitted.identity, admission.discovery.fast.identity);
	freshEvidence(result.evidence, { fast: true });
	// Fresh evidence must not overwrite the materialized payload.
	assert.equal(
		JSON.parse(readFileSync(join(result.evidence, 'discover.fast.cases.json'), 'utf8')).admitted
			.identity,
		admission.discovery.fast.identity,
	);
	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.equal(gate.status, 0, gate.output);
	clean(repo);
});

test('fast only: the shards are removed and the receipt proves their population', () => {
	const repo = checkout();
	producer(repo, join(repo.root, 'artifacts'));
	const result = group(repo, { discovery: false, fast: true });
	const admission = JSON.parse(readFileSync(result.admission, 'utf8'));
	assert.equal(admission.applied.fast, true);
	assert.equal(admission.fast.obligations.includes('fixture.fast'), true);
	const plan = JSON.parse(readFileSync(result.plan, 'utf8'));
	assert.equal(plan.lanes.fast, 0);
	assert.equal(plan.requiredSuites.includes('npm run test:fast'), false);
	assert.deepEqual(plan.admitted, ['npm run test:fast']);
	freshEvidence(result.evidence, { fast: false });
	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.equal(gate.status, 0, gate.output);
	clean(repo);
});

test('both enabled: the admitted inventory and the admitted receipt agree exactly', () => {
	const repo = checkout();
	producer(repo, join(repo.root, 'artifacts'));
	const result = group(repo, { discovery: true, fast: true });
	const admission = JSON.parse(readFileSync(result.admission, 'utf8'));
	assert.deepEqual(admission.applied.discovery, ['fast', 'arch', 'heavy', 'cohort']);
	assert.equal(admission.applied.fast, true);
	const plan = JSON.parse(readFileSync(result.plan, 'utf8'));
	assert.equal(plan.lanes.fast, 0);
	freshEvidence(result.evidence, { fast: false });
	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.equal(gate.status, 0, gate.output);
	clean(repo);
});

test('a corrupted materialized payload is refused', () => {
	const repo = checkout();
	producer(repo, join(repo.root, 'artifacts'));
	const result = group(repo, { discovery: true, fast: true });
	freshEvidence(result.evidence, { fast: false });
	const path = join(result.evidence, 'discover.fast.cases.json');
	const value = JSON.parse(readFileSync(path, 'utf8'));
	writeJson(result.evidence, 'discover.fast.cases.json', {
		...value,
		cases: value.cases.slice(1),
	});
	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.notEqual(gate.status, 0);
	assert.match(gate.output, /does not match the admitted payload/);
	clean(repo);
});

test('missing producer evidence falls back to every suite', () => {
	const repo = checkout();
	const result = group(repo, { discovery: true, fast: true });
	const admission = JSON.parse(readFileSync(result.admission, 'utf8'));
	assert.deepEqual(admission.applied, { discovery: [], fast: false });
	assert.equal(admission.fast.hit, false);
	const plan = JSON.parse(readFileSync(result.plan, 'utf8'));
	assert.deepEqual(plan.lanes, { fast: 2, arch: 1, heavy: 0, cohort: 1 });
	freshEvidence(result.evidence, { fast: true });
	const gate = check(repo, result.plan, result.evidence, result.admission, result.env);
	assert.equal(gate.status, 0, gate.output);
	clean(repo);
});

test('a candidate verifier is never allowed to activate itself', () => {
	const repo = checkout();
	// The candidate changes the verifier. Its own evidence can never activate:
	// the admitting code is not main's, so A8 refuses to apply anything even
	// when the other invariants are satisfied.
	git(repo.root, 'checkout', '-q', 'candidate');
	write(repo.root, 'tools/harness/run-suite.mjs', 'export const executor = 2;\n');
	git(repo.root, 'add', '-A');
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
	const result = group(repo, { discovery: true, fast: true });
	const admission = JSON.parse(readFileSync(result.admission, 'utf8'));
	assert.equal(admission.activation.allowed, false);
	assert.equal(admission.activation.code, 'A8');
	assert.deepEqual(admission.applied, { discovery: [], fast: false });
	const plan = JSON.parse(readFileSync(result.plan, 'utf8'));
	assert.deepEqual(plan.lanes, { fast: 2, arch: 1, heavy: 0, cohort: 1 });
	assert.deepEqual(plan.admitted, []);
	clean(repo);
});
