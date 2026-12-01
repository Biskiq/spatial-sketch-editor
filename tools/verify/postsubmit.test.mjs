/**
 * Postsubmit controls.
 *
 * The negative ones matter most: an obligation without a producer, evidence
 * from another tree, a missing obligation and a push that did not fast-forward
 * must all fail the certification rather than narrow it.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { suiteProjection } from './computations.mjs';
import { discoveryRecord } from './discovery.mjs';
import { verifierDigest } from './snapshot.mjs';
import { baseEntries, fixtureManifest as verifyManifest, tempRoot } from './testkit.mjs';
import {
	admitGroupDiscovery,
	admittedGroupMembership,
	certifyPostsubmit,
	creditGroupEvidence,
	postsubmitMisses,
	postsubmitPlan,
	postsubmitReceipts,
	suitesForMisses,
} from './postsubmit.mjs';
import {
	BASE,
	HEAD,
	SUITE_BY_LANE,
	VERIFIER,
	fixtureExecution,
	fixtureManifest,
	fixtureMembership,
} from './pr3-fixtures.mjs';

function completeInput(overrides = {}) {
	const manifest = fixtureManifest();
	const plan = postsubmitPlan({ manifest, head: HEAD, base: BASE });
	return {
		manifest,
		plan,
		headSha: HEAD,
		baseSha: BASE,
		verifier: VERIFIER,
		executions: [
			fixtureExecution({ lane: 'fast' }),
			fixtureExecution({ lane: 'arch' }),
			fixtureExecution({ lane: 'heavy' }),
			fixtureExecution({ lane: 'cohort' }),
		],
		membership: fixtureMembership(),
		fastForward: true,
		runId: '200',
		...overrides,
	};
}

test('a complete fresh run certifies every obligation', () => {
	const result = certifyPostsubmit(completeInput());
	assert.equal(result.ok, true);
	assert.equal(result.certification.purpose, 'postsubmit');
	assert.equal(result.certification.status, 'complete');
	assert.equal(result.certification.obligations.length, 4);
	assert.equal(result.certification.headSha, HEAD);
	assert.equal(result.certification.verifierDigest, VERIFIER.digest);
});

test('a missing obligation fails postsubmit instead of being omitted', () => {
	const input = completeInput();
	input.executions = input.executions.filter(
		(execution) => execution.suite !== SUITE_BY_LANE.heavy,
	);
	const result = certifyPostsubmit(input);
	assert.equal(result.ok, false);
	assert.match(result.failures.join(' '), /core\.heavy/);
});

test('an obligation without a producer fails postsubmit', () => {
	const manifest = fixtureManifest({
		extraObligations: [
			{
				id: 'core.orphan',
				owner: 'core',
				domain: 'core',
				harmClass: 'consequential',
				freshness: 'tree',
				readsDocs: false,
				producers: {},
				tests: [],
				envelope: ['apps/x/src/**'],
			},
		],
	});
	const input = completeInput({ manifest });
	input.plan = postsubmitPlan({ manifest, head: HEAD, base: BASE });
	const result = certifyPostsubmit(input);
	assert.equal(result.ok, false);
	assert.match(result.failures.join(' '), /core\.orphan has no producer/);
});

test('a push that did not fast-forward is refused', () => {
	const result = certifyPostsubmit(completeInput({ fastForward: false }));
	assert.equal(result.ok, false);
	assert.match(result.failures.join(' '), /fast-forward/);
});

test('evidence from another tree does not satisfy an obligation', () => {
	const input = completeInput();
	input.executions = input.executions.map((execution) => ({
		...execution,
		producer: { ...execution.producer, executionHead: BASE },
	}));
	const result = certifyPostsubmit(input);
	assert.equal(result.ok, false);
	assert.match(result.failures.join(' '), /was executed at/);
});

test('a case that was skipped or renamed fails complete accounting', () => {
	const input = completeInput();
	input.membership = {
		...input.membership,
		[SUITE_BY_LANE.fast]: {
			shards: [null],
			files: ['apps/x/tests/a.test.ts'],
			cases: new Map([
				['apps/x/tests/a.test.ts::a', 1],
				['apps/x/tests/a.test.ts::renamed', 1],
			]),
		},
	};
	const result = certifyPostsubmit(input);
	assert.equal(result.ok, false);
	const row = result.accounting.rows.find((entry) => entry.id === 'core.fast');
	assert.match(row.missing[0].reason, /expected 1 execution/);
});

test('admitted receipts replace only the lanes they name', () => {
	const manifest = fixtureManifest();
	const receipts = [
		{
			admitted: true,
			obligation: 'core.fast',
			suite: SUITE_BY_LANE.fast,
			receiptDigest: 'r'.repeat(64),
			verifierDigest: VERIFIER.digest,
			policyEpoch: VERIFIER.policyEpoch,
		},
	];
	const misses = postsubmitMisses({ manifest, admittedReceipts: receipts });
	assert.deepEqual(misses.map((miss) => miss.obligation).sort(), [
		'core.arch',
		'core.cohort',
		'core.heavy',
	]);
	const suites = suitesForMisses({ manifest, misses });
	assert.deepEqual(
		suites.sort(),
		[SUITE_BY_LANE.arch, SUITE_BY_LANE.cohort, SUITE_BY_LANE.heavy].sort(),
	);

	const result = certifyPostsubmit(
		completeInput({
			manifest,
			admittedReceipts: receipts,
			executions: [
				fixtureExecution({ lane: 'arch' }),
				fixtureExecution({ lane: 'heavy' }),
				fixtureExecution({ lane: 'cohort' }),
			],
		}),
	);
	assert.equal(result.ok, true, 'a receipt plus the fresh misses completes accounting');
	assert.equal(
		result.certification.obligations.find((row) => row.id === 'core.fast').sources[0].source,
		'admitted-receipt',
	);
});

test('an admission that is not bound to the certified tree credits nothing', () => {
	const admission = {
		kind: 'admission',
		activation: { allowed: true },
		identities: {
			sourceHead: HEAD,
			producerExecutionTree: 't'.repeat(64),
			verifierDigest: VERIFIER.digest,
			policyEpoch: VERIFIER.policyEpoch,
		},
		applied: { fast: true },
		fast: {
			hit: true,
			obligations: ['core.fast'],
			receipt: {
				suite: SUITE_BY_LANE.fast,
				receiptDigest: 'r'.repeat(64),
				computation: { id: 'c'.repeat(64) },
				verifier: { digest: VERIFIER.digest, policyEpoch: VERIFIER.policyEpoch },
			},
		},
	};
	assert.deepEqual(
		postsubmitReceipts({
			admission,
			verifier: VERIFIER,
			tree: 'other',
			manifest: fixtureManifest(),
		}),
		[],
	);
	assert.equal(
		postsubmitReceipts({
			admission,
			verifier: VERIFIER,
			tree: admission.identities.producerExecutionTree,
			manifest: fixtureManifest(),
		}).length,
		1,
	);
	assert.deepEqual(
		postsubmitReceipts({
			admission: {
				...admission,
				identities: { ...admission.identities, verifierDigest: 'd'.repeat(64) },
			},
			verifier: VERIFIER,
			tree: admission.identities.producerExecutionTree,
			manifest: fixtureManifest(),
		}),
		[],
	);
});

test('group evidence is credited only when it covers the sealed membership exactly', () => {
	const manifest = fixtureManifest();
	const plan = postsubmitPlan({ manifest, head: HEAD, base: BASE });
	const membership = fixtureMembership();
	const complete = creditGroupEvidence({
		manifest,
		plan,
		executions: [fixtureExecution({ lane: 'heavy' })],
		membership,
	});
	assert.deepEqual(
		complete.credited.map((entry) => entry.suite),
		['npm run test:heavy'],
	);
	const misses = postsubmitMisses({ manifest, admittedReceipts: [], credited: complete.credited });
	assert.deepEqual(misses.map((miss) => miss.obligation).sort(), [
		'core.arch',
		'core.cohort',
		'core.fast',
	]);

	// An execution that dropped a case, or a duplicated shard, is refused and
	// stays a miss: a partial group result is never credited.
	const partial = creditGroupEvidence({
		manifest,
		plan,
		executions: [{ ...fixtureExecution({ lane: 'heavy' }), cases: [] }],
		membership,
	});
	assert.deepEqual(partial.credited, []);
	assert.match(partial.refusals[0].reason, /expected 1 execution/);
	const duplicated = creditGroupEvidence({
		manifest,
		plan,
		executions: [fixtureExecution({ lane: 'heavy' }), fixtureExecution({ lane: 'heavy' })],
		membership,
	});
	assert.deepEqual(duplicated.credited, []);
	const unproven = creditGroupEvidence({
		manifest,
		plan,
		executions: [fixtureExecution({ lane: 'heavy' })],
		membership: {},
	});
	assert.deepEqual(unproven.credited, []);
	assert.equal(
		postsubmitMisses({ manifest, credited: unproven.credited }).some(
			(miss) => miss.obligation === 'core.heavy',
		),
		true,
	);
});

test('the postsubmit plan accounts against the Full lane shape the group ran', () => {
	const plan = postsubmitPlan({ manifest: fixtureManifest(), head: HEAD, base: BASE });
	assert.equal(plan.full, true);
	assert.equal(plan.lanes.fast, 4);
});

test('the postsubmit plan names every obligation, not a delta', () => {
	const manifest = fixtureManifest();
	const plan = postsubmitPlan({ manifest, head: HEAD, base: BASE });
	assert.equal(plan.purpose, 'postsubmit');
	assert.equal(plan.obligations.length, manifest.obligations.length);
	assert.equal(plan.reuse, 'admitted-or-fresh');
	assert.equal(plan.accounting, 'complete');
});

test('a fast-forward push admits the group discovery only when it verifies for this tree', () => {
	const entries = baseEntries();
	const manifest = verifyManifest();
	const verifier = verifierDigest({ entries, manifest });
	const root = tempRoot();
	const group = join(root.root, 'group');
	mkdirSync(group, { recursive: true });
	const sealed = (lane, sealEntries = entries) =>
		discoveryRecord({
			lane,
			kind: 'cases',
			files: ['apps/editor/tests/fixture.test.ts'],
			cases: [
				{
					id: 'apps/editor/tests/fixture.test.ts::case',
					path: 'apps/editor/tests/fixture.test.ts',
				},
			],
			verifier,
			entries: sealEntries,
			projection: suiteProjection(manifest, 'npm run test:fast'),
			env: {},
		});
	writeFileSync(join(group, 'discovery.fast.receipt.json'), JSON.stringify(sealed('fast')));
	const decide = (overrides = {}) =>
		admitGroupDiscovery({
			lanes: ['fast'],
			fastForward: true,
			groupEvidenceDirectory: group,
			manifest,
			entries,
			verifier,
			env: {},
			enabled: true,
			...overrides,
		});

	const hit = decide();
	assert.deepEqual(hit.collect, []);
	assert.equal(hit.admitted[0].lane, 'fast');
	assert.equal(hit.admitted[0].suite, 'npm run test:fast');
	assert.match(hit.admitted[0].inventoryDigest, /^[0-9a-f]{64}$/);

	// Certify reads the admitted inventory back, bound to the plan's digest.
	const readBack = (entry) =>
		admittedGroupMembership({
			manifest,
			entries,
			verifier,
			env: {},
			plan: postsubmitPlan({ manifest, head: HEAD, base: BASE }),
			groupInventory: new Map([[entry.suite, entry]]),
			evidenceDirectory: group,
		})[entry.suite];
	const membership = readBack(hit.admitted[0]);
	assert.deepEqual(membership.files, ['apps/editor/tests/fixture.test.ts']);
	assert.equal(membership.cases.get('apps/editor/tests/fixture.test.ts::case'), 1);
	assert.match(
		readBack({ ...hit.admitted[0], inventoryDigest: '0'.repeat(64) }).error,
		/not the inventory read back/,
	);

	// Off, not a fast-forward, a lane the manifest does not run, or a record for
	// another tree: each collects fresh and says why.
	assert.match(decide({ enabled: false }).refusals[0].reason, /off/);
	assert.match(decide({ fastForward: false }).refusals[0].reason, /group commit/);
	assert.deepEqual(decide({ lanes: ['cohort'] }).collect, ['cohort']);
	const moved = entries.map((row) =>
		row.path === 'apps/editor/src/value.ts' ? { ...row, blob: 'changed' } : row,
	);
	writeFileSync(join(group, 'discovery.fast.receipt.json'), JSON.stringify(sealed('fast', moved)));
	const stale = decide();
	assert.deepEqual(stale.collect, ['fast']);
	assert.match(stale.refusals[0].reason, /identity/);
	root.remove();
});
