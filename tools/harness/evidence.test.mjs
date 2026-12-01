/**
 * Negative controls for the evidence checker.
 *
 * Every fixture is constructed deliberately: a dropped shard, a missing case
 * inventory, a skipped or cancelled DB test, a duplicate API shard, an inactive
 * lane that still produced evidence. Every one must fail; the complete
 * population must pass.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { discoveryPayloadDigest } from '../verify/discovery.mjs';
import { API_SHARDS, shardFiles } from './api-shards.mjs';
import { tapSummary } from './evidence.mjs';

const CHECKER = join(import.meta.dirname, 'check-manifest.mjs');
const FAST = ['apps/editor/tests/a.test.ts', 'apps/editor/tests/b.test.ts'];
const ARCH = ['apps/editor/tests/c.arch.test.ts'];
const HEAVY = ['apps/editor/tests/d.heavy.test.ts'];
const COHORT = ['apps/editor/tests/e.cohort.test.ts'];
const ALL = [...FAST, ...ARCH, ...HEAVY, ...COHORT];

function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'biskiq-evidence-test-'));
	const evidence = join(root, 'evidence');
	mkdirSync(evidence, { recursive: true });
	// The obligation manifest the checker validates the admitted lane against.
	write(root, 'obligations.json', {
		schemaVersion: 1,
		obligations: [{ id: 'fixture.obligation', producers: { fast: 'npm run test:fast' } }],
	});
	return { root, evidence };
}

function write(directory, name, value) {
	writeFileSync(join(directory, name), `${JSON.stringify(value, null, 2)}\n`);
}

function discovery(lane, files, { cases = true, head = null } = {}) {
	const listed = files.map((path) => ({ path, project: 'editor' }));
	const value = {
		schemaVersion: 1,
		lane,
		kind: 'files',
		head,
		files: listed,
	};
	if (cases) {
		value.kind = 'cases';
		value.cases = files.map((path) => ({
			path,
			project: 'editor',
			name: 'case',
			id: `${path}::case`,
		}));
	}
	return value;
}

function vitest({ suite, shard = null, files, head = null }) {
	const cases = files.map((path) => ({ id: `${path}::case`, status: 'passed', durationMs: 1 }));
	return {
		schemaVersion: 1,
		kind: 'vitest',
		suite,
		shard,
		head,
		runner: { os: 'linux', arch: 'x64', node: 'v22' },
		counts: {
			files: files.length,
			cases: cases.length,
			passed: cases.length,
			failed: 0,
			skipped: 0,
			todo: 0,
		},
		files: files.map((path, index) => ({ path, project: 'editor', cases: [cases[index]] })),
		skipped: [],
		todo: [],
	};
}

function apiShard({ shard, totals, parsed = true, head = null }) {
	const files = shardFiles(shard).map((file) => `apps/api/tests/${file}`);
	const value = {
		tests: 3,
		pass: 3,
		fail: 0,
		cancelled: 0,
		skipped: 0,
		todo: 0,
		...totals,
	};
	return {
		schemaVersion: 1,
		kind: 'tap',
		suite: 'npm run test:api',
		shard,
		head,
		runner: { os: 'linux', arch: 'x64', node: 'v22' },
		counts: {
			files: files.length,
			cases: value.tests,
			passed: value.pass,
			failed: value.fail,
			skipped: value.skipped,
			todo: value.todo,
		},
		files: files.map((path) => ({ path, project: '@biskiq/api', cases: [] })),
		skipped: [],
		todo: [],
		tap: { ...value, plan: value.tests, parsed, problems: parsed ? [] : ['missing plan line'] },
		exitCode: 0,
	};
}

function plan({ profile = 'full', heavy = true, api = true, head = null } = {}) {
	const required = [
		'npm run test:fast',
		'npm run test:arch',
		...(heavy ? ['npm run test:heavy'] : []),
		'npm run test:cohort',
		...(api ? ['npm run test:api'] : []),
	];
	return {
		schemaVersion: 1,
		profile,
		heavy,
		api,
		fastShards: 2,
		requiredSuites: required,
		lanes: { fast: 2, arch: 1, heavy: heavy ? 1 : 0, cohort: 1 },
		head,
	};
}

function complete(evidence, options = {}) {
	const { heavy = true, api = true, head = null } = options;
	write(evidence, 'discover.fast.json', discovery('fast', FAST, { cases: false, head }));
	write(evidence, 'discover.fast.cases.json', discovery('fast', FAST, { cases: true, head }));
	write(evidence, 'discover.arch.json', discovery('arch', ARCH, { cases: false, head }));
	write(evidence, 'discover.arch.cases.json', discovery('arch', ARCH, { cases: true, head }));
	write(evidence, 'discover.heavy.json', discovery('heavy', HEAVY, { cases: false, head }));
	write(evidence, 'discover.heavy.cases.json', discovery('heavy', HEAVY, { cases: true, head }));
	write(evidence, 'discover.cohort.json', discovery('cohort', COHORT, { cases: false, head }));
	write(evidence, 'discover.cohort.cases.json', discovery('cohort', COHORT, { cases: true, head }));
	write(evidence, 'discover.complete.json', discovery('complete', ALL, { cases: false, head }));
	write(
		evidence,
		'a.manifest.json',
		vitest({ suite: 'npm run test:fast', shard: '1/2', files: [FAST[0]], head }),
	);
	write(
		evidence,
		'b.manifest.json',
		vitest({ suite: 'npm run test:fast', shard: '2/2', files: [FAST[1]], head }),
	);
	write(evidence, 'c.manifest.json', vitest({ suite: 'npm run test:arch', files: ARCH, head }));
	write(evidence, 'd.manifest.json', vitest({ suite: 'npm run test:cohort', files: COHORT, head }));
	if (heavy) {
		write(evidence, 'e.manifest.json', vitest({ suite: 'npm run test:heavy', files: HEAVY, head }));
	}
	if (api) {
		for (const shard of Object.keys(API_SHARDS)) {
			write(evidence, `api-${shard}.manifest.json`, apiShard({ shard, head }));
		}
	}
}

function run(p, evidence, env = {}, extra = []) {
	const planPath = join(evidence, '..', 'plan.json');
	write(join(evidence, '..'), 'plan.json', p);
	const manifestPath = join(evidence, '..', 'obligations.json');
	// A test may supply its own obligation manifest; the fixture's is the default.
	const manifestArgs = extra.includes('--manifest') ? [] : ['--manifest', manifestPath];
	const result = spawnSync(
		process.execPath,
		[CHECKER, '--plan', planPath, '--evidence', evidence, ...manifestArgs, ...extra],
		{
			encoding: 'utf8',
			env: { ...process.env, GITHUB_SHA: '', ...env },
		},
	);
	return { status: result.status, stderr: `${result.stderr}${result.stdout}` };
}

function fails(p, evidence, pattern, env, extra = []) {
	const result = run(p, evidence, env, extra);
	assert.notEqual(result.status, 0, result.stderr);
	if (pattern) assert.match(result.stderr, pattern);
}

/** The plan a scheduler emits when the fast lane was admitted upstream. */
function admittedPlan({ verifier = 'v1' } = {}) {
	const base = plan();
	return {
		...base,
		fastShards: 0,
		requiredSuites: base.requiredSuites.filter((name) => name !== 'npm run test:fast'),
		lanes: { ...base.lanes, fast: 0 },
		admitted: ['npm run test:fast'],
		admittedVerifier: verifier,
	};
}

/** An applied fast admission whose receipt proves the same population. */
function fastAdmission({
	files = FAST,
	cases = null,
	verifier = 'v1',
	obligations = ['fixture.obligation'],
} = {}) {
	const counts = cases ?? Object.fromEntries(files.map((path) => [`${path}::case`, 1]));
	return {
		schemaVersion: 1,
		kind: 'admission',
		enabled: { discovery: false, fast: true },
		applied: { discovery: [], fast: true },
		identities: { verifierDigest: verifier },
		fast: {
			hit: true,
			code: null,
			reason: null,
			obligations,
			receipt: {
				suite: 'npm run test:fast',
				verifier: { digest: verifier, policyEpoch: 1 },
				computation: { id: 'computation' },
				inventory: {
					files,
					cases: counts,
					counts: {
						files: files.length,
						cases: Object.values(counts).reduce((sum, value) => sum + value, 0),
						failed: 0,
						skipped: 0,
						todo: 0,
					},
				},
			},
		},
	};
}

test('the complete Full population passes', () => {
	const { root, evidence } = fixture();
	const p = plan();
	complete(evidence);
	const result = run(p, evidence);
	assert.equal(result.status, 0, result.stderr);
	rmSync(root, { recursive: true, force: true });
});

/** A discovery materialized from an admitted record, not from a listing. */
function discoveryPayload(files) {
	return { files, cases: files.map((path) => ({ id: `${path}::case`, path })) };
}

function admittedDiscoveryFiles(
	evidence,
	lane,
	files,
	{ identity = 'identity-1', payloadDigest = discoveryPayloadDigest(discoveryPayload(files)) } = {},
) {
	const listed = files.map((path) => ({ path }));
	const admitted = { identity, payloadDigest, producerExecutionHead: null, verifierDigest: 'v1' };
	write(evidence, `discover.${lane}.cases.json`, {
		schemaVersion: 1,
		kind: 'cases',
		lane,
		head: null,
		admitted,
		files: listed,
		cases: files.map((path) => ({ path, name: 'case', id: `${path}::case` })),
	});
	write(evidence, `discover.${lane}.json`, {
		schemaVersion: 1,
		kind: 'files',
		lane,
		head: null,
		admitted,
		files: listed,
	});
}

function discoveryAdmission({
	lanes = ['fast'],
	identity = 'identity-1',
	payloadDigest = discoveryPayloadDigest(discoveryPayload(FAST)),
} = {}) {
	return {
		...fastAdmission(),
		applied: { discovery: lanes, fast: false },
		discovery: Object.fromEntries(
			lanes.map((lane) => [lane, { hit: true, code: null, reason: null, identity, payloadDigest }]),
		),
	};
}

test('an admitted discovery is evidence when the admission names its identity', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	admittedDiscoveryFiles(evidence, 'fast', FAST);
	write(evidence, 'admission.json', discoveryAdmission());
	const result = run(plan(), evidence, {}, ['--admission', join(evidence, 'admission.json')]);
	assert.equal(result.status, 0, result.stderr);
	rmSync(root, { recursive: true, force: true });
});

test('an admitted discovery without its admission record fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	admittedDiscoveryFiles(evidence, 'fast', FAST);
	fails(plan(), evidence, /no admission record was supplied/);
	rmSync(root, { recursive: true, force: true });
});

test('an admitted discovery under another identity fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	admittedDiscoveryFiles(evidence, 'fast', FAST, { identity: 'other' });
	write(evidence, 'admission.json', discoveryAdmission());
	fails(plan(), evidence, /does not match the admission/, {}, [
		'--admission',
		join(evidence, 'admission.json'),
	]);
	rmSync(root, { recursive: true, force: true });
});

test('a discovery the admission did not apply fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	admittedDiscoveryFiles(evidence, 'fast', FAST);
	write(evidence, 'admission.json', discoveryAdmission({ lanes: [] }));
	fails(plan(), evidence, /was not applied/, {}, ['--admission', join(evidence, 'admission.json')]);
	rmSync(root, { recursive: true, force: true });
});

test('a materialized discovery whose admission names no payload digest fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	admittedDiscoveryFiles(evidence, 'fast', FAST);
	write(evidence, 'admission.json', discoveryAdmission({ payloadDigest: null }));
	fails(plan(), evidence, /names no payload digest/, {}, [
		'--admission',
		join(evidence, 'admission.json'),
	]);
	rmSync(root, { recursive: true, force: true });
});

test('a canonical inventory may not repeat a case id', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	const duplicate = {
		schemaVersion: 1,
		kind: 'cases',
		lane: 'fast',
		head: null,
		files: [{ path: FAST[0] }],
		cases: [
			{ path: FAST[0], name: 'case', id: `${FAST[0]}::case` },
			{ path: FAST[0], name: 'case', id: `${FAST[0]}::case` },
		],
	};
	write(evidence, 'discover.fast.cases.json', duplicate);
	fails(plan(), evidence, /repeats the case id/);
	rmSync(root, { recursive: true, force: true });
});

test('an admitted fast lane that omits an owned obligation fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	rmSync(join(evidence, 'a.manifest.json'));
	rmSync(join(evidence, 'b.manifest.json'));
	const manifest = {
		schemaVersion: 1,
		obligations: [
			{ id: 'fixture.obligation', producers: { fast: 'npm run test:fast' } },
			{ id: 'fixture.second', producers: { fast: 'npm run test:fast' } },
		],
	};
	write(join(evidence, '..'), 'two-obligations.json', manifest);
	write(evidence, 'admission.json', fastAdmission());
	fails(admittedPlan(), evidence, /names 1 obligations/, {}, [
		'--admission',
		join(evidence, 'admission.json'),
		'--manifest',
		join(evidence, '..', 'two-obligations.json'),
	]);
	rmSync(root, { recursive: true, force: true });
});

test('an admitted fast lane that names no obligations fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	rmSync(join(evidence, 'a.manifest.json'));
	rmSync(join(evidence, 'b.manifest.json'));
	write(evidence, 'admission.json', fastAdmission({ obligations: [] }));
	fails(admittedPlan(), evidence, /names no obligations/, {}, [
		'--admission',
		join(evidence, 'admission.json'),
	]);
	rmSync(root, { recursive: true, force: true });
});

test('an applied fast admission replaces the fresh fast shards', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	rmSync(join(evidence, 'a.manifest.json'));
	rmSync(join(evidence, 'b.manifest.json'));
	write(evidence, 'admission.json', fastAdmission());
	const result = run(admittedPlan(), evidence, {}, [
		'--admission',
		join(evidence, 'admission.json'),
	]);
	assert.equal(result.status, 0, result.stderr);
	rmSync(root, { recursive: true, force: true });
});

test('an admitted fast receipt that is missing a case fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	rmSync(join(evidence, 'a.manifest.json'));
	rmSync(join(evidence, 'b.manifest.json'));
	write(evidence, 'admission.json', fastAdmission({ cases: { [`${FAST[0]}::case`]: 1 } }));
	fails(admittedPlan(), evidence, /executed .*0 times, expected 1/, {}, [
		'--admission',
		join(evidence, 'admission.json'),
	]);
	rmSync(root, { recursive: true, force: true });
});

test('an admitted receipt under another verifier fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	rmSync(join(evidence, 'a.manifest.json'));
	rmSync(join(evidence, 'b.manifest.json'));
	write(evidence, 'admission.json', fastAdmission({ verifier: 'other' }));
	fails(admittedPlan(), evidence, /admitted under another verifier/, {}, [
		'--admission',
		join(evidence, 'admission.json'),
	]);
	rmSync(root, { recursive: true, force: true });
});

test('a plan that both schedules and admits the fast lane fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	write(evidence, 'admission.json', fastAdmission());
	fails(
		{ ...plan(), admitted: ['npm run test:fast'], admittedVerifier: 'v1' },
		evidence,
		/both schedules and admits/,
		{},
		['--admission', join(evidence, 'admission.json')],
	);
	rmSync(root, { recursive: true, force: true });
});

test('an admitted fast lane without its record fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	rmSync(join(evidence, 'a.manifest.json'));
	rmSync(join(evidence, 'b.manifest.json'));
	fails(admittedPlan(), evidence, /admitted evidence that is missing/);
	rmSync(root, { recursive: true, force: true });
});

test('a dropped fast shard fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	rmSync(join(evidence, 'b.manifest.json'));
	fails(plan(), evidence, /produced 1 shard manifests|missing/);
	rmSync(root, { recursive: true, force: true });
});

test('a file duplicated across shards fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	write(
		evidence,
		'a.manifest.json',
		vitest({ suite: 'npm run test:fast', shard: '1/2', files: FAST }),
	);
	fails(plan(), evidence, /both/);
	rmSync(root, { recursive: true, force: true });
});

test('a missing canonical case inventory fails Full certification', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	rmSync(join(evidence, 'discover.fast.cases.json'));
	fails(plan(), evidence, /no canonical case inventory/);
	rmSync(root, { recursive: true, force: true });
});

test('a malformed case inventory fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	write(evidence, 'discover.fast.cases.json', {
		schemaVersion: 1,
		lane: 'fast',
		kind: 'cases',
		files: discovery('fast', FAST).files,
		cases: [{ path: FAST[0], name: 'case', id: 'not-a-case-id' }],
	});
	fails(plan(), evidence, /malformed case id/);
	rmSync(root, { recursive: true, force: true });
});

test('a canonical case that did not execute fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	const cases = discovery('fast', FAST);
	cases.cases.push({
		path: FAST[0],
		project: 'editor',
		name: 'second case',
		id: `${FAST[0]}::second case`,
	});
	write(evidence, 'discover.fast.cases.json', cases);
	fails(plan(), evidence, /did not execute/);
	rmSync(root, { recursive: true, force: true });
});

test('a Lean run with heavy and API intentionally inactive passes', () => {
	const { root, evidence } = fixture();
	const p = plan({ profile: 'lean', heavy: false, api: false });
	complete(evidence, { heavy: false, api: false });
	const result = run(p, evidence);
	assert.equal(result.status, 0, result.stderr);
	rmSync(root, { recursive: true, force: true });
});

test('an inactive lane that still produced evidence fails', () => {
	const { root, evidence } = fixture();
	const p = plan({ profile: 'lean', heavy: false, api: false });
	complete(evidence, { heavy: false, api: false });
	write(evidence, 'e.manifest.json', vitest({ suite: 'npm run test:heavy', files: HEAVY }));
	fails(p, evidence, /unexpected suite evidence/);
	rmSync(root, { recursive: true, force: true });
});

test('Lean with API active and heavy inactive passes, and requires all three API shards', () => {
	const { root, evidence } = fixture();
	const p = plan({ profile: 'lean', heavy: false, api: true });
	complete(evidence, { heavy: false, api: true });
	const result = run(p, evidence);
	assert.equal(result.status, 0, result.stderr);
	rmSync(join(evidence, 'api-lifecycle.manifest.json'));
	fails(p, evidence, /produced 2 shard manifests/);
	rmSync(root, { recursive: true, force: true });
});

test('a missing API shard file fails exact membership', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	const shard = 'auth';
	const manifest = apiShard({ shard });
	manifest.files = manifest.files.slice(1);
	manifest.counts.files = manifest.files.length;
	write(evidence, `api-${shard}.manifest.json`, manifest);
	fails(plan(), evidence, /lists \d+ of \d+ files|missing/);
	rmSync(root, { recursive: true, force: true });
});

test('a duplicate API shard fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	write(evidence, 'api-extra.manifest.json', apiShard({ shard: 'auth' }));
	fails(plan(), evidence, /produced 4 shard manifests|unknown shard|twice/);
	rmSync(root, { recursive: true, force: true });
});

test('an API manifest with an unknown file fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	const manifest = apiShard({ shard: 'core' });
	manifest.files.push({ path: 'apps/api/tests/not-a-test.mjs', project: '@biskiq/api', cases: [] });
	manifest.counts.files = manifest.files.length;
	write(evidence, 'api-core.manifest.json', manifest);
	fails(plan(), evidence, /unexpected|does not import/);
	rmSync(root, { recursive: true, force: true });
});

test('an incomplete API TAP summary fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	const manifest = apiShard({ shard: 'core' });
	manifest.tap = { ...manifest.tap, parsed: false, problems: ['missing plan line'] };
	write(evidence, 'api-core.manifest.json', manifest);
	fails(plan(), evidence, /no complete TAP summary/);
	rmSync(root, { recursive: true, force: true });
});

test('a cancelled or skipped API test fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	const manifest = apiShard({ shard: 'core' });
	manifest.tap = { ...manifest.tap, cancelled: 1 };
	write(evidence, 'api-core.manifest.json', manifest);
	fails(plan(), evidence, /cancelled/);
	complete(evidence);
	const skipped = apiShard({ shard: 'core', totals: { tests: 3, pass: 2, skipped: 1 } });
	skipped.counts.skipped = 1;
	skipped.counts.passed = 2;
	write(evidence, 'api-core.manifest.json', skipped);
	fails(plan(), evidence, /skipped/);
	rmSync(root, { recursive: true, force: true });
});

test('a zero-test API shard fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	const manifest = apiShard({ shard: 'core', totals: { tests: 0, pass: 0 } });
	write(evidence, 'api-core.manifest.json', manifest);
	fails(plan(), evidence, /executed no tests|plan/);
	rmSync(root, { recursive: true, force: true });
});

test('a missing grouped suite manifest fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	const p = plan();
	p.requiredSuites = [...p.requiredSuites, 'npm run check:api'];
	fails(p, evidence, /produced no manifest/);
	rmSync(root, { recursive: true, force: true });
});

test('a complete-suite file owned by no lane fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	write(
		evidence,
		'discover.complete.json',
		discovery('complete', [...ALL, 'apps/editor/tests/orphan.test.ts'], { cases: false }),
	);
	fails(plan(), evidence, /belongs to no lane/);
	rmSync(root, { recursive: true, force: true });
});

test('a missing complete discovery fails', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	rmSync(join(evidence, 'discover.complete.json'));
	fails(plan(), evidence, /no canonical discovery|unreadable|ENOENT/);
	rmSync(root, { recursive: true, force: true });
});

test('evidence from another head fails', () => {
	const { root, evidence } = fixture();
	const head = 'a'.repeat(40);
	const other = 'b'.repeat(40);
	complete(evidence, { head });
	const p = plan({ head });
	// The plan does not carry the head; the checker compares GITHUB_SHA.
	const result = run(p, evidence, { GITHUB_SHA: head });
	assert.equal(result.status, 0, result.stderr);
	fails(p, evidence, /is from head/, { GITHUB_SHA: other });
	rmSync(root, { recursive: true, force: true });
});

test('malformed manifest counts fail', () => {
	const { root, evidence } = fixture();
	complete(evidence);
	const manifest = vitest({ suite: 'npm run test:fast', shard: '1/2', files: [FAST[0]] });
	manifest.counts.skipped = 1;
	write(evidence, 'a.manifest.json', manifest);
	fails(plan(), evidence, /counts do not add up|skipped/);
	rmSync(root, { recursive: true, force: true });
});

test('the TAP summary requires a plan and consistent totals', () => {
	const good = tapSummary(
		'1..2\n# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n',
	);
	assert.equal(good.ok, true);
	const partial = tapSummary(
		'# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n',
	);
	assert.equal(partial.ok, false);
	assert.match(partial.problems.join('; '), /plan/);
	const inconsistent = tapSummary(
		'1..2\n# tests 2\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n',
	);
	assert.equal(inconsistent.ok, false);
	const duplicate = tapSummary(
		'1..2\n# tests 2\n# tests 3\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n',
	);
	assert.equal(duplicate.ok, false);
	assert.match(duplicate.problems.join('; '), /conflicting tests/);
});
