import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import * as mounted from '../../apps/editor/tests/e2e/g4-stage-6b/witnesses.mjs';
import { acquireLease, coordStatus, machineCoordDir, preflightResources } from './coord.mjs';
import {
	checkReuseCompatibility,
	loadNumericalEvidence,
	replayNumericalEvidence,
	saveNumericalEvidence,
} from './evidence-store.mjs';
import {
	aggregateMissingOutcome,
	evaluateMechanismChecks,
	extractMechanismCounters,
	formatMechanismExerciseReport,
	formatPlanReport,
	MECHANISM_CLAIM_BOUNDARY,
	orderIndependentStages,
	phaseTimingsFromRuns,
	planExperiment,
	resolveMissingSelection,
	selectByMechanism,
	validateExperimentManifest,
	validateMechanismChecks,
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
const previousCoordDir = process.env.BISKIQ_COORD_DIR;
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
	process.env.BISKIQ_COORD_DIR = join(repo, '.git', 'coord-eff-test');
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
	if (previousCoordDir === undefined) delete process.env.BISKIQ_COORD_DIR;
	else process.env.BISKIQ_COORD_DIR = previousCoordDir;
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

	// 4. Coverage-reducing selectors and unverified KEEP artifacts MUST downgrade gpu-photons to diagnostic
	const photonsScript = join(
		WORKSPACE,
		'apps/editor/tests/e2e/g4-stage-6b/gpu-photons/photons.mjs',
	);
	const runPhotonsPlan = (extraEnv) =>
		execFileSync(process.execPath, [photonsScript], {
			cwd: WORKSPACE,
			env: { ...process.env, PLAN: '1', ...extraEnv },
			encoding: 'utf8',
			stdio: 'pipe',
		});

	const worldsPlan = runPhotonsPlan({ WORLDS: 'gallery' });
	assert.match(worldsPlan, /tier: diagnostic/);
	assert.match(worldsPlan, /restricted WORLDS=gallery/);
	assert.match(worldsPlan, /omitted parts\s*:/);

	const keepPlan = runPhotonsPlan({ KEEP: join(repo, 'unverified-keep') });
	assert.match(keepPlan, /tier: diagnostic/);
	assert.match(keepPlan, /unverified KEEP artifact directory/);

	const kindsPlan = runPhotonsPlan({ KINDS: 'sun' });
	assert.match(kindsPlan, /tier: diagnostic/);
	assert.match(kindsPlan, /restricted KINDS=sun/);

	const rootsPlan = runPhotonsPlan({ ROOTS: '64' });
	assert.match(rootsPlan, /tier: diagnostic/);
	assert.match(rootsPlan, /override ROOTS=64/);

	const groupsPhotonsPlan = runPhotonsPlan({ GROUPS: '8' });
	assert.match(groupsPhotonsPlan, /tier: diagnostic/);
	assert.match(groupsPhotonsPlan, /override GROUPS=8/);

	// 5. Coverage/limit overrides and lock bypasses MUST downgrade gpu-parity to diagnostic
	const parityScript = join(WORKSPACE, 'apps/editor/tests/e2e/g4-stage-6b/gpu-parity/parity.mjs');
	const groupsParityPlan = execFileSync(process.execPath, [parityScript, '--plan'], {
		cwd: WORKSPACE,
		env: { ...process.env, GROUPS: '8' },
		encoding: 'utf8',
		stdio: 'pipe',
	});
	assert.match(groupsParityPlan, /tier: diagnostic/);
	assert.match(groupsParityPlan, /override GROUPS=8/);

	const noLockParityPlan = execFileSync(process.execPath, [parityScript, '--plan', '--no-lock'], {
		cwd: WORKSPACE,
		env: { ...process.env },
		encoding: 'utf8',
		stdio: 'pipe',
	});
	assert.match(noLockParityPlan, /tier: diagnostic/);
	assert.match(noLockParityPlan, /gpu-timing lock bypassed/);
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
	const makeRep = (v, idx) => ({
		replicateIndex: idx,
		seed: provenance.sampling.seeds[idx],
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
						replicates: strata['pane-only'].replicates.map((r) => ({ ...r, sumSq: 0.5 })),
					},
				},
			}),
		/Cauchy-Schwarz/,
	);

	// 7. Subtle provenance mutations (including unexpected top-level fields) MUST all be refused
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
		{ ...provenance, wavelengthGrid: '12-band' },
		{ ...provenance, extraSemanticFlag: true },
	]) {
		assert.equal(checkReuseCompatibility(provenance, mutated).reusable, false);
	}
	// Unexpected top-level field present in stored provenance but changed/removed in current MUST also refuse
	const provWithExtra = { ...provenance, problem: 'with-extra-top', spectralGrid: '8-band' };
	const savedExtra = saveNumericalEvidence(root, { provenance: provWithExtra, strata });
	const replayedChangedExtra = replayNumericalEvidence(
		root,
		savedExtra.key,
		{ ...provWithExtra, spectralGrid: '12-band' },
		() => true,
	);
	assert.equal(replayedChangedExtra.allReusable, false);
	assert.ok(replayedChangedExtra.rejectedStrata['pane-only'].includes('changed: spectralGrid'));
	const provWithoutExtra = { ...provWithExtra };
	delete provWithoutExtra.spectralGrid;
	assert.equal(checkReuseCompatibility(provWithExtra, provWithoutExtra).reusable, false);

	// 8. Impossible signed statistics and inconsistent second moments MUST be rejected
	const makeSingleStratumProv = (problem) => ({
		...provenance,
		problem,
		expectedStrata: ['s0'],
		components: { 'op:pane': 'pane-hash-1' },
	});
	const rep8 = (rep) =>
		provenance.sampling.seeds.map((seed, idx) => ({
			replicateIndex: idx,
			seed,
			...rep,
		}));
	const badStatCases = [
		// Positive absMass with maxAbsRoot === 0 (signed-only loophole)
		[
			'zero-max-abs',
			{ sum: -10, absMass: 10, positiveRoots: 0, maxAbsRoot: 0 },
			/positive absMass.*maxAbsRoot=0/,
		],
		// maxAbsRoot larger than both positiveMass (5) and negativeMass (5)
		[
			'max-gt-sides',
			{ sum: 0, absMass: 10, positiveRoots: 5, negativeRoots: 5, maxAbsRoot: 8 },
			/max\(positiveMass, negativeMass\) >= maxAbsRoot/,
		],
		// Negative mass present while positiveRoots already exhausts launchedRoots
		[
			'neg-no-capacity',
			{ sum: 0, absMass: 10, positiveRoots: 5, launchedRoots: 5, maxAbsRoot: 5 },
			/zero remaining launchedRoots capacity/,
		],
		// sumSq < maxAbsRoot^2 (signed)
		[
			'sumsq-below-max2',
			{ sum: 0, absMass: 10, positiveRoots: 2, negativeRoots: 2, maxAbsRoot: 5, sumSq: 20 },
			/sumSq >= maxAbsRoot\^2/,
		],
		// sumSq > Schur-convex greedy-packing upper bound (A=1.5, M=1 => max sumSq = 1.25 < 1.4 < A*M=1.5)
		[
			'sumsq-above-greedy',
			{ sum: 1.5, absMass: 1.5, positiveRoots: 2, negativeRoots: 0, maxAbsRoot: 1.0, sumSq: 1.4 },
			/violates upper bound sumSq/,
		],
		// Signed Cauchy-Schwarz violation: A+=6 (P=2 -> min 18), A-=4 (N=2 -> min 8) => min 26, got 25
		[
			'sumsq-signed-cs',
			{ sum: 2, absMass: 10, positiveRoots: 2, negativeRoots: 2, maxAbsRoot: 4, sumSq: 25 },
			/Cauchy-Schwarz second-moment/,
		],
	];
	for (const [label, badRep, pattern] of badStatCases) {
		assert.throws(
			() =>
				saveNumericalEvidence(root, {
					provenance: makeSingleStratumProv(`bad-${label}`),
					strata: { s0: { dependencies: ['op:pane'], replicates: rep8(badRep) } },
				}),
			pattern,
			`expected rejection for ${label}`,
		);
	}

	// 9. Equal legitimate stochastic observations MUST be accepted (no value-based false rejection),
	//    while duplicate/mismatched explicit replicate identity MUST be rejected!
	const equalObsProv = makeSingleStratumProv('equal-legit-stochastic');
	const equalLegitReplicates = equalObsProv.sampling.seeds.map((seed, idx) => ({
		replicateIndex: idx,
		seed,
		sum: 1.0,
		absMass: 1.0,
		positiveRoots: 1,
		negativeRoots: 0,
		maxAbsRoot: 1.0,
		sumSq: 1.0,
	}));
	const savedEqual = saveNumericalEvidence(root, {
		provenance: equalObsProv,
		strata: { s0: { dependencies: ['op:pane'], replicates: equalLegitReplicates } },
	});
	assert.equal(savedEqual.alreadyExists, false);
	const replayedEqual = replayNumericalEvidence(root, savedEqual.key, equalObsProv, (s) =>
		s.s0.replicates.map((r) => r.sum),
	);
	assert.equal(replayedEqual.allReusable, true);
	assert.deepEqual(replayedEqual.judgement, [1, 1, 1, 1, 1, 1, 1, 1]);

	// Duplicate replicateIndex MUST be rejected
	assert.throws(
		() =>
			saveNumericalEvidence(root, {
				provenance: makeSingleStratumProv('dup-rep-idx'),
				strata: {
					s0: {
						dependencies: ['op:pane'],
						replicates: equalLegitReplicates.map((r, i) => ({
							...r,
							replicateIndex: i === 1 ? 0 : i,
						})),
					},
				},
			}),
		/duplicate replicate index/,
	);
	// Mismatched replicate seed MUST be rejected
	assert.throws(
		() =>
			saveNumericalEvidence(root, {
				provenance: makeSingleStratumProv('bad-rep-seed'),
				strata: {
					s0: {
						dependencies: ['op:pane'],
						replicates: equalLegitReplicates.map((r, i) => ({
							...r,
							seed: i === 0 ? equalObsProv.sampling.seeds[1] : r.seed,
						})),
					},
				},
			}),
		/duplicate replicate seed|does not match provenance/,
	);

	// Omitting BOTH replicateIndex/batch AND seed from ALL stochastic replicates MUST be rejected!
	assert.throws(
		() =>
			saveNumericalEvidence(root, {
				provenance: makeSingleStratumProv('omit-both-id-seed'),
				strata: {
					s0: {
						dependencies: ['op:pane'],
						replicates: equalLegitReplicates.map(
							({ replicateIndex: _i, seed: _s, ...rest }) => rest,
						),
					},
				},
			}),
		/lacks valid explicit replicateIndex\/batch/,
	);
	// Omitting ONLY seed from all stochastic replicates MUST be rejected!
	assert.throws(
		() =>
			saveNumericalEvidence(root, {
				provenance: makeSingleStratumProv('omit-only-seed'),
				strata: {
					s0: {
						dependencies: ['op:pane'],
						replicates: equalLegitReplicates.map(({ seed: _s, ...rest }) => rest),
					},
				},
			}),
		/lacks a valid explicit seed binding/,
	);
	// Omitting ONLY replicateIndex/batch from all stochastic replicates MUST be rejected!
	assert.throws(
		() =>
			saveNumericalEvidence(root, {
				provenance: makeSingleStratumProv('omit-only-index'),
				strata: {
					s0: {
						dependencies: ['op:pane'],
						replicates: equalLegitReplicates.map(({ replicateIndex: _i, ...rest }) => rest),
					},
				},
			}),
		/lacks valid explicit replicateIndex\/batch/,
	);

	// 10. Corrupted manifest tampering MUST be refused on load
	const manifestPath = join(saved.dir, 'manifest.json');
	const origManifest = readFileSync(manifestPath, 'utf8');
	const tampered = JSON.parse(origManifest);
	tampered.metadata = { injected: true };
	writeFileSync(manifestPath, JSON.stringify(tampered));
	assert.throws(() => loadNumericalEvidence(root, saved.key), /manifest integrity/);
	writeFileSync(manifestPath, origManifest);
});

// ---------------------------------------------------------------- atomic concurrent coord.mjs (Correction 3)

test('hardware coordinator is machine-scoped across QEI_STORE, protects surviving children, and fails closed on corrupt state', async () => {
	const root = storeRoot(repo, 'coord-atomic');
	const coordCli = join(WORKSPACE, 'tools/qualification/coord.mjs');
	const sharedCoordDir = mkdtempSync(join(tmpdir(), 'qei-coord-shared-'));
	const storeA = mkdtempSync(join(tmpdir(), 'qei-store-a-'));
	const storeB = mkdtempSync(join(tmpdir(), 'qei-store-b-'));
	try {
		// 0. Default machineCoordDir() is identical regardless of QEI_STORE
		const savedEnvCoord = process.env.BISKIQ_COORD_DIR;
		const savedEnvStore = process.env.QEI_STORE;
		delete process.env.BISKIQ_COORD_DIR;
		process.env.QEI_STORE = storeA;
		const dirWithA = machineCoordDir();
		process.env.QEI_STORE = storeB;
		const dirWithB = machineCoordDir();
		if (savedEnvCoord === undefined) delete process.env.BISKIQ_COORD_DIR;
		else process.env.BISKIQ_COORD_DIR = savedEnvCoord;
		if (savedEnvStore === undefined) delete process.env.QEI_STORE;
		else process.env.QEI_STORE = savedEnvStore;
		assert.equal(dirWithA, dirWithB);
		assert.ok(!dirWithA.startsWith(storeA) && !dirWithA.startsWith(storeB));

		const envBase = {
			...process.env,
			BISKIQ_COORD_DIR: sharedCoordDir,
			COORD_TOTAL_CORES: '8',
		};
		const envStoreA = { ...envBase, QEI_STORE: storeA };
		const envStoreB = { ...envBase, QEI_STORE: storeB };

		// 1. In-process unit check: mutual exclusion & legacy lock interoperability
		const gpu = acquireLease(root, {
			workloadClass: 'gpu-timing',
			owner: 'mounted',
			totalCores: 8,
			coordDir: sharedCoordDir,
		});
		assert.equal(
			preflightResources(root, {
				workloadClass: 'cpu-heavy',
				cores: 2,
				totalCores: 8,
				coordDir: sharedCoordDir,
			}).ok,
			false,
		);
		assert.throws(
			() =>
				acquireLease(root, {
					workloadClass: 'cpu-heavy',
					cores: 1,
					owner: 'cp05',
					totalCores: 8,
					coordDir: sharedCoordDir,
				}),
			{ code: 'COORD_CONFLICT' },
		);
		const prevCoord = process.env.BISKIQ_COORD_DIR;
		process.env.BISKIQ_COORD_DIR = sharedCoordDir;
		try {
			assert.throws(() => acquireHostLock(root, { owner: 'other' }), { code: 'QEI_LOCKED' });
		} finally {
			if (prevCoord === undefined) delete process.env.BISKIQ_COORD_DIR;
			else process.env.BISKIQ_COORD_DIR = prevCoord;
		}
		gpu();

		// 2. Cross-QEI_STORE machine-level mutual exclusion: two independently isolated stores on the same
		//    machine MUST respect each other's reservations!
		const spawnWorker = (args, customEnv = envStoreA) =>
			new Promise((resolveDone) => {
				const child = spawn(process.execPath, [coordCli, ...args], {
					cwd: repo,
					env: customEnv,
					stdio: ['ignore', 'pipe', 'pipe'],
				});
				let stderr = '';
				child.stderr.on('data', (d) => {
					stderr += d.toString();
				});
				child.on('exit', (code) => resolveDone({ code, stderr }));
			});

		const crossStoreRace = await Promise.all([
			spawnWorker(
				[
					'run',
					'--class=gpu-timing',
					'--owner=store-a-gpu',
					'--',
					process.execPath,
					'-e',
					'setTimeout(() => {}, 300)',
				],
				envStoreA,
			),
			spawnWorker(
				[
					'run',
					'--class=gpu-timing',
					'--owner=store-b-gpu',
					'--',
					process.execPath,
					'-e',
					'setTimeout(() => {}, 300)',
				],
				envStoreB,
			),
			spawnWorker(
				[
					'run',
					'--class=cpu-heavy',
					'--cores=2',
					'--owner=store-b-cpu',
					'--',
					process.execPath,
					'-e',
					'setTimeout(() => {}, 300)',
				],
				envStoreB,
			),
		]);
		assert.equal(
			crossStoreRace.filter((r) => r.code === 0).length,
			1,
			`cross-QEI_STORE isolation failed: ${JSON.stringify(crossStoreRace)}`,
		);
		assert.equal(crossStoreRace.filter((r) => r.code === 3).length, 2);

		// 3. Simultaneous competing CPU subprocesses across different QEI_STOREs: 6 processes x 3 cores on 8-core host (max 7)
		const results = await Promise.all(
			Array.from({ length: 6 }, (_, i) =>
				spawnWorker(
					[
						'run',
						'--class=cpu-heavy',
						'--cores=3',
						`--owner=worker-${i}`,
						'--label=race',
						'--',
						process.execPath,
						'-e',
						'setTimeout(() => {}, 350)',
					],
					i % 2 === 0 ? envStoreA : envStoreB,
				),
			),
		);
		const succeeded = results.filter((r) => r.code === 0).length;
		const conflicted = results.filter((r) => r.code === 3).length;
		assert.ok(
			succeeded >= 1 && succeeded <= 2,
			`oversubscription detected: ${succeeded} succeeded`,
		);
		assert.equal(succeeded + conflicted, 6, `unexpected errors: ${JSON.stringify(results)}`);
		assert.equal(coordStatus(root, { totalCores: 8, coordDir: sharedCoordDir }).reservedCores, 0);

		// 4. Coordinator SIGKILLed while child workload survives: MUST NOT prematurely reclaim lease!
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
				'setTimeout(() => {}, 4000)',
			],
			{ cwd: repo, env: envStoreA, stdio: 'ignore' },
		);
		const deadline = Date.now() + 3000;
		let statusDuring = coordStatus(root, { totalCores: 8, coordDir: sharedCoordDir });
		while (
			(!statusDuring.gpuTiming.held || !statusDuring.gpuTiming.holder?.childPid) &&
			Date.now() < deadline
		) {
			await new Promise((r) => setTimeout(r, 25));
			statusDuring = coordStatus(root, { totalCores: 8, coordDir: sharedCoordDir });
		}
		const survivingChildPid = statusDuring.gpuTiming.holder?.childPid;
		assert.ok(Number.isInteger(survivingChildPid) && survivingChildPid > 0);
		// SIGKILL the coordinator wrapper while its detached child workload continues running
		holder.kill('SIGKILL');
		await new Promise((r) => holder.on('exit', r));
		// Child is still alive -> lease MUST remain held and refuse premature reclamation!
		try {
			assert.equal(
				coordStatus(root, { totalCores: 8, coordDir: sharedCoordDir }).gpuTiming.held,
				true,
			);
			assert.throws(
				() =>
					acquireLease(root, {
						workloadClass: 'gpu-timing',
						owner: 'premature-reclaimer',
						totalCores: 8,
						coordDir: sharedCoordDir,
					}),
				{ code: 'COORD_CONFLICT' },
			);
		} finally {
			// Now terminate the surviving child workload
			try {
				process.kill(survivingChildPid, 'SIGKILL');
			} catch {
				/* already exited */
			}
		}
		// Wait briefly for kernel to reap killed child PID
		const reapDeadline = Date.now() + 2000;
		while (Date.now() < reapDeadline) {
			try {
				process.kill(survivingChildPid, 0);
				await new Promise((r) => setTimeout(r, 20));
			} catch {
				break;
			}
		}
		// Once BOTH coordinator AND child workload are dead, reclamation MUST succeed cleanly!
		const recovered = acquireLease(root, {
			workloadClass: 'gpu-timing',
			owner: 'recovered',
			totalCores: 8,
			coordDir: sharedCoordDir,
		});
		recovered();
		assert.equal(
			coordStatus(root, { totalCores: 8, coordDir: sharedCoordDir }).gpuTiming.held,
			false,
		);

		// 4b. Immediate child exits normally (code 0) while a process-group descendant survives:
		//     Reservation MUST stay held until the entire attached process group has exited!
		const gcMarkerFile = join(sharedCoordDir, 'grandchild-pid.txt');
		const parentChildExitCode = new Promise((resolveDone) => {
			const wrapper = spawn(
				process.execPath,
				[
					coordCli,
					'run',
					'--class=gpu-timing',
					'--owner=pgid-parent',
					'--',
					process.execPath,
					'-e',
					`const { spawn } = require('node:child_process');
					 const { writeFileSync } = require('node:fs');
					 const gc = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 700)'], { stdio: 'ignore' });
					 gc.unref();
					 writeFileSync(${JSON.stringify(gcMarkerFile)}, JSON.stringify({ childPid: process.pid, gcPid: gc.pid }));
					 process.exit(0);`,
				],
				{ cwd: repo, env: envStoreA, stdio: 'ignore' },
			);
			wrapper.on('exit', (code) => resolveDone(code));
		});
		// Wait until child has written the grandchild PID and itself exited normally
		const gcDeadline = Date.now() + 3000;
		while (Date.now() < gcDeadline) {
			try {
				const raw = readFileSync(gcMarkerFile, 'utf8');
				if (raw.includes('gcPid')) break;
			} catch {
				/* waiting */
			}
			await new Promise((r) => setTimeout(r, 20));
		}
		const { childPid: exitedChildPid, gcPid } = JSON.parse(readFileSync(gcMarkerFile, 'utf8'));
		// Wait until immediate child PID is confirmed exited
		const childExitDeadline = Date.now() + 2000;
		while (Date.now() < childExitDeadline) {
			try {
				process.kill(exitedChildPid, 0);
				await new Promise((r) => setTimeout(r, 20));
			} catch {
				break;
			}
		}
		// Grandchild in the attached process group is still alive -> lease MUST remain held!
		assert.doesNotThrow(() => process.kill(gcPid, 0), 'expected surviving grandchild');
		assert.equal(
			coordStatus(root, { totalCores: 8, coordDir: sharedCoordDir }).gpuTiming.held,
			true,
		);
		assert.throws(
			() =>
				acquireLease(root, {
					workloadClass: 'gpu-timing',
					owner: 'intruder-during-grandchild',
					totalCores: 8,
					coordDir: sharedCoordDir,
				}),
			{ code: 'COORD_CONFLICT' },
		);
		// Wait for grandchild to finish naturally; coordinator must then release & exit 0
		assert.equal(await parentChildExitCode, 0);
		assert.equal(
			coordStatus(root, { totalCores: 8, coordDir: sharedCoordDir }).gpuTiming.held,
			false,
		);

		// Direct release() also refuses to drop lease while attached process group has a live member
		const directRelease = acquireLease(root, {
			workloadClass: 'cpu-heavy',
			cores: 2,
			owner: 'direct-pgid',
			totalCores: 8,
			coordDir: sharedCoordDir,
		});
		const bgProc = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 2500)'], {
			detached: true,
			stdio: 'ignore',
		});
		directRelease.attachChild(bgProc.pid, { childPgid: bgProc.pid });
		try {
			const early = directRelease();
			assert.equal(early.released, false);
			assert.equal(coordStatus(root, { totalCores: 8, coordDir: sharedCoordDir }).reservedCores, 2);
		} finally {
			try {
				process.kill(-bgProc.pid, 'SIGKILL');
			} catch {
				/* already exited */
			}
			await new Promise((r) => bgProc.on('exit', r));
		}
		assert.equal(directRelease().released, true);
		assert.equal(coordStatus(root, { totalCores: 8, coordDir: sharedCoordDir }).reservedCores, 0);

		// 5. Unreadable / corrupted / malformed individual lease records MUST fail closed without reclamation!
		const statePath = join(sharedCoordDir, 'coord-state.json');
		writeFileSync(statePath, '{corrupted-json');
		const corruptStatus = coordStatus(root, { totalCores: 8, coordDir: sharedCoordDir });
		assert.ok(corruptStatus.unreadableState);
		assert.equal(corruptStatus.gpuTiming.held, true);
		assert.equal(corruptStatus.availableCores, 0);
		assert.equal(
			preflightResources(root, {
				workloadClass: 'cpu-heavy',
				cores: 1,
				totalCores: 8,
				coordDir: sharedCoordDir,
			}).ok,
			false,
		);
		assert.throws(
			() =>
				acquireLease(root, {
					workloadClass: 'gpu-timing',
					owner: 'a',
					totalCores: 8,
					coordDir: sharedCoordDir,
				}),
			{ code: 'COORD_STATE_UNREADABLE' },
		);
		assert.throws(
			() =>
				acquireLease(root, {
					workloadClass: 'cpu-heavy',
					cores: 1,
					owner: 'b',
					totalCores: 8,
					coordDir: sharedCoordDir,
				}),
			{ code: 'COORD_STATE_UNREADABLE' },
		);
		// Corrupted file must NOT have been silently overwritten
		assert.equal(readFileSync(statePath, 'utf8'), '{corrupted-json');

		// Malformed schema and individual malformed lease records (missing/bad PID, cores, owner, host, leaseId, at)
		const validCpuLease = {
			leaseId: 'lease-1',
			workloadClass: 'cpu-heavy',
			cores: 2,
			owner: 'agent-a',
			label: 'test',
			pid: 999999,
			host: coordStatus(root, { totalCores: 8, coordDir: sharedCoordDir }).host,
			at: new Date().toISOString(),
		};
		const validGpuLease = {
			leaseId: 'lease-gpu',
			workloadClass: 'gpu-timing',
			owner: 'agent-g',
			label: 'test',
			pid: 999999,
			host: validCpuLease.host,
			at: new Date().toISOString(),
		};
		const malformedStates = [
			['wrong-format', { format: 'wrong/99', gpuTiming: null, cpuHeavy: [] }],
			[
				'gpu-missing-pid',
				{ format: 'biskiq-coord/2', gpuTiming: { ...validGpuLease, pid: undefined }, cpuHeavy: [] },
			],
			[
				'gpu-string-pid',
				{ format: 'biskiq-coord/2', gpuTiming: { ...validGpuLease, pid: '1234' }, cpuHeavy: [] },
			],
			[
				'gpu-missing-owner',
				{ format: 'biskiq-coord/2', gpuTiming: { ...validGpuLease, owner: '' }, cpuHeavy: [] },
			],
			[
				'gpu-missing-host',
				{ format: 'biskiq-coord/2', gpuTiming: { ...validGpuLease, host: '' }, cpuHeavy: [] },
			],
			[
				'gpu-missing-leaseId',
				{ format: 'biskiq-coord/2', gpuTiming: { ...validGpuLease, leaseId: '' }, cpuHeavy: [] },
			],
			[
				'gpu-bad-childPid',
				{ format: 'biskiq-coord/2', gpuTiming: { ...validGpuLease, childPid: -5 }, cpuHeavy: [] },
			],
			[
				'cpu-missing-cores',
				{
					format: 'biskiq-coord/2',
					gpuTiming: null,
					cpuHeavy: [{ ...validCpuLease, cores: undefined }],
				},
			],
			[
				'cpu-zero-cores',
				{ format: 'biskiq-coord/2', gpuTiming: null, cpuHeavy: [{ ...validCpuLease, cores: 0 }] },
			],
			[
				'cpu-bad-pid',
				{ format: 'biskiq-coord/2', gpuTiming: null, cpuHeavy: [{ ...validCpuLease, pid: -1 }] },
			],
			[
				'cpu-missing-at',
				{
					format: 'biskiq-coord/2',
					gpuTiming: null,
					cpuHeavy: [{ ...validCpuLease, at: 'not-a-date' }],
				},
			],
			[
				'cpu-wrong-class',
				{
					format: 'biskiq-coord/2',
					gpuTiming: null,
					cpuHeavy: [{ ...validCpuLease, workloadClass: 'gpu-timing' }],
				},
			],
		];
		for (const [label, badState] of malformedStates) {
			const serialized = JSON.stringify(badState);
			writeFileSync(statePath, serialized);
			assert.throws(
				() =>
					acquireLease(root, {
						workloadClass: 'cpu-heavy',
						cores: 1,
						owner: 'probe',
						totalCores: 8,
						coordDir: sharedCoordDir,
					}),
				{ code: 'COORD_STATE_UNREADABLE' },
				`expected fail-closed refusal for malformed state "${label}"`,
			);
			// Malformed lease record MUST NOT be reaped or overwritten
			assert.equal(readFileSync(statePath, 'utf8'), serialized, `state "${label}" was mutated`);
		}

		// Malformed heavy-qualification.lock (missing PID or owner) MUST also fail closed in both coord.mjs and qei.mjs
		writeFileSync(
			statePath,
			JSON.stringify({ format: 'biskiq-coord/2', gpuTiming: null, cpuHeavy: [] }),
		);
		const heavyLockPath = join(sharedCoordDir, 'heavy-qualification.lock');
		const badHeavy = JSON.stringify({
			host: validCpuLease.host,
			owner: 'x',
			at: new Date().toISOString(),
		});
		writeFileSync(heavyLockPath, badHeavy);
		assert.throws(
			() =>
				acquireLease(root, {
					workloadClass: 'gpu-timing',
					owner: 'probe-heavy',
					totalCores: 8,
					coordDir: sharedCoordDir,
				}),
			{ code: 'COORD_STATE_UNREADABLE' },
		);
		assert.equal(readFileSync(heavyLockPath, 'utf8'), badHeavy);
		const prevCoordEnv = process.env.BISKIQ_COORD_DIR;
		process.env.BISKIQ_COORD_DIR = sharedCoordDir;
		try {
			assert.throws(() => acquireHostLock(root, { owner: 'probe-qei' }), { code: 'QEI_LOCKED' });
		} finally {
			if (prevCoordEnv === undefined) delete process.env.BISKIQ_COORD_DIR;
			else process.env.BISKIQ_COORD_DIR = prevCoordEnv;
		}
		assert.equal(readFileSync(heavyLockPath, 'utf8'), badHeavy);
	} finally {
		rmSync(sharedCoordDir, { recursive: true, force: true });
		rmSync(storeA, { recursive: true, force: true });
		rmSync(storeB, { recursive: true, force: true });
	}
});

// ---------------------------------------------------------------- mechanism-exercise verification (PR #652 gap #2)

const BASE_EXPERIMENT_MANIFEST = {
	id: 'cp10-repair-probe',
	decision: 'verify incremental repair executes before commissioning 8-pair campaign',
	mechanism: 'incremental-repair',
	comparator: 'force-fresh',
	fixtureDigest: 'deadbeef01',
	budget: { replicates: 8, samplesPerReplicate: 1000, maxBudget: 4000 },
	seeds: { pilot: 101, production: 202, reference: 303 },
	tolerances: [{ id: 'edit-to-lit', tolerance: 0.05, systematicFloor: 0.001 }],
};

test('mechanism-check declaration validation rejects malformed schemas and preserves existing manifests unchanged', () => {
	// Case 6: Existing manifest without mechanismChecks continues to behave unchanged
	const legacyValid = validateExperimentManifest(BASE_EXPERIMENT_MANIFEST);
	assert.equal(legacyValid.valid, true);
	assert.deepEqual(legacyValid.mechanismCheckAssessments, []);

	const legacyEval = evaluateMechanismChecks(BASE_EXPERIMENT_MANIFEST, { anything: 0 });
	assert.equal(legacyEval.status, 'not-declared');
	assert.equal(legacyEval.exercised, null);
	assert.equal(legacyEval.stopExploratory, false);
	assert.equal(legacyEval.exploratoryAction, 'no-checks-declared');
	assert.equal(legacyEval.establishesQualification, false);
	assert.match(formatMechanismExerciseReport(legacyEval), /NOT-DECLARED/);

	// Valid minimal and rich declarations pass preflight validation
	const validManifest = {
		...BASE_EXPERIMENT_MANIFEST,
		mechanismChecks: [
			{
				id: 'repair-applied',
				observation: 'repair.sources-repaired',
				minCount: 1,
				totalObservation: 'repair.sources-evaluated',
				disjointObservations: ['repair.sources-declined'],
				exhaustiveDisjoint: true,
				description: 'At least one source repairs instead of declining',
			},
			{
				id: 'rare-sliver-hit',
				observation: 'sliver.hits',
				minCount: 1,
				mode: 'probabilistic',
				totalObservation: 'sliver.trials',
				minExposure: 500,
			},
		],
	};
	const validRes = validateExperimentManifest(validManifest);
	assert.equal(validRes.valid, true);
	assert.equal(validRes.mechanismCheckAssessments.length, 2);
	assert.equal(validRes.mechanismCheckAssessments[0].mode, 'deterministic');
	assert.equal(validRes.mechanismCheckAssessments[1].mode, 'probabilistic');

	// Malformed declarations rejected before execution
	const badCases = [
		['non-array', { id: 'x' }],
		['empty-array', []],
		['non-object-item', [null]],
		['missing-id', [{ observation: 'a', minCount: 1 }]],
		[
			'duplicate-id',
			[
				{ id: 'dup', observation: 'a', minCount: 1 },
				{ id: 'dup', observation: 'b', minCount: 1 },
			],
		],
		['blank-observation', [{ id: 'x', observation: '  ', minCount: 1 }]],
		['untrimmed-observation', [{ id: 'x', observation: ' a ', minCount: 1 }]],
		['zero-minCount', [{ id: 'x', observation: 'a', minCount: 0 }]],
		['negative-minCount', [{ id: 'x', observation: 'a', minCount: -2 }]],
		['float-minCount', [{ id: 'x', observation: 'a', minCount: 1.5 }]],
		['nan-minCount', [{ id: 'x', observation: 'a', minCount: Number.NaN }]],
		['invalid-mode', [{ id: 'x', observation: 'a', minCount: 1, mode: 'maybe' }]],
		['same-total', [{ id: 'x', observation: 'a', minCount: 1, totalObservation: 'a' }]],
		['empty-disjoint', [{ id: 'x', observation: 'a', minCount: 1, disjointObservations: [] }]],
		[
			'overlapping-disjoint',
			[
				{
					id: 'x',
					observation: 'a',
					minCount: 1,
					totalObservation: 't',
					disjointObservations: ['t'],
				},
			],
		],
		[
			'exhaustive-without-total',
			[
				{
					id: 'x',
					observation: 'a',
					minCount: 1,
					disjointObservations: ['b'],
					exhaustiveDisjoint: true,
				},
			],
		],
		[
			'self-prerequisite',
			[{ id: 'x', observation: 'a', minCount: 1, prerequisiteObservations: ['a'] }],
		],
		[
			'minExposure-on-deterministic',
			[{ id: 'x', observation: 'a', minCount: 1, totalObservation: 't', minExposure: 10 }],
		],
		[
			'minExposure-without-total',
			[{ id: 'x', observation: 'a', minCount: 1, mode: 'probabilistic', minExposure: 10 }],
		],
		[
			'minExposure-below-minCount',
			[
				{
					id: 'x',
					observation: 'a',
					minCount: 5,
					mode: 'probabilistic',
					totalObservation: 't',
					minExposure: 3,
				},
			],
		],
	];

	for (const [label, badChecks] of badCases) {
		const checkRes = validateMechanismChecks(badChecks);
		assert.equal(checkRes.valid, false, `expected invalid declaration for ${label}`);
		const manifestRes = validateExperimentManifest({
			...BASE_EXPERIMENT_MANIFEST,
			mechanismChecks: badChecks,
		});
		assert.equal(manifestRes.valid, false, `expected manifest failure for ${label}`);
	}
});

test('mechanism-exercise evaluator catches unexercised cancellation, interaction, and repair regressions and distinguishes exercised runs', () => {
	// Case 1: Forty cancellation trials all landing in allocation when provisional cancellation was requested
	const cancelManifest = {
		...BASE_EXPERIMENT_MANIFEST,
		id: 'cp09c-provisional-cancel',
		mechanismChecks: [
			{
				id: 'provisional-cancellation-window',
				observation: 'cancel.phase.base-visible',
				minCount: 1,
				totalObservation: 'cancel.trials',
				disjointObservations: ['cancel.phase.allocate', 'cancel.phase.settled'],
				exhaustiveDisjoint: true,
				description: 'Cancellation trials must hit the provisional base-visible window',
			},
		],
	};
	const allAllocate = evaluateMechanismChecks(cancelManifest, {
		'cancel.trials': 40,
		'cancel.phase.allocate': 40,
		'cancel.phase.base-visible': 0,
		'cancel.phase.settled': 0,
	});
	assert.equal(allAllocate.status, 'unexercised');
	assert.equal(allAllocate.reasonCode, 'mechanism-unexercised');
	assert.equal(allAllocate.exercised, false);
	assert.equal(allAllocate.stopExploratory, true);
	assert.equal(allAllocate.exploratoryAction, 'stop-unexercised');
	assert.equal(allAllocate.checks[0].observed, 0);
	assert.equal(allAllocate.checks[0].total, 40);
	assert.equal(allAllocate.checks[0].disjointCounts['cancel.phase.allocate'], 40);
	const cancelReport = formatMechanismExerciseReport(allAllocate);
	assert.match(cancelReport, /UNEXERCISED \(stop-unexercised\)/);
	assert.match(cancelReport, /0\/40 of cancel\.trials/);
	assert.match(cancelReport, /cancel\.phase\.allocate=40/);
	assert.match(cancelReport, /STOP/);

	// Case 2: Interaction ending before provisional publication (both prerequisite-unreached and post-interaction variants)
	const interactionManifest = {
		...BASE_EXPERIMENT_MANIFEST,
		id: 'cp09-interaction-provisional',
		mechanismChecks: [
			{
				id: 'interaction-during-provisional',
				observation: 'interaction.during-provisional',
				minCount: 1,
				totalObservation: 'interaction.bursts',
				disjointObservations: ['interaction.before-provisional'],
				prerequisiteObservations: ['provisional.published'],
				description: 'Interaction burst must overlap provisional publication',
			},
		],
	};
	const beforePubZeroPrereq = evaluateMechanismChecks(interactionManifest, {
		'provisional.published': 0,
		'interaction.bursts': 12,
		'interaction.before-provisional': 12,
		'interaction.during-provisional': 0,
	});
	assert.equal(beforePubZeroPrereq.status, 'unexercised');
	assert.equal(beforePubZeroPrereq.reasonCode, 'prerequisite-unexercised');
	assert.equal(beforePubZeroPrereq.exercised, false);
	assert.equal(beforePubZeroPrereq.stopExploratory, true);
	assert.deepEqual(beforePubZeroPrereq.checks[0].unmetPrerequisites, ['provisional.published']);
	assert.match(formatMechanismExerciseReport(beforePubZeroPrereq), /provisional\.published=0/);

	const beforePubLatePublish = evaluateMechanismChecks(interactionManifest, {
		'provisional.published': 1,
		'interaction.bursts': 12,
		'interaction.before-provisional': 12,
		'interaction.during-provisional': 0,
	});
	assert.equal(beforePubLatePublish.status, 'unexercised');
	assert.equal(beforePubLatePublish.reasonCode, 'mechanism-unexercised');
	assert.equal(beforePubLatePublish.stopExploratory, true);
	assert.equal(beforePubLatePublish.checks[0].disjointCounts['interaction.before-provisional'], 12);

	// Case 3: A repair benchmark where every source declines repair
	const repairManifest = {
		...BASE_EXPERIMENT_MANIFEST,
		id: 'cp10-incremental-repair',
		mechanismChecks: [
			{
				id: 'incremental-repair-applied',
				observation: 'repair.sources-repaired',
				minCount: 1,
				totalObservation: 'repair.sources-evaluated',
				disjointObservations: ['repair.sources-declined'],
				exhaustiveDisjoint: true,
			},
		],
	};
	const allDeclined = evaluateMechanismChecks(repairManifest, {
		'repair.sources-evaluated': 6,
		'repair.sources-repaired': 0,
		'repair.sources-declined': 6,
	});
	assert.equal(allDeclined.status, 'unexercised');
	assert.equal(allDeclined.reasonCode, 'mechanism-unexercised');
	assert.equal(allDeclined.exercised, false);
	assert.equal(allDeclined.stopExploratory, true);
	assert.equal(allDeclined.checks[0].disjointCounts['repair.sources-declined'], 6);
	assert.match(formatMechanismExerciseReport(allDeclined), /repair\.sources-declined=6/);

	// Case 4: Successful exercise of the intended mechanism (establishes relevance only, not qualification)
	const exercised = evaluateMechanismChecks(cancelManifest, {
		'cancel.trials': 40,
		'cancel.phase.allocate': 8,
		'cancel.phase.base-visible': 32,
		'cancel.phase.settled': 0,
	});
	assert.equal(exercised.status, 'exercised');
	assert.equal(exercised.reasonCode, 'mechanism-exercised');
	assert.equal(exercised.exercised, true);
	assert.equal(exercised.stopExploratory, false);
	assert.equal(exercised.exploratoryAction, 'proceed');
	assert.equal(exercised.scope, 'experimental-relevance-only');
	assert.equal(exercised.establishesQualification, false);
	assert.equal(exercised.claimBoundary, MECHANISM_CLAIM_BOUNDARY);
	const exercisedReport = formatMechanismExerciseReport(exercised);
	assert.match(exercisedReport, /EXERCISED \(proceed\)/);
	assert.match(exercisedReport, /does not establish correctness, performance, or qualification/);
});

test('missing, negative, non-finite, malformed, and contradictory evidence never produces an exercised result', () => {
	const manifest = {
		...BASE_EXPERIMENT_MANIFEST,
		mechanismChecks: [
			{
				id: 'provisional-window',
				observation: 'cancel.phase.base-visible',
				minCount: 1,
				totalObservation: 'cancel.trials',
				disjointObservations: ['cancel.phase.allocate', 'cancel.phase.settled'],
				exhaustiveDisjoint: true,
				prerequisiteObservations: ['provisional.published'],
			},
		],
	};

	// Missing evidence cases
	for (const missingObs of [
		null,
		undefined,
		{},
		{
			'cancel.trials': 40,
			'cancel.phase.allocate': 10,
			'cancel.phase.settled': 0,
			'provisional.published': 1,
		},
		{
			'cancel.phase.base-visible': 30,
			'cancel.phase.allocate': 10,
			'cancel.phase.settled': 0,
			'provisional.published': 1,
		},
		{
			'cancel.trials': 40,
			'cancel.phase.base-visible': 30,
			'cancel.phase.allocate': 10,
			'cancel.phase.settled': 0,
		},
		// Null-prototype map missing required counters must still fail as missing-evidence
		Object.create(null),
	]) {
		const res = evaluateMechanismChecks(manifest, missingObs);
		assert.equal(res.status, 'missing-evidence');
		assert.equal(res.exercised, false);
		assert.equal(res.stopExploratory, true);
		assert.equal(res.exploratoryAction, 'stop-missing-evidence');
	}

	// Malformed container & invalid numeric values
	const invalidPayloads = [
		['array', [40]],
		['string', '40'],
		['number', 40],
		[
			'custom-prototype-inherited',
			Object.create({
				'cancel.trials': 40,
				'cancel.phase.base-visible': 30,
				'cancel.phase.allocate': 10,
				'cancel.phase.settled': 0,
				'provisional.published': 1,
			}),
		],
		[
			'negative-count',
			{
				'cancel.trials': 40,
				'cancel.phase.base-visible': -1,
				'cancel.phase.allocate': 40,
				'cancel.phase.settled': 0,
				'provisional.published': 1,
			},
		],
		[
			'nan-count',
			{
				'cancel.trials': 40,
				'cancel.phase.base-visible': Number.NaN,
				'cancel.phase.allocate': 40,
				'cancel.phase.settled': 0,
				'provisional.published': 1,
			},
		],
		[
			'infinity-count',
			{
				'cancel.trials': 40,
				'cancel.phase.base-visible': Number.POSITIVE_INFINITY,
				'cancel.phase.allocate': 0,
				'cancel.phase.settled': 0,
				'provisional.published': 1,
			},
		],
		[
			'fractional-count',
			{
				'cancel.trials': 40,
				'cancel.phase.base-visible': 1.5,
				'cancel.phase.allocate': 38,
				'cancel.phase.settled': 0,
				'provisional.published': 1,
			},
		],
		[
			'string-count',
			{
				'cancel.trials': 40,
				'cancel.phase.base-visible': '30',
				'cancel.phase.allocate': 10,
				'cancel.phase.settled': 0,
				'provisional.published': 1,
			},
		],
		[
			'boolean-count',
			{
				'cancel.trials': 40,
				'cancel.phase.base-visible': true,
				'cancel.phase.allocate': 39,
				'cancel.phase.settled': 0,
				'provisional.published': 1,
			},
		],
		[
			'unsafe-integer',
			{
				'cancel.trials': Number.MAX_SAFE_INTEGER + 2,
				'cancel.phase.base-visible': 1,
				'cancel.phase.allocate': 0,
				'cancel.phase.settled': 0,
				'provisional.published': 1,
			},
		],
	];
	for (const [label, obs] of invalidPayloads) {
		const res = evaluateMechanismChecks(manifest, obs);
		assert.equal(res.status, 'invalid-evidence', `expected invalid-evidence for ${label}`);
		assert.equal(res.exercised, false, `${label} must not produce exercised`);
		assert.equal(res.stopExploratory, true);
		assert.equal(res.exploratoryAction, 'stop-invalid-evidence');
	}

	// Contradictory evidence cases
	const contradictoryPayloads = [
		[
			'observed-exceeds-total',
			{
				'cancel.trials': 40,
				'cancel.phase.base-visible': 45,
				'cancel.phase.allocate': 0,
				'cancel.phase.settled': 0,
				'provisional.published': 1,
			},
		],
		[
			'disjoint-sum-exceeds-total',
			{
				'cancel.trials': 40,
				'cancel.phase.base-visible': 15,
				'cancel.phase.allocate': 30,
				'cancel.phase.settled': 0,
				'provisional.published': 1,
			},
		],
		[
			'exhaustive-partition-shortfall',
			{
				'cancel.trials': 40,
				'cancel.phase.base-visible': 10,
				'cancel.phase.allocate': 20,
				'cancel.phase.settled': 0,
				'provisional.published': 1,
			},
		],
		[
			'positive-hit-with-zero-prerequisite',
			{
				'cancel.trials': 40,
				'cancel.phase.base-visible': 10,
				'cancel.phase.allocate': 30,
				'cancel.phase.settled': 0,
				'provisional.published': 0,
			},
		],
	];
	for (const [label, obs] of contradictoryPayloads) {
		const res = evaluateMechanismChecks(manifest, obs);
		assert.equal(res.status, 'invalid-evidence', `expected invalid-evidence for ${label}`);
		assert.equal(
			res.reasonCode,
			'contradictory-evidence',
			`expected contradictory-evidence for ${label}`,
		);
		assert.equal(res.exercised, false);
		assert.equal(res.stopExploratory, true);
	}

	// Invalid declaration passed directly to evaluator fails closed
	const badDecl = evaluateMechanismChecks([{ id: 'bad', observation: 'a', minCount: 0 }], {
		a: 10,
	});
	assert.equal(badDecl.status, 'invalid-evidence');
	assert.equal(badDecl.reasonCode, 'invalid-declaration');
	assert.equal(badDecl.exercised, false);
	assert.equal(badDecl.stopExploratory, true);
});

test('exploratory campaign stopping separates deterministic unexercised mechanisms from probabilistic repeated exposure', () => {
	// Deterministic mechanism: stop immediately after repetition 1 instead of running 8 repetitions
	const detManifest = {
		...BASE_EXPERIMENT_MANIFEST,
		mechanismChecks: [
			{
				id: 'deterministic-repair',
				observation: 'repair.sources-repaired',
				minCount: 1,
				mode: 'deterministic',
				totalObservation: 'repair.sources-evaluated',
			},
		],
	};
	let detExecuted = 0;
	for (let rep = 1; rep <= 8; rep += 1) {
		detExecuted += 1;
		const evalRes = evaluateMechanismChecks(detManifest, {
			'repair.sources-evaluated': 6 * rep,
			'repair.sources-repaired': 0,
		});
		if (evalRes.stopExploratory) break;
	}
	assert.equal(
		detExecuted,
		1,
		'deterministic unexercised mechanism must halt after first diagnostic rep',
	);

	// Deterministic below-min-count also stops exploratory campaign
	const detPartial = evaluateMechanismChecks(
		[{ id: 'det-min5', observation: 'hits', minCount: 5, mode: 'deterministic' }],
		{ hits: 2 },
	);
	assert.equal(detPartial.status, 'unexercised');
	assert.equal(detPartial.reasonCode, 'below-min-count');
	assert.equal(detPartial.checks[0].shortfall, 3);
	assert.equal(detPartial.stopExploratory, true);

	// Probabilistic event: repeated exposure is allowed until exercised or minExposure reached
	const probManifest = {
		...BASE_EXPERIMENT_MANIFEST,
		id: 'cp14-rare-sliver',
		mechanismChecks: [
			{
				id: 'rare-sliver-hit',
				observation: 'sliver.hits',
				minCount: 1,
				mode: 'probabilistic',
				totalObservation: 'sliver.trials',
				minExposure: 1000,
			},
		],
	};
	const repOutcomes = [
		{ trials: 250, hits: 0 },
		{ trials: 250, hits: 0 },
		{ trials: 250, hits: 1 },
		{ trials: 250, hits: 1 },
	];
	let cumTrials = 0;
	let cumHits = 0;
	let probExecuted = 0;
	let reachedExercised = false;
	for (const r of repOutcomes) {
		probExecuted += 1;
		cumTrials += r.trials;
		cumHits += r.hits;
		const res = evaluateMechanismChecks(probManifest, {
			'sliver.trials': cumTrials,
			'sliver.hits': cumHits,
		});
		if (probExecuted < 3) {
			assert.equal(res.status, 'unexercised');
			assert.equal(res.stopExploratory, false);
			assert.equal(res.exploratoryAction, 'continue-exposure');
		}
		if (res.status === 'exercised') {
			reachedExercised = true;
			break;
		}
		if (res.stopExploratory) break;
	}
	assert.equal(
		probExecuted,
		3,
		'probabilistic check should continue through rep 3 until exercised',
	);
	assert.equal(reachedExercised, true);

	// Probabilistic event stops once minExposure is exhausted without reaching minCount
	const probExhausted = evaluateMechanismChecks(probManifest, {
		'sliver.trials': 1000,
		'sliver.hits': 0,
	});
	assert.equal(probExhausted.status, 'unexercised');
	assert.equal(probExhausted.stopExploratory, true);
	assert.equal(probExhausted.exploratoryAction, 'stop-exposure-exhausted');
	assert.match(formatMechanismExerciseReport(probExhausted), /exposure floor reached/i);

	// Probabilistic event with zero trials executed still stops (zero exposure)
	const probZeroExposure = evaluateMechanismChecks(probManifest, {
		'sliver.trials': 0,
		'sliver.hits': 0,
	});
	assert.equal(probZeroExposure.status, 'unexercised');
	assert.equal(probZeroExposure.reasonCode, 'zero-exposure');
	assert.equal(probZeroExposure.stopExploratory, true);

	// Probabilistic check without minExposure allows continued exposure
	const probUnbounded = evaluateMechanismChecks(
		[{ id: 'rare-no-cap', observation: 'sliver.hits', minCount: 1, mode: 'probabilistic' }],
		{ 'sliver.hits': 0 },
	);
	assert.equal(probUnbounded.status, 'unexercised');
	assert.equal(probUnbounded.stopExploratory, false);
	assert.equal(probUnbounded.exploratoryAction, 'continue-exposure');

	// Mixed multi-check aggregation: highest severity wins and any deterministic unexercised check stops campaign
	const mixedUnexercised = evaluateMechanismChecks(
		[
			{ id: 'c-ok', observation: 'ok', minCount: 1 },
			{ id: 'c-prob', observation: 'rare', minCount: 1, mode: 'probabilistic' },
			{ id: 'c-det', observation: 'det', minCount: 1, mode: 'deterministic' },
		],
		{ ok: 5, rare: 0, det: 0 },
	);
	assert.equal(mixedUnexercised.status, 'unexercised');
	assert.equal(mixedUnexercised.stopExploratory, true);
	assert.equal(mixedUnexercised.exploratoryAction, 'stop-unexercised');

	const mixedSeverity = evaluateMechanismChecks(
		[
			{ id: 'c-ok', observation: 'ok', minCount: 1 },
			{ id: 'c-miss', observation: 'missingKey', minCount: 1 },
			{ id: 'c-bad', observation: 'badKey', minCount: 1 },
		],
		{ ok: 3, badKey: -4 },
	);
	assert.equal(mixedSeverity.status, 'invalid-evidence');
	assert.equal(mixedSeverity.exercised, false);
	assert.equal(mixedSeverity.stopExploratory, true);
	assert.equal(mixedSeverity.exploratoryAction, 'stop-invalid-evidence');
	assert.deepEqual(mixedSeverity.counts, {
		exercised: 1,
		unexercised: 0,
		missingEvidence: 1,
		invalidEvidence: 1,
	});
});

test('end-to-end QEI integration: preflight CLI evaluates gzipped createRun checkpoints without altering formal witness gates', async () => {
	const e2eProgramme = {
		PROGRAMME: 'cp10-mechanism-e2e',
		PHASES: [{ id: 'repair-probe', effect: 'read', requires: [] }],
		WITNESSES: [
			{
				id: 'cp10.repair-smoke',
				owner: 'CP10',
				lane: 'diagnostic',
				context: 'independent',
				phases: ['repair-probe'],
				evaluate(obs, gate) {
					gate('probe-completed', () => [
						need(obs.row?.completed, 'missing') === true,
						'completed',
					]);
				},
			},
		],
	};
	const spec = {
		groups: { src: ['src'] },
		environment: { platform: 'cpu-fixture' },
		config: { scenario: 'cp10-repair-e2e' },
	};

	const manifestPath = join(repo, 'cp10-e2e-manifest.json');
	const repairManifest = {
		...BASE_EXPERIMENT_MANIFEST,
		id: 'cp10-repair-e2e',
		mechanismChecks: [
			{
				id: 'incremental-repair-applied',
				observation: 'repair.sources-repaired',
				minCount: 1,
				totalObservation: 'repair.sources-evaluated',
				disjointObservations: ['repair.sources-declined'],
				exhaustiveDisjoint: true,
			},
		],
	};
	writeFileSync(manifestPath, JSON.stringify(repairManifest));

	// Diagnostic Run 1: Completes cleanly, witness gate passes, but ALL 6 sources declined repair
	let obs1 = { row: { completed: false }, mechanismCounters: null };
	const run1 = createRun({
		repo,
		programme: e2eProgramme,
		selected: ['cp10.repair-smoke'],
		spec,
		observe: () => obs1,
		tierRequest: 'diagnostic',
		label: 'all-declined',
	});
	await run1.phase('repair-probe', async () => {
		obs1 = {
			row: { completed: true },
			mechanismCounters: {
				'repair.sources-evaluated': 6,
				'repair.sources-repaired': 0,
				'repair.sources-declined': 6,
			},
		};
	});
	const finished1 = run1.finish();
	assert.equal(finished1.status, 'complete');
	// Formal witness gate passed — proving why mechanism verification is needed!
	assert.equal(finished1.witnesses[0].verdict, 'pass');
	const checkpoint1 = join(run1.dir, finished1.witnesses[0].checkpoint);

	// CLI against gzipped QEI checkpoint catches unexercised mechanism and exits 1
	let exit1 = 0;
	let stdout1 = '';
	try {
		execFileSync(
			process.execPath,
			[
				join(WORKSPACE, 'tools/qualification/preflight.mjs'),
				`--manifest=${manifestPath}`,
				`--observations=${checkpoint1}`,
				'--json',
			],
			{ encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
		);
	} catch (err) {
		exit1 = err.status;
		stdout1 = err.stdout;
	}
	assert.equal(exit1, 1);
	const parsed1 = JSON.parse(stdout1);
	assert.equal(parsed1.valid, true);
	assert.equal(parsed1.mechanismExercise.status, 'unexercised');
	assert.equal(parsed1.mechanismExercise.stopExploratory, true);
	assert.equal(parsed1.mechanismExercise.exploratoryAction, 'stop-unexercised');
	assert.equal(parsed1.mechanismExercise.checks[0].disjointCounts['repair.sources-declined'], 6);

	// Diagnostic Run 2: 4 of 6 sources repaired -> exercised (exits 0, relevance-only scope)
	let obs2 = { row: { completed: false }, mechanismCounters: null };
	const run2 = createRun({
		repo,
		programme: e2eProgramme,
		selected: ['cp10.repair-smoke'],
		spec,
		observe: () => obs2,
		tierRequest: 'diagnostic',
		label: 'repair-exercised',
	});
	await run2.phase('repair-probe', async () => {
		obs2 = {
			row: { completed: true },
			mechanismCounters: {
				'repair.sources-evaluated': 6,
				'repair.sources-repaired': 4,
				'repair.sources-declined': 2,
			},
		};
	});
	const finished2 = run2.finish();
	const checkpoint2 = join(run2.dir, finished2.witnesses[0].checkpoint);

	const out2Json = execFileSync(
		process.execPath,
		[
			join(WORKSPACE, 'tools/qualification/preflight.mjs'),
			`--manifest=${manifestPath}`,
			`--observations=${checkpoint2}`,
			'--json',
		],
		{ encoding: 'utf8' },
	);
	const parsed2 = JSON.parse(out2Json);
	assert.equal(parsed2.valid, true);
	assert.equal(parsed2.mechanismExercise.status, 'exercised');
	assert.equal(parsed2.mechanismExercise.stopExploratory, false);
	assert.equal(parsed2.mechanismExercise.establishesQualification, false);
	assert.equal(parsed2.mechanismExercise.scope, 'experimental-relevance-only');

	// Human-readable CLI output also includes actionable status and relevance boundary
	const out2Human = execFileSync(
		process.execPath,
		[
			join(WORKSPACE, 'tools/qualification/preflight.mjs'),
			`--manifest=${manifestPath}`,
			`--observations=${checkpoint2}`,
		],
		{ encoding: 'utf8' },
	);
	assert.match(out2Human, /EXERCISED \(proceed\)/);
	assert.match(out2Human, /4\/6 of repair\.sources-evaluated/);
	assert.match(out2Human, /does not establish correctness, performance, or qualification/);

	// Legacy manifest without mechanismChecks passes CLI unchanged with --observations
	const legacyPath = join(repo, 'legacy-e2e-manifest.json');
	writeFileSync(legacyPath, JSON.stringify(BASE_EXPERIMENT_MANIFEST));
	const legacyOut = execFileSync(
		process.execPath,
		[
			join(WORKSPACE, 'tools/qualification/preflight.mjs'),
			`--manifest=${legacyPath}`,
			`--observations=${checkpoint1}`,
			'--json',
		],
		{ encoding: 'utf8' },
	);
	assert.equal(JSON.parse(legacyOut).mechanismExercise.status, 'not-declared');

	// Unreadable --observations path fails closed with exit 1
	let missingFileExit = 0;
	let missingFileOut = '';
	try {
		execFileSync(
			process.execPath,
			[
				join(WORKSPACE, 'tools/qualification/preflight.mjs'),
				`--manifest=${manifestPath}`,
				`--observations=${join(repo, 'does-not-exist.json')}`,
				'--json',
			],
			{ encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
		);
	} catch (err) {
		missingFileExit = err.status;
		missingFileOut = err.stdout;
	}
	assert.equal(missingFileExit, 1);
	assert.equal(JSON.parse(missingFileOut).mechanismExercise.reasonCode, 'unreadable-observations');

	// extractMechanismCounters unwraps QEI checkpoints and passes flat maps through unchanged
	assert.deepEqual(extractMechanismCounters({ row: {}, mechanismCounters: { a: 1 } }), { a: 1 });
	assert.deepEqual(extractMechanismCounters({ a: 1 }), { a: 1 });
});

test('hardening regressions: malformed checkpoint envelopes, unknown declaration fields, non-plain containers, and CLI continue-exposure semantics', () => {
	const runPreflightCli = (manifestObj, obsObj) => {
		const mPath = join(repo, `hardening-manifest-${Math.random().toString(36).slice(2)}.json`);
		const oPath = join(repo, `hardening-obs-${Math.random().toString(36).slice(2)}.json`);
		writeFileSync(mPath, JSON.stringify(manifestObj));
		writeFileSync(oPath, JSON.stringify(obsObj));
		try {
			const stdout = execFileSync(
				process.execPath,
				[
					join(WORKSPACE, 'tools/qualification/preflight.mjs'),
					`--manifest=${mPath}`,
					`--observations=${oPath}`,
					'--json',
				],
				{ encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
			);
			return { exitCode: 0, payload: JSON.parse(stdout) };
		} catch (err) {
			return { exitCode: err.status, payload: JSON.parse(err.stdout) };
		}
	};

	const hitsManifest = {
		...BASE_EXPERIMENT_MANIFEST,
		id: 'hits-hardening-check',
		// Unrelated top-level manifest fields MUST remain compatible
		checkpoint: 'CP10',
		owner: 'A4',
		mechanismChecks: [{ id: 'hits-check', observation: 'hits', minCount: 1 }],
	};
	assert.equal(validateExperimentManifest(hitsManifest).valid, true);

	// P1a: Exact reproduced malformed checkpoint envelope MUST fail closed (never fall through to outer hits=1)
	const malformedEnvelope = { row: { completed: true }, mechanismCounters: 0, hits: 1 };
	const extractedMalformed = evaluateMechanismChecks(
		hitsManifest,
		extractMechanismCounters(malformedEnvelope),
	);
	assert.equal(extractedMalformed.status, 'invalid-evidence');
	assert.equal(extractedMalformed.reasonCode, 'malformed-observations');
	assert.equal(extractedMalformed.exercised, false);
	assert.equal(extractedMalformed.stopExploratory, true);

	// Passing raw envelope directly to evaluateMechanismChecks also fails closed
	const directEnvelope = evaluateMechanismChecks(hitsManifest, malformedEnvelope);
	assert.equal(directEnvelope.status, 'invalid-evidence');
	assert.equal(directEnvelope.reasonCode, 'malformed-observations');
	assert.equal(directEnvelope.exercised, false);

	const directValidEnvelope = evaluateMechanismChecks(hitsManifest, {
		row: { completed: true },
		mechanismCounters: { hits: 1 },
		hits: 1,
	});
	assert.equal(directValidEnvelope.status, 'invalid-evidence');
	assert.equal(directValidEnvelope.exercised, false);

	// Real CLI against exact reproduced malformed checkpoint exits 1 with invalid-evidence
	const cliMalformed = runPreflightCli(hitsManifest, malformedEnvelope);
	assert.equal(cliMalformed.exitCode, 1);
	assert.equal(cliMalformed.payload.valid, true);
	assert.equal(cliMalformed.payload.mechanismExercise.status, 'invalid-evidence');
	assert.equal(cliMalformed.payload.mechanismExercise.exercised, false);
	assert.equal(cliMalformed.payload.mechanismExercise.stopExploratory, true);

	// Outer properties on checkpoint envelopes cannot satisfy declared checks
	const cliOuterOnly = runPreflightCli(hitsManifest, {
		row: { completed: true },
		mechanismCounters: {},
		hits: 1,
	});
	assert.equal(cliOuterOnly.exitCode, 1);
	assert.equal(cliOuterOnly.payload.mechanismExercise.status, 'missing-evidence');

	const cliNullCounters = runPreflightCli(hitsManifest, {
		row: { completed: true },
		mechanismCounters: null,
		hits: 1,
	});
	assert.equal(cliNullCounters.exitCode, 1);
	assert.equal(cliNullCounters.payload.mechanismExercise.status, 'missing-evidence');

	const cliZeroInnerOuterOne = runPreflightCli(hitsManifest, {
		row: { completed: true },
		mechanismCounters: { hits: 0 },
		hits: 1,
	});
	assert.equal(cliZeroInnerOuterOne.exitCode, 1);
	assert.equal(cliZeroInnerOuterOne.payload.mechanismExercise.status, 'unexercised');

	// Valid envelope uses inner mechanismCounters only (ignores outer hits=999)
	const cliValidEnvelope = runPreflightCli(hitsManifest, {
		row: { completed: true },
		mechanismCounters: { hits: 1 },
		hits: 999,
	});
	assert.equal(cliValidEnvelope.exitCode, 0);
	assert.equal(cliValidEnvelope.payload.mechanismExercise.status, 'exercised');
	assert.equal(cliValidEnvelope.payload.mechanismExercise.checks[0].observed, 1);

	// Nested envelope & checkpoint missing mechanismCounters (nested row object) fail closed
	const cliNestedEnvelope = runPreflightCli(hitsManifest, {
		mechanismCounters: { mechanismCounters: { hits: 1 } },
	});
	assert.equal(cliNestedEnvelope.exitCode, 1);
	assert.equal(cliNestedEnvelope.payload.mechanismExercise.status, 'invalid-evidence');

	const cliMissingEnvelopeField = runPreflightCli(hitsManifest, {
		row: { completed: true },
		hits: 1,
	});
	assert.equal(cliMissingEnvelopeField.exitCode, 1);
	assert.equal(cliMissingEnvelopeField.payload.mechanismExercise.status, 'invalid-evidence');

	// Legitimate flat counter map works via both programmatic API and CLI
	const cliFlat = runPreflightCli(hitsManifest, { hits: 1, unrelatedCounter: 0 });
	assert.equal(cliFlat.exitCode, 0);
	assert.equal(cliFlat.payload.mechanismExercise.status, 'exercised');

	// Reserved envelope key cannot be declared as an observation counter name
	for (const badReserved of [
		[{ id: 'r1', observation: 'mechanismCounters', minCount: 1 }],
		[{ id: 'r2', observation: 'hits', minCount: 1, totalObservation: 'mechanismCounters' }],
		[{ id: 'r3', observation: 'hits', minCount: 1, disjointObservations: ['mechanismCounters'] }],
		[
			{
				id: 'r4',
				observation: 'hits',
				minCount: 1,
				prerequisiteObservations: ['mechanismCounters'],
			},
		],
	]) {
		assert.equal(validateMechanismChecks(badReserved).valid, false);
	}

	// P1b: Unknown declaration fields (exact reproduced typos) are rejected before execution & in CLI
	const typoTotalManifest = {
		...BASE_EXPERIMENT_MANIFEST,
		mechanismChecks: [{ id: 'c1', observation: 'hits', minCount: 1, totalObservations: 'trials' }],
	};
	const typoPrereqManifest = {
		...BASE_EXPERIMENT_MANIFEST,
		mechanismChecks: [
			{
				id: 'c2',
				observation: 'hits',
				minCount: 1,
				prerequisiteObservation: ['provisional.published'],
			},
		],
	};
	for (const typoManifest of [typoTotalManifest, typoPrereqManifest]) {
		assert.equal(validateExperimentManifest(typoManifest).valid, false);
		const evalTypo = evaluateMechanismChecks(typoManifest, {
			hits: 10,
			trials: 1,
			'provisional.published': 0,
		});
		assert.equal(evalTypo.status, 'invalid-evidence');
		assert.equal(evalTypo.reasonCode, 'invalid-declaration');
		assert.equal(evalTypo.exercised, false);

		const cliTypo = runPreflightCli(typoManifest, { hits: 10 });
		assert.equal(cliTypo.exitCode, 1);
		assert.equal(cliTypo.payload.valid, false);
		assert.equal(cliTypo.payload.mechanismExercise.reasonCode, 'invalid-declaration');
	}

	// P2a: Unintended containers (Date, TypedArrays, Map, Set, RegExp, custom class) rejected;
	// ordinary objects and null-prototype counter maps preserved
	class CustomContainer {}
	const unintendedContainers = [
		['Date', Object.assign(new Date(), { hits: 1 })],
		['Uint32Array', Object.assign(new Uint32Array(2), { hits: 1 })],
		['Int32Array', Object.assign(new Int32Array(2), { hits: 1 })],
		['Map', Object.assign(new Map(), { hits: 1 })],
		['Set', Object.assign(new Set(), { hits: 1 })],
		['RegExp', Object.assign(/hits/, { hits: 1 })],
		['CustomClass', Object.assign(new CustomContainer(), { hits: 1 })],
	];
	for (const [label, container] of unintendedContainers) {
		const res = evaluateMechanismChecks(hitsManifest, container);
		assert.equal(res.status, 'invalid-evidence', `expected invalid-evidence for ${label}`);
		assert.equal(res.reasonCode, 'malformed-observations', `expected malformed for ${label}`);
		assert.equal(res.exercised, false, `${label} must never produce exercised`);
		assert.equal(res.stopExploratory, true);
	}

	const nullProtoCounters = Object.assign(Object.create(null), { hits: 2 });
	const nullProtoRes = evaluateMechanismChecks(hitsManifest, nullProtoCounters);
	assert.equal(nullProtoRes.status, 'exercised');
	assert.equal(nullProtoRes.exercised, true);

	// P2b: CLI semantics for probabilistic continue-exposure vs missing/invalid evidence & invalid manifest
	const probManifest = {
		...BASE_EXPERIMENT_MANIFEST,
		id: 'cp14-cli-prob-runner',
		mechanismChecks: [
			{
				id: 'rare-sliver',
				observation: 'sliver.hits',
				minCount: 1,
				mode: 'probabilistic',
				totalObservation: 'sliver.trials',
				minExposure: 500,
			},
		],
	};

	// Rep 1: unexercised probabilistic run -> CLI exits 1, valid=true, stopExploratory=false, continue-exposure
	const probRep1 = runPreflightCli(probManifest, { 'sliver.trials': 200, 'sliver.hits': 0 });
	assert.equal(probRep1.exitCode, 1);
	assert.equal(probRep1.payload.valid, true);
	assert.equal(probRep1.payload.mechanismExercise.status, 'unexercised');
	assert.equal(probRep1.payload.mechanismExercise.stopExploratory, false);
	assert.equal(probRep1.payload.mechanismExercise.exploratoryAction, 'continue-exposure');

	// Missing or invalid evidence exits 1 with stopExploratory=true (never continuable!)
	const probMissing = runPreflightCli(probManifest, { 'sliver.trials': 200 });
	assert.equal(probMissing.exitCode, 1);
	assert.equal(probMissing.payload.mechanismExercise.status, 'missing-evidence');
	assert.equal(probMissing.payload.mechanismExercise.stopExploratory, true);

	// Invalid manifest (seed collision) exits 1 with valid=false even if observations say continue-exposure
	const badSeedProb = runPreflightCli(
		{ ...probManifest, seeds: { pilot: 101, production: 101 } },
		{ 'sliver.trials': 200, 'sliver.hits': 0 },
	);
	assert.equal(badSeedProb.exitCode, 1);
	assert.equal(badSeedProb.payload.valid, false);

	// Rep 2: exercised -> CLI exits 0, valid=true, status=exercised, proceed
	const probRep2 = runPreflightCli(probManifest, { 'sliver.trials': 400, 'sliver.hits': 1 });
	assert.equal(probRep2.exitCode, 0);
	assert.equal(probRep2.payload.valid, true);
	assert.equal(probRep2.payload.mechanismExercise.status, 'exercised');
	assert.equal(probRep2.payload.mechanismExercise.exploratoryAction, 'proceed');
});

test('preflight CLI rejects unknown, duplicate, and malformed flags with exit code 2 while preserving manifest-only mode', () => {
	const cliPath = join(WORKSPACE, 'tools/qualification/preflight.mjs');
	const mPath = join(repo, 'cli-args-manifest.json');
	const mPath2 = join(repo, 'cli-args-manifest-2.json');
	const oZeroPath = join(repo, 'cli-args-zero-hits.json');
	const oHitPath = join(repo, 'cli-args-hit.json');

	const manifest = {
		...BASE_EXPERIMENT_MANIFEST,
		id: 'cli-args-check',
		mechanismChecks: [{ id: 'hits-check', observation: 'hits', minCount: 1 }],
	};
	writeFileSync(mPath, JSON.stringify(manifest));
	writeFileSync(mPath2, JSON.stringify(manifest));
	writeFileSync(oZeroPath, JSON.stringify({ hits: 0 }));
	writeFileSync(oHitPath, JSON.stringify({ hits: 1 }));

	const invokeCli = (args) => {
		try {
			const stdout = execFileSync(process.execPath, [cliPath, ...args], {
				encoding: 'utf8',
				stdio: ['pipe', 'pipe', 'pipe'],
			});
			return { exitCode: 0, stdout, stderr: '' };
		} catch (err) {
			return { exitCode: err.status, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
		}
	};

	// Legitimate manifest-only validation continues to exit 0
	const manifestOnly = invokeCli([`--manifest=${mPath}`]);
	assert.equal(manifestOnly.exitCode, 0);
	assert.match(manifestOnly.stdout, /VALID/);

	const manifestOnlyJson = invokeCli([`--manifest=${mPath}`, '--json']);
	assert.equal(manifestOnlyJson.exitCode, 0);
	assert.equal(JSON.parse(manifestOnlyJson.stdout).valid, true);

	// Correct --observations with zero hits exits 1
	const zeroHits = invokeCli([`--manifest=${mPath}`, `--observations=${oZeroPath}`]);
	assert.equal(zeroHits.exitCode, 1);
	assert.match(zeroHits.stdout, /UNEXERCISED/);

	// Reproduced typo --observation= (singular) MUST exit 2 rather than silently exiting 0
	const typoObs = invokeCli([`--manifest=${mPath}`, `--observation=${oZeroPath}`]);
	assert.equal(typoObs.exitCode, 2);
	assert.match(typoObs.stderr, /unknown flag "--observation"/);
	assert.match(typoObs.stderr, /usage:/);

	// Unknown, duplicate conflicting, and malformed argument forms all exit 2
	const invalidInvocations = [
		['missing-manifest', []],
		['unknown-flag', [`--manifest=${mPath}`, '--unknown=1']],
		['duplicate-manifest', [`--manifest=${mPath}`, `--manifest=${mPath2}`]],
		[
			'duplicate-observations',
			[`--manifest=${mPath}`, `--observations=${oZeroPath}`, `--observations=${oHitPath}`],
		],
		['duplicate-json', [`--manifest=${mPath}`, '--json', '--json']],
		['empty-manifest', ['--manifest=']],
		['bare-manifest', ['--manifest', mPath]],
		['empty-observations', [`--manifest=${mPath}`, '--observations=']],
		['bare-observations', [`--manifest=${mPath}`, '--observations']],
		['json-with-value', [`--manifest=${mPath}`, '--json=false']],
		['stray-positional', [`--manifest=${mPath}`, oZeroPath]],
		['short-flag', [`--manifest=${mPath}`, '-j']],
		['bare-double-dash', [`--manifest=${mPath}`, '--']],
	];
	for (const [label, args] of invalidInvocations) {
		const res = invokeCli(args);
		assert.equal(res.exitCode, 2, `expected exit code 2 for ${label} (got ${res.exitCode})`);
		assert.match(res.stderr, /usage:/, `expected usage line on stderr for ${label}`);
	}
});
