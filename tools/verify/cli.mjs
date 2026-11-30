#!/usr/bin/env node
/**
 * The `verify` control plane.
 *
 * PR2 ships `plan|explain|run` plus the receipt, admission and shadow tooling
 * the merge gate consumes. `audit` belongs to PR3 and is declared reserved
 * rather than silently narrowed. Local results never write trusted receipts.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { runAdmitted } from '../admission/vitest.mjs';
import { SUITES } from '../harness/suites.mjs';
import { account } from './accounting.mjs';
import { aggregateParts } from './admission.mjs';
import { digest, isTestPath } from './canonical.mjs';
import { commitIsPresent, fetchCommit, mainBlobs, verifierForRef } from './context.mjs';
import { laneOfSuite, suiteComputation, suiteProjection } from './computations.mjs';
import { committedManifest, loadManifest, validateManifest } from './manifest.mjs';
import { changedPaths, explainPlan, planDelta } from './planner.mjs';
import { sealDiscovery } from './discovery.mjs';
import { partRecord } from './records.mjs';
import { decideFastReuse, compareReuse, shadowRecord } from './reuse.mjs';
import {
	committedEntries,
	resolveRevision,
	runnerInfo,
	treeDigest,
	verifierAt,
	verifierDigest,
	worktreeEntries,
	projectedTreeDigest,
} from './snapshot.mjs';
import { LocalStore } from './store.mjs';

const ROOT = process.cwd();

function argument(name) {
	const index = process.argv.indexOf(name);
	return index < 0 ? undefined : process.argv[index + 1];
}

function has(name) {
	return process.argv.includes(name);
}

function fail(message, code = 2) {
	console.error(`verify: ${message}`);
	process.exit(code);
}

function readJson(path) {
	return JSON.parse(readFileSync(path, 'utf8'));
}

function writeJson(path, value) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function git(...args) {
	return execFileSync('git', args, {
		cwd: ROOT,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
	});
}

function cohortSet() {
	try {
		const source = readFileSync(
			join(ROOT, 'apps/editor/tests/helpers/isolation-cohort.ts'),
			'utf8',
		);
		return new Set(
			[...source.matchAll(/'(tests\/[^']+\.test\.ts)'/g)].map((match) => `apps/editor/${match[1]}`),
		);
	} catch {
		return new Set();
	}
}

function context({ worktree = false, revision = 'HEAD' } = {}) {
	const head = resolveRevision(ROOT, revision);
	const entries = worktree ? worktreeEntries(ROOT) : committedEntries(ROOT, revision).entries;
	let manifest;
	if (worktree) manifest = loadManifest(ROOT);
	else {
		try {
			manifest = committedManifest(ROOT, head);
		} catch {
			// Before the first commit of the manifest, local planning works on the
			// working tree. Admission never uses this digest.
			manifest = loadManifest(ROOT);
			manifest.workingBlob = createHash('sha256')
				.update(readFileSync(join(ROOT, manifest.path)))
				.digest('hex');
		}
	}
	const testPaths = entries.filter((entry) => isTestPath(entry.path)).map((entry) => entry.path);
	validateManifest(manifest, { testPaths, cohort: cohortSet() });
	return { head, entries, manifest, testPaths, cohort: cohortSet() };
}

function currentVerifier(entries, manifest) {
	return verifierDigest({ entries, manifest });
}

function policy() {
	const ref = process.env.VERIFY_POLICY_REF ?? 'origin/main';
	return verifierForRef(ROOT, ref);
}

function eventDelta() {
	const name = process.env.GITHUB_EVENT_NAME;
	const head = process.env.GITHUB_SHA;
	if (!name || !head) return { base: null, head };
	const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
	if (name === 'merge_group') return { base: event.merge_group.base_sha, head };
	if (name === 'pull_request') return { base: event.pull_request.base.sha, head };
	return { base: null, head };
}

function producerFromEnv(head) {
	const env = process.env;
	return {
		repository: env.GITHUB_REPOSITORY ?? 'local/repository',
		workflow: env.GITHUB_WORKFLOW ?? 'Merge gate',
		workflowPath: '.github/workflows/merge-gate.yml',
		event: env.GITHUB_EVENT_NAME ?? 'local',
		runId: env.GITHUB_RUN_ID ? Number(env.GITHUB_RUN_ID) : null,
		attempt: env.GITHUB_RUN_ATTEMPT ? Number(env.GITHUB_RUN_ATTEMPT) : 1,
		job: env.GITHUB_JOB ?? null,
		headSha: env.GITHUB_SHA ?? head,
		headRepository: env.GITHUB_REPOSITORY ?? null,
		headBranch: env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || null,
		runner: runnerInfo(),
	};
}

function worktreeChangeList() {
	const fields = git('status', '--porcelain', '-z', '--untracked-files=all')
		.split('\0')
		.filter(Boolean);
	const changes = [];
	for (let index = 0; index < fields.length; ) {
		const record = fields[index];
		const status = record.slice(0, 2);
		const path = record.slice(3);
		if (status.startsWith('R')) {
			changes.push({ status: 'R', path: fields[index + 2] ?? path, from: path });
			index += 3;
			continue;
		}
		const code = status.includes('D') ? 'D' : status.includes('A') || status === '??' ? 'A' : 'M';
		changes.push({ status: code, path });
		index += 1;
	}
	return changes.sort((a, b) => a.path.localeCompare(b.path));
}

function planFor({ base = null, head = null, worktree = false, purpose = 'integration' } = {}) {
	const ctx = context({ worktree, revision: head ?? 'HEAD' });
	const delta = (base ?? head) ? { base, head: head ?? ctx.head } : eventDelta();
	const changed =
		worktree && !delta.base
			? worktreeChangeList()
			: delta.base
				? changedPaths(ROOT, delta.base, delta.head)
				: [];
	return {
		ctx,
		plan: planDelta({
			root: ROOT,
			manifest: ctx.manifest,
			base: delta.base,
			head: delta.head ?? ctx.head,
			changed,
			worktree,
			testPaths: ctx.testPaths,
			cohort: ctx.cohort,
			purpose,
			mainBlobs: mainBlobs(ROOT, ctx.manifest),
			treeEntries: ctx.entries,
		}),
		delta,
	};
}

function printPlan(plan) {
	const files = Object.values(plan.suites).reduce((sum, suite) => sum + suite.files.length, 0);
	console.log(
		`plan: ${plan.full ? 'FULL' : 'selected'} ${plan.obligations.length} obligations, ` +
			`${files} vitest files, ${Object.keys(plan.suites).length} suites`,
	);
	for (const fallback of plan.fallbacks) {
		console.log(
			`  fallback ${fallback.code}${fallback.path ? `: ${fallback.path}` : ''} — ${fallback.reason}`,
		);
	}
	for (const [suite, value] of Object.entries(plan.suites)) {
		console.log(`  ${suite}: ${value.files.length} files`);
	}
}

async function commandPlan() {
	const base = argument('--base') ?? null;
	const head = argument('--head') ?? null;
	const { plan } = planFor({ base, head, purpose: has('--shadow') ? 'shadow' : 'integration' });
	const output = argument('--out');
	if (output) writeJson(output, plan);
	if (has('--json')) console.log(JSON.stringify(plan, null, 2));
	else printPlan(plan);
	if (has('--strict') && plan.full) fail('the plan fell back to Full', 1);
}

function commandExplain() {
	const id = process.argv[3];
	if (!id) fail('explain needs an obligation id or changed path');
	const base = argument('--base') ?? null;
	const head = argument('--head') ?? null;
	const { plan } = planFor({ base, head });
	const value = explainPlan(plan, id);
	if (!value) fail(`nothing explains ${id}`, 1);
	console.log(JSON.stringify(value, null, 2));
}

function commandManifestCheck() {
	const ctx = context({ worktree: has('--worktree') });
	const result = validateManifest(ctx.manifest, {
		testPaths: ctx.testPaths,
		cohort: ctx.cohort,
	});
	console.log(
		`manifest: ${ctx.manifest.obligations.length} obligations, ${result.testCount} owned test files, ` +
			`${ctx.manifest.suites.length} suites, policy epoch ${ctx.manifest.policyEpoch}`,
	);
	const suites = new Set(ctx.manifest.suites.map((suite) => suite.name));
	for (const suite of SUITES) if (!suites.has(suite.name)) fail(`suite ${suite.name} is unmapped`);
	console.log(`manifest: every harness suite is mapped`);
}

function inventoryFromManifest(manifest) {
	if (manifest.kind === 'vitest') {
		return {
			kind: 'cases',
			files: manifest.files.map((file) => ({ path: file.path, cases: file.cases })),
			counts: manifest.counts,
			skipped: manifest.skipped,
			todo: manifest.todo,
		};
	}
	if (manifest.kind === 'tap') {
		return {
			kind: 'tap',
			files: manifest.files.map((file) => ({ path: file.path, cases: [] })),
			counts: manifest.counts,
			tap: manifest.tap,
			exitCode: manifest.exitCode,
		};
	}
	return {
		kind: 'command',
		files: [],
		counts: manifest.counts,
		exitCode: manifest.exitCode,
	};
}

function outcomeFromManifest(manifest) {
	const inventory = inventoryFromManifest(manifest);
	const ok =
		manifest.kind === 'command'
			? manifest.exitCode === 0
			: manifest.kind === 'tap'
				? manifest.exitCode === 0 &&
					manifest.tap?.parsed === true &&
					manifest.tap.fail === 0 &&
					manifest.tap.cancelled === 0 &&
					manifest.tap.skipped === 0 &&
					manifest.tap.todo === 0 &&
					manifest.tap.tests > 0 &&
					manifest.tap.pass === manifest.tap.tests
				: manifest.counts.failed === 0 &&
					manifest.counts.skipped === 0 &&
					manifest.counts.todo === 0 &&
					manifest.counts.cases > 0;
	const cases =
		inventory.kind === 'cases'
			? inventory.files
					.flatMap((file) => file.cases.map((test) => [test.id, test.status]))
					.sort(([a], [b]) => a.localeCompare(b))
			: null;
	return {
		ok,
		digest: digest({
			ok,
			kind: inventory.kind,
			cases,
			counts: inventory.counts,
			tap: inventory.tap,
			exitCode: inventory.exitCode,
		}),
	};
}

function commandSeal() {
	const evidence = argument('--evidence') ?? '.harness/evidence';
	const ctx = context({ revision: process.env.GITHUB_SHA ?? 'HEAD' });
	const verifier = currentVerifier(ctx.entries, ctx.manifest);
	const producer = producerFromEnv(ctx.head);
	const inputs = mainBlobs(ROOT, ctx.manifest);
	const store = process.env.VERIFY_LOCAL_STORE === '1' ? new LocalStore(ROOT) : null;
	const parts = [];
	const errors = [];
	for (const name of readdirSync(evidence)
		.filter((entry) => entry.endsWith('.manifest.json'))
		.sort()) {
		const manifest = readJson(join(evidence, name));
		const suite = manifest.suite;
		if (!ctx.manifest.suites.some((entry) => entry.name === suite)) {
			errors.push(`${name} names an unmapped suite ${suite}`);
			continue;
		}
		const inventory = inventoryFromManifest(manifest);
		const outcome = outcomeFromManifest(manifest);
		const computation = suiteComputation({
			entries: ctx.entries,
			manifest: ctx.manifest,
			verifier,
			suite,
			env: process.env,
			mainBlobs: inputs,
			runner: runnerInfo(),
		});
		const part = partRecord({
			computation,
			producer,
			verifier: { digest: verifier.digest, policyEpoch: verifier.policyEpoch },
			suite,
			shard: manifest.shard ?? process.env.MATRIX_SHARD ?? null,
			inventory,
			outcome,
			payloadDigest: digest({ inventory, outcome }),
		});
		writeJson(join(evidence, `${name.replace(/\.manifest\.json$/, '')}.receipt-part.json`), part);
		parts.push(part);
		if (store) store.putPart(part);
	}
	const bySuite = new Map();
	for (const part of parts) {
		const key = `${part.suite}\0${part.computationId}`;
		if (!bySuite.has(key)) bySuite.set(key, []);
		bySuite.get(key).push(part);
	}
	for (const [key, group] of bySuite) {
		const [suite] = key.split('\0');
		const composed = aggregateParts(group, {
			suite,
			computation: group[0].computation,
			producer: group[0].producer,
			verifier: group[0].verifier,
		});
		if (composed.error) {
			errors.push(`${suite}: ${composed.error}`);
			continue;
		}
		writeJson(
			join(evidence, `receipt.${composed.receipt.computation.id.slice(0, 12)}.json`),
			composed.receipt,
		);
		if (store) store.putReceipt(composed.receipt);
	}
	console.log(`seal: ${parts.length} receipt parts, ${bySuite.size} suite receipts`);
	for (const error of errors) console.error(`seal: ${error}`);
	if (errors.length > 0) process.exitCode = 1;
}

function commandDiscoverySeal() {
	const evidence = argument('--evidence') ?? '.harness/evidence';
	const ctx = context({ revision: process.env.GITHUB_SHA ?? 'HEAD' });
	const verifier = currentVerifier(ctx.entries, ctx.manifest);
	writeJson(join(evidence, 'snapshot.json'), {
		schemaVersion: 1,
		kind: 'snapshot',
		head: ctx.head,
		tree: treeDigest(ctx.entries),
		projected: projectedTreeDigest(ctx.entries),
		verifier: { digest: verifier.digest, policyEpoch: verifier.policyEpoch },
	});
	const records = [];
	for (const lane of ['fast', 'arch', 'heavy', 'cohort', 'complete']) {
		const suffix = lane === 'complete' ? '' : '.cases';
		const path = join(evidence, `discover.${lane}${suffix}.json`);
		if (!existsSync(path)) continue;
		const suite = ctx.manifest.suites.find((entry) => entry.lane === lane)?.name;
		const projection = suite ? suiteProjection(ctx.manifest, suite) : null;
		const record = sealDiscovery({
			evidenceDirectory: evidence,
			lane,
			entries: ctx.entries,
			verifier,
			projection,
		});
		writeJson(join(evidence, `discovery.${lane}.receipt.json`), record);
		records.push({
			lane,
			kind: record.inventoryKind,
			identity: record.identity,
			digest: record.digest,
		});
	}
	console.log(`discovery-seal: ${records.length} identities`);
}

function _readPartsFromEvidence(evidence) {
	const parts = [];
	if (!existsSync(evidence)) return parts;
	for (const name of readdirSync(evidence).filter((entry) =>
		entry.endsWith('.receipt-part.json'),
	)) {
		try {
			const value = readJson(join(evidence, name));
			if (value?.kind === 'receipt-part') parts.push(value);
		} catch {
			// A malformed part is a miss; the caller refuses.
		}
	}
	return parts;
}

async function commandShadowReuse() {
	const evidence = argument('--evidence') ?? '.harness/evidence';
	const output = argument('--out') ?? '.harness/verify/reuse-shadow.json';
	const event = process.env.GITHUB_EVENT_NAME;
	if (event !== 'merge_group') {
		writeJson(output, shadowRecord({ decision: null, error: 'not a merge group' }));
		console.log('shadow-reuse: not a merge group; recorded a no-op');
		return;
	}
	try {
		const ctx = context({ revision: 'HEAD' });
		let current = currentVerifier(ctx.entries, ctx.manifest);
		try {
			current = policy().verifier;
		} catch {
			// Before the policy commit contains the manifest (the PR that adds it)
			// the merge-group candidate is the only available policy identity.
		}
		const groupEntries = ctx.entries;
		const groupProjected = projectedTreeDigest(groupEntries);
		const parents = git('rev-list', '--parents', '-n1', 'HEAD').trim().split(/\s+/).slice(1);
		let candidate = null;
		for (const parent of parents) {
			try {
				if (!commitIsPresent(ROOT, parent)) fetchCommit(ROOT, parent);
				const projected = projectedTreeDigest(committedEntries(ROOT, parent).entries);
				if (projected === groupProjected) candidate = parent;
			} catch {
				// A missing parent is not a reuse candidate.
			}
		}
		if (!candidate) {
			writeJson(
				output,
				shadowRecord({
					decision: {
						hit: false,
						code: 'A3',
						reason: 'no parent tree matches the group projection',
					},
				}),
			);
			console.log('shadow-reuse: tree mismatch; a fresh fast job is required');
			return;
		}
		const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
		const repository = process.env.GITHUB_REPOSITORY;
		if (!token || !repository) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required');
		const { GitHubArtifactStore } = await import('./store.mjs');
		const store = new GitHubArtifactStore({ repository, token });
		const runs = await store.findRuns({ headSha: candidate, event: 'pull_request' });
		const run = runs
			.filter((entry) => entry.conclusion === 'success' && /merge-gate/.test(entry.path ?? ''))
			.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
		if (!run) throw new Error(`no successful pull_request run for ${candidate}`);
		if (!commitIsPresent(ROOT, candidate)) fetchCommit(ROOT, candidate);
		const producerVerifier = verifierAt(ROOT, { revision: candidate }).verifier;
		const artifacts = await store.runEvidence(run.id, 'evidence-test-fast');
		const partValues = [];
		for (const artifact of artifacts) {
			for (const [name, content] of artifact.files) {
				if (!name.endsWith('.receipt-part.json')) continue;
				try {
					const part = JSON.parse(content.toString('utf8'));
					// The sealed artifact carries every lane; reuse admits only the
					// fast suite's parts.
					if (part.suite === 'npm run test:fast') partValues.push(part);
				} catch {
					// A malformed part refuses reuse.
				}
			}
		}
		const producerRun = {
			repository,
			workflowPath: run.path,
			workflowName: run.name,
			event: run.event,
			conclusion: run.conclusion,
			headRepository: run.head_repository?.full_name ?? repository,
			headBranch: run.head_branch,
			runId: run.id,
			attempt: run.run_attempt,
			headSha: run.head_sha,
			actorAuthorized: run.event === 'workflow_dispatch' ? false : null,
		};
		const decision = decideFastReuse({
			entries: groupEntries,
			manifest: ctx.manifest,
			policy: {
				repository,
				verifierDigest: current.digest,
				epoch: current.policyEpoch,
			},
			currentVerifier: current,
			producer: {
				run: producerRun,
				verifier: producerVerifier,
				receiptProducer: partValues[0]?.producer ?? null,
			},
			parts: partValues,
			evidenceDirectory: evidence,
			env: process.env,
			mainBlobs: mainBlobs(ROOT, ctx.manifest),
			runner: runnerInfo(),
		});
		let comparison = null;
		if (decision.hit) {
			const fresh = readdirSync(evidence)
				.filter((name) => /^test-fast.*\.manifest\.json$/.test(name))
				.map((name) => readJson(join(evidence, name)));
			comparison = compareReuse({ parts: partValues, freshManifests: fresh });
		}
		writeJson(output, shadowRecord({ decision, comparison }));
		console.log(
			`shadow-reuse: ${decision.hit ? 'HIT' : `MISS (${decision.code})`}` +
				(comparison ? `, comparison ${comparison.equal ? 'equal' : 'MISMATCH'}` : '') +
				` — ${decision.reason ?? 'admitted'}`,
		);
	} catch (error) {
		writeJson(output, shadowRecord({ decision: null, error: error.message }));
		console.log(`shadow-reuse: shadow error (non-blocking): ${error.message}`);
	}
}

function commandShadowCompare() {
	const planPath = argument('--plan') ?? '.harness/verify/plan.json';
	const evidence = argument('--evidence') ?? '.harness/evidence';
	const output = argument('--out') ?? '.harness/verify/plan-shadow.json';
	const plan = readJson(planPath);
	const executed = new Set();
	const executedSuites = new Set();
	for (const name of readdirSync(evidence).filter((entry) => entry.endsWith('.manifest.json'))) {
		try {
			const manifest = readJson(join(evidence, name));
			if (manifest.suite) executedSuites.add(manifest.suite);
			for (const file of manifest.files ?? []) executed.add(file.path);
		} catch {
			// A malformed manifest is recorded as no execution.
		}
	}
	const planned = new Set(Object.values(plan.suites).flatMap((suite) => suite.files));
	const plannedForExecuted = new Set(
		Object.entries(plan.suites)
			.filter(([suite]) => executedSuites.has(suite))
			.flatMap(([, suite]) => suite.files),
	);
	const missing = [...plannedForExecuted].filter((file) => !executed.has(file)).sort();
	const extra = [...executed].filter((file) => !planned.has(file)).sort();
	const unrun = Object.keys(plan.suites)
		.filter((suite) => !executedSuites.has(suite))
		.sort();
	writeJson(output, {
		schemaVersion: 1,
		kind: 'plan-shadow',
		planDigest: plan.digest,
		full: plan.full,
		planned: planned.size,
		executed: executed.size,
		missing,
		extra,
		unrun,
	});
	console.log(
		`shadow-compare: planned ${planned.size}, executed ${executed.size}, ` +
			`${missing.length} selection misses, ${extra.length} run-but-not-planned, ` +
			`${unrun.length} suites not scheduled`,
	);
}

async function commandRun() {
	const mode = argument('--mode') ?? 'fast';
	const dry = has('--dry-run');
	const base = argument('--base') ?? null;
	const head = argument('--head') ?? null;
	const { plan, ctx } = planFor({ base, head, worktree: true, purpose: 'local' });
	const allowed = new Set(
		mode === 'complete' ? ['fast', 'arch', 'heavy', 'cohort', 'tooling'] : [mode],
	);
	const selected = [];
	for (const [suite, value] of Object.entries(plan.suites)) {
		const lane = laneOfSuite(ctx.manifest, suite);
		if (!allowed.has(lane)) continue;
		selected.push({ suite, lane, files: value.files });
	}
	const population = selected.flatMap((entry) => entry.files);
	console.log(
		`verify run: ${plan.full ? 'Full fallback' : 'selected'} population, ${population.length} files` +
			`${plan.full ? ` (${plan.fallbacks.map((fallback) => fallback.code).join(',')})` : ''}`,
	);
	for (const entry of selected) console.log(`  ${entry.lane}: ${entry.files.length} files`);
	if (dry) return;
	if (population.length === 0) {
		console.log('verify run: nothing selected; no tests executed');
		return;
	}
	let status = 0;
	for (const entry of selected) {
		if (entry.files.length === 0) continue;
		const args =
			entry.lane === 'cohort'
				? ['run', '--config', 'apps/editor/vitest.cohort.config.ts', ...entry.files]
				: entry.lane === 'tooling'
					? ['run', '--config', 'apps/editor/vitest.tooling.config.ts', ...entry.files]
					: entry.lane === 'arch'
						? ['run', '--mode', 'arch', ...entry.files]
						: entry.lane === 'heavy'
							? ['run', '--mode', 'heavy', ...entry.files]
							: ['run', '--mode', 'fast', ...entry.files];
		const code = await runAdmitted(args);
		if (code !== 0) status = code;
	}
	if (status !== 0) process.exit(status);
}

function commandAccount() {
	const planPath = argument('--plan') ?? '.harness/verify/plan.json';
	const evidence = argument('--evidence') ?? '.harness/evidence';
	const output = argument('--out') ?? '.harness/verify/accounting.json';
	const plan = readJson(planPath);
	const ctx = context({ revision: 'HEAD' });
	let current = currentVerifier(ctx.entries, ctx.manifest);
	try {
		current = policy().verifier;
	} catch {
		// The merge-group candidate is the policy identity before its manifest
		// has landed on the policy ref.
	}
	const receipts = [];
	if (existsSync(evidence)) {
		for (const name of readdirSync(evidence).filter((entry) =>
			/^receipt\.[^/]+\.json$/.test(entry),
		)) {
			try {
				const value = readJson(join(evidence, name));
				if (value?.kind === 'receipt') receipts.push(value);
			} catch {
				// A malformed receipt is not accounting evidence.
			}
		}
	}
	const certifications = [];
	for (const receipt of receipts) {
		if (!receipt.verifier || !receipt.suite) continue;
		for (const obligation of ctx.manifest.obligations) {
			for (const suite of Object.values(obligation.producers)) {
				if (suite !== receipt.suite) continue;
				certifications.push({
					obligation: obligation.id,
					suite,
					computationId: receipt.computationId,
					receiptDigest: receipt.receiptDigest,
					verifierDigest: receipt.verifier.digest,
					policyEpoch: receipt.verifier.policyEpoch,
				});
			}
		}
	}
	const executed = new Set();
	if (existsSync(evidence)) {
		for (const name of readdirSync(evidence).filter((entry) => entry.endsWith('.manifest.json'))) {
			try {
				const manifest = readJson(join(evidence, name));
				if (manifest.suite) executed.add(manifest.suite);
			} catch {
				// A malformed manifest accounts for nothing.
			}
		}
	}
	const result = account({
		manifest: ctx.manifest,
		plan,
		certifications,
		executed,
		policyEpoch: current.policyEpoch,
		verifierDigest: current.digest,
	});
	writeJson(output, { schemaVersion: 1, kind: 'accounting', ...result });
	console.log(
		`account: ${result.ok ? 'complete' : 'INCOMPLETE'} (${result.rows.length} obligations, ` +
			`${result.failures.length} failures)`,
	);
	if (!result.ok) process.exitCode = 1;
}

function commandPolicy() {
	const value = policy();
	console.log(
		`policy: ${value.verifier.digest} epoch ${value.verifier.policyEpoch} at ${value.revision}`,
	);
}

async function main() {
	const command = process.argv[2];
	if (command === 'manifest-check') commandManifestCheck();
	else if (command === 'plan') await commandPlan();
	else if (command === 'explain') commandExplain();
	else if (command === 'seal') commandSeal();
	else if (command === 'discovery-seal') commandDiscoverySeal();
	else if (command === 'shadow-reuse') await commandShadowReuse();
	else if (command === 'shadow-compare') commandShadowCompare();
	else if (command === 'account') commandAccount();
	else if (command === 'run') await commandRun();
	else if (command === 'policy') commandPolicy();
	else if (command === 'audit')
		fail('audit is the PR3 fresh Full fallback and is not implemented in PR2');
	else
		fail(
			'usage: verify manifest-check|plan|explain|run|seal|discovery-seal|shadow-reuse|shadow-compare|account|policy',
		);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((error) => {
		console.error(`verify: ${error.message}`);
		process.exit(2);
	});
}
