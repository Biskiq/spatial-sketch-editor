/**
 * Store integrity controls: local immutability, contradiction quarantine,
 * GitHub artifact digest verification and the ZIP reader.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';

import { LocalStore, GitHubArtifactStore } from './store.mjs';
import { receiptDigest } from './snapshot.mjs';
import { readZip } from './zip.mjs';
import {
	baseEntries,
	compose,
	expectComputation,
	fixtureManifest,
	makePart,
	producerFor,
	storedZip,
	tempRoot,
} from './testkit.mjs';

const _SUITE = 'npm run test:fast';

function fixture() {
	const entries = baseEntries();
	const manifest = fixtureManifest();
	const producer = producerFor();
	const { verifier, computation } = expectComputation({ entries, manifest });
	const part = makePart({ computation, verifier, producer });
	const { receipt } = compose([part], { computation, producer, verifier });
	return { entries, manifest, producer, verifier, computation, part, receipt };
}

test('the local store round-trips a receipt and a discovery record', () => {
	const root = tempRoot();
	const store = new LocalStore(root.root);
	const value = fixture();
	store.putReceipt(value.receipt);
	assert.equal(store.getReceipt(value.computation.id).receiptDigest, value.receipt.receiptDigest);
	const discovery = { identity: 'id', digest: 'digest', lane: 'fast' };
	store.putDiscovery(discovery);
	assert.equal(store.getDiscovery('id').digest, 'digest');
	root.remove();
});

test('contradictory outcomes for one computation quarantine it', () => {
	const root = tempRoot();
	const store = new LocalStore(root.root);
	const value = fixture();
	store.putReceipt(value.receipt);
	const contradictory = {
		...value.receipt,
		producer: { ...value.receipt.producer, runId: 43 },
		outcome: { ok: true, digest: 'other' },
	};
	// Re-digest the receipt so the store reaches the outcome comparison.
	contradictory.receiptDigest = receiptDigest(contradictory);
	assert.throws(() => store.putReceipt(contradictory), /contradictory outcomes/);
	assert.equal(store.isQuarantined(value.computation.id), true);
	assert.equal(store.getReceipt(value.computation.id), null);
	root.remove();
});

test('contradictory receipts for one producer attempt quarantine it', () => {
	const root = tempRoot();
	const store = new LocalStore(root.root);
	const value = fixture();
	store.putReceipt(value.receipt);
	const contradictory = {
		...value.receipt,
		inventory: {
			...value.receipt.inventory,
			counts: { ...value.receipt.inventory.counts, cases: 2 },
		},
	};
	contradictory.receiptDigest = receiptDigest(contradictory);
	assert.throws(() => store.putReceipt(contradictory), /contradictory receipts/);
	assert.equal(store.isQuarantined(value.computation.id), true);
	root.remove();
});

test('a tampered receipt is rejected before storage', () => {
	const root = tempRoot();
	const store = new LocalStore(root.root);
	const value = fixture();
	const tampered = { ...value.receipt, outcome: { ...value.receipt.outcome, digest: 'tampered' } };
	assert.throws(() => store.putReceipt(tampered), /digest does not verify/);
	root.remove();
});

test('the ZIP reader extracts stored entries', () => {
	const zip = storedZip({ 'evidence/one.json': '{"one":1}', 'evidence/two.txt': 'two' });
	const files = readZip(zip);
	assert.equal(files.get('evidence/one.json').toString('utf8'), '{"one":1}');
	assert.equal(files.get('evidence/two.txt').toString('utf8'), 'two');
});

test('the GitHub store verifies artifact digests and extracts evidence', async () => {
	const value = fixture();
	const zip = storedZip({
		'evidence-fast-1.receipt-part.json': JSON.stringify(value.part),
		'discover.fast.cases.json': JSON.stringify({
			kind: 'cases',
			files: [{ path: 'apps/editor/tests/fixture.test.ts' }],
			cases: [
				{
					id: 'apps/editor/tests/fixture.test.ts::case',
					path: 'apps/editor/tests/fixture.test.ts',
				},
			],
		}),
	});
	const digest = sha(zip);
	const calls = [];
	const fetchImpl = async (url, options) => {
		calls.push({ url, options });
		if (url.includes('/actions/runs/42/artifacts')) {
			return jsonResponse({
				artifacts: [
					{
						id: 7,
						name: 'evidence-fast-1',
						digest: `sha256:${digest}`,
						expired: false,
					},
				],
			});
		}
		if (url.includes('/actions/artifacts/7/zip')) {
			return new Response(zip, { status: 200 });
		}
		if (url.includes('/actions/runs/42')) {
			return jsonResponse({ id: 42, event: 'merge_group' });
		}
		return jsonResponse({}, 404);
	};
	const store = new GitHubArtifactStore({
		repository: 'Biskiq/spatial-sketch-editor',
		token: 'test-token',
		fetchImpl,
	});
	const artifacts = await store.runEvidence(42);
	assert.equal(artifacts.length, 1);
	assert.equal(
		artifacts[0].files
			.get('evidence-fast-1.receipt-part.json')
			.toString('utf8')
			.includes('receipt-part'),
		true,
	);
	assert.equal(
		calls.every((call) => call.options.headers.Authorization === 'Bearer test-token'),
		true,
	);

	const broken = new GitHubArtifactStore({
		repository: 'Biskiq/spatial-sketch-editor',
		fetchImpl: async (url) => {
			if (url.includes('/actions/runs/42/artifacts')) {
				return jsonResponse({
					artifacts: [{ id: 8, name: 'evidence-fast-1', digest: 'sha256:deadbeef' }],
				});
			}
			return new Response(zip, { status: 200 });
		},
	});
	await assert.rejects(broken.runEvidence(42), /digest does not verify/);
});

test('a throttled or failing store is retried; a refusal and exhaustion are not', async () => {
	const waits = [];
	const flaky = (statuses) => {
		const seen = [];
		const store = new GitHubArtifactStore({
			repository: 'Biskiq/spatial-sketch-editor',
			retryDelaysMs: [1, 2, 3],
			sleep: async (ms) => waits.push(ms),
			fetchImpl: async (url) => {
				const status = statuses[Math.min(seen.length, statuses.length - 1)];
				seen.push(url);
				if (status === 'reset') throw new Error('socket hang up');
				return jsonResponse({ id: 1 }, status);
			},
		});
		return { store, seen };
	};
	const recovered = flaky([503, 'reset', 429, 200]);
	assert.deepEqual(await recovered.store.getRun(1), { id: 1 });
	assert.equal(recovered.seen.length, 4);
	assert.deepEqual(waits, [1, 2, 3]);

	const refused = flaky([404]);
	await assert.rejects(refused.store.getRun(1), /answered 404/);
	assert.equal(refused.seen.length, 1);

	const exhausted = flaky([503]);
	await assert.rejects(exhausted.store.getRun(1), /answered 503/);
	assert.equal(exhausted.seen.length, 4);
});

function jsonResponse(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' },
	});
}

function sha(buffer) {
	return createHash('sha256').update(buffer).digest('hex');
}
