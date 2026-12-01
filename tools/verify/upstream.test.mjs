/**
 * Upstream admission and scheduling controls.
 *
 * Discovery is admitted from another run only under the trusted-producer rule
 * (A1), main's verifier (A2) and the candidate's own collection identity (A3),
 * with an exact-case inventory (A4). A hit removes a job only when its switch
 * is on; a shadow decision never does.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { discoveryRecord } from './discovery.mjs';
import { buildPlan, admittedSuites } from '../harness/matrix.mjs';
import { admitDiscoveryRecord, producerRunFor, suiteForLane } from './upstream.mjs';
import {
	REPOSITORY,
	baseEntries,
	expectComputation,
	fixtureManifest,
	producerFor,
	producerRunFor as runFor,
} from './testkit.mjs';

const FILE = 'apps/editor/tests/fixture.test.ts';
const CASE = `${FILE}::case`;
const RUNNER = { os: 'linux', arch: 'x64', image: 'ubuntu24' };
const POLICY = { repository: REPOSITORY, verifierDigest: null, epoch: 1 };

function fixture() {
	const entries = baseEntries();
	const manifest = fixtureManifest();
	const { verifier } = expectComputation({ entries, manifest });
	const producer = producerFor({
		runId: 9001,
		sourceHead: 'b'.repeat(40),
		executionHead: 'c'.repeat(40),
	});
	const record = discoveryRecord({
		lane: 'fast',
		kind: 'cases',
		files: [FILE],
		cases: [{ id: CASE, path: FILE }],
		verifier,
		entries,
		projection: 'docs-v1',
		env: {},
		runner: RUNNER,
		producer,
	});
	return { entries, manifest, verifier, producer, record };
}

function admit(value, overrides = {}) {
	return admitDiscoveryRecord({
		record: value.record,
		lane: 'fast',
		entries: value.entries,
		verifier: value.verifier,
		projection: 'docs-v1',
		producerRun: runFor(value.producer),
		producerVerifier: value.verifier,
		policy: POLICY,
		env: {},
		runner: RUNNER,
		...overrides,
	});
}

test('a discovery from the trusted producer is admitted', () => {
	const value = fixture();
	const decision = admit(value);
	assert.equal(decision.hit, true, decision.reason);
	assert.equal(typeof decision.identity, 'string');
});

test('a fork producer is refused at A1', () => {
	const value = fixture();
	const fork = { ...value.producer, headRepository: 'fork/repo', headBranch: 'fork:main' };
	const decision = admit(value, {
		record: { ...value.record, producer: fork },
		producerRun: runFor(fork),
	});
	assert.equal(decision.hit, false);
	assert.equal(decision.code, 'A1');
	assert.match(decision.reason, /fork/);
});

test('a producer that names another source head is refused at A1', () => {
	const value = fixture();
	const decision = admit(value, {
		producerRun: { ...runFor(value.producer), sourceHead: 'd'.repeat(40) },
	});
	assert.equal(decision.hit, false);
	assert.equal(decision.code, 'A1');
});

test('a producer verifier that is not admitted is refused at A2', () => {
	const value = fixture();
	const decision = admit(value, { producerVerifier: { ...value.verifier, digest: 'other' } });
	assert.equal(decision.hit, false);
	assert.equal(decision.code, 'A2');
});

test('a changed tree, a missing producer and a file-only record are refused', () => {
	const value = fixture();
	const changed = value.entries.map((row) =>
		row.path === 'apps/editor/src/value.ts' ? { ...row, blob: 'changed' } : row,
	);
	assert.equal(admit(value, { entries: changed }).code, 'A3');
	const fileOnly = discoveryRecord({
		lane: 'fast',
		kind: 'files',
		files: [FILE],
		verifier: value.verifier,
		entries: value.entries,
		projection: 'docs-v1',
		env: {},
		runner: RUNNER,
		producer: value.producer,
	});
	assert.equal(admit(value, { record: fileOnly }).code, 'A4');
	const noProducer = { ...value.record, producer: null };
	assert.equal(admit(value, { record: noProducer }).code, 'A1');
});

test('the run source identity is head_sha, and the execution head is never inferred', () => {
	const candidate = 'b'.repeat(40);
	const base = {
		id: 1,
		event: 'pull_request',
		conclusion: 'success',
		path: '.github/workflows/merge-gate.yml',
		name: 'Merge gate',
		head_sha: candidate,
		// GitHub frequently returns no pull-request metadata at all.
		pull_requests: [],
	};
	const value = producerRunFor(base, { repository: REPOSITORY, candidate });
	assert.equal(value.sourceHead, candidate);
	// The execution head comes from the receipt and is verified from git.
	assert.equal(value.executionHead, null);
	assert.equal(
		producerRunFor({ ...base, head_sha: 'c'.repeat(40) }, { repository: REPOSITORY, candidate }),
		null,
	);
	assert.equal(
		producerRunFor(
			{ ...base, pull_requests: [{ head: { sha: 'e'.repeat(40) } }] },
			{ repository: REPOSITORY, candidate },
		),
		null,
	);
	assert.equal(
		producerRunFor(
			{ ...base, pull_requests: [{ head: { sha: candidate } }] },
			{ repository: REPOSITORY, candidate },
		).sourceHead,
		candidate,
	);
});

test('a scheduled plan is unchanged and an applied hit removes the fast shards', () => {
	const scheduled = buildPlan('full', { heavy: true, api: true });
	assert.equal(scheduled.fastShards, 4);
	assert.equal(scheduled.lanes.fast, 4);
	assert.ok(scheduled.requiredSuites.includes('npm run test:fast'));
	assert.ok(scheduled.include.some((entry) => entry.lane === 'fast'));

	const admitted = buildPlan('full', {
		heavy: true,
		api: true,
		admitted: ['npm run test:fast'],
	});
	assert.equal(admitted.fastShards, 0);
	assert.equal(admitted.lanes.fast, 0);
	assert.equal(admitted.requiredSuites.includes('npm run test:fast'), false);
	assert.equal(
		admitted.include.some((entry) => entry.lane === 'fast'),
		false,
	);
	// Every other job keeps its obligation.
	assert.ok(admitted.requiredSuites.includes('npm run test:api'));
	assert.ok(admitted.requiredSuites.includes('npm run test:arch'));
	assert.ok(admitted.requiredSuites.includes('npm run build'));
	assert.ok(admitted.include.some((entry) => entry.lane === 'arch'));
});

test('only an admitted and applied decision may remove a job', () => {
	const receipt = { hit: true, receipt: {} };
	assert.deepEqual(admittedSuites(null), []);
	assert.deepEqual(
		admittedSuites({
			kind: 'admission',
			applied: { fast: false },
			fast: receipt,
		}),
		[],
	);
	assert.deepEqual(
		admittedSuites({ kind: 'admission', applied: { fast: true }, fast: { hit: false } }),
		[],
	);
	assert.deepEqual(admittedSuites({ kind: 'admission', applied: { fast: true }, fast: receipt }), [
		'npm run test:fast',
	]);
});

test('every discovery lane maps to a suite in the manifest', () => {
	const manifest = fixtureManifest();
	assert.equal(suiteForLane(manifest, 'fast'), 'npm run test:fast');
	assert.equal(suiteForLane(manifest, 'arch'), null);
});
