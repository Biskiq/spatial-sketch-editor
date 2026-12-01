/**
 * Exact-tree fast reuse, in shadow.
 *
 * A merge group may reuse a PR's complete fast lane only when the computation
 * identity matches and every admission invariant holds. Any refusal, miss or
 * error returns `hit: false`; the caller runs the fast job as today. While PR2
 * is open the fresh job still runs and the two results are compared exactly.
 */
import { canonicalJson, digest } from './canonical.mjs';
import { admitReceipt, aggregateParts } from './admission.mjs';
import {
	executionInputsFromComputation,
	missingExecutionInputs,
	suiteComputation,
	suiteInventory,
} from './computations.mjs';
import { obligationsForSuite } from './manifest.mjs';
import { verifyPart } from './records.mjs';

export const FAST_SUITE = 'npm run test:fast';

export function fastExpected({
	entries,
	manifest,
	verifier,
	env = process.env,
	mainBlobs = {},
	runner = null,
}) {
	return suiteComputation({
		entries,
		manifest,
		verifier,
		suite: FAST_SUITE,
		env,
		mainBlobs,
		runner,
	});
}

export function evidenceParts(files) {
	const parts = [];
	for (const [name, value] of files) {
		if (!name.endsWith('.receipt-part.json')) continue;
		if (value?.kind !== 'receipt-part') continue;
		const problem = verifyPart(value);
		if (problem) return { error: `${name}: ${problem}` };
		parts.push(value);
	}
	return { parts };
}

export function freshCaseMap(manifests) {
	const cases = new Map();
	for (const manifest of manifests) {
		for (const file of manifest.files ?? []) {
			for (const test of file.cases ?? []) {
				cases.set(test.id, (cases.get(test.id) ?? 0) + 1);
			}
		}
	}
	return cases;
}

export function compareInventory(left, right) {
	const leftRows = [...left].sort(([a], [b]) => a.localeCompare(b));
	const rightRows = [...right].sort(([a], [b]) => a.localeCompare(b));
	const missing = leftRows.filter(([id, count]) => (right.get(id) ?? 0) !== count);
	const extra = rightRows.filter(([id, count]) => (left.get(id) ?? 0) !== count);
	return {
		equal: missing.length === 0 && extra.length === 0,
		missing: missing.map(([id, count]) => ({ id, expected: count, actual: right.get(id) ?? 0 })),
		extra: extra.map(([id, count]) => ({ id, actual: count, expected: left.get(id) ?? 0 })),
	};
}

/**
 * Decide whether one producer run's fast evidence may replace a fresh run.
 *
 * `producer` carries the trusted run metadata and the verifier recomputed at
 * the producer's head. `parts` are verified receipt parts from its artifacts.
 */
export function decideFastReuse({
	entries,
	manifest,
	policy,
	currentVerifier,
	producer,
	parts,
	evidenceDirectory = null,
	admittedInventory = null,
	env = process.env,
	mainBlobs = {},
	runner = null,
	store = null,
}) {
	// Runtime inputs belong to the producing execution, not to the aggregate
	// gate checkout. Recover them from the parts, but establish the expected
	// candidate inputs independently via `mainBlobs`.
	const producerInputs = executionInputsFromComputation(parts[0]?.computation);
	const missingInputs = missingExecutionInputs(manifest, FAST_SUITE, producerInputs);
	if (missingInputs.length > 0) {
		return {
			hit: false,
			code: 'A3',
			reason: `producer is missing required execution input ${missingInputs.join(', ')}`,
		};
	}
	for (const part of parts.slice(1)) {
		if (
			canonicalJson(part.computation?.declaredInputs) !==
			canonicalJson(parts[0].computation?.declaredInputs)
		) {
			return {
				hit: false,
				code: 'A3',
				reason: 'receipt parts disagree about execution inputs',
			};
		}
	}
	const expected = fastExpected({
		entries,
		manifest,
		verifier: currentVerifier,
		env,
		mainBlobs,
		runner,
	});
	// The canonical inventory comes from an admitted record when the caller holds
	// one (upstream admission has no evidence directory), and from the sealed
	// artifact on disk otherwise. Both are identity-bound; neither is a report.
	let inventory = admittedInventory;
	if (!inventory) {
		try {
			inventory = suiteInventory({
				manifest,
				suite: FAST_SUITE,
				evidenceDirectory,
				entries,
				verifier: currentVerifier,
				env,
				runner,
			});
		} catch (error) {
			return {
				hit: false,
				code: 'A7',
				reason: `canonical inventory failed closed: ${error.message}`,
				expected,
			};
		}
	}
	if (inventory.kind !== 'cases') {
		return {
			hit: false,
			code: 'A4',
			reason: 'the group has no exact-case canonical inventory to admit against',
			expected,
		};
	}
	if (parts.length === 0) {
		return { hit: false, code: 'A4', reason: 'the producer uploaded no fast receipt', expected };
	}
	const composed = aggregateParts(parts, {
		suite: FAST_SUITE,
		computation: expected,
		producer: producer.receiptProducer,
		verifier: currentVerifier,
	});
	if (composed.error) return { hit: false, code: 'A6', reason: composed.error, expected };
	const result = admitReceipt({
		receipt: composed.receipt,
		parts,
		suite: FAST_SUITE,
		entries,
		manifest,
		policy,
		currentVerifier,
		producerVerifier: producer.verifier,
		producerRun: producer.run,
		expectedInventory: inventory,
		env,
		mainBlobs,
		producerInputs,
		runner,
		store,
	});
	return {
		...result,
		hit: result.admitted === true,
		// The obligations the removed suite owns. Accounting credits one admitted
		// receipt per obligation it names, so a hit that names none would leave the
		// lane unaccounted and fail closed.
		obligations: obligationsForSuite(manifest, FAST_SUITE).map((obligation) => obligation.id),
		expected,
	};
}

/**
 * Compare an admitted reuse with the fresh fast job that still ran.
 *
 * This is the T1 evidence while PR2 is open: a single mismatch blocks point B.
 */
export function compareReuse({ parts, freshManifests }) {
	const reused = new Map();
	for (const part of parts) {
		for (const file of part.inventory?.files ?? []) {
			for (const test of file.cases ?? []) reused.set(test.id, (reused.get(test.id) ?? 0) + 1);
		}
	}
	const fresh = freshCaseMap(freshManifests);
	const comparison = compareInventory(reused, fresh);
	return {
		...comparison,
		reused: reused.size,
		fresh: fresh.size,
		digest: digest({
			reused: [...reused].sort(([a], [b]) => a.localeCompare(b)),
			fresh: [...fresh].sort(([a], [b]) => a.localeCompare(b)),
		}),
	};
}

export function shadowRecord({
	decision,
	comparison = null,
	comparisonStatus = comparison ? (comparison.equal ? 'equal' : 'mismatch') : 'not-run',
	identities = null,
	retrieval = null,
	error = null,
}) {
	return {
		schemaVersion: 1,
		kind: 'reuse-shadow',
		enabled: false,
		at: new Date().toISOString(),
		identities,
		retrieval,
		decision: {
			hit: Boolean(decision?.hit),
			code: decision?.code ?? null,
			reason: decision?.reason ?? null,
			computationId: decision?.expected?.id ?? decision?.computationId ?? null,
			expected: decision?.expected ?? null,
		},
		comparison,
		comparisonStatus,
		error,
	};
}
