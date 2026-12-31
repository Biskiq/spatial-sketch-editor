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
