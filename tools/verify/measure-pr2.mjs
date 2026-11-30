#!/usr/bin/env node
/**
 * PR2 measurement harness.
 *
 * It measures the pure engine (identity, admission, discovery reuse, planner
 * fallbacks) against the real PR1 evidence. It never runs test bodies and
 * never writes a trusted receipt: the fast job still runs while reuse is in
 * shadow. Runner-time numbers are read from the recorded historical jobs in
 * measurements.md and the Actions API, not inferred from local wall time.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';

import { digest } from './canonical.mjs';
import { admittedDiscovery, discoveryRecord } from './discovery.mjs';
import { aggregateParts, admitReceipt } from './admission.mjs';
import { isTestPath } from './canonical.mjs';
import { suiteComputation } from './computations.mjs';
import { loadManifest } from './manifest.mjs';
import { partRecord } from './records.mjs';
import { planDelta } from './planner.mjs';
import { committedEntries, runnerInfo, verifierDigest } from './snapshot.mjs';
import { decideFastReuse } from './reuse.mjs';

const ROOT = process.cwd();
const EVIDENCE = join(ROOT, '.harness/evidence');
const FAST = 'npm run test:fast';
const REPOSITORY = 'Biskiq/spatial-sketch-editor';
const manifest = loadManifest(ROOT);
const committed = committedEntries(ROOT, 'HEAD').entries;
// The measurement runs before the manifest is committed. Bind the working-tree
// manifest so the verifier digest covers the bytes being measured; CI always
// reads this file from the committed tree.
const manifestBytes = readFileSync(join(ROOT, manifest.path));
const entries = [
	...committed,
	{
		path: manifest.path,
		mode: '100644',
		blob: createHash('sha256').update(manifestBytes).digest('hex'),
		content: manifestBytes.toString('utf8'),
	},
].sort((a, b) => a.path.localeCompare(b.path));
const testPaths = entries.filter((entry) => isTestPath(entry.path)).map((entry) => entry.path);
const cohort = new Set(
	[
		...readFileSync('apps/editor/tests/helpers/isolation-cohort.ts', 'utf8').matchAll(
			/'(tests\/[^']+\.test\.ts)'/g,
		),
	].map((match) => `apps/editor/${match[1]}`),
);
const verifier = verifierDigest({ entries, manifest });
const runner = runnerInfo();

function timing(fn, iterations = 25) {
	const samples = [];
	for (let index = 0; index < iterations; index += 1) {
		const start = performance.now();
		const value = fn();
		samples.push(performance.now() - start);
		if (value === undefined) break;
	}
	samples.sort((a, b) => a - b);
	const at = (quantile) =>
		samples[Math.min(samples.length - 1, Math.floor(samples.length * quantile))];
	return {
		iterations: samples.length,
		medianMs: Number(at(0.5).toFixed(3)),
		p95Ms: Number(at(0.95).toFixed(3)),
		minMs: Number(samples[0].toFixed(3)),
		maxMs: Number(samples[samples.length - 1].toFixed(3)),
	};
}

function fastComputation(treeEntries = entries) {
	return suiteComputation({ entries: treeEntries, manifest, verifier, suite: FAST, runner });
}

const fastManifest = JSON.parse(readFileSync(join(EVIDENCE, 'test-fast.manifest.json'), 'utf8'));
const discovery = JSON.parse(readFileSync(join(EVIDENCE, 'discover.fast.cases.json'), 'utf8'));
const sealedEvidence = join(ROOT, '.harness/verify/measured-evidence');
mkdirSync(sealedEvidence, { recursive: true });
writeFileSync(
	join(sealedEvidence, 'discovery.fast.receipt.json'),
	JSON.stringify(
		discoveryRecord({
			lane: 'fast',
			kind: 'cases',
			files: discovery.files.map((file) => file.path),
			cases: discovery.cases.map((row) => ({ id: row.id, path: row.path })),
			verifier,
			entries,
			projection: 'docs-v1',
		}),
	),
);
const computation = fastComputation();
const inventory = {
	kind: 'cases',
	files: fastManifest.files.map((file) => ({
		path: file.path,
		cases: file.cases.map((test) => ({
			id: test.id,
			status: test.status,
			durationMs: test.durationMs,
		})),
	})),
	counts: fastManifest.counts,
	skipped: fastManifest.skipped,
	todo: fastManifest.todo,
};
const outcome = {
	ok: true,
	digest: digest({ kind: 'cases', ok: true, counts: fastManifest.counts }),
};
const producer = {
	repository: REPOSITORY,
	workflow: 'Merge gate',
	workflowPath: '.github/workflows/merge-gate.yml',
	event: 'merge_group',
	runId: 46386131228,
	attempt: 1,
	job: 'npm run test:fast',
	headSha: 'a'.repeat(40),
	headRepository: REPOSITORY,
	headBranch: 'gh-readonly-queue/main/pr-465',
	runner,
};
const part = partRecord({
	computation,
	producer,
	verifier: { digest: verifier.digest, policyEpoch: verifier.policyEpoch },
	suite: FAST,
	shard: null,
	inventory,
	outcome,
	payloadDigest: digest({ inventory, outcome }),
});
const composed = aggregateParts([part], { suite: FAST, computation, producer, verifier });
if (composed.error) throw new Error(composed.error);
const expectedCases = new Map();
for (const row of discovery.cases) expectedCases.set(row.id, (expectedCases.get(row.id) ?? 0) + 1);
const expectedInventory = {
	kind: 'cases',
	files: discovery.files.map((file) => file.path).sort(),
	cases: expectedCases,
};
const producerRun = {
	repository: REPOSITORY,
	workflowPath: '.github/workflows/merge-gate.yml',
	workflowName: 'Merge gate',
	event: 'merge_group',
	conclusion: 'success',
	headRepository: REPOSITORY,
	headBranch: producer.headBranch,
	runId: producer.runId,
	attempt: 1,
	headSha: producer.headSha,
	actorAuthorized: null,
};
const policy = {
	repository: REPOSITORY,
	verifierDigest: verifier.digest,
	epoch: manifest.policyEpoch,
};

function admit(treeEntries = entries) {
	return admitReceipt({
		receipt: composed.receipt,
		parts: [part],
		suite: FAST,
		entries: treeEntries,
		manifest,
		policy,
		currentVerifier: verifier,
		producerVerifier: verifier,
		producerRun,
		expectedInventory,
		runner,
	});
}

const hit = admit();
if (!hit.admitted) throw new Error(`measurement receipt was refused: ${hit.code} ${hit.reason}`);
const changedEntries = entries.map((entry) =>
	entry.path === 'apps/editor/src/lib/authoring/stage/stage-pick.ts'
		? { ...entry, blob: 'measurement-miss' }
		: entry,
);
const miss = admit(changedEntries);
if (miss.admitted) throw new Error('measurement miss unexpectedly admitted');

const admissionHit = timing(() => admit(entries), 20);
const admissionMiss = timing(() => admit(changedEntries), 20);
const discoveryReuse = timing(
	() =>
		admittedDiscovery({
			evidenceDirectory: sealedEvidence,
			lane: 'fast',
			entries,
			verifier,
			projection: 'docs-v1',
			requireCases: true,
		}),
	100,
);
const reuseDecision = timing(
	() =>
		decideFastReuse({
			entries,
			manifest,
			policy,
			currentVerifier: verifier,
			producer: { verifier, receiptProducer: producer, run: producerRun },
			parts: [part],
			evidenceDirectory: sealedEvidence,
			runner,
		}),
	10,
);

function plan(changed) {
	return planDelta({
		root: ROOT,
		manifest,
		base: null,
		head: 'HEAD',
		changed,
		testPaths,
		cohort,
		treeEntries: entries,
	});
}

const catalog = JSON.parse(readFileSync('tools/canaries/catalog.json', 'utf8'));
const canaryPlans = catalog.map((row) => {
	const value = plan([{ status: 'M', path: row.file }]);
	return {
		id: row.id,
		full: value.full,
		fastFiles: value.suites[FAST]?.files.length ?? 0,
		suites: Object.keys(value.suites),
	};
});
const historical = JSON.parse(readFileSync('tools/verify/fixtures/historical.json', 'utf8'));
const groupPlans = historical.groups.map((row) => {
	const value = plan(row.changed);
	return {
		runId: row.runId,
		full: value.full,
		fallbacks: value.fallbacks.map((fallback) => fallback.code),
		fastFiles: value.suites[FAST]?.files.length ?? 0,
	};
});
const docsPlan = plan([{ status: 'M', path: 'docs/README.md' }]);
const lockPlan = plan([{ status: 'M', path: 'package-lock.json' }]);
const emptyPlan = plan([]);

const jobs = JSON.parse(
	execFileSync('gh', ['api', `repos/${REPOSITORY}/actions/runs/46386131228/jobs?per_page=100`], {
		encoding: 'utf8',
		maxBuffer: 32 * 1024 * 1024,
	}),
).jobs;
const fastJob = jobs.find((job) => job.name === FAST);
const groupStart = Math.min(...jobs.map((job) => Date.parse(job.started_at)));
const groupEnd = Math.max(...jobs.map((job) => Date.parse(job.completed_at)));
const fastSeconds = fastJob
	? Math.round((Date.parse(fastJob.completed_at) - Date.parse(fastJob.started_at)) / 1000)
	: null;
const groupSeconds = Math.round((groupEnd - groupStart) / 1000);

const med = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
};

const report = {
	schemaVersion: 1,
	kind: 'pr2-measurements',
	at: new Date().toISOString(),
	revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
	runner,
	fast: {
		files: fastManifest.counts.files,
		cases: fastManifest.counts.cases,
		localDurationMs: fastManifest.durationMs,
	},
	identity: {
		computation: computation.id,
		verifier: verifier.digest,
		expectedCases: expectedCases.size,
	},
	admission: {
		hit: hit.admitted,
		missCode: miss.code,
		hitLatency: admissionHit,
		missLatency: admissionMiss,
	},
	discovery: { reuseLatency: discoveryReuse, canonicalDiscoverySeconds: 200 },
	reuse: {
		decisionLatency: reuseDecision,
		admitted: hit.admitted,
		shadow: true,
	},
	planner: {
		canaries: {
			count: canaryPlans.length,
			full: canaryPlans.filter((row) => row.full).length,
			medianFastFiles: med(canaryPlans.map((row) => row.fastFiles)),
			maxFastFiles: Math.max(...canaryPlans.map((row) => row.fastFiles)),
		},
		groups: {
			count: groupPlans.length,
			full: groupPlans.filter((row) => row.full).length,
			medianFastFiles: med(groupPlans.map((row) => row.fastFiles)),
			maxFastFiles: Math.max(...groupPlans.map((row) => row.fastFiles)),
			fallbacks: groupPlans.flatMap((row) => row.fallbacks),
		},
		fallbacks: {
			docsOnly: { full: docsPlan.full, fastFiles: docsPlan.suites[FAST]?.files.length ?? 0 },
			lockfile: { full: lockPlan.full, reasons: lockPlan.fallbacks.map((row) => row.code) },
			emptyDelta: { full: emptyPlan.full, reasons: emptyPlan.fallbacks.map((row) => row.code) },
		},
	},
	runnerConsumption: {
		groupRunId: 46386131228,
		groupFastJobSeconds: fastSeconds,
		groupWorkflowSeconds: groupSeconds,
		// The fast job is the tail. With an exact-tree hit the remaining tail is
		// the API job plus the gate; both are read from the same run.
		groupTailAfterFastRemovedSeconds: (() => {
			const api = jobs.find((job) => job.name === 'npm run test:api');
			const gate = jobs.find((job) => job.name === 'merge gate');
			if (!api || !gate) return null;
			return Math.round(
				(Date.parse(api.completed_at) - groupStart) / 1000 +
					(Date.parse(gate.completed_at) - Date.parse(gate.started_at)) / 1000,
			);
		})(),
		note: 'Shadow reuse saves nothing while the fresh fast job still runs; these are the B1-only numbers.',
	},
};

mkdirSync(dirname(join(ROOT, '.harness/verify/pr2-measurements.json')), { recursive: true });
writeFileSync(
	join(ROOT, '.harness/verify/pr2-measurements.json'),
	`${JSON.stringify(report, null, 2)}\n`,
);
console.log(JSON.stringify(report, null, 2));
