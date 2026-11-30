/**
 * Workflow-facing seal and admission path.
 *
 * A real run-suite invocation writes the execution-owned manifest. The CLI
 * seals that manifest; the admission verifier then consumes the resulting
 * receipt part. The source head and synthetic execution head are deliberately
 * different so a test cannot pass by collapsing them.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { aggregateParts, admitReceipt } from './admission.mjs';
import { suiteComputation } from './computations.mjs';
import { loadManifest } from './manifest.mjs';
import { committedEntries, runnerInfo, verifierAt } from './snapshot.mjs';
import { storedZip } from './testkit.mjs';

const ROOT = process.cwd();
const REPOSITORY = 'Biskiq/spatial-sketch-editor';

function jsonResponse(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' },
	});
}

test('run-suite producer -> CLI seal -> admission uses separate source and execution heads', {
	timeout: 60_000,
}, async () => {
	const evidence = mkdtempSync(join(tmpdir(), 'biskiq-workflow-seal-'));
	const sourceHead = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
		cwd: ROOT,
		encoding: 'utf8',
	}).trim();
	const env = {
		...process.env,
		EVIDENCE_DIR: evidence,
		GITHUB_REPOSITORY: REPOSITORY,
		GITHUB_WORKFLOW: 'Merge gate',
		GITHUB_EVENT_NAME: 'merge_group',
		GITHUB_RUN_ID: '9001',
		GITHUB_RUN_ATTEMPT: '1',
		GITHUB_JOB: 'checks',
		GITHUB_SHA: 'HEAD',
		SOURCE_HEAD: sourceHead,
		GITHUB_HEAD_REF: 'codex/incremental-verification-pr2',
		GITHUB_REF_NAME: 'merge-queue/pr-472',
	};
	const run = execFileSync(
		process.execPath,
		['tools/harness/run-suite.mjs', '--suite', 'npm run check:camera-core'],
		{ cwd: ROOT, env, encoding: 'utf8' },
	);
	assert.match(run, /run-suite: npm run check:camera-core/);
	const manifest = JSON.parse(
		readFileSync(join(evidence, 'check-camera-core.manifest.json'), 'utf8'),
	);
	assert.equal(manifest.producer.sourceHead, sourceHead);
	assert.equal(manifest.producer.executionHead, 'HEAD');
	assert.notEqual(manifest.producer.sourceHead, manifest.producer.executionHead);
	assert.ok(manifest.executionInputs !== null);

	const seal = execFileSync(
		process.execPath,
		['tools/verify/cli.mjs', 'seal', '--evidence', evidence],
		{
			cwd: ROOT,
			env: { ...env, GITHUB_SHA: 'HEAD' },
			encoding: 'utf8',
		},
	);
	assert.match(seal, /seal: 1 receipt parts, 1 suite receipts/);
	const part = JSON.parse(
		readFileSync(join(evidence, 'check-camera-core.receipt-part.json'), 'utf8'),
	);
	assert.equal(part.producer.sourceHead, sourceHead);
	assert.equal(part.producer.executionHead, 'HEAD');
	assert.equal(part.suite, 'npm run check:camera-core');

	// Treat the sealed part as an artifact and retrieve it through the same
	// GitHub store the workflow uses. No direct handoff of the in-memory part.
	const zip = storedZip({
		'evidence-check-camera-core/check-camera-core.receipt-part.json': JSON.stringify(part),
	});
	const zipDigest = createHash('sha256').update(zip).digest('hex');
	const { GitHubArtifactStore } = await import('./store.mjs');
	const store = new GitHubArtifactStore({
		repository: REPOSITORY,
		token: 'test-token',
		fetchImpl: async (url) => {
			if (url.includes('/actions/runs?')) {
				return jsonResponse({
					workflow_runs: [
						{
							id: 9001,
							event: 'merge_group',
							head_sha: sourceHead,
							conclusion: 'success',
							path: '.github/workflows/merge-gate.yml',
						},
					],
				});
			}
			if (url.includes('/actions/runs/9001/artifacts')) {
				return jsonResponse({
					artifacts: [
						{
							id: 7,
							name: 'evidence-check-camera-core',
							digest: `sha256:${zipDigest}`,
							expired: false,
						},
					],
				});
			}
			if (url.includes('/actions/artifacts/7/zip')) return new Response(zip, { status: 200 });
			return jsonResponse({}, 404);
		},
	});
	const runs = await store.findRuns({ headSha: sourceHead, event: 'merge_group' });
	assert.equal(runs.length, 1);
	const artifacts = await store.runEvidence(9001, 'evidence-check-camera-core');
	assert.equal(artifacts.length, 1);
	const partEntry = [...artifacts[0].files].find(([name]) =>
		name.endsWith('check-camera-core.receipt-part.json'),
	);
	assert.ok(partEntry);
	const retrievedPart = JSON.parse(partEntry[1].toString('utf8'));
	assert.equal(retrievedPart.computationId, part.computationId);
	assert.equal(retrievedPart.producer.sourceHead, sourceHead);

	const manifestValue = loadManifest(ROOT);
	const { verifier } = verifierAt(ROOT, { revision: 'HEAD' });
	const entries = committedEntries(ROOT, 'HEAD').entries;
	const computation = suiteComputation({
		entries,
		manifest: manifestValue,
		verifier,
		suite: 'npm run check:camera-core',
		env,
		mainBlobs: manifest.executionInputs,
		runner: manifest.producer.runner,
	});
	const { receipt } = aggregateParts([retrievedPart], {
		suite: 'npm run check:camera-core',
		computation,
		producer: manifest.producer,
		verifier,
	});
	const admitted = admitReceipt({
		receipt,
		parts: [retrievedPart],
		suite: 'npm run check:camera-core',
		entries,
		manifest: manifestValue,
		policy: { repository: REPOSITORY, verifierDigest: verifier.digest, epoch: 1 },
		currentVerifier: verifier,
		producerVerifier: verifier,
		producerRun: {
			repository: REPOSITORY,
			workflowPath: '.github/workflows/merge-gate.yml',
			workflowName: 'Merge gate',
			event: 'merge_group',
			conclusion: 'success',
			headRepository: REPOSITORY,
			headBranch: 'codex/incremental-verification-pr2',
			runId: 9001,
			attempt: 1,
			sourceHead,
			headSha: sourceHead,
		},
		expectedInventory: { kind: 'command', exitCode: 0 },
		runner: runnerInfo(),
		mainBlobs: manifest.executionInputs,
		env,
	});
	assert.equal(admitted.admitted, true, admitted.reason);

	// Named refusals through the same artifact-backed admission path. A valid
	// hit is not enough: each trust boundary must be able to say no.
	const sourceMismatch = admitReceipt({
		receipt,
		parts: [retrievedPart],
		suite: 'npm run check:camera-core',
		entries,
		manifest: manifestValue,
		policy: { repository: REPOSITORY, verifierDigest: verifier.digest, epoch: 1 },
		currentVerifier: verifier,
		producerVerifier: verifier,
		producerRun: {
			repository: REPOSITORY,
			workflowPath: '.github/workflows/merge-gate.yml',
			event: 'merge_group',
			conclusion: 'success',
			headRepository: REPOSITORY,
			runId: 9001,
			attempt: 1,
			sourceHead: 'f'.repeat(40),
		},
		expectedInventory: { kind: 'command', exitCode: 0 },
		runner: runnerInfo(),
		mainBlobs: manifest.executionInputs,
		env,
	});
	assert.equal(sourceMismatch.code, 'A1');

	const brokenPart = admitReceipt({
		receipt,
		parts: [{ ...retrievedPart, payloadDigest: 'broken' }],
		suite: 'npm run check:camera-core',
		entries,
		manifest: manifestValue,
		policy: { repository: REPOSITORY, verifierDigest: verifier.digest, epoch: 1 },
		currentVerifier: verifier,
		producerVerifier: verifier,
		producerRun: {
			repository: REPOSITORY,
			workflowPath: '.github/workflows/merge-gate.yml',
			event: 'merge_group',
			conclusion: 'success',
			headRepository: REPOSITORY,
			runId: 9001,
			attempt: 1,
			sourceHead,
		},
		expectedInventory: { kind: 'command', exitCode: 0 },
		runner: runnerInfo(),
		mainBlobs: manifest.executionInputs,
		env,
	});
	assert.equal(brokenPart.code, 'A6');

	const cameraObligation = manifestValue.obligations.find((obligation) =>
		Object.values(obligation.producers ?? {}).includes('npm run check:camera-core'),
	);
	assert.ok(cameraObligation);
	const withRequiredInput = {
		...manifestValue,
		obligations: manifestValue.obligations.map((obligation) =>
			obligation.id === cameraObligation.id
				? {
						...obligation,
						freshness: 'history',
						declaredInputs: [{ name: 'ledger', path: 'docs/ledger.json', source: 'main' }],
					}
				: obligation,
		),
	};
	const missingInput = admitReceipt({
		receipt,
		parts: [retrievedPart],
		suite: 'npm run check:camera-core',
		entries,
		manifest: withRequiredInput,
		policy: { repository: REPOSITORY, verifierDigest: verifier.digest, epoch: 1 },
		currentVerifier: verifier,
		producerVerifier: verifier,
		producerRun: {
			repository: REPOSITORY,
			workflowPath: '.github/workflows/merge-gate.yml',
			event: 'merge_group',
			conclusion: 'success',
			headRepository: REPOSITORY,
			runId: 9001,
			attempt: 1,
			sourceHead,
		},
		expectedInventory: { kind: 'command', exitCode: 0 },
		runner: runnerInfo(),
		mainBlobs: {},
		env,
	});
	assert.equal(missingInput.code, 'A3');
	assert.match(missingInput.reason, /required execution input is missing/);
	rmSync(evidence, { recursive: true, force: true });
});
