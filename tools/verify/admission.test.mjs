/**
 * Adversarial admission corpus.
 *
 * One valid receipt and one deliberate change per invariant: A1 trusted
 * producer, A2 admitted verifier, A3 exact computation, A4 complete
 * population, A5 freshness, A6 integrity/quarantine, A7 fail closed.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { digest } from './canonical.mjs';
import { aggregateParts, admitReceipt } from './admission.mjs';
import { partRecord } from './records.mjs';
import { verifierDigest } from './snapshot.mjs';
import {
	REPOSITORY,
	baseEntries,
	casesInventory,
	entry,
	expectComputation,
	fixtureManifest,
	makePart,
	producerFor,
	producerRunFor,
} from './testkit.mjs';

const SUITE = 'npm run test:fast';

function fixture({
	manifest = fixtureManifest(),
	entries = baseEntries(),
	producer = producerFor(),
	suite = SUITE,
	mainBlobs = {},
} = {}) {
	const { verifier, computation } = expectComputation({ entries, manifest, suite, mainBlobs });
	const part = makePart({ computation, verifier, producer, suite });
	const composed = aggregateParts([part], {
		suite,
		computation,
		producer,
		verifier,
	});
	assert.equal(composed.error, undefined);
	return {
		manifest,
		entries,
		producer,
		verifier,
		computation,
		part,
		receipt: composed.receipt,
		inventory: casesInventory(),
	};
}

function admit(value, overrides = {}) {
	return admitReceipt({
		receipt: value.receipt,
		parts: [value.part],
		suite: SUITE,
		entries: value.entries,
		manifest: value.manifest,
		policy: { repository: REPOSITORY, verifierDigest: value.verifier.digest, epoch: 1 },
		currentVerifier: value.verifier,
		producerVerifier: value.verifier,
		producerRun: producerRunFor(value.producer),
		expectedInventory: value.inventory,
		runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
		...overrides,
	});
}

test('the positive control is admitted', () => {
	const value = fixture();
	const result = admit(value);
	assert.equal(result.admitted, true, result.reason);
});

test('A1 refuses a fork, a foreign repository, a failed run and an unauthorized dispatch', () => {
	const fork = fixture({ producer: producerFor({ event: 'pull_request' }) });
	assert.equal(
		admit(fork, { producerRun: { ...producerRunFor(fork.producer), headRepository: 'fork/repo' } })
			.code,
		'A1',
	);
	const value = fixture();
	assert.equal(
		admit(value, { producerRun: { ...producerRunFor(value.producer), repository: 'other/repo' } })
			.code,
		'A1',
	);
	assert.equal(
		admit(value, { producerRun: { ...producerRunFor(value.producer), conclusion: 'failure' } })
			.code,
		'A1',
	);
	const dispatch = fixture({ producer: producerFor({ event: 'workflow_dispatch' }) });
	assert.equal(
		admit(dispatch, {
			producerRun: { ...producerRunFor(dispatch.producer), actorAuthorized: false },
		}).code,
		'A1',
	);
});

test('A1 refuses a receipt whose execution head is not the trusted run head', () => {
	const value = fixture();
	assert.equal(
		admit(value, {
			producerRun: { ...producerRunFor(value.producer), executionHead: 'f'.repeat(40) },
		}).code,
		'A1',
	);
});

test('A1 refuses a receipt composed from two producer attempts', () => {
	const value = fixture();
	const forkProducer = producerFor({ runId: 43, headRepository: 'fork/repo' });
	const forkPart = makePart({
		computation: value.computation,
		verifier: value.verifier,
		producer: forkProducer,
		suite: SUITE,
	});
	const composed = aggregateParts([value.part, forkPart], {
		suite: SUITE,
		computation: value.computation,
		producer: value.producer,
		verifier: value.verifier,
	});
	assert.match(composed.error, /producer attempt/);
	assert.equal(admit(value, { parts: [value.part, forkPart] }).code, 'A1');
});

test('A2 refuses a verifier the producing run did not use and a verifier change', () => {
	const value = fixture();
	assert.equal(
		admit(value, { producerVerifier: { digest: 'not-the-current-verifier', policyEpoch: 1 } }).code,
		'A2',
	);
	const changedHarness = baseEntries().map((row) =>
		row.path === 'tools/harness/run-suite.mjs' ? { ...row, blob: 'changed-harness' } : row,
	);
	const producerVerifier = verifierDigest({ entries: changedHarness, manifest: value.manifest });
	assert.notEqual(producerVerifier.digest, value.verifier.digest);
	assert.equal(admit(value, { producerVerifier }).code, 'A2');
});

test('A3 refuses a different candidate tree and a docs difference for a projected obligation', () => {
	const value = fixture();
	const changed = baseEntries().map((row) =>
		row.path === 'apps/editor/src/value.ts'
			? entry('apps/editor/src/value.ts', 'export const value = 2;\n')
			: row,
	);
	assert.equal(admit(value, { entries: changed }).code, 'A3');

	const docsChanged = baseEntries({ docs: 'docs/v2.md' });
	const projected = admit(value, { entries: docsChanged });
	assert.equal(projected.admitted, true, projected.reason);

	const readsDocs = fixtureManifest({ readsDocs: true });
	const full = fixture({ manifest: readsDocs });
	const fullDocsChanged = admit(full, { entries: baseEntries({ docs: 'docs/v2.md' }) });
	assert.equal(fullDocsChanged.code, 'A3');
});

test('A4 refuses a missing case, an extra case, a skip, a file-only inventory and a failed command', () => {
	const value = fixture();
	assert.equal(
		admit(value, {
			expectedInventory: casesInventory({
				ids: [`${value.inventory.files[0]}::case`, `${value.inventory.files[0]}::second`],
			}),
		}).code,
		'A4',
	);
	const extra = fixture();
	const extraPart = partWithCases(extra, [
		`${extra.inventory.files[0]}::case`,
		`${extra.inventory.files[0]}::extra`,
	]);
	assert.equal(admit(extra, { parts: [extraPart] }).code, 'A4');

	const skipped = fixture();
	const skippedPart = partWithCases(skipped, [`${skipped.inventory.files[0]}::case`], 'skipped');
	assert.equal(admit(skipped, { parts: [skippedPart] }).code, 'A4');

	assert.equal(
		admit(value, {
			expectedInventory: { kind: 'files', files: ['apps/editor/tests/fixture.test.ts'] },
		}).code,
		'A4',
	);

	const commandManifest = fixtureManifest({
		suite: 'npm run check',
		lane: 'checks',
		tests: [],
		envelope: ['apps/editor/src/**'],
	});
	const command = fixture({ manifest: commandManifest, suite: 'npm run check' });
	const passingPart = makePart({
		computation: command.computation,
		verifier: command.verifier,
		producer: command.producer,
		suite: 'npm run check',
		shard: null,
		kind: 'command',
		exitCode: 0,
	});
	const failingPart = makePart({
		computation: command.computation,
		verifier: command.verifier,
		producer: command.producer,
		suite: 'npm run check',
		shard: null,
		kind: 'command',
		exitCode: 1,
	});
	const commandReceipt = aggregateParts([passingPart], {
		suite: 'npm run check',
		computation: command.computation,
		producer: command.producer,
		verifier: command.verifier,
	}).receipt;
	const commandResult = admitReceipt({
		receipt: commandReceipt,
		parts: [failingPart],
		suite: 'npm run check',
		entries: command.entries,
		manifest: commandManifest,
		policy: { repository: REPOSITORY, verifierDigest: command.verifier.digest, epoch: 1 },
		currentVerifier: command.verifier,
		producerVerifier: command.verifier,
		producerRun: producerRunFor(command.producer),
		expectedInventory: { kind: 'command', exitCode: 0 },
		runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
	});
	assert.equal(commandResult.code, 'A4');
});

test('A5 refuses a device obligation even when the computation matches', () => {
	const manifest = fixtureManifest({ freshness: 'device' });
	const value = fixture({ manifest });
	const result = admit(value);
	assert.equal(result.code, 'A5');
});

test('A5 admits a history obligation on the docs projection and refuses a changed ledger', () => {
	const manifest = fixtureManifest({ freshness: 'history' });
	const value = fixture({ manifest });
	const docsChanged = baseEntries({ docs: 'docs/v2.md' });
	const projected = admit(value, { entries: docsChanged });
	assert.equal(projected.admitted, true, projected.reason);

	const declared = {
		...manifest,
		obligations: [
			{
				...manifest.obligations[0],
				declaredInputs: [{ name: 'ledger', path: 'docs/ledger.json', source: 'main' }],
			},
		],
	};
	// The producer executed with ledger A; the candidate's independently
	// resolved main ledger is B. The receipt itself is not the freshness
	// authority, so this is an A5 refusal even though the receipt is intact.
	const ledgerValue = fixture({
		manifest: declared,
		mainBlobs: { 'docs/ledger.json': 'producer-ledger' },
	});
	const refused = admit(ledgerValue, {
		entries: docsChanged,
		mainBlobs: { 'docs/ledger.json': 'candidate-ledger' },
	});
	assert.equal(refused.code, 'A5');
	assert.match(refused.reason, /history input changed/);

	// Missing candidate input refuses at A3 before freshness is evaluated.
	const missing = admit(ledgerValue, { entries: docsChanged, mainBlobs: {} });
	assert.equal(missing.code, 'A3');
	assert.match(missing.reason, /required execution input is missing/);

	// A producer that omitted its execution input is also refused.
	const producerMissing = admit(ledgerValue, {
		entries: docsChanged,
		mainBlobs: { 'docs/ledger.json': 'producer-ledger' },
		producerInputs: {},
	});
	assert.equal(producerMissing.code, 'A3');
	assert.match(producerMissing.reason, /producer execution input is missing/);
});

test('A6 refuses a tampered receipt, a quarantined computation and a broken part digest', () => {
	const tampered = fixture();
	tampered.receipt = {
		...tampered.receipt,
		outcome: { ...tampered.receipt.outcome, digest: 'tampered' },
	};
	assert.equal(admit(tampered).code, 'A6');

	const quarantined = fixture();
	assert.equal(admit(quarantined, { store: { isQuarantined: () => true } }).code, 'A6');

	const brokenPart = fixture();
	brokenPart.part = { ...brokenPart.part, payloadDigest: 'broken' };
	assert.equal(admit(brokenPart).code, 'A6');
});

test('A7 fails closed when a store lookup throws', () => {
	const value = fixture();
	const result = admit(value, {
		store: {
			isQuarantined() {
				throw new Error('store unavailable');
			},
		},
	});
	assert.equal(result.code, 'A7');
	assert.match(result.reason, /store unavailable/);
});

function partWithCases(value, ids, status = 'passed') {
	const inventory = {
		kind: 'cases',
		files: [
			{
				path: value.inventory.files[0],
				cases: ids.map((id) => ({ id, status, durationMs: 1 })),
			},
		],
		counts: {
			files: 1,
			cases: ids.length,
			passed: status === 'passed' ? ids.length : 0,
			failed: status === 'failed' ? ids.length : 0,
			skipped: status === 'skipped' ? ids.length : 0,
			todo: 0,
		},
		skipped: status === 'skipped' ? ids : [],
		todo: [],
	};
	const outcome = { ok: status === 'passed', digest: digest({ inventory, status }) };
	return partRecord({
		computation: value.computation,
		producer: value.producer,
		verifier: { digest: value.verifier.digest, policyEpoch: 1 },
		suite: SUITE,
		shard: '1/2',
		inventory,
		outcome,
		payloadDigest: digest({ inventory, outcome }),
	});
}
