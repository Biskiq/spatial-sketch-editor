import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import * as mounted from '../../apps/editor/tests/e2e/g4-stage-6b/witnesses.mjs';
import { acquireLease, coordStatus, preflightResources } from './coord.mjs';
import {
	checkReuseCompatibility,
	loadNumericalEvidence,
	replayNumericalEvidence,
	saveNumericalEvidence,
} from './evidence-store.mjs';
import {
	formatPlanReport,
	orderIndependentStages,
	phaseTimingsFromRuns,
	planExperiment,
	selectByMechanism,
	validateExperimentManifest,
} from './preflight.mjs';
import { acquireHostLock, cachedArtifact, createRun, need, readRuns, storeRoot } from './qei.mjs';
import {
	assessControlDiscriminability,
	assessSampleBudget,
	chi2Quantile,
	empiricalBernsteinRadius,
	holmAdjustedP,
	neymanAllocation,
	normalQuantile,
	studentTQuantile,
	welchTest,
} from './stats.mjs';

let repo;
const previousStore = process.env.QEI_STORE;
const git = (...args) =>
	execFileSync('git', [
		'-C',
		repo,
		'-c',
		'user.name=t',
		'-c',
		'user.email=t@example.invalid',
		...args,
	]);

before(() => {
	repo = mkdtempSync(join(tmpdir(), 'qei-eff-'));
	process.env.QEI_STORE = join(repo, '.git', 'qei-eff-test');
	git('init', '-q');
	mkdirSync(join(repo, 'src'), { recursive: true });
	writeFileSync(join(repo, 'src/a.ts'), 'export const a = 1;\n');
	writeFileSync(join(repo, 'src/b.ts'), 'export const b = 2;\n');
	git('add', '-A');
	git('commit', '-qm', 'base');
});

after(() => {
	if (previousStore === undefined) delete process.env.QEI_STORE;
	else process.env.QEI_STORE = previousStore;
	rmSync(repo, { recursive: true, force: true });
});

// ---------------------------------------------------------------- stats.mjs

test('exact normal, Student-t, chi-square quantiles and Holm adjustments match known tables', () => {
	assert.ok(Math.abs(normalQuantile(0.975) - 1.959963985) < 1e-6);
	assert.ok(Math.abs(studentTQuantile(7, 0.975) - 2.36462425) < 1e-5);
	assert.ok(Math.abs(studentTQuantile(14, 0.975) - 2.14478669) < 1e-5);
	assert.ok(Math.abs(chi2Quantile(7, 0.05) - 2.16735) < 1e-3);
	const adj = holmAdjustedP([0.04, 0.001, 0.02]);
	assert.ok(Math.abs(adj[1] - 0.003) < 1e-12);
	assert.ok(Math.abs(adj[2] - 0.04) < 1e-12);
	assert.ok(Math.abs(adj[0] - 0.04) < 1e-12);
	const w = welchTest(100, 4, 8, 104, 4, 8);
	assert.equal(w.diff, 4);
	assert.ok(w.p < 0.005);
	const eb = empiricalBernsteinRadius(0.01, 1.0, 1000, 0.01);
	assert.ok(eb > 0 && eb < 0.05);
});

test('preflight detects impossible systematic floor and CP05 inert/underpowered controls', () => {
	// Systematic floor >= tolerance: mathematically impossible regardless of sample count
	const impossible = assessSampleBudget({ tolerance: 0.03, systematicFloor: 0.035 });
	assert.equal(impossible.status, 'infeasible');

	// CP05 `no-next-side-exit`: zero physical effect at IOR 1.5 -> hard-inert-control
	const inert = assessControlDiscriminability({
		name: 'no-next-side-exit',
		effectSize: 0,
		combinedSe: 0.01,
		df: 14,
		familySize: 168,
	});
	assert.equal(inert.status, 'hard-inert-control');
	assert.equal(inert.detectable, false);

	// CP05 `direct-twice` at west lamp `sill`: 8.86% shift vs 4.17% SE under full 168-pair Holm
	const underpowered = assessControlDiscriminability({
		name: 'direct-twice:west:sill',
		effectSize: 0.0886,
		combinedSe: 0.0417,
		df: 14,
		familySize: 168,
	});
	assert.equal(underpowered.status, 'underpowered-control');
	assert.equal(underpowered.detectable, false);
	assert.ok(underpowered.requiredBudgetFactor > 4);

	// Strong control (e.g. amber-floor -36% vs 1% SE) clears easily
	const strong = assessControlDiscriminability({
		name: 'no-side-exit:sun:amber-floor',
		effectSize: -0.36,
		combinedSe: 0.01,
		df: 14,
		familySize: 168,
	});
	assert.equal(strong.status, 'discriminating');
	assert.equal(strong.detectable, true);
});

test('Neyman allocation preserves mandatory floors while concentrating work on high-variance strata', () => {
	const alloc = neymanAllocation(
		[
			{ id: 'dark', sd: 0, cost: 1, minBudget: 100 },
			{ id: 'easy', sd: 1, cost: 1 },
			{ id: 'hard', sd: 9, cost: 1 },
		],
		1300,
		100,
	);
	const byId = Object.fromEntries(alloc.map((a) => [a.id, a]));
	assert.equal(byId.dark.budget, 100);
	assert.equal(byId.easy.budget, 200);
	assert.equal(byId.hard.budget, 1000);
	assert.equal(
		alloc.reduce((s, a) => s + a.budget, 0),
		1300,
	);
});

// ---------------------------------------------------------------- preflight.mjs

test('mechanism selection maps to exact witnesses and fails closed on unknown mechanisms', () => {
	const ids = selectByMechanism(mounted, 'relight,identity');
	assert.deepEqual(ids, ['ws8.u-gain-replay', 'ws4.lifecycle', 'ws0.identity']);
	assert.throws(() => selectByMechanism(mounted, 'unknown-mech'), /unknown mechanism/);
});

test('dry-run plan projects costs, lists changed files, and never silently skips a recorded failure', async () => {
	const wPass = {
		id: 'w.pass',
		owner: 'WS1',
		lane: 'ws1',
		context: 'independent',
		phases: ['fast'],
		evaluate(o, gate) {
			gate('ok', () => [need(o.row?.pass, 'missing') === true, 'pass']);
		},
	};
	const wFail = {
		id: 'w.fail',
		owner: 'WS1',
		lane: 'ws1',
		context: 'independent',
		phases: ['slow'],
		evaluate(o, gate) {
			gate('ok', () => [need(o.row?.fail, 'missing') === true, 'fail']);
		},
	};
	const programme = {
		PROGRAMME: 'preflight-demo',
		PHASES: [
			{ id: 'boot', effect: 'action', requires: [] },
			{ id: 'fast', effect: 'read', requires: ['boot'] },
			{ id: 'slow', effect: 'read', requires: ['boot'] },
		],
		WITNESSES: [wPass, wFail],
		CAPABILITIES: {},
	};
	const spec = { groups: { production: ['src'] }, environment: { host: 'h' }, config: { n: 1 } };
	const row = {};
	const run = createRun({
		repo,
		programme,
		selected: ['w.pass', 'w.fail'],
		spec,
		observe: () => ({ row }),
	});
	await run.phase('boot', () => {});
	await run.phase('fast', () => {
		row.pass = true;
	});
	await run.phase('slow', () => {
		row.fail = false;
	});
	run.finish();

	const root = storeRoot(repo, programme.PROGRAMME);
	const { runs } = readRuns(root);
	const plan = planExperiment({
		repo,
		root,
		programme,
		selected: ['w.pass', 'w.fail'],
		spec,
		runs,
	});
	const passState = plan.witnesses.find((w) => w.id === 'w.pass');
	const failState = plan.witnesses.find((w) => w.id === 'w.fail');
	assert.equal(passState.state, 'retained-pass');
	assert.equal(passState.skipUnderMissing, true);
	// A recorded failure MUST remain a failure and NEVER be marked skip-safe
	assert.equal(failState.state, 'retained-fail');
	assert.equal(failState.skipUnderMissing, false);
	assert.equal(plan.retainedFailures.length, 1);
	assert.equal(plan.retainedFailures[0].id, 'w.fail');
	assert.match(formatPlanReport(plan), /TERMINAL FAILURES/);

	// Mutating a fingerprinted source file invalidates both and names the changed file
	writeFileSync(join(repo, 'src/a.ts'), 'export const a = 99;\n');
	const stalePlan = planExperiment({
		repo,
		root,
		programme,
		selected: ['w.pass', 'w.fail'],
		spec,
		runs,
	});
	assert.deepEqual(stalePlan.groupDiffs.production.paths, ['src/a.ts']);
	assert.equal(stalePlan.readyForExecution, false);
	assert.ok(stalePlan.blockers.some((b) => b.includes('differ from HEAD')));
	git('checkout', '-q', '--', '.');
});

test('independent stage ordering exposes cheap high-risk stages first while preserving dependencies', () => {
	const stages = [
		{ id: 'setup', requires: [], estimatedMs: 500 },
		{ id: 'expensive-safe', requires: ['setup'], estimatedMs: 120_000, failRisk: 0.01 },
		{ id: 'cheap-risky', requires: ['setup'], estimatedMs: 2_000, failRisk: 0.4 },
		{ id: 'medium', requires: ['setup'], estimatedMs: 10_000, failRisk: 0.05 },
	];
	const ordered = orderIndependentStages(stages).map((s) => s.id);
	assert.equal(ordered[0], 'setup');
	assert.equal(ordered[1], 'cheap-risky');
	assert.equal(ordered[3], 'expensive-safe');

	// Historical phase timings drive ordering automatically
	const hist = phaseTimingsFromRuns([
		{
			phases: [
				{ id: 'expensive-safe', status: 'completed', elapsedMs: 100_000 },
				{ id: 'medium', status: 'failed', elapsedMs: 500 },
			],
		},
	]);
	const orderedHist = orderIndependentStages(stages, hist).map((s) => s.id);
	assert.equal(orderedHist[1], 'medium');

	assert.throws(
		() =>
			orderIndependentStages([
				{ id: 'a', requires: ['b'] },
				{ id: 'b', requires: ['a'] },
			]),
		/cycle/,
	);
});

test('manifest validation refuses seed collisions, missing fields, impossible tolerances, and inert controls', () => {
	const good = validateExperimentManifest({
		id: 'cp05-check',
		decision: 'verify direct lamp agreement',
		mechanism: 'direct-integration',
		comparator: 'reverse-fp64',
		fixtureDigest: 'abc123',
		budget: { replicates: 8, samplesPerReplicate: 500_000, maxBudget: 2_000_000 },
		seeds: { pilot: 1001, production: 2001, reference: 3001, holdout: 4001 },
		tolerances: [{ id: 'flux', tolerance: 0.03, systematicFloor: 0.0002 }],
		controls: [
			{ name: 'direct-twice', effectSize: 0.5, combinedSe: 0.01, df: 14, familySize: 168 },
		],
	});
	assert.equal(good.valid, true);
	assert.equal(good.errors.length, 0);

	// Seed collision between pilot and production MUST fail
	const badSeed = validateExperimentManifest({
		id: 'bad-seed',
		decision: 'test',
		mechanism: 'direct',
		comparator: 'ref',
		fixtureDigest: 'abc',
		budget: { replicates: 8, samplesPerReplicate: 1000 },
		seeds: { pilot: 2001, production: 2001 },
		tolerances: [{ id: 'flux', tolerance: 0.03, systematicFloor: 0.05 }],
		controls: [{ name: 'inert', effectSize: 0, combinedSe: 0.01 }],
	});
	assert.equal(badSeed.valid, false);
	assert.ok(badSeed.errors.some((e) => e.includes('seed collision')));
	assert.ok(badSeed.errors.some((e) => e.includes('systematic floor')));
	assert.ok(badSeed.errors.some((e) => e.includes('zero physical effect')));
});

// ---------------------------------------------------------------- cachedArtifact (qei.mjs)

test('cachedArtifact verifies binary+JSON integrity and refuses provenance drift', async () => {
	const root = storeRoot(repo, 'artifact-cache');
	const baseProv = {
		problem: 'gallery-v1',
		algorithm: 'problem-pack/1',
		precision: 'float64',
		sampling: { roots: 2048, replicates: 8 },
		generator: 'gen-v1',
		support: 'receiver-v1',
		normalization: 'per-launched-root',
	};
	let calls = 0;
	const runGen = (extra = {}) =>
		cachedArtifact(root, { ...baseProv, ...extra }, ['meta.json', 'data.bin'], (stage) => {
			calls += 1;
			writeFileSync(join(stage, 'meta.json'), JSON.stringify({ calls }));
			writeFileSync(join(stage, 'data.bin'), Buffer.from([1, 2, 3, calls]));
		});

	const a = await runGen();
	assert.equal(a.reused, false);
	assert.equal(calls, 1);

	const b = await runGen();
	assert.equal(b.reused, true);
	assert.equal(calls, 1);

	// Subtle provenance changes (support or normalization) MUST miss cache
	const c = await runGen({ normalization: 'per-surviving-root' });
	assert.equal(c.reused, false);
	assert.equal(calls, 2);

	// Corrupting a binary byte MUST trigger clean regeneration, never silent reuse
	writeFileSync(a.files['data.bin'], Buffer.from([9, 9, 9, 9]));
	const d = await runGen();
	assert.equal(d.reused, false);
	assert.equal(calls, 3);
	assert.deepEqual([...readFileSync(d.files['data.bin'])], [1, 2, 3, 3]);
});

// ---------------------------------------------------------------- evidence-store.mjs

test('numerical evidence replays across reader changes and refuses subtle unsafe reuse', () => {
	const root = storeRoot(repo, 'numerical-evidence');
	const provenance = {
		problem: 'gallery-frozen',
		role: 'independent-reference',
		simulatorDigest: 'sim-v1',
		fixtureDigest: 'fix-v1',
		measurementDef: 'incident-luma-w1',
		platform: 'darwin-arm64-clang17',
		sampling: {
			support: 'sensor-set-v1',
			normalization: 'per-launched-root',
			ownership: 'ws1-exclusive-cut',
			rngNamespace: 'gallery-2001',
			proposalVersion: 'aim-v1',
			budget: 20_000_000,
			replicates: 8,
		},
		components: {
			'op:pane': 'pane-hash-1',
			'op:solid': 'solid-hash-1',
		},
	};
	const makeRep = (v) => ({ sum: v, positiveRoots: 100, maxAbsRoot: v / 50, absMass: v });
	const strata = {
		'pane-only': {
			dependencies: ['op:pane'],
			replicates: [10, 10.1, 9.9, 10.05, 9.95, 10.02, 9.98, 10].map(makeRep),
		},
		'solid-only': {
			dependencies: ['op:solid'],
			replicates: [20, 20.2, 19.8, 20.1, 19.9, 20.04, 19.96, 20].map(makeRep),
		},
	};

	const saved = saveNumericalEvidence(root, { provenance, strata });
	const loaded = loadNumericalEvidence(root, saved.key);
	assert.equal(loaded.manifest.strataIds.length, 2);

	// 1. Reader/statistics change: reuses ALL strata cleanly without rerunning simulation
	const r1 = replayNumericalEvidence(root, saved.key, provenance, (s) => Object.keys(s).sort(), {
		readerVersion: 'judge-v2',
	});
	assert.equal(r1.allReusable, true);
	assert.deepEqual(r1.judgement, ['pane-only', 'solid-only']);

	// 2. Isolated physical operator change (`op:solid`): invalidates solid-only, keeps pane-only!
	const rOp = replayNumericalEvidence(
		root,
		saved.key,
		{ ...provenance, components: { 'op:pane': 'pane-hash-1', 'op:solid': 'solid-hash-2' } },
		(s) => Object.keys(s).sort(),
	);
	assert.equal(rOp.allReusable, false);
	assert.equal(rOp.reusedCount, 1);
	assert.equal(rOp.rejectedCount, 1);
	assert.deepEqual(rOp.judgement, ['pane-only']);
	assert.ok(rOp.rejectedStrata['solid-only'].includes('changed: component:op:solid'));

	// 3. Negative tests: subtle changes MUST ALL be refused fail-closed!
	const unsafeMutations = [
		{ ...provenance, sampling: { ...provenance.sampling, support: 'sensor-set-v2' } },
		{ ...provenance, sampling: { ...provenance.sampling, normalization: 'per-hit' } },
		{ ...provenance, sampling: { ...provenance.sampling, ownership: 'permissive-cut' } },
		{ ...provenance, sampling: { ...provenance.sampling, rngNamespace: 'gallery-2002' } },
		{ ...provenance, sampling: { ...provenance.sampling, proposalVersion: 'aim-v2' } },
		{ ...provenance, measurementDef: 'eye-luma-w1' },
		{ ...provenance, simulatorDigest: 'sim-v2' },
		{ ...provenance, platform: 'linux-x64-gcc14' },
	];
	for (const mutated of unsafeMutations) {
		const compat = checkReuseCompatibility(provenance, mutated);
		assert.equal(compat.reusable, false, `must refuse mutation: ${JSON.stringify(compat)}`);
	}

	// 4. Malformed sufficient statistics (violating |sum| <= absMass) MUST be refused
	assert.throws(
		() =>
			saveNumericalEvidence(root, {
				provenance,
				strata: {
					bad: {
						replicates: Array.from({ length: 8 }, () => ({
							sum: 10,
							positiveRoots: 5,
							maxAbsRoot: 2,
							absMass: 5, // impossible: |sum| > absMass
						})),
					},
				},
			}),
		/violates/,
	);
});

// ---------------------------------------------------------------- coord.mjs

test('hardware coordinator separates gpu-timing from cpu-heavy and enforces core budgets', () => {
	const root = storeRoot(repo, 'coord-test');

	// Two cpu-heavy leases share up to totalCores - 1 = 7 cores
	const c1 = acquireLease(root, {
		workloadClass: 'cpu-heavy',
		cores: 4,
		owner: 'cp05',
		totalCores: 8,
	});
	const c2 = acquireLease(root, {
		workloadClass: 'cpu-heavy',
		cores: 3,
		owner: 'vitest',
		totalCores: 8,
	});
	assert.equal(coordStatus(root, { totalCores: 8 }).reservedCores, 7);

	// Third cpu-heavy lease exceeding core budget is refused
	assert.throws(
		() =>
			acquireLease(root, { workloadClass: 'cpu-heavy', cores: 1, owner: 'extra', totalCores: 8 }),
		{ code: 'COORD_CONFLICT' },
	);

	// Exclusive gpu-timing lease is refused while cpu-heavy leases are active
	assert.throws(
		() => acquireLease(root, { workloadClass: 'gpu-timing', owner: 'mounted', totalCores: 8 }),
		{ code: 'COORD_CONFLICT' },
	);

	c1();
	c2();

	// Now gpu-timing succeeds and blocks cpu-heavy AND QEI's own acquireHostLock
	const gpu = acquireLease(root, { workloadClass: 'gpu-timing', owner: 'mounted', totalCores: 8 });
	assert.equal(
		preflightResources(root, { workloadClass: 'cpu-heavy', cores: 2, totalCores: 8 }).ok,
		false,
	);
	assert.throws(
		() =>
			acquireLease(root, { workloadClass: 'cpu-heavy', cores: 1, owner: 'cp05', totalCores: 8 }),
		{ code: 'COORD_CONFLICT' },
	);
	assert.throws(() => acquireHostLock(root, { owner: 'other' }), { code: 'QEI_LOCKED' });
	gpu();

	assert.equal(
		preflightResources(root, { workloadClass: 'cpu-heavy', cores: 4, totalCores: 8 }).ok,
		true,
	);
});
