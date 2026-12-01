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
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	realpathSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { API_SHARDS } from '../harness/api-shards.mjs';
import { SUITES } from '../harness/suites.mjs';
import { account } from './accounting.mjs';
import { aggregateParts } from './admission.mjs';
import { digest, isTestPath } from './canonical.mjs';
import { ensureCommit, mainBlobs, verifierForRef } from './context.mjs';
import {
	laneOfSuite,
	missingExecutionInputs,
	suiteComputation,
	suiteInventory,
	suiteProjection,
} from './computations.mjs';
import { activationState } from './activation.mjs';
import { anchorCheck, anchorReport } from './anchor.mjs';
import { auditPlan, certifyAudit } from './audit.mjs';
import {
	admittedReceiptsFrom,
	executionSummary,
	executionsFrom,
	failedSuitesFrom,
	membershipFor,
	readEvidence,
} from './collect.mjs';
import { certifyIntegration, integrationPlan } from './integration.mjs';
import { committedManifest, loadManifest, validateManifest } from './manifest.mjs';
import {
	certifyPostsubmit,
	creditGroupEvidence,
	infrastructureCertification,
	missSchedule,
	postsubmitMisses,
	postsubmitPlan,
	postsubmitReceipts,
} from './postsubmit.mjs';
import { activationSteps, deploymentCheckReport, promotionDecision } from './promotion.mjs';
import {
	diagnosticSelection,
	labelAction,
	readinessPreflight,
	readinessRequest,
} from './readiness.mjs';
import { changedPaths, explainPlan, planDelta } from './planner.mjs';
import { discoveryFilesDigest, discoveryPayloadDigest, sealDiscovery } from './discovery.mjs';
import { producerForExecution } from '../harness/producer.mjs';
import { redMainRoute } from './redmain.mjs';
import { gatherSafetyNet, safetyNetState } from './safetynet.mjs';
import {
	certificationIdVerifies,
	certificationRecord,
	failureRows,
	partRecord,
} from './records.mjs';
import { decideFastReuse, compareReuse, shadowRecord } from './reuse.mjs';
import { DISCOVERY_LANES, admitUpstream, discoveryEnabled, fastReuseEnabled } from './upstream.mjs';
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
import { GitHubArtifactStore, LocalStore } from './store.mjs';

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

function context({ worktree = false, revision = 'HEAD', manifestRevision = null } = {}) {
	const head = resolveRevision(ROOT, revision);
	const entries = worktree ? worktreeEntries(ROOT) : committedEntries(ROOT, revision).entries;
	let manifest;
	if (manifestRevision) manifest = committedManifest(ROOT, manifestRevision);
	else if (worktree) manifest = loadManifest(ROOT);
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

function planFor({
	base = null,
	head = null,
	worktree = false,
	purpose = 'integration',
	manifestRevision = null,
} = {}) {
	const ctx = context({ worktree, revision: head ?? 'HEAD', manifestRevision });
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

/**
 * The fast-lane shard layout the harness schedules for this event.
 *
 * The layout is a fact of the event, not of the delta. A merge group, a main
 * push, a dispatch, the schedule and a verifier-changing pull request run the
 * Full profile with four fast shards. Any other pull request runs Lean with
 * two. Certification checks the shards the event actually scheduled, and
 * membership stays the canonical inventory. Outside CI the plan keeps its own
 * rule.
 */
function executionLayout(eventName, { verifierChange = false } = {}) {
	if (!eventName) return null;
	if (eventName === 'pull_request') return { fast: verifierChange ? 4 : 2 };
	return { fast: 4 };
}

async function commandPlan() {
	const base = argument('--base') ?? null;
	const head = argument('--head') ?? null;
	const { plan } = planFor({
		base,
		head,
		manifestRevision: has('--base-policy') ? base : null,
		purpose: has('--shadow') ? 'shadow' : 'integration',
	});
	const layout = executionLayout(process.env.GITHUB_EVENT_NAME, {
		verifierChange: has('--base-policy'),
	});
	if (layout) plan.lanes = { ...plan.lanes, ...layout };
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
	const manifests = readdirSync(evidence)
		.filter((entry) => entry.endsWith('.manifest.json'))
		.sort()
		.map((name) => ({ name, value: readJson(join(evidence, name)) }));
	const contexts = new Map();
	const store = process.env.VERIFY_LOCAL_STORE === '1' ? new LocalStore(ROOT) : null;
	const parts = [];
	const errors = [];
	for (const { name, value: execution } of manifests) {
		const suite = execution.suite;
		const producer = execution.producer;
		if (!producer || typeof producer !== 'object' || !producer.executionHead) {
			errors.push(`${name} has no execution producer identity`);
			continue;
		}
		if (!producer.sourceHead) {
			errors.push(`${name} has no source producer identity`);
			continue;
		}
		let ctx = contexts.get(producer.executionHead);
		if (!ctx) {
			try {
				ctx = context({ revision: producer.executionHead });
			} catch (error) {
				errors.push(`${name}: cannot resolve its execution head (${error.message})`);
				continue;
			}
			contexts.set(producer.executionHead, ctx);
		}
		if (!ctx.manifest.suites.some((entry) => entry.name === suite)) {
			errors.push(`${name} names an unmapped suite ${suite}`);
			continue;
		}
		const inputs = execution.executionInputs ?? {};
		const missing = missingExecutionInputs(ctx.manifest, suite, inputs);
		if (missing.length > 0) {
			errors.push(`${name} is missing execution input ${missing.join(', ')}`);
			continue;
		}
		const verifier = currentVerifier(ctx.entries, ctx.manifest);
		const inventory = inventoryFromManifest(execution);
		const outcome = outcomeFromManifest(execution);
		const computation = suiteComputation({
			entries: ctx.entries,
			manifest: ctx.manifest,
			verifier,
			suite,
			env: process.env,
			mainBlobs: inputs,
			runner: producer.runner ?? runnerInfo(),
		});
		const part = partRecord({
			computation,
			producer,
			verifier: { digest: verifier.digest, policyEpoch: verifier.policyEpoch },
			suite,
			shard: execution.shard ?? producer.shard ?? null,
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
	const base = process.env.VERIFY_EXECUTION_BASE || null;
	const evidence = argument('--evidence') ?? '.harness/evidence';
	const admittedDirectory = argument('--admitted') ?? '.harness/verify/admitted';
	const ctx = context({ revision: process.env.GITHUB_SHA ?? 'HEAD', manifestRevision: base });
	const verifier = base
		? verifierAt(ROOT, { revision: base }).verifier
		: currentVerifier(ctx.entries, ctx.manifest);
	// The producing execution is part of the record, so a certification
	// boundary can apply the trusted-producer and verifier rules to a discovery
	// produced by another run.
	const producer = producerForExecution({ job: process.env.GITHUB_JOB ?? null });
	writeJson(join(evidence, 'snapshot.json'), {
		schemaVersion: 1,
		kind: 'snapshot',
		head: ctx.head,
		tree: treeDigest(ctx.entries),
		projected: projectedTreeDigest(ctx.entries),
		verifier: { digest: verifier.digest, policyEpoch: verifier.policyEpoch },
	});
	const records = [];
	const errors = [];
	// `--lanes` names exactly the lanes this run must seal (a postsubmit
	// collects only its missed lanes); every named lane is then required.
	const named = argument('--lanes');
	const lanes = named
		? named
				.split(',')
				.map((lane) => lane.trim())
				.filter(Boolean)
		: ['fast', 'arch', 'heavy', 'cohort', 'tooling'];
	// A lane that is inactive in this profile has no receipt to seal. Its
	// files-only discovery remains available to the partition checker.
	for (const lane of lanes) {
		const path = join(evidence, `discover.${lane}.cases.json`);
		if (!existsSync(path)) {
			if (named) {
				errors.push(`${lane}: no canonical case discovery`);
				continue;
			}
			// A lane this profile does not run has no receipt to seal. Heavy is
			// absent on Lean; the static producer lane is absent when the profile
			// does not run the static job. Any obligation that needs either lane
			// still fails membership later, so absence is never a pass.
			if (lane === 'heavy' || lane === 'tooling') continue;
			errors.push(`${lane}: no canonical case discovery`);
			continue;
		}
		const suite = ctx.manifest.suites.find((entry) => entry.lane === lane)?.name;
		const projection = suite ? suiteProjection(ctx.manifest, suite) : null;
		let record;
		try {
			record = sealDiscovery({
				evidenceDirectory: evidence,
				lane,
				entries: ctx.entries,
				verifier,
				projection,
				requireCases: true,
				producer,
				admittedDirectory,
				env: process.env,
				runner: runnerInfo(),
			});
		} catch (error) {
			errors.push(`${lane}: ${error.message}`);
			continue;
		}
		writeJson(join(evidence, `discovery.${lane}.receipt.json`), record);
		records.push({
			lane,
			kind: record.inventoryKind,
			identity: record.identity,
			digest: record.digest,
			producer: record.producer?.runId ?? null,
		});
	}
	console.log(`discovery-seal: ${records.length} canonical identities`);
	for (const error of errors) console.error(`discovery-seal: ${error}`);
	if (errors.length > 0) process.exitCode = 1;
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
		const admissionPath = argument('--admission') ?? '.harness/verify/admission.json';
		if (existsSync(admissionPath)) {
			const admission = readJson(admissionPath);
			if (
				admission.kind === 'admission' &&
				admission.applied?.fast === true &&
				admission.fast?.hit === true
			) {
				writeJson(
					output,
					shadowRecord({
						decision: admission.fast,
						identities: admission.identities,
						comparisonStatus: 'skipped-applied',
					}),
				);
				console.log('shadow-reuse: comparison skipped because fast reuse was applied');
				return;
			}
		}
		const ctx = context({ revision: 'HEAD' });
		// Trusted admission uses main's verifier. A candidate verifier is never a
		// substitute; if the policy ref cannot be resolved, this is a miss.
		let current;
		try {
			current = policy().verifier;
		} catch (error) {
			writeJson(
				output,
				shadowRecord({
					decision: {
						hit: false,
						code: 'A2',
						reason: `main verifier is unavailable: ${error.message}`,
					},
				}),
			);
			console.log(`shadow-reuse: policy unavailable (${error.message}); refusing reuse`);
			return;
		}
		const groupEntries = ctx.entries;
		const groupProjected = projectedTreeDigest(groupEntries);
		const parents = git('rev-list', '--parents', '-n1', 'HEAD').trim().split(/\s+/).slice(1);
		let base = null;
		try {
			const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
			base = event.merge_group?.base_sha ?? null;
		} catch {
			// A missing event means the candidate cannot be identified.
		}
		const candidate = parents.find((parent) => parent !== base) ?? null;
		if (!candidate || !base || !parents.includes(base)) {
			writeJson(
				output,
				shadowRecord({
					decision: {
						hit: false,
						code: 'A3',
						reason: 'the merge-group base and candidate parents are not both present',
					},
				}),
			);
			console.log('shadow-reuse: candidate identity is incomplete; a fresh fast job is required');
			return;
		}
		try {
			if (!ensureCommit(ROOT, candidate, { token: process.env.GITHUB_TOKEN })) {
				throw new Error(`the candidate commit ${candidate} is unavailable`);
			}
			const candidateEntries = committedEntries(ROOT, candidate).entries;
			if (projectedTreeDigest(candidateEntries) !== groupProjected) {
				writeJson(
					output,
					shadowRecord({
						decision: {
							hit: false,
							code: 'A3',
							reason: 'the PR source tree does not match the merge-group candidate projection',
						},
					}),
				);
				console.log('shadow-reuse: candidate tree mismatch; a fresh fast job is required');
				return;
			}
		} catch (error) {
			writeJson(
				output,
				shadowRecord({
					decision: {
						hit: false,
						code: 'A3',
						reason: `candidate tree is unavailable: ${error.message}`,
					},
				}),
			);
			console.log('shadow-reuse: candidate tree unavailable; a fresh fast job is required');
			return;
		}
		const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
		const repository = process.env.GITHUB_REPOSITORY;
		if (!token || !repository) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required');
		const { GitHubArtifactStore } = await import('./store.mjs');
		const store = new GitHubArtifactStore({
			repository,
			token,
			api: process.env.GITHUB_API_URL,
		});
		const runs = await store.findRuns({ headSha: candidate, event: 'pull_request' });
		const run = runs
			.filter((entry) => entry.conclusion === 'success' && /merge-gate/.test(entry.path ?? ''))
			.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
		if (!run) {
			writeJson(
				output,
				shadowRecord({
					decision: {
						hit: false,
						code: 'A1',
						reason: `no successful producer run for source head ${candidate}`,
					},
				}),
			);
			console.log('shadow-reuse: no producer run for the candidate; a fresh fast job is required');
			return;
		}
		const retrieval = {};
		const artifacts = await store.runEvidence(run.id, 'evidence-test-fast', { stats: retrieval });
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
		// For a pull_request run GitHub reports the PR head as the run's head_sha,
		// and the pull-request metadata is often empty in the REST payload. The
		// source identity is head_sha, corroborated when metadata is present. The
		// execution identity is never taken from the run: the receipt names it and
		// the admitting verifier recomputes its tree and verifier.
		const named = (run.pull_requests ?? []).filter((entry) => entry.head?.sha);
		const sourceFromRun = run.head_sha ?? null;
		if (
			sourceFromRun !== candidate ||
			(named.length > 0 && !named.some((entry) => entry.head.sha === candidate))
		) {
			writeJson(
				output,
				shadowRecord({
					decision: {
						hit: false,
						code: 'A1',
						reason: 'the producer run does not name the candidate as its source head',
					},
					retrieval,
				}),
			);
			console.log(
				'shadow-reuse: producer source identity does not match; a fresh fast job is required',
			);
			return;
		}
		const producerExecutionHead = partValues[0]?.producer?.executionHead ?? null;
		if (!producerExecutionHead) {
			writeJson(
				output,
				shadowRecord({
					decision: {
						hit: false,
						code: 'A3',
						reason: 'the producer execution head is missing',
					},
				}),
			);
			console.log('shadow-reuse: producer execution head is missing; a fresh fast job is required');
			return;
		}
		// Fetch before resolving. Reading the producer's verifier or tree while its
		// commit is absent turns an ordinary miss into an unhandled shadow error.
		const fetchStart = Date.now();
		const producerPresent = ensureCommit(ROOT, producerExecutionHead, { token });
		retrieval.fetchMs = Date.now() - fetchStart;
		if (!producerPresent) {
			writeJson(
				output,
				shadowRecord({
					decision: {
						hit: false,
						code: 'A3',
						reason: `the producer execution commit ${producerExecutionHead} is unavailable`,
					},
					retrieval,
				}),
			);
			console.log(
				'shadow-reuse: producer execution commit is unavailable; a fresh fast job is required',
			);
			return;
		}
		let producerVerifier;
		let producerExecutionTree = null;
		try {
			const producer = verifierAt(ROOT, { revision: producerExecutionHead });
			producerVerifier = producer.verifier;
			const producerEntries = producer.entries;
			const projection = suiteProjection(ctx.manifest, 'npm run test:fast');
			producerExecutionTree = projection
				? projectedTreeDigest(producerEntries, projection)
				: treeDigest(producerEntries);
			const input = partValues[0]?.computation?.inputRoot;
			if (
				!input ||
				input.digest !== producerExecutionTree ||
				(input.projection ?? null) !== (projection ?? null)
			) {
				writeJson(
					output,
					shadowRecord({
						decision: {
							hit: false,
							code: 'A3',
							reason: 'the producer execution tree does not match its computation',
						},
					}),
				);
				console.log('shadow-reuse: execution tree mismatch; a fresh fast job is required');
				return;
			}
		} catch (error) {
			writeJson(
				output,
				shadowRecord({
					decision: {
						hit: false,
						code: 'A3',
						reason: `producer execution tree is unavailable: ${error.message}`,
					},
				}),
			);
			console.log('shadow-reuse: execution tree unavailable; a fresh fast job is required');
			return;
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
			sourceHead: sourceFromRun,
			// Unknown from the API; verified from the receipt's named commit.
			executionHead: null,
			headSha: sourceFromRun,
			actorAuthorized: run.event === 'workflow_dispatch' ? false : null,
		};
		// The candidate's history inputs are resolved at the trusted policy base,
		// not copied from the producer's computation. A producer that executed
		// against a different ledger is refused even if its own receipt is intact.
		const candidateInputs = mainBlobs(
			ROOT,
			ctx.manifest,
			process.env.VERIFY_POLICY_REF ?? 'origin/main',
		);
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
			mainBlobs: candidateInputs,
			runner: runnerInfo(),
		});
		let comparison = null;
		if (decision.hit) {
			const fresh = readdirSync(evidence)
				.filter((name) => /^test-fast.*\.manifest\.json$/.test(name))
				.map((name) => readJson(join(evidence, name)));
			comparison = compareReuse({ parts: partValues, freshManifests: fresh });
		}
		writeJson(
			output,
			shadowRecord({
				decision,
				comparison,
				identities: {
					sourceHead: candidate,
					executionHead: ctx.head,
					candidateProjection: groupProjected,
					producerRunId: run.id,
					producerExecutionHead,
					producerExecutionTree,
					producerSourceHead: sourceFromRun,
				},
				retrieval,
			}),
		);
		const admittedPath = join(dirname(output), 'admitted-receipts.json');
		if (decision.hit && decision.receipt) {
			writeJson(
				admittedPath,
				(decision.obligations ?? []).map((obligation) => ({
					admitted: true,
					obligation,
					suite: 'npm run test:fast',
					computationId: decision.receipt.computation.id,
					receiptDigest: decision.receipt.receiptDigest,
					verifierDigest: decision.receipt.verifier.digest,
					policyEpoch: decision.receipt.verifier.policyEpoch,
				})),
			);
		} else if (existsSync(admittedPath)) {
			writeFileSync(admittedPath, '[]\n');
		}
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

/**
 * Upstream admission, run before the matrix exists.
 *
 * A hit is only *applied* when its switch is on. With both switches off this
 * records the same decisions the gate's shadow step records, and every job
 * still runs exactly as before.
 */
function isAncestor(ancestor, revision) {
	try {
		execFileSync('git', ['merge-base', '--is-ancestor', ancestor, revision], {
			cwd: ROOT,
			stdio: 'ignore',
		});
		return true;
	} catch {
		return false;
	}
}

async function commandAdmit() {
	const output = argument('--out') ?? '.harness/verify/admission.json';
	const admittedOut = argument('--admitted-out') ?? '.harness/verify/admitted';
	const evidence = argument('--evidence') ?? '.harness/evidence';
	const base = {
		schemaVersion: 1,
		kind: 'admission',
		enabled: { discovery: discoveryEnabled(), fast: fastReuseEnabled() },
		applied: { discovery: [], fast: false },
	};
	const noop = (reason, code = null) => {
		writeJson(output, {
			...base,
			at: new Date().toISOString(),
			reason,
			code,
			discovery: {},
			fast: { hit: false, code, reason },
		});
		console.log(`admit: ${reason}; every job runs fresh`);
	};
	const eventName = process.env.GITHUB_EVENT_NAME;
	let event = null;
	try {
		event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
	} catch {
		// A missing event means the candidate cannot be identified.
	}
	// The preflight decision is re-derived here, in the base code, from the
	// event itself. A record the candidate's own tooling wrote is never read.
	const preflight =
		eventName === 'pull_request' &&
		process.env.VERIFY_READINESS === '1' &&
		readinessRequest({
			eventName,
			action: event?.action ?? null,
			label: event?.label?.name ?? null,
		}).requested;
	if (eventName === 'workflow_dispatch' && process.env.VERIFY_READINESS === '1') {
		return noop('a dispatched preflight declares no base verifier; discovery is collected', 'A8');
	}
	if (eventName !== 'merge_group' && !preflight) {
		return noop('neither a merge group nor a readiness preflight');
	}
	const purpose = preflight ? 'preflight' : 'integration';
	const parents = git('rev-list', '--parents', '-n1', 'HEAD').trim().split(/\s+/).slice(1);
	let declaredBase = null;
	let candidate = null;
	if (preflight) {
		// The pull request's synthetic merge commit has the PR head as a parent.
		// Its other parent may be a newer main than the event's declared base,
		// so the base is bound by ancestry, exactly as `prepare` binds it.
		declaredBase = event?.pull_request?.base?.sha ?? null;
		candidate = event?.pull_request?.head?.sha ?? null;
		if (
			!candidate ||
			!declaredBase ||
			candidate !== process.env.SOURCE_HEAD ||
			!parents.includes(candidate) ||
			!isAncestor(declaredBase, 'HEAD')
		) {
			return noop('the preflight base and source head do not bind this execution', 'A3');
		}
	} else {
		declaredBase = event?.merge_group?.base_sha ?? null;
		candidate = declaredBase ? (parents.find((parent) => parent !== declaredBase) ?? null) : null;
		if (!candidate || !declaredBase || !parents.includes(declaredBase)) {
			return noop('the merge-group base and candidate parents are not both present', 'A3');
		}
	}
	// The workflow checks out the exact base in a separate worktree. The
	// directory containing this entry point is independent of the group cwd.
	const verifierRoot = join(import.meta.dirname, '..', '..');
	if (
		realpathSync(verifierRoot) === realpathSync(ROOT) ||
		resolveRevision(verifierRoot) !== declaredBase
	) {
		return noop('admission must execute from the declared base worktree', 'A8');
	}
	let current;
	try {
		current = verifierAt(verifierRoot, { revision: declaredBase }).verifier;
	} catch (error) {
		return noop(`base verifier is unavailable: ${error.message}`, 'A2');
	}
	const ctx = context({ revision: 'HEAD' });
	const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
	const repository = process.env.GITHUB_REPOSITORY;
	// A local artifact directory needs a repository identity but no token; the
	// e2e control drives this path, and the workflow never selects it.
	const artifacts = argument('--artifacts');
	if (!repository || (!token && !artifacts)) {
		return noop('GITHUB_TOKEN and GITHUB_REPOSITORY are required', 'A7');
	}
	if (!ensureCommit(ROOT, candidate, { token })) {
		return noop('the candidate commit is unavailable', 'A3');
	}
	let candidateEntries;
	try {
		candidateEntries = committedEntries(ROOT, candidate).entries;
	} catch (error) {
		return noop(`the candidate tree is unavailable: ${error.message}`, 'A3');
	}
	if (projectedTreeDigest(candidateEntries) !== projectedTreeDigest(ctx.entries)) {
		return noop(`the PR source tree does not match the ${purpose} candidate projection`, 'A3');
	}
	const { DirectoryArtifactStore, GitHubArtifactStore } = await import('./store.mjs');
	const store = artifacts
		? new DirectoryArtifactStore({ root: artifacts, runs: argument('--runs') })
		: new GitHubArtifactStore({
				repository,
				token,
				api: process.env.GITHUB_API_URL,
			});
	const candidateInputs = mainBlobs(ROOT, ctx.manifest, declaredBase);
	const fresh = existsSync(evidence)
		? readdirSync(evidence)
				.filter((name) => /^test-fast.*\.manifest\.json$/.test(name))
				.map((name) => readJson(join(evidence, name)))
		: [];
	const record = await admitUpstream({
		purpose,
		root: ROOT,
		entries: ctx.entries,
		manifest: ctx.manifest,
		policy: { repository, verifierDigest: current.digest, epoch: current.policyEpoch },
		currentVerifier: current,
		candidate,
		base: declaredBase,
		store,
		evidenceDirectory: evidence,
		env: process.env,
		runner: runnerInfo(),
		candidateInputs,
		freshManifests: fresh,
	});
	// Ship each admitted payload once, in admitted/, so the jobs that consume it
	// read the exact bytes that were verified rather than a second copy fetched
	// later. The decision then names the payload by digest instead of embedding
	// a second copy of every inventory.
	for (const lane of record.applied.discovery) {
		writeJson(join(admittedOut, `discovery.${lane}.receipt.json`), record.discovery[lane].record);
	}
	if (record.applied.fast) {
		writeJson(join(admittedOut, 'fast.receipt.json'), record.fast.receipt);
	}
	for (const lane of DISCOVERY_LANES) {
		if (record.discovery[lane]) record.discovery[lane].record = null;
	}
	writeJson(output, record);
	const discoverySummary = Object.entries(record.discovery)
		.map(([lane, value]) => `${lane}:${value.hit ? 'hit' : `miss(${value.code})`}`)
		.join(' ');
	console.log(
		`admit: discovery ${discoverySummary || 'none'}; fast ${record.fast.hit ? 'HIT' : `MISS(${record.fast.code})`}; ` +
			`applied discovery [${record.applied.discovery.join(',')}] fast ${record.applied.fast}`,
	);
}

/**
 * Materialize the canonical discovery files from admitted records.
 *
 * A discovery hit removes the collection job, never the canonical inventory:
 * the files and cases written here come from the independently admitted
 * record, so the partition check still validates an inventory that no
 * execution report produced.
 */
function commandDiscoveryMaterialize() {
	const admitted = argument('--admitted') ?? '.harness/verify/admitted';
	const evidence = argument('--evidence') ?? '.harness/evidence';
	const admissionPath = argument('--admission') ?? '.harness/verify/admission.json';
	if (!existsSync(admissionPath)) return;
	const admission = readJson(admissionPath);
	if (admission.kind !== 'admission' || !Array.isArray(admission.applied?.discovery)) return;
	const lanes = (argument('--lanes') ?? 'fast,arch,heavy,cohort').split(',').filter(Boolean);
	let written = 0;
	for (const lane of lanes) {
		const decision = admission.discovery?.[lane];
		if (!admission.applied.discovery.includes(lane) || decision?.hit !== true) continue;
		const path = join(admitted, `discovery.${lane}.receipt.json`);
		if (!existsSync(path)) continue;
		let record;
		try {
			record = readJson(path);
		} catch (error) {
			console.error(`discovery-materialize: unreadable ${path}: ${error.message}`);
			process.exitCode = 1;
			continue;
		}
		if (record.inventoryKind !== 'cases') {
			console.error(`discovery-materialize: ${lane} is not an exact-case discovery`);
			process.exitCode = 1;
			continue;
		}
		const payloadDigest = discoveryPayloadDigest(record);
		const filesDigest = discoveryFilesDigest(record);
		if (
			record.identity !== decision.identity ||
			payloadDigest !== decision.payloadDigest ||
			filesDigest !== decision.filesDigest
		) {
			console.error(`discovery-materialize: ${lane} does not match the applied admission`);
			process.exitCode = 1;
			continue;
		}
		const files = record.files.map((entry) => (typeof entry === 'string' ? entry : entry.path));
		const cases = record.cases.map((entry) => {
			const prefix = `${entry.path}::`;
			if (!entry.id.startsWith(prefix)) {
				throw new Error(`${entry.id} does not belong to ${entry.path}`);
			}
			return { id: entry.id, name: entry.id.slice(prefix.length), path: entry.path };
		});
		// The inventory was collected at the producer's head. The materialized
		// files carry the admitted identity instead of the consumer's head.
		const admittedMarker = {
			identity: record.identity,
			// The gate recomputes this digest from the files and cases below, so the
			// payload cannot be edited while keeping a valid identity.
			payloadDigest,
			filesDigest,
			producerRunId: record.producer?.runId ?? null,
			producerExecutionHead: record.producer?.executionHead ?? null,
			verifierDigest: record.verifier?.digest ?? null,
		};
		const provenance = {
			// Preserve the execution that collected the inventory.
			producer: record.producer ?? null,
		};
		writeJson(join(evidence, `discover.${lane}.cases.json`), {
			schemaVersion: 1,
			kind: 'cases',
			lane,
			head: null,
			...provenance,
			admitted: admittedMarker,
			files: files.map((path) => ({ path })),
			cases,
		});
		writeJson(join(evidence, `discover.${lane}.json`), {
			schemaVersion: 1,
			kind: 'files',
			lane,
			head: null,
			...provenance,
			admitted: admittedMarker,
			files: files.map((path) => ({ path })),
		});
		written += 1;
	}
	console.log(`discovery-materialize: ${written} admitted lane(s)`);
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

function verifiedFreshExecution(
	manifest,
	{ executionHead = null, suites = new Set(), contextManifest = null } = {},
) {
	if (manifest === null || typeof manifest !== 'object' || !manifest.suite) return null;
	if (!manifest.producer?.executionHead || !manifest.producer?.sourceHead) return null;
	if (executionHead && manifest.producer.executionHead !== executionHead) return null;
	if (suites.size > 0 && !suites.has(manifest.suite)) return null;
	if (
		contextManifest &&
		missingExecutionInputs(contextManifest, manifest.suite, manifest.executionInputs ?? {}).length >
			0
	) {
		return null;
	}
	const counts = manifest.counts ?? {};
	if ((counts.failed ?? 0) > 0 || (counts.skipped ?? 0) > 0 || (counts.todo ?? 0) > 0) {
		return null;
	}
	if (manifest.kind === 'vitest') {
		if ((counts.cases ?? 0) === 0 || !Array.isArray(manifest.files)) return null;
		for (const file of manifest.files) {
			for (const test of file.cases ?? []) if (test.status !== 'passed') return null;
		}
	} else if (manifest.kind === 'tap') {
		if (
			manifest.tap?.parsed !== true ||
			manifest.tap.tests === 0 ||
			manifest.tap.pass !== manifest.tap.tests ||
			manifest.tap.fail > 0 ||
			manifest.tap.cancelled > 0 ||
			manifest.tap.skipped > 0 ||
			manifest.tap.todo > 0
		) {
			return null;
		}
	} else if (manifest.kind === 'command') {
		if (manifest.exitCode !== 0) return null;
	} else {
		return null;
	}
	return {
		suite: manifest.suite,
		verified: true,
		shard: manifest.shard ?? null,
		files: (manifest.files ?? []).map((file) => file.path),
		cases: (manifest.files ?? []).flatMap((file) => (file.cases ?? []).map((test) => test.id)),
		manifestDigest: digest(manifest),
		producer: manifest.producer,
	};
}

function commandAccount() {
	const planPath = argument('--plan') ?? '.harness/verify/plan.json';
	const evidence = argument('--evidence') ?? '.harness/evidence';
	const output = argument('--out') ?? '.harness/verify/accounting.json';
	const mode = argument('--mode') ?? 'integration';
	if (!['integration', 'postsubmit', 'audit'].includes(mode))
		fail(`unknown accounting mode ${mode}`);
	const plan = readJson(planPath);
	const ctx = context({ revision: 'HEAD' });
	let current;
	try {
		current = policy().verifier;
	} catch (error) {
		writeJson(output, {
			schemaVersion: 1,
			kind: 'accounting',
			ok: false,
			error: `main verifier is unavailable: ${error.message}`,
		});
		console.error(`account: main verifier is unavailable (${error.message})`);
		process.exitCode = 1;
		return;
	}
	const candidateVerifier = currentVerifier(ctx.entries, ctx.manifest);
	const membership = {};
	const suiteNames = new Set(ctx.manifest.suites.map((suite) => suite.name));
	const membershipSuites = new Set([
		...(plan.requiredSuites ?? []),
		...[...suiteNames].filter((suite) =>
			(existsSync(evidence) ? readdirSync(evidence) : []).some((name) => {
				if (!name.endsWith('.manifest.json')) return false;
				try {
					return readJson(join(evidence, name)).suite === suite;
				} catch {
					return false;
				}
			}),
		),
	]);
	for (const suite of membershipSuites) {
		const entry = ctx.manifest.suites.find((candidate) => candidate.name === suite);
		if (!entry) continue;
		if (entry.inventory === 'command') {
			membership[suite] = { shards: [null], files: [] };
			continue;
		}
		if (entry.inventory === 'tap') {
			membership[suite] = {
				shards: Object.keys(API_SHARDS),
				files: suiteInventory({
					manifest: ctx.manifest,
					suite,
					evidenceDirectory: evidence,
					entries: ctx.entries,
					verifier: candidateVerifier,
					env: process.env,
					runner: runnerInfo(),
				}).files,
			};
			continue;
		}
		try {
			const inventory = suiteInventory({
				manifest: ctx.manifest,
				suite,
				evidenceDirectory: evidence,
				entries: ctx.entries,
				verifier: candidateVerifier,
				env: process.env,
				runner: runnerInfo(),
			});
			if (inventory.kind !== 'cases') {
				membership[suite] = {
					error: inventory.reason ?? 'canonical case membership is unavailable',
				};
				continue;
			}
			const lane = laneOfSuite(ctx.manifest, suite);
			const count = Number(plan.lanes?.[lane] ?? (lane === 'fast' ? (plan.full ? 4 : 2) : 1));
			membership[suite] = {
				shards:
					lane === 'fast'
						? Array.from({ length: count }, (_, index) => `${index + 1}/${count}`)
						: [null],
				files: inventory.files,
				cases: inventory.cases,
			};
		} catch (error) {
			membership[suite] = { error: error.message };
		}
	}
	const executions = [];
	if (existsSync(evidence)) {
		for (const name of readdirSync(evidence).filter((entry) => entry.endsWith('.manifest.json'))) {
			try {
				const verification = verifiedFreshExecution(readJson(join(evidence, name)), {
					executionHead: ctx.head,
					suites: suiteNames,
					contextManifest: ctx.manifest,
				});
				if (verification) executions.push(verification);
			} catch {
				// A malformed manifest accounts for nothing.
			}
		}
	}
	const notApplicablePath = argument('--not-applicable');
	const notApplicable =
		notApplicablePath && existsSync(notApplicablePath) ? readJson(notApplicablePath) : {};
	const admittedPath = argument('--admitted');
	const admittedReceipts = admittedPath && existsSync(admittedPath) ? readJson(admittedPath) : [];
	// An upstream admission that was applied is evidence for its suite. It is
	// added in the same shape the shadow path writes, so accounting needs no
	// special case and a non-applied admission adds nothing.
	const admissionPath = argument('--admission');
	if (admissionPath && existsSync(admissionPath)) {
		try {
			const admission = readJson(admissionPath);
			if (admission.applied?.fast === true && admission.fast?.receipt) {
				for (const obligation of admission.fast.obligations ?? []) {
					admittedReceipts.push({
						admitted: true,
						obligation,
						suite: 'npm run test:fast',
						computationId: admission.fast.receipt.computation.id,
						receiptDigest: admission.fast.receipt.receiptDigest,
						verifierDigest: admission.fast.receipt.verifier.digest,
						policyEpoch: admission.fast.receipt.verifier.policyEpoch,
					});
				}
			}
		} catch {
			// A malformed admission adds nothing; accounting then fails closed.
		}
	}
	const result = account({
		manifest: ctx.manifest,
		plan,
		admittedReceipts,
		executions,
		membership,
		notApplicable,
		mode,
		policyEpoch: current.policyEpoch,
		verifierDigest: current.digest,
	});
	writeJson(output, { schemaVersion: 1, kind: 'accounting', ...result });
	console.log(
		`account: ${result.ok ? 'complete' : 'INCOMPLETE'} (${result.rows.length} obligations, ` +
			`${result.failures.length} failures, ${result.deferred.length} deferred)`,
	);
	if (!result.ok) process.exitCode = 1;
}

function commandPolicy() {
	const value = policy();
	console.log(
		`policy: ${value.verifier.digest} epoch ${value.verifier.policyEpoch} at ${value.revision}`,
	);
}

/**
 * Postsubmit: certify the merge commit from the group's evidence.
 *
 * The first invocation plans: it fetches the group's artifacts into their own
 * directory, credits only suites whose group evidence covers the group's
 * sealed membership exactly, and reports the misses with the discovery, API
 * and static work they need. The push run executes exactly those misses into
 * its own evidence directory. The second invocation certifies: credited suites
 * are read from the group directory, missed suites from the fresh directory,
 * each against its own independent membership, so neither can overwrite or
 * stand in for the other. Every outcome writes a certification.
 */
async function fetchGroupEvidence({ runId, groupDirectory }) {
	const repository = process.env.GITHUB_REPOSITORY;
	if (!repository) throw new Error('GITHUB_REPOSITORY is required to read a producer run');
	const store = new GitHubArtifactStore({
		repository,
		token: process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN,
		api: process.env.GITHUB_API_URL,
	});
	const run = await store.getRun(runId);
	const evidence = await store.runEvidence(runId, 'evidence-');
	const verify = await store.runEvidence(runId, 'verify-');
	for (const artifact of [...evidence, ...verify]) {
		const target = join(
			groupDirectory,
			artifact.name.startsWith('verify-') ? 'verify' : 'evidence',
		);
		for (const [name, content] of artifact.files) {
			const destination = join(target, name);
			mkdirSync(dirname(destination), { recursive: true });
			writeFileSync(destination, content);
		}
	}
	return run;
}

function assertGroupRun(run, { head }) {
	if (run.event !== 'merge_group') {
		throw new Error(`the producer run is a ${run.event} run, not a merge group`);
	}
	if (run.conclusion !== 'success') {
		throw new Error(`the producer run is ${run.conclusion}, not successful`);
	}
	if (run.head_sha !== head) {
		throw new Error(
			`main is ${head} but the merge group tested ${run.head_sha}; the queue did not fast-forward`,
		);
	}
}

function pick(object, keys) {
	return Object.fromEntries(
		[...keys].filter((key) => key in object).map((key) => [key, object[key]]),
	);
}

function writeInfrastructureCertification({ output, purpose, head, base, reason }) {
	writeJson(output, infrastructureCertification({ purpose, headSha: head, baseSha: base, reason }));
	console.log(`${purpose}: INCOMPLETE — infrastructure: ${reason}`);
	process.exitCode = 1;
}

async function commandPostsubmit() {
	const head = argument('--head') ?? process.env.GITHUB_SHA;
	if (!head) fail('postsubmit needs --head or GITHUB_SHA');
	const base = argument('--base') || null;
	const evidenceDirectory = argument('--evidence') ?? '.harness/evidence';
	const verifyDirectory = argument('--verify-dir') ?? '.harness/verify';
	const groupDirectory = argument('--group-dir') ?? '.harness/group';
	const statePath = argument('--state') ?? join(verifyDirectory, 'postsubmit.json');
	const output = argument('--out') ?? join(verifyDirectory, 'postsubmit-certification.json');

	if (has('--certify')) {
		const infrastructure = argument('--infrastructure');
		if (infrastructure) {
			writeInfrastructureCertification({
				output,
				purpose: 'postsubmit',
				head,
				base,
				reason: infrastructure,
			});
			return;
		}
		if (!existsSync(statePath)) {
			writeInfrastructureCertification({
				output,
				purpose: 'postsubmit',
				head,
				base,
				reason: `no postsubmit state at ${statePath}`,
			});
			return;
		}
		let ctx;
		let policyValue;
		try {
			ctx = context({ revision: head });
			policyValue = verifierAt(ROOT, { revision: head }).verifier;
		} catch (error) {
			writeInfrastructureCertification({
				output,
				purpose: 'postsubmit',
				head,
				base,
				reason: `the verifier at ${head} is unavailable: ${error.message}`,
			});
			return;
		}
		const state = readJson(statePath);
		const groupEvidenceDirectory = join(groupDirectory, 'evidence');
		const credited = new Set((state.credited ?? []).map((entry) => entry.suite));
		const missed = new Set(state.schedule?.requiredSuites ?? state.requiredSuites ?? []);
		if (credited.size > 0 && !existsSync(groupEvidenceDirectory) && state.groupRun) {
			try {
				assertGroupRun(await fetchGroupEvidence({ runId: state.groupRun, groupDirectory }), {
					head,
				});
			} catch (error) {
				writeInfrastructureCertification({
					output,
					purpose: 'postsubmit',
					head,
					base: state.base,
					reason: `the merge-group evidence is unavailable: ${error.message}`,
				});
				return;
			}
		}
		const groupEvidence = readEvidence(groupEvidenceDirectory);
		const freshEvidence = readEvidence(evidenceDirectory);
		const groupExecutions = executionsFrom(groupEvidence, {
			executionHead: head,
			manifest: ctx.manifest,
			suites: credited,
		});
		const freshExecutions = executionsFrom(freshEvidence, {
			executionHead: head,
			manifest: ctx.manifest,
			suites: missed,
		});
		const membershipArgs = {
			manifest: ctx.manifest,
			entries: ctx.entries,
			verifier: policyValue,
			runner: runnerInfo(),
		};
		const membership = {
			...pick(
				membershipFor({
					...membershipArgs,
					plan: { ...state.plan, requiredSuites: [...credited] },
					evidenceDirectory: groupEvidenceDirectory,
				}),
				credited,
			),
			...pick(
				membershipFor({
					...membershipArgs,
					plan: { ...state.plan, requiredSuites: [...missed] },
					evidenceDirectory,
				}),
				missed,
			),
		};
		const notApplicablePath = argument('--not-applicable');
		const notApplicable =
			notApplicablePath && existsSync(notApplicablePath) ? readJson(notApplicablePath) : {};
		const result = certifyPostsubmit({
			manifest: ctx.manifest,
			plan: state.plan,
			headSha: head,
			baseSha: state.base,
			verifier: policyValue,
			admittedReceipts: state.receipts ?? [],
			executions: [...groupExecutions, ...freshExecutions],
			membership,
			notApplicable,
			failedSuites: failedSuitesFrom(freshEvidence, { executionHead: head }),
			fastForward: state.fastForward === true,
			runId: process.env.GITHUB_RUN_ID ?? null,
		});
		writeJson(output, result.certification);
		console.log(
			`postsubmit: ${result.ok ? 'complete' : `INCOMPLETE (${result.certification.cause})`} — ` +
				`${(state.receipts ?? []).length} admitted receipts, ${groupExecutions.length} credited group executions, ` +
				`${freshExecutions.length} fresh executions, ${result.failures.length} failures`,
		);
		for (const failure of result.failures) console.log(`  ${failure}`);
		if (!result.ok) process.exitCode = 1;
		return;
	}

	const ctx = context({ revision: head });
	const policyValue = verifierAt(ROOT, { revision: head }).verifier;
	const groupRun = argument('--group-run') || null;
	const groupEvidenceDirectory = join(groupDirectory, 'evidence');
	const groupVerifyDirectory = join(groupDirectory, 'verify');
	let fastForward = false;
	let groupError = null;
	if (groupRun) {
		try {
			assertGroupRun(await fetchGroupEvidence({ runId: groupRun, groupDirectory }), { head });
			fastForward = true;
		} catch (error) {
			groupError = error.message;
		}
	} else if (has('--fast-forward')) {
		fastForward = true;
	} else {
		groupError = `no successful merge-group run tested ${head}`;
	}
	const plan = postsubmitPlan({ manifest: ctx.manifest, head, base });
	let receipts = [];
	let credit = { credited: [], refusals: [] };
	if (fastForward) {
		const groupEvidence = readEvidence(groupEvidenceDirectory);
		const groupAdmission = readEvidence(groupVerifyDirectory).admission ?? groupEvidence.admission;
		// The fast receipt was admitted for a tree; bind it to this commit's tree.
		const fastProjection = suiteProjection(ctx.manifest, 'npm run test:fast');
		const certifiedTree = fastProjection
			? projectedTreeDigest(ctx.entries)
			: treeDigest(ctx.entries);
		receipts = postsubmitReceipts({
			admission: groupAdmission,
			verifier: policyValue,
			tree: certifiedTree,
			manifest: ctx.manifest,
		});
		const groupExecutions = executionsFrom(groupEvidence, {
			executionHead: head,
			manifest: ctx.manifest,
		});
		const groupMembership = membershipFor({
			manifest: ctx.manifest,
			plan,
			evidenceDirectory: groupEvidenceDirectory,
			entries: ctx.entries,
			verifier: policyValue,
			runner: runnerInfo(),
		});
		credit = creditGroupEvidence({
			manifest: ctx.manifest,
			plan,
			executions: groupExecutions,
			membership: groupMembership,
		});
	}
	const misses = postsubmitMisses({
		manifest: ctx.manifest,
		admittedReceipts: receipts,
		credited: credit.credited,
	});
	const schedule = missSchedule({ manifest: ctx.manifest, misses });
	const state = {
		schemaVersion: 1,
		kind: 'postsubmit-state',
		head,
		base,
		groupRun,
		groupError,
		fastForward,
		verifierDigest: policyValue.digest,
		policyEpoch: policyValue.policyEpoch,
		receipts,
		credited: credit.credited,
		refusals: credit.refusals,
		misses,
		schedule,
		requiredSuites: schedule.requiredSuites,
		plan,
	};
	writeJson(statePath, state);
	writeJson(argument('--plan-out') ?? join(verifyDirectory, 'postsubmit-plan.json'), {
		...plan,
		receipts: receipts.length,
		credited: credit.credited.map((entry) => entry.suite),
		refusals: credit.refusals,
		misses,
		requiredSuites: schedule.requiredSuites,
		schedule,
	});
	const githubOutput = argument('--github-output');
	if (githubOutput) {
		appendFileSync(
			githubOutput,
			`api=${schedule.api ? 1 : 0}\ndiscover_lanes=${schedule.discoverLanes.join(',')}\n` +
				`static_suites=${schedule.staticSuites.join('|')}\n`,
		);
	}
	console.log(
		`postsubmit: ${ctx.manifest.obligations.length} obligations, ${receipts.length} admitted receipts, ` +
			`${credit.credited.length} credited group suites, ${credit.refusals.length} refused, ` +
			`${misses.length} misses in ${schedule.requiredSuites.length} suites` +
			(groupError ? ` (no group credit: ${groupError})` : ''),
	);
	for (const refusal of credit.refusals)
		console.log(`  refused ${refusal.suite}: ${refusal.reason}`);
}

/** The daily audit: plan every obligation, then certify this run's fresh full execution. */
function commandAudit() {
	const head = argument('--head') ?? process.env.GITHUB_SHA;
	if (!head) fail('audit needs --head or GITHUB_SHA');
	const base = argument('--base') ?? null;
	const ctx = context({ revision: head });
	const planPath = argument('--plan') ?? '.harness/verify/audit-plan.json';
	const evidenceDirectory = argument('--evidence') ?? '.harness/evidence';
	const output = argument('--out') ?? '.harness/verify/audit-certification.json';

	if (!has('--certify')) {
		const plan = auditPlan({ manifest: ctx.manifest, head, base });
		writeJson(planPath, plan);
		console.log(
			`audit: ${plan.obligations.length} obligations, ${plan.requiredSuites.length} suites, reuse ${plan.reuse}, isolation ${plan.isolation}`,
		);
		return;
	}

	if (!existsSync(planPath)) {
		// The plan is this run's own; regenerating it here would forge the
		// start time every execution is compared against.
		writeInfrastructureCertification({
			output,
			purpose: 'audit',
			head,
			base,
			reason: `no audit plan at ${planPath}`,
		});
		return;
	}
	const plan = readJson(planPath);
	let policyValue;
	try {
		policyValue = verifierAt(ROOT, { revision: head }).verifier;
	} catch (error) {
		writeInfrastructureCertification({
			output,
			purpose: 'audit',
			head,
			base,
			reason: `the verifier at ${head} is unavailable: ${error.message}`,
		});
		return;
	}
	const evidence = readEvidence(evidenceDirectory);
	const executions = executionsFrom(evidence, { executionHead: head, manifest: ctx.manifest });
	const discoveries = evidence.discoveries.map((entry) => entry.value).filter(Boolean);
	const membership = membershipFor({
		manifest: ctx.manifest,
		plan,
		evidenceDirectory,
		entries: ctx.entries,
		verifier: policyValue,
		runner: runnerInfo(),
	});
	const notApplicablePath = argument('--not-applicable');
	const notApplicable =
		notApplicablePath && existsSync(notApplicablePath) ? readJson(notApplicablePath) : {};
	const result = certifyAudit({
		manifest: ctx.manifest,
		plan,
		headSha: head,
		baseSha: base,
		verifier: policyValue,
		runId: process.env.GITHUB_RUN_ID ?? null,
		executions,
		membership,
		discoveries,
		notApplicable,
		failedSuites: failedSuitesFrom(evidence, { executionHead: head }),
	});
	writeJson(output, result.certification);
	console.log(
		`audit: ${result.ok ? 'complete' : 'INCOMPLETE'} — ${executionSummary(executions).executions} executions, ` +
			`${discoveries.length} fresh discoveries, ${result.failures.length} failures`,
	);
	for (const failure of result.failures) console.log(`  ${failure}`);
	if (!result.ok) process.exitCode = 1;
}

/** The plan-driven integration gate, and the certification the anchor compares. */
/**
 * Gather main's safety-net state for one exact base.
 *
 * Runs under the base's own tooling in the workflow. The verifier is the
 * base's, so a state gathered here can only authorize narrowing against that
 * base, epoch and verifier.
 */
async function commandSafetyNet() {
	if (!argument('--base')) fail('safety-net needs --base');
	const base = resolveRevision(ROOT, argument('--base'));
	const output = argument('--out') ?? '.harness/verify/safety-net.json';
	const ctx = context({ revision: base });
	const verifier = verifierAt(ROOT, { revision: base }).verifier;
	const repository = process.env.GITHUB_REPOSITORY;
	const state = repository
		? await gatherSafetyNet({
				store: new GitHubArtifactStore({
					repository,
					token: process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN,
					api: process.env.GITHUB_API_URL,
				}),
				manifest: ctx.manifest,
				base,
				verifier,
			})
		: safetyNetState({
				manifest: ctx.manifest,
				base,
				verifier,
				error: 'GITHUB_REPOSITORY is unavailable; main cannot be read',
			});
	writeJson(output, state);
	console.log(
		`safety-net: ${state.operational ? 'operational' : 'NOT operational'} for ${base.slice(0, 12)}` +
			`${state.reason ? ` — ${state.reason}` : ''}; paused ${state.redDomains.join(', ') || '(none)'}` +
			`; quarantined ${state.quarantined.join(', ') || '(none)'}`,
	);
}

function readOptional(path) {
	if (!path || !existsSync(path)) return null;
	try {
		return readJson(path);
	} catch {
		return null;
	}
}

/** Suites an applied upstream admission removed from the schedule. */
function appliedSuites(admission) {
	if (!admission || admission.kind !== 'admission') return [];
	return admission.applied?.fast === true && admission.fast?.receipt?.suite
		? [admission.fast.receipt.suite]
		: [];
}

function commandIntegration() {
	const head = argument('--head') ?? process.env.GITHUB_SHA;
	const base = argument('--base') ?? null;
	if (!head) fail('integration needs --head or GITHUB_SHA');
	const ctx = context({ revision: head });
	const planPath = argument('--plan') ?? '.harness/verify/plan.json';
	const output = argument('--out') ?? '.harness/verify/integration-plan.json';
	const safetyNet = readOptional(argument('--safety-net'));
	const admission = readOptional(argument('--admission'));
	const plan = readOptional(planPath);
	// The certifying verifier is the base's (engine rule 1). Without a base
	// there is no verifier to bind, and the plan is Full.
	let verifier = null;
	let error = null;
	if (base) {
		try {
			verifier = verifierAt(ROOT, { revision: base }).verifier;
		} catch (caught) {
			error = `the base verifier is unavailable: ${caught.message}`;
		}
	}

	if (has('--certify')) {
		const integrationPath = argument('--integration-plan') ?? output;
		const integration = readJson(integrationPath);
		const certificationOut =
			argument('--certification-out') ?? '.harness/verify/certification.json';
		if (integration.mode !== 'selected') {
			if (has('--require-selected')) fail('the integration plan must be selected', 1);
			console.log(`integration: ${integration.mode} — nothing to certify (${integration.reason})`);
			writeJson(certificationOut, {
				schemaVersion: 1,
				kind: 'certification',
				purpose: 'integration',
				headSha: head,
				baseSha: base,
				status: 'full',
				reason: integration.reason,
			});
			return;
		}
		if (
			!verifier ||
			integration.base !== base ||
			integration.verifierDigest !== verifier.digest ||
			integration.policyEpoch !== verifier.policyEpoch ||
			integration.head !== head ||
			digest(
				Object.fromEntries(Object.entries(integration).filter(([key]) => key !== 'digest')),
			) !== integration.digest
		) {
			writeJson(certificationOut, {
				schemaVersion: 1,
				kind: 'certification',
				purpose: 'integration',
				headSha: head,
				baseSha: base,
				status: 'incomplete',
				reason: 'the integration plan is not bound to this base and its verifier',
			});
			console.log('integration: INCOMPLETE — the plan is not bound to this base and verifier');
			process.exitCode = 1;
			return;
		}
		const evidenceDirectory = argument('--evidence') ?? '.harness/evidence';
		const evidence = readEvidence(evidenceDirectory);
		const executions = executionsFrom(evidence, { executionHead: head, manifest: ctx.manifest });
		// Membership is the canonical inventory restricted to what the plan
		// scheduled, at the plan's lane shape. An admitted suite is accounted
		// from its receipt only.
		const membership = membershipFor({
			manifest: ctx.manifest,
			plan: {
				requiredSuites: integration.scheduledSuites,
				suites: integration.suites,
				lanes: integration.lanes,
			},
			evidenceDirectory,
			entries: ctx.entries,
			verifier,
			runner: runnerInfo(),
		});
		const admitted = admittedReceiptsFrom(admission ?? evidence.admission).filter((receipt) =>
			integration.admittedSuites.includes(receipt.suite),
		);
		const result = certifyIntegration({
			manifest: ctx.manifest,
			plan: integration,
			admittedReceipts: admitted,
			executions,
			membership,
			policyEpoch: verifier.policyEpoch,
			verifier,
			headSha: head,
			baseSha: base,
			account,
		});
		writeJson(
			certificationOut,
			result.certification ?? {
				schemaVersion: 1,
				kind: 'certification',
				purpose: 'integration',
				headSha: head,
				baseSha: base,
				status: 'incomplete',
				reason: result.reason,
			},
		);
		console.log(
			`integration: ${result.ok ? 'certified' : 'INCOMPLETE'} — ${result.reason ?? 'complete'}`,
		);
		if (!result.ok) process.exitCode = 1;
		return;
	}

	const value = integrationPlan({
		manifest: ctx.manifest,
		plan,
		head,
		testPaths: ctx.testPaths,
		cohort: ctx.cohort,
		safetyNet,
		base,
		verifier,
		admittedSuites: appliedSuites(admission),
		error:
			error ??
			(plan && (plan.base !== base || plan.head !== head)
				? 'the input plan is for another base or head'
				: null),
	});
	writeJson(output, value);
	const githubOutput = argument('--github-output');
	if (githubOutput) {
		const scheduled = value.scheduledSuites ?? [];
		const staticSuites = SUITES.filter(
			(suite) => suite.standalone && scheduled.includes(suite.name),
		);
		appendFileSync(
			githubOutput,
			`mode=${value.mode}\napi=${scheduled.includes('npm run test:api') ? 1 : 0}\nstatic_suites=${staticSuites.map((suite) => suite.name).join('|')}\n`,
		);
	}
	console.log(
		`integration: ${value.mode} — ${value.reason}` +
			(value.mode === 'selected'
				? ` (${value.selected.length} selected, ${value.forcedFull.length} full, ${value.deferred.length} deferred)`
				: ''),
	);
}

/** Dry-run the gate's full population check and emit its certification claim. */
function commandCertify() {
	const head = argument('--head') ?? process.env.GITHUB_SHA;
	const base = argument('--base') ?? null;
	if (!head) fail('certify needs --head or GITHUB_SHA');
	const ctx = context({ revision: head, manifestRevision: has('--base-policy') ? base : null });
	const evidenceDirectory = argument('--evidence') ?? '.harness/evidence';
	const planPath = argument('--plan') ?? '.harness/verify/plan.json';
	const verifierPath = argument('--verifier-ref') ?? base ?? 'origin/main';
	const policyValue = verifierForRef(ROOT, verifierPath).verifier;
	const plan = existsSync(planPath) ? readJson(planPath) : null;
	if (!plan || plan.base !== base || plan.head !== head)
		fail('the certification plan does not match this base and head', 1);
	const evidence = readEvidence(evidenceDirectory);
	const admission = readOptional(argument('--admission')) ?? evidence.admission;
	const executions = executionsFrom(evidence, { executionHead: head, manifest: ctx.manifest });
	const membership = membershipFor({
		manifest: ctx.manifest,
		plan: plan ?? { requiredSuites: ctx.manifest.suites.map((suite) => suite.name), full: true },
		evidenceDirectory,
		entries: ctx.entries,
		verifier: policyValue,
		runner: runnerInfo(),
	});
	const receipts = postsubmitReceipts({
		admission,
		verifier: policyValue,
		head,
		manifest: ctx.manifest,
	});
	const accounting = account({
		manifest: ctx.manifest,
		plan: plan ?? { obligations: [] },
		admittedReceipts: receipts,
		executions,
		membership,
		mode: 'integration',
		policyEpoch: policyValue.policyEpoch,
		verifierDigest: policyValue.digest,
	});
	const bootstrap = has('--bootstrap');
	const ok =
		accounting.ok && !bootstrap && accounting.rows.length === ctx.manifest.obligations.length;
	const certification = certificationRecord({
		purpose: 'integration',
		headSha: head,
		baseSha: base,
		planDigest: plan.digest,
		verifier: policyValue,
		obligations: failureRows(accounting, failedSuitesFrom(evidence, { executionHead: head })),
		status: ok ? 'complete' : 'incomplete',
	});
	writeJson(argument('--out') ?? '.harness/verify/certification.json', certification);
	console.log(
		`certify: ${certification.status} — ${executionSummary(executions).executions} executions, ` +
			`${accounting.failures.length} failures`,
	);
	if (!ok) process.exitCode = 1;
}

function commandReadiness() {
	const head = argument('--head') ?? process.env.GITHUB_SHA;
	const ctx = head ? context({ revision: head }) : context({ worktree: true });
	const labels = (argument('--labels') ?? '')
		.split(',')
		.map((label) => label.trim())
		.filter(Boolean);
	const request = readinessRequest({
		eventName: argument('--event') ?? process.env.GITHUB_EVENT_NAME ?? null,
		action: argument('--action') ?? null,
		label: argument('--label') ?? null,
	});
	const changedPath = argument('--changed');
	const changed = changedPath && existsSync(changedPath) ? readJson(changedPath) : [];
	const selection = diagnosticSelection({ manifest: ctx.manifest, changed });
	const label = labelAction({
		eventName: argument('--event') ?? process.env.GITHUB_EVENT_NAME ?? null,
		action: argument('--action') ?? null,
		labels,
	});
	// The switch is the activation boundary. While it is off, an event is a
	// certification run exactly as today, whatever label it carries.
	const active = process.env.VERIFY_READINESS === '1';
	const eventName = argument('--event') ?? process.env.GITHUB_EVENT_NAME ?? null;
	const diagnostic = active && eventName === 'pull_request' && !request.requested;
	const mode = !active
		? 'certification'
		: request.requested
			? 'preflight'
			: diagnostic
				? 'diagnostic'
				: 'certification';
	const output = {
		schemaVersion: 1,
		kind: 'readiness',
		active,
		request,
		selection,
		label,
		mode,
		collect: diagnostic ? 'none' : 'full',
		preflight: mode,
	};
	writeJson(argument('--out') ?? '.harness/verify/readiness.json', output);
	const githubOutput = argument('--github-output');
	if (githubOutput) {
		appendFileSync(
			githubOutput,
			`requested=${request.requested ? 1 : 0}\ntrigger=${request.trigger ?? ''}\nmode=${mode}\ncollect=${diagnostic ? 'none' : 'full'}\nsuites=${selection.suites.join('|')}\n`,
		);
	}
	console.log(
		`readiness: ${output.preflight}${request.trigger ? ` (${request.trigger})` : ''}, ` +
			`${selection.suites.length} diagnostic suites, collect ${selection.collect}`,
	);
	if (mode === 'preflight') {
		// A preflight is a real bound plan, never a placeholder. The plan is
		// produced after the readiness decision, so the record is written by a
		// second invocation that names it.
		const planPath = argument('--plan');
		if (!planPath) return;
		if (!existsSync(planPath)) fail(`readiness preflight needs a plan, ${planPath} is missing`);
		const admissionPath = argument('--admission');
		const preflight = readinessPreflight({
			plan: readJson(planPath),
			trigger: request.trigger,
			headSha: process.env.SOURCE_HEAD || head,
			executionHead: head,
			base: argument('--base') || null,
			admission: admissionPath && existsSync(admissionPath) ? readJson(admissionPath) : null,
		});
		writeJson('.harness/verify/readiness-preflight.json', { ...preflight, kind: 'preflight' });
	}
}

function commandRedMain() {
	const head = argument('--head') ?? process.env.GITHUB_SHA;
	if (!head) fail('red-main needs --head or GITHUB_SHA');
	const ctx = context({ revision: head });
	const certificationPath = argument('--certification');
	const purpose = argument('--purpose') ?? 'postsubmit';
	// A failed run that wrote no certification, an unreadable one, one for
	// another commit or one whose id does not name its bytes proves nothing.
	// Each is routed as an infrastructure failure, never as green.
	let certification = null;
	let reason = null;
	if (!certificationPath || !existsSync(certificationPath)) {
		reason = `no ${purpose} certification was produced`;
	} else {
		try {
			certification = readJson(certificationPath);
		} catch (error) {
			reason = `the ${purpose} certification is unreadable: ${error.message}`;
		}
	}
	if (certification && certification.headSha !== head) {
		reason = `the certification names ${certification.headSha ?? '(none)'}, not ${head}`;
	} else if (certification && !certificationIdVerifies(certification)) {
		reason = 'the certification id does not verify';
	}
	if (reason) {
		certification = infrastructureCertification({ purpose, headSha: head, reason });
	}
	const conclusion = argument('--conclusion');
	if (certification.status === 'complete' && conclusion && conclusion !== 'success') {
		// The job failed or was cancelled after writing a complete record; the
		// run is not green, so the record is not trusted on its own.
		certification = infrastructureCertification({
			purpose,
			headSha: head,
			reason: `the ${purpose} job concluded ${conclusion}`,
		});
	}
	const historyPath = argument('--history');
	let history = null;
	if (historyPath && existsSync(historyPath)) {
		const value = readJson(historyPath);
		history = Array.isArray(value) ? { commits: value, good: argument('--good') ?? null } : value;
	}
	const contradictionPath = argument('--contradiction');
	const contradiction =
		contradictionPath && existsSync(contradictionPath) ? readJson(contradictionPath) : null;
	const record = redMainRoute({
		head,
		base: argument('--base') ?? null,
		certification,
		manifest: ctx.manifest,
		history,
		contradiction,
		automation: process.env.VERIFY_RED_MAIN_AUTOMATION === '1',
		runUrl: argument('--run-url') ?? null,
	});
	writeJson(argument('--out') ?? '.harness/verify/red-main.json', record);
	console.log(
		record.red
			? `red-main: ${record.route} — ${record.failed.length} failed, ${record.unproven.length} unproven obligations, domains ${record.domains.map((entry) => entry.id).join(', ') || '(none)'}, revert ${record.revert?.required ? 'required' : 'not required'}`
			: 'red-main: green, nothing to route',
	);
}

function commandPromotion() {
	if (has('--instructions')) {
		const ctx = context();
		for (const line of activationSteps({ manifest: ctx.manifest })) console.log(line);
		return;
	}
	const sha =
		argument('--sha') ?? process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.RENDER_GIT_COMMIT;
	if (!sha) fail('promotion needs --sha or a deployment commit');
	const certificationPath = argument('--certification');
	const ctx = context({ revision: argument('--head') ?? 'HEAD' });
	const policyValue = verifierForRef(ROOT, argument('--verifier-ref') ?? 'origin/main').verifier;
	const certification =
		certificationPath && existsSync(certificationPath) ? readJson(certificationPath) : null;
	const decision = promotionDecision({
		certification,
		manifest: ctx.manifest,
		verifier: policyValue,
		sha,
	});
	writeJson(argument('--out') ?? '.harness/verify/promotion.json', decision);
	console.log(deploymentCheckReport(decision));
	if (!decision.promote) process.exitCode = 1;
}

function commandAnchor() {
	const base = argument('--base');
	const head = argument('--head') ?? process.env.GITHUB_SHA;
	if (!base || !head) fail('anchor needs --base and --head');
	const claimedPath = argument('--claimed') ?? '.harness/verify/certification.json';
	const claimed = existsSync(claimedPath) ? readJson(claimedPath) : null;
	const derived = readOptional(argument('--derived'));
	const qualification = readOptional(argument('--qualification'));
	const required = has('--require-qualification');
	const qualified =
		qualification?.headSha === head &&
		qualification?.baseSha === base &&
		qualification?.status === 'passed';
	const check = anchorCheck({ claimed, expected: derived, qualified: !required || qualified });
	const report = anchorReport({ claimed, expected: derived, check, verifierRevision: base });
	writeJson(argument('--out') ?? '.harness/verify/anchor.json', report);
	console.log(
		`anchor: ${check.ok ? 'matches' : 'REFUSED'} main's derivation at ${base.slice(0, 12)}`,
	);
	for (const mismatch of check.mismatches) console.log(`  ${mismatch}`);
	if (!check.ok) process.exitCode = 1;
}

function commandActivation() {
	const ctx = has('--worktree')
		? context({ worktree: true })
		: context({ revision: argument('--head') ?? 'HEAD' });
	const state = activationState({ manifest: ctx.manifest });
	writeJson('.harness/verify/activation.json', state);
	if (has('--json')) {
		console.log(JSON.stringify(state, null, 2));
		return;
	}
	for (const entry of state.switches) {
		console.log(
			`  ${entry.id.padEnd(18)} ${entry.enabled ? 'ON ' : 'off'} ${entry.variable} (C${entry.approval.slice(1)})`,
		);
	}
	console.log(`  live on merge      ${state.live.join(', ')}`);
	console.log(`  domains enabled    ${state.domains.enabled.join(', ') || '(none)'}`);
}

async function main() {
	const command = process.argv[2];
	if (command === 'manifest-check') commandManifestCheck();
	else if (command === 'plan') await commandPlan();
	else if (command === 'explain') commandExplain();
	else if (command === 'seal') commandSeal();
	else if (command === 'discovery-seal') commandDiscoverySeal();
	else if (command === 'discovery-materialize') commandDiscoveryMaterialize();
	else if (command === 'admit') await commandAdmit();
	else if (command === 'shadow-reuse') await commandShadowReuse();
	else if (command === 'shadow-compare') commandShadowCompare();
	else if (command === 'account') commandAccount();
	else if (command === 'run') await commandRun();
	else if (command === 'policy') commandPolicy();
	else if (command === 'postsubmit') await commandPostsubmit();
	else if (command === 'audit') commandAudit();
	else if (command === 'integration') commandIntegration();
	else if (command === 'safety-net') await commandSafetyNet();
	else if (command === 'certify') commandCertify();
	else if (command === 'readiness') commandReadiness();
	else if (command === 'red-main') commandRedMain();
	else if (command === 'promotion') commandPromotion();
	else if (command === 'anchor') commandAnchor();
	else if (command === 'activation') commandActivation();
	else
		fail(
			'usage: verify manifest-check|plan|explain|run|seal|discovery-seal|discovery-materialize|admit|shadow-reuse|shadow-compare|account|postsubmit|audit|safety-net|integration|certify|readiness|red-main|promotion|anchor|activation|policy',
		);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
	main().catch((error) => {
		console.error(`verify: ${error.message}`);
		process.exit(2);
	});
}
