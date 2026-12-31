import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
	aggregateMissingOutcome,
	formatPlanReport,
	orderIndependentStages,
	phaseTimingsFromRuns,
	planExperiment,
	resolveMissingSelection,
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

const WORKSPACE = resolve(import.meta.dirname, '../..');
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

// ---------------------------------------------------------------- stats.mjs & preflight safeguards (Correction 4)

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

test('preflight distinguishes observed zero variance from proven deterministic outcomes and guards rare events', () => {
	// Observed pilotSe=0 WITHOUT deterministic proof -> unresolved-zero-variance (never adequate!)
	const obsZero = assessSampleBudget({
		tolerance: 0.03,
		pilotSe: 0,
		pilotBudget: 1000,
		proposedBudget: 1000,
	});
	assert.equal(obsZero.status, 'unresolved-zero-variance');

	// Proven deterministic endpoint WITH explicit proof -> deterministic
	const det = assessSampleBudget({
		tolerance: 0.03,
		systematicFloor: 1e-9,
		provenDeterministic: true,
		deterministicProof: 'exact analytic Lambert contour integral',
	});
	assert.equal(det.status, 'deterministic');
	assert.equal(det.evidenceBasis, 'proven-deterministic');

	// Missing or sparse rare-event support -> unresolved-rare-event
	const sparse = assessSampleBudget({
		tolerance: 0.03,
		pilotSe: 0.001,
		pilotBudget: 1000,
		proposedBudget: 1000,
		pilotPositiveRoots: 12,
	});
	assert.equal(sparse.status, 'unresolved-rare-event');

	const heavy = assessSampleBudget({
		tolerance: 0.03,
		pilotSe: 0.001,
		pilotBudget: 1000,
		proposedBudget: 1000,
		pilotMaxRootShare: 0.15,
	});
	assert.equal(heavy.status, 'unresolved-rare-event');

	const missingRare = assessSampleBudget({
		tolerance: 0.03,
		rareEventStatus: 'missing',
	});
	assert.equal(missingRare.status, 'unresolved-rare-event');

	// Control with combinedSe=0 without deterministic proof -> unresolved-zero-variance (detectable=false)
	const zeroCtrl = assessControlDiscriminability({
		name: 'zero-var-ctrl',
		effectSize: 0.2,
		combinedSe: 0,
	});
	assert.equal(zeroCtrl.status, 'unresolved-zero-variance');
	assert.equal(zeroCtrl.detectable, false);

	// Control with provenDeterministic=true + proof -> discriminating
	const detCtrl = assessControlDiscriminability({
		name: 'exact-ctrl',
		effectSize: 0.2,
		combinedSe: 0,
		provenDeterministic: true,
		deterministicProof: 'closed-form Fresnel conservation identity',
	});
	assert.equal(detCtrl.status, 'discriminating');
	assert.equal(detCtrl.detectable, true);
	assert.equal(detCtrl.evidenceBasis, 'proven-deterministic');

	// CP05 inert control & underpowered Holm control
	assert.equal(
		assessControlDiscriminability({ name: 'no-next-side-exit', effectSize: 0, combinedSe: 0.01 })
			.status,
		'hard-inert-control',
	);
	const under = assessControlDiscriminability({
		name: 'direct-twice:west:sill',
		effectSize: 0.0886,
		combinedSe: 0.0417,
		df: 14,
		familySize: 168,
	});
	assert.equal(under.status, 'underpowered-control');
	assert.equal(under.evidenceBasis, 'caller-supplied-assumption');
	assert.ok(under.requiredBudgetFactor > 4);
});

test('manifest validation rejects malformed schemas, zero-variance collapse, missing rare events and works via CLI', () => {
	const goodManifest = {
		id: 'cp05-check',
		decision: 'verify direct lamp agreement',
		mechanism: 'direct-integration',
		comparator: 'reverse-fp64',
		fixtureDigest: 'abc123',
		budget: { replicates: 8, samplesPerReplicate: 500_000, maxBudget: 2_000_000 },
		seeds: { pilot: 1001, production: 2001, reference: 3001, holdout: 4001 },
		tolerances: [{ id: 'flux', tolerance: 0.03, systematicFloor: 0.0002 }],
		controls: [
			{
				name: 'direct-twice',
				effectSize: 0.5,
				combinedSe: 0.01,
				df: 14,
				familySize: 168,
				evidenceBasis: 'caller-supplied-assumption',
			},
		],
	};
	const good = validateExperimentManifest(goodManifest);
	assert.equal(good.valid, true);
	// Caller-supplied assumption is explicitly flagged as warning (not independently verified)
	assert.ok(good.warnings.some((w) => w.includes('caller-supplied assumptions')));

	// Malformed schemas rejected strictly
	assert.equal(validateExperimentManifest(null).valid, false);
	assert.equal(validateExperimentManifest({ ...goodManifest, tolerances: [] }).valid, false);
	assert.equal(validateExperimentManifest({ ...goodManifest, seeds: { a: [] } }).valid, false);
	assert.equal(
		validateExperimentManifest({
			...goodManifest,
			tolerances: [{ id: 'z', tolerance: 0.03, pilotSe: 0, pilotBudget: 100 }],
		}).valid,
		false,
	);
	assert.equal(
		validateExperimentManifest({
			...goodManifest,
			tolerances: [{ id: 'r', tolerance: 0.03, rareEventStatus: 'missing' }],
		}).valid,
		false,
	);

	// Real CLI integration test: preflight.mjs --manifest=<path>
	const manifestPath = join(repo, 'good-manifest.json');
	writeFileSync(manifestPath, JSON.stringify(goodManifest));
	const out = execFileSync(
		process.execPath,
		[join(WORKSPACE, 'tools/qualification/preflight.mjs'), `--manifest=${manifestPath}`, '--json'],
		{ encoding: 'utf8' },
	);
	assert.equal(JSON.parse(out).valid, true);

	const badPath = join(repo, 'bad-manifest.json');
	writeFileSync(
		badPath,
		JSON.stringify({ ...goodManifest, seeds: { pilot: 2001, production: 2001 } }),
	);
	let badExit = 0;
	try {
		execFileSync(
			process.execPath,
			[join(WORKSPACE, 'tools/qualification/preflight.mjs'), `--manifest=${badPath}`],
			{ stdio: 'pipe' },
		);
	} catch (err) {
		badExit = err.status;
	}
	assert.equal(badExit, 1);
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

// ---------------------------------------------------------------- unified --missing, retained-fail & unstable (Correction 1)

test('mechanism selection maps to exact witnesses and fails closed on empty/unknown mechanisms', () => {
	const ids = selectByMechanism(mounted, 'relight,identity');
	assert.deepEqual(ids, ['ws8.u-gain-replay', 'ws4.lifecycle', 'ws0.identity']);
	assert.throws(() => selectByMechanism(mounted, ''), /empty/);
	assert.throws(() => selectByMechanism(mounted, 'unknown-mech'), /unknown mechanism/);
});

test('unified --missing semantics never pass mixed retained-fail/unstable + missing selections', async () => {
	const wPass = {
		id: 'w.pass',
		owner: 'WS1',
		lane: 'ws1',
		context: 'independent',
		phases: ['p1'],
		evaluate(o, gate) {
			gate('ok', () => [need(o.row?.pass, 'missing') === true, 'pass']);
		},
	};
	const wFail = {
		id: 'w.fail',
		owner: 'WS1',
		lane: 'ws1',
		context: 'independent',
		phases: ['p2'],
		evaluate(o, gate) {
			gate('ok', () => [need(o.row?.fail, 'missing') === true, 'fail']);
		},
	};
	const wUnstable = {
		id: 'w.unstable',
		owner: 'WS1',
		lane: 'ws1',
		context: 'independent',
		phases: ['p3'],
		evaluate(o, gate) {
			gate('ok', () => [need(o.row?.unstable, 'missing') === true, 'unstable']);
		},
	};
	const wMissing = {
		id: 'w.missing',
		owner: 'WS1',
		lane: 'ws1',
		context: 'independent',
		phases: ['p4'],
		evaluate(o, gate) {
			gate('ok', () => [need(o.row?.missing, 'missing') === true, 'missing']);
		},
	};
	const programme = {
		PROGRAMME: 'missing-semantics',
		PHASES: [
			{ id: 'boot', effect: 'action', requires: [] },
			{ id: 'p1', effect: 'read', requires: ['boot'] },
			{ id: 'p2', effect: 'read', requires: ['boot'] },
			{ id: 'p3', effect: 'read', requires: ['boot'] },
			{ id: 'p4', effect: 'read', requires: ['boot'] },
		],
		WITNESSES: [wPass, wFail, wUnstable, wMissing],
		CAPABILITIES: {},
	};
	const spec = { groups: { production: ['src'] }, environment: { host: 'h' }, config: { n: 1 } };

	// Run 1: w.pass=PASS, w.fail=FAIL, w.unstable=FAIL (w.missing not run)
	{
		const row = {};
		const run = createRun({
			repo,
			programme,
			selected: ['w.pass', 'w.fail', 'w.unstable'],
			spec,
			observe: () => ({ row }),
		});
		await run.phase('boot', () => {});
		await run.phase('p1', () => {
			row.pass = true;
		});
		await run.phase('p2', () => {
			row.fail = false;
		});
		await run.phase('p3', () => {
			row.unstable = false;
		});
		run.finish();
	}
	// Run 2 (same inputs!): w.unstable now PASSES -> makes w.unstable UNSTABLE across compatible runs!
	await new Promise((r) => setTimeout(r, 1100));
	{
		const row = {};
		const run = createRun({
			repo,
			programme,
			selected: ['w.unstable'],
			spec,
			observe: () => ({ row }),
		});
		await run.phase('boot', () => {});
		await run.phase('p3', () => {
			row.unstable = true;
		});
		run.finish();
	}

	const root = storeRoot(repo, programme.PROGRAMME);
	const { runs } = readRuns(root);

	// 1. Planner agrees with retention evaluator on all 4 witnesses
	const plan = planExperiment({
		repo,
		root,
		programme,
		selected: ['w.pass', 'w.fail', 'w.unstable', 'w.missing'],
		spec,
		runs,
	});
	const byId = Object.fromEntries(plan.witnesses.map((w) => [w.id, w]));
	assert.equal(byId['w.pass'].state, 'retained-pass');
	assert.equal(byId['w.fail'].state, 'retained-fail');
	assert.equal(byId['w.unstable'].state, 'retained-unstable');
	assert.equal(byId['w.missing'].state, 'unrun');
	assert.match(formatPlanReport(plan), /TERMINAL FAILURES/);

	// 2. Mixed selection [w.pass, w.fail, w.missing] under --missing:
	//    w.missing runs and PASSES, yet aggregate outcome MUST FAIL because w.fail is preserved!
	const mixedFail = resolveMissingSelection({
		repo,
		root,
		programme,
		selected: ['w.pass', 'w.fail', 'w.missing'],
		spec,
		runs,
	});
	assert.deepEqual(
		mixedFail.retainedPassing.map((x) => x.id),
		['w.pass'],
	);
	assert.deepEqual(
		mixedFail.preservedFailures.map((x) => x.id),
		['w.fail'],
	);
	assert.deepEqual(mixedFail.toRun, ['w.missing']);
	const aggFail = aggregateMissingOutcome({
		preservedFailures: mixedFail.preservedFailures,
		runWitnesses: [{ id: 'w.missing', verdict: 'pass' }],
	});
	assert.equal(aggFail.passed, false);
	assert.equal(aggFail.exitCode, 1);

	// 3. Mixed selection [w.unstable, w.missing]:
	//    w.unstable passed in run 2 after failing in run 1 -> MUST be preserved failure (exit 1)!
	const mixedUnstable = resolveMissingSelection({
		repo,
		root,
		programme,
		selected: ['w.unstable', 'w.missing'],
		spec,
		runs,
	});
	assert.deepEqual(
		mixedUnstable.preservedFailures.map((x) => [x.id, x.state]),
		[['w.unstable', 'retained-unstable']],
	);
	const aggUnstable = aggregateMissingOutcome({
		preservedFailures: mixedUnstable.preservedFailures,
		runWitnesses: [{ id: 'w.missing', verdict: 'pass' }],
	});
	assert.equal(aggUnstable.passed, false);
	assert.equal(aggUnstable.exitCode, 1);

	// 4. Clean selection [w.pass, w.missing] where w.missing passes -> aggregate passes (exit 0)
	const clean = resolveMissingSelection({
		repo,
		root,
		programme,
		selected: ['w.pass', 'w.missing'],
		spec,
		runs,
	});
	assert.equal(
		aggregateMissingOutcome({
			preservedFailures: clean.preservedFailures,
			runWitnesses: [{ id: 'w.missing', verdict: 'pass' }],
		}).exitCode,
		0,
	);
});

test('independent stage ordering exposes cheap high-risk stages first and rejects cycles', () => {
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

	const hist = phaseTimingsFromRuns([
		{
			phases: [
				{ id: 'expensive-safe', status: 'completed', elapsedMs: 100_000 },
				{ id: 'medium', status: 'failed', elapsedMs: 500 },
			],
		},
	]);
	assert.equal(orderIndependentStages(stages, hist)[1].id, 'medium');
	assert.throws(
		() =>
			orderIndependentStages([
				{ id: 'a', requires: ['b'] },
				{ id: 'b', requires: ['a'] },
			]),
		/cycle/,
	);
});

// ---------------------------------------------------------------- cachedArtifact & runner selectors (Correction 7)

test('cachedArtifact verifies byte-for-byte cached vs fresh equivalence and rejects corruption/drift', async () => {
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
	const fixedBytes = Buffer.from([0x10, 0x20, 0x30, 0x40, 0x50, 0x60]);
	const fixedJson = JSON.stringify({ version: 1, roots: 2048 });
	const runGen = (extra = {}) =>
		cachedArtifact(root, { ...baseProv, ...extra }, ['meta.json', 'data.bin'], (stage) => {
			calls += 1;
			writeFileSync(join(stage, 'meta.json'), fixedJson);
			writeFileSync(join(stage, 'data.bin'), fixedBytes);
		});

	const fresh = await runGen();
	assert.equal(fresh.reused, false);
	const cached = await runGen();
	assert.equal(cached.reused, true);
	assert.equal(calls, 1);
	// Exact byte-for-byte equivalence between fresh and cached artifacts
	assert.deepEqual(readFileSync(cached.files['data.bin']), fixedBytes);
	assert.equal(readFileSync(cached.files['meta.json'], 'utf8'), fixedJson);

	// Provenance drift misses cache
	assert.equal((await runGen({ normalization: 'per-surviving-root' })).reused, false);
	assert.equal(calls, 2);

	// Byte corruption triggers clean regeneration
	writeFileSync(fresh.files['data.bin'], Buffer.from([9, 9, 9, 9]));
	const healed = await runGen();
	assert.equal(healed.reused, false);
	assert.equal(calls, 3);
	assert.deepEqual(readFileSync(healed.files['data.bin']), fixedBytes);
});

test('real runner CLI rejects empty selections and silently omitted requested parts', () => {
	// 1. parity.mjs --only= (empty selection) must exit 2
	let parityExit = 0;
	try {
		execFileSync(
			process.execPath,
			[join(WORKSPACE, 'apps/editor/tests/e2e/g4-stage-6b/gpu-parity/parity.mjs'), '--only='],
			{ cwd: WORKSPACE, stdio: 'pipe' },
		);
	} catch (err) {
		parityExit = err.status;
	}
	assert.equal(parityExit, 2);

	// 2. photons.mjs ONLY=gather,repair WORLDS=gallery PLAN=1 (repair requires samples -> must NOT silently omit!)
	let photonsExit = 0;
	let photonsStderr = '';
	try {
		execFileSync(
			process.execPath,
			[join(WORKSPACE, 'apps/editor/tests/e2e/g4-stage-6b/gpu-photons/photons.mjs')],
			{
				cwd: WORKSPACE,
				env: { ...process.env, ONLY: 'gather,repair', WORLDS: 'gallery', PLAN: '1' },
				encoding: 'utf8',
				stdio: 'pipe',
			},
		);
	} catch (err) {
		photonsExit = err.status;
		photonsStderr = String(err.stderr ?? '');
	}
	assert.equal(photonsExit, 2);
	assert.match(photonsStderr, /ONLY includes repair/);

	// 3. mounted.mjs --mechanism= (empty) must exit 2
	let mountedExit = 0;
	try {
		execFileSync(
			process.execPath,
			[join(WORKSPACE, 'apps/editor/tests/e2e/g4-stage-6b/mounted.mjs'), '--mechanism='],
			{ cwd: WORKSPACE, stdio: 'pipe' },
		);
	} catch (err) {
		mountedExit = err.status;
	}
	assert.equal(mountedExit, 2);
});

// ---------------------------------------------------------------- hardened evidence-store.mjs (Correction 2)

test('numerical evidence enforces immutability, complete provenance, manifest integrity, and reader stat contracts', () => {
	const root = storeRoot(repo, 'numerical-evidence-v2');
	const provenance = {
		problem: 'gallery-frozen',
		role: 'independent-reference',
		simulatorDigest: 'sim-v1',
		fixtureDigest: 'fix-v1',
		measurementDef: 'incident-luma-w1',
		platform: 'darwin-arm64-clang17',
		expectedStrata: ['pane-only', 'solid-only'],
		sampling: {
			support: 'sensor-set-v1',
			normalization: 'per-launched-root',
			ownership: 'ws1-exclusive-cut',
			rngAlgorithm: 'pcg64-dxsm',
			rngNamespace: 'gallery-2001',
			seeds: [2001, 2002, 2003, 2004, 2005, 2006, 2007, 2008],
			proposalVersion: 'aim-v1',
			budget: 20_000_000,
			replicates: 8,
		},
		components: {
			'op:pane': 'pane-hash-1',
			'op:solid': 'solid-hash-1',
		},
	};
	const makeRep = (v) => ({
		sum: v,
		positiveRoots: 100,
		maxAbsRoot: v / 50,
		absMass: v,
		sumSq: (v * v) / 80, // satisfies Cauchy-Schwarz (sum^2/100 <= sumSq <= v * v/50)
	});
	const strata = {
		'pane-only': {
			dependencies: ['op:pane'],
			replicates: [10, 10.1, 9.9, 10.05, 9.95, 10.02, 9.98, 10.01].map(makeRep),
		},
		'solid-only': {
			dependencies: ['op:solid'],
			replicates: [20, 20.2, 19.8, 20.1, 19.9, 20.04, 19.96, 20.02].map(makeRep),
		},
	};

	const saved = saveNumericalEvidence(root, { provenance, strata });
	assert.equal(saved.alreadyExists, false);
	assert.equal(loadNumericalEvidence(root, saved.key).manifest.strataIds.length, 2);

	// 1. Idempotent identical write succeeds without overwriting
	const idem = saveNumericalEvidence(root, { provenance, strata });
	assert.equal(idem.alreadyExists, true);

	// 2. Conflicting write under SAME provenance key MUST be refused with EVIDENCE_CONFLICT!
	const alteredStrata = {
		...strata,
		'pane-only': {
			dependencies: ['op:pane'],
			replicates: [11, 11.1, 10.9, 11.05, 10.95, 11.02, 10.98, 11.01].map(makeRep),
		},
	};
	assert.throws(() => saveNumericalEvidence(root, { provenance, strata: alteredStrata }), {
		code: 'EVIDENCE_CONFLICT',
	});

	// 3. Reader sufficient-statistic contract:
	//    - Requesting stored `sumSq` succeeds
	const okSumSq = replayNumericalEvidence(
		root,
		saved.key,
		provenance,
		(s) => Object.keys(s).sort(),
		{
			requiredStats: ['sum', 'positiveRoots', 'maxAbsRoot', 'absMass', 'sumSq'],
		},
	);
	assert.equal(okSumSq.allReusable, true);
	//    - Requesting missing `covariance` MUST fail closed!
	const missingCov = replayNumericalEvidence(root, saved.key, provenance, (s) => Object.keys(s), {
		requiredStats: ['sum', 'covariance'],
	});
	assert.equal(missingCov.allReusable, false);
	assert.equal(missingCov.reusedCount, 0);
	assert.ok(
		missingCov.rejectedStrata['pane-only'].some((r) => r.includes('insufficient-statistics')),
	);

	// 4. Component-level invalidation: changing op:solid keeps pane-only, rejects solid-only
	const rOp = replayNumericalEvidence(
		root,
		saved.key,
		{ ...provenance, components: { 'op:pane': 'pane-hash-1', 'op:solid': 'solid-hash-2' } },
		(s) => Object.keys(s).sort(),
	);
	assert.deepEqual(rOp.judgement, ['pane-only']);
	assert.ok(rOp.rejectedStrata['solid-only'].includes('changed: component:op:solid'));

	// 5. Missing expected strata & extra undeclared strata refused
	assert.throws(
		() =>
			saveNumericalEvidence(root, {
				provenance,
				strata: { 'pane-only': strata['pane-only'] },
			}),
		/missing expected strata/,
	);

	// 6. Duplicate replicate seeds & invalid sumSq (violating Cauchy-Schwarz) refused
	assert.throws(
		() =>
			saveNumericalEvidence(root, {
				provenance: {
					...provenance,
					sampling: { ...provenance.sampling, seeds: [1, 1, 3, 4, 5, 6, 7, 8] },
				},
				strata,
			}),
		/duplicate replicate seed/,
	);
	assert.throws(
		() =>
			saveNumericalEvidence(root, {
				provenance: { ...provenance, problem: 'bad-sumsq' },
				strata: {
					...strata,
					'pane-only': {
						dependencies: ['op:pane'],
						replicates: strata['pane-only'].replicates.map((r) => ({ ...r, sumSq: 0.01 })),
					},
				},
			}),
		/Cauchy-Schwarz/,
	);

	// 7. Subtle provenance mutations (including rngAlgorithm and seeds) MUST all be refused
	for (const mutated of [
		{ ...provenance, sampling: { ...provenance.sampling, rngAlgorithm: 'mt19937' } },
		{
			...provenance,
			sampling: { ...provenance.sampling, seeds: [3001, 3002, 3003, 3004, 3005, 3006, 3007, 3008] },
		},
		{ ...provenance, sampling: { ...provenance.sampling, support: 'sensor-set-v2' } },
		{ ...provenance, sampling: { ...provenance.sampling, normalization: 'per-hit' } },
		{ ...provenance, sampling: { ...provenance.sampling, ownership: 'permissive' } },
		{ ...provenance, measurementDef: 'eye-luma-w1' },
		{ ...provenance, platform: 'linux-x64' },
	]) {
		assert.equal(checkReuseCompatibility(provenance, mutated).reusable, false);
	}

	// 8. Corrupted manifest tampering MUST be refused on load
	const manifestPath = join(saved.dir, 'manifest.json');
	const origManifest = readFileSync(manifestPath, 'utf8');
	const tampered = JSON.parse(origManifest);
	tampered.metadata = { injected: true };
	writeFileSync(manifestPath, JSON.stringify(tampered));
	assert.throws(() => loadNumericalEvidence(root, saved.key), /manifest integrity/);
	writeFileSync(manifestPath, origManifest);
});

// ---------------------------------------------------------------- atomic concurrent coord.mjs (Correction 3)

test('hardware coordinator is atomic across concurrent subprocesses, prevents oversubscription and recovers from SIGKILL', async () => {
	const root = storeRoot(repo, 'coord-atomic');
	const coordCli = join(WORKSPACE, 'tools/qualification/coord.mjs');
	const env = { ...process.env, QEI_STORE: process.env.QEI_STORE, COORD_TOTAL_CORES: '8' };

	// 1. In-process unit check: mutual exclusion & legacy lock interoperability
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

	// 2. Simultaneous competing CPU subprocesses: 6 processes each requesting 3 cores on 8-core machine (max 7 cores)
	//    At most 2 may acquire simultaneously (2 * 3 = 6 <= 7); 4 MUST fail with exit code 3 (COORD_CONFLICT)!
	const spawnWorker = (args) =>
		new Promise((resolveDone) => {
			const child = spawn(process.execPath, [coordCli, ...args], {
				cwd: repo,
				env,
				stdio: ['ignore', 'pipe', 'pipe'],
			});
			let stderr = '';
			child.stderr.on('data', (d) => {
				stderr += d.toString();
			});
			child.on('exit', (code) => resolveDone({ code, stderr }));
		});

	const results = await Promise.all(
		Array.from({ length: 6 }, (_, i) =>
			spawnWorker([
				'run',
				'--class=cpu-heavy',
				'--cores=3',
				`--owner=worker-${i}`,
				'--label=race',
				'--',
				process.execPath,
				'-e',
				'setTimeout(() => {}, 350)',
			]),
		),
	);
	const succeeded = results.filter((r) => r.code === 0).length;
	const conflicted = results.filter((r) => r.code === 3).length;
	assert.ok(succeeded >= 1 && succeeded <= 2, `oversubscription detected: ${succeeded} succeeded`);
	assert.equal(succeeded + conflicted, 6, `unexpected errors: ${JSON.stringify(results)}`);
	assert.equal(coordStatus(root, { totalCores: 8 }).reservedCores, 0);

	// 3. Simultaneous competing gpu-timing vs cpu-heavy subprocesses: strictly mutually exclusive!
	const mixedRace = await Promise.all([
		spawnWorker([
			'run',
			'--class=gpu-timing',
			'--owner=gpu-a',
			'--',
			process.execPath,
			'-e',
			'setTimeout(() => {}, 300)',
		]),
		spawnWorker([
			'run',
			'--class=cpu-heavy',
			'--cores=2',
			'--owner=cpu-a',
			'--',
			process.execPath,
			'-e',
			'setTimeout(() => {}, 300)',
		]),
		spawnWorker([
			'run',
			'--class=gpu-timing',
			'--owner=gpu-b',
			'--',
			process.execPath,
			'-e',
			'setTimeout(() => {}, 300)',
		]),
	]);
	assert.equal(
		mixedRace.filter((r) => r.code === 0).length,
		1,
		`mutual exclusion broken: ${JSON.stringify(mixedRace)}`,
	);
	assert.equal(mixedRace.filter((r) => r.code === 3).length, 2);

	// 4. Hard crash (SIGKILL) recovery: kill a live lease holder and verify safe stale reclamation!
	const holder = spawn(
		process.execPath,
		[
			coordCli,
			'run',
			'--class=gpu-timing',
			'--owner=crasher',
			'--',
			process.execPath,
			'-e',
			'setTimeout(() => {}, 5000)',
		],
		{ cwd: repo, env, stdio: 'ignore' },
	);
	// Wait until lease is actually recorded
	const deadline = Date.now() + 3000;
	while (!coordStatus(root, { totalCores: 8 }).gpuTiming.held && Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, 25));
	}
	assert.equal(coordStatus(root, { totalCores: 8 }).gpuTiming.held, true);
	// While holder is alive, another acquisition MUST fail
	assert.throws(
		() => acquireLease(root, { workloadClass: 'gpu-timing', owner: 'challenger', totalCores: 8 }),
		{ code: 'COORD_CONFLICT' },
	);
	// SIGKILL the holder process directly (leaves lock behind on disk)
	holder.kill('SIGKILL');
	await new Promise((r) => holder.on('exit', r));
	// Next coordinator call MUST safely detect dead PID, reap stale lock, and succeed!
	const recovered = acquireLease(root, {
		workloadClass: 'gpu-timing',
		owner: 'recovered',
		totalCores: 8,
	});
	recovered();
	assert.equal(coordStatus(root, { totalCores: 8 }).gpuTiming.held, false);
});
