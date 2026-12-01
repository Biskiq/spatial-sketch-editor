/**
 * The admitting verifier.
 *
 * Every invariant is checked by recomputation from the candidate, the policy
 * and trusted producer metadata. A receipt is a claim; it is never its own
 * authority. Any lookup, parse or verification error is a miss (A7), so a
 * caller that wants a verdict always gets `admitted: false` rather than an
 * exception it might swallow.
 */
import { canonicalJson, digest } from './canonical.mjs';
import {
	declaredInputBlobs,
	executionInputsFromComputation,
	missingExecutionInputs,
	suiteComputation,
} from './computations.mjs';
import { makeReceipt, verifyPart, verifyReceipt } from './records.mjs';

const EVENTS = new Set(['merge_group', 'push', 'workflow_dispatch', 'pull_request']);
const WORKFLOW = '.github/workflows/merge-gate.yml';

function refusal(code, reason, extra = {}) {
	return { admitted: false, code, reason, ...extra };
}

function same(left, right) {
	return canonicalJson(left) === canonicalJson(right);
}

const PRODUCER_ORIGIN_FIELDS = [
	'repository',
	'workflow',
	'workflowPath',
	'workflowName',
	'event',
	'runId',
	'attempt',
	'sourceHead',
	'executionHead',
	'headSha',
	'sourceRepository',
	'headRepository',
	'headBranch',
];

/** A receipt's parts must all come from one producer attempt, not one job. */
export function sameProducerOrigin(left, right) {
	if (!left || !right) return false;
	return PRODUCER_ORIGIN_FIELDS.every(
		(field) => canonicalJson(left[field] ?? null) === canonicalJson(right[field] ?? null),
	);
}

export function producerMatchesRun(receipt, run, policy) {
	const producer = receipt.producer ?? {};
	if (run === null || typeof run !== 'object') return 'producer run metadata is missing';
	if (run.repository !== policy.repository) return 'producer run belongs to another repository';
	if (producer.repository !== policy.repository) return 'receipt names another repository';
	if (run.workflowPath !== WORKFLOW && run.workflowName !== 'Merge gate') {
		return 'producer run is not the merge-gate workflow';
	}
	if (!EVENTS.has(run.event)) return `producer event ${run.event} is not admitted`;
	if (producer.event !== run.event) return 'receipt event does not match the run';
	if (run.conclusion !== 'success') return 'producer run is not successful';
	if (String(run.runId) !== String(producer.runId)) return 'receipt run id does not match the run';
	if (Number(run.attempt ?? 1) !== Number(producer.attempt ?? 1)) {
		return 'receipt attempt does not match the run';
	}
	const receiptSourceHead = producer.sourceHead ?? producer.headSha;
	const runSourceHead = run.sourceHead ?? run.headSha;
	if (!receiptSourceHead) return 'receipt has no source head';
	if (!producer.executionHead) return 'receipt has no execution head';
	if (runSourceHead !== receiptSourceHead) {
		return 'receipt source head does not match the run';
	}
	if (run.executionHead && producer.executionHead !== run.executionHead) {
		return 'receipt execution head does not match the run';
	}
	if (producer.sourceHead !== receiptSourceHead) {
		return 'receipt source and legacy head disagree';
	}
	if (run.event === 'pull_request' && run.headRepository !== policy.repository) {
		return 'a fork pull request is never admitted';
	}
	if (producer.headRepository && producer.headRepository !== policy.repository) {
		return 'a fork head repository is never admitted';
	}
	if (run.event === 'push' && run.headBranch !== 'main') {
		return 'a push receipt is only admitted from main';
	}
	if (run.event === 'workflow_dispatch' && run.actorAuthorized !== true) {
		return 'a workflow_dispatch producer is not an authorized owner';
	}
	return null;
}

function freshnessOf(manifest, suite) {
	const obligations = manifest.obligations.filter((obligation) =>
		Object.values(obligation.producers ?? {}).includes(suite),
	);
	const order = ['device', 'service', 'history', 'tree'];
	for (const freshness of order) {
		if (obligations.some((obligation) => obligation.freshness === freshness)) return freshness;
	}
	return 'tree';
}

function aggregateCases(parts) {
	const files = new Map();
	const cases = new Map();
	for (const part of parts) {
		for (const file of part.inventory.files ?? []) {
			if (files.has(file.path)) return { error: `file ${file.path} is reported by two parts` };
			files.set(file.path, file);
			for (const test of file.cases ?? []) {
				if (test.status !== 'passed') return { error: `${test.id} is ${test.status}` };
				cases.set(test.id, (cases.get(test.id) ?? 0) + 1);
			}
		}
	}
	return { files, cases };
}

function aggregateTap(parts) {
	const files = new Map();
	const totals = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
	const shards = new Set();
	for (const part of parts) {
		if (part.shard !== null) {
			if (shards.has(part.shard)) return { error: `API shard ${part.shard} is reported twice` };
			shards.add(part.shard);
		}
		for (const file of part.inventory.files ?? []) {
			if (files.has(file.path)) return { error: `API file ${file.path} is reported twice` };
			files.set(file.path, file);
		}
		const tap = part.inventory.tap;
		if (!tap || tap.parsed !== true) return { error: `${part.suite} has no complete TAP summary` };
		for (const key of Object.keys(totals)) totals[key] += Number(tap[key] ?? 0);
	}
	return { files, totals, shards };
}

export function aggregateParts(parts, { suite, computation, producer, verifier }) {
	const errors = [];
	for (const part of parts) {
		const problem = verifyPart(part);
		if (problem) return { error: problem };
		if (part.suite !== suite) errors.push(`part suite ${part.suite} is not ${suite}`);
		if (part.computationId !== computation.id) errors.push('part computation does not match');
		if (part.computationId !== part.computation?.id) {
			errors.push('part computation id and record disagree');
		}
		if (canonicalJson(part.computation) !== canonicalJson(computation)) {
			errors.push('part computation fields do not match the expected computation');
		}
		if (part.verifier?.digest !== verifier.digest) {
			errors.push('part verifier does not match the admitted verifier');
		}
		if (!sameProducerOrigin(part.producer, producer)) {
			errors.push(`part ${part.shard ?? 'all'} comes from another producer attempt`);
		}
		if (digest({ inventory: part.inventory, outcome: part.outcome }) !== part.payloadDigest) {
			errors.push(`part ${part.shard ?? 'all'} payload digest does not verify`);
		}
		if (part.outcome?.ok !== true) errors.push(`part ${part.shard ?? 'all'} did not succeed`);
		if ((part.inventory?.counts?.failed ?? 0) > 0) errors.push('a part reported failed cases');
		if ((part.inventory?.counts?.skipped ?? 0) > 0) errors.push('a part reported skipped cases');
		if ((part.inventory?.counts?.todo ?? 0) > 0) errors.push('a part reported todo cases');
		if (part.inventory?.kind === 'command' && part.inventory.exitCode !== 0) {
			errors.push('a command part did not exit zero');
		}
	}
	if (errors.length > 0) return { error: errors[0] };
	if (parts.length === 0) return { error: 'the receipt has no parts' };

	const kind = parts[0].inventory.kind;
	if (parts.some((part) => part.inventory.kind !== kind)) {
		return { error: 'parts disagree about their inventory kind' };
	}
	let inventory;
	let outcomeDigest;
	if (kind === 'cases') {
		const aggregate = aggregateCases(parts);
		if (aggregate.error) return { error: aggregate.error };
		const sortedCases = Object.fromEntries(
			[...aggregate.cases].sort(([a], [b]) => a.localeCompare(b)),
		);
		inventory = {
			kind,
			files: [...aggregate.files.keys()].sort(),
			counts: {
				files: aggregate.files.size,
				cases: [...aggregate.cases.values()].reduce((sum, value) => sum + value, 0),
				passed: [...aggregate.cases.values()].reduce((sum, value) => sum + value, 0),
				failed: 0,
				skipped: 0,
				todo: 0,
			},
			cases: sortedCases,
		};
		outcomeDigest = digest({ kind, ok: true, cases: sortedCases });
	} else if (kind === 'tap') {
		const aggregate = aggregateTap(parts);
		if (aggregate.error) return { error: aggregate.error };
		const { totals } = aggregate;
		if (totals.fail > 0 || totals.cancelled > 0 || totals.skipped > 0 || totals.todo > 0) {
			return { error: 'the API lane did not report a clean, skip-free TAP run' };
		}
		if (totals.tests === 0 || totals.pass !== totals.tests) {
			return { error: 'the API lane did not pass every test' };
		}
		if (parts.length !== new Set(parts.map((part) => part.shard)).size) {
			return { error: 'the API lane repeated a shard' };
		}
		inventory = {
			kind,
			files: [...aggregate.files.keys()].sort(),
			tap: totals,
			shards: [...aggregate.shards].sort(),
			counts: {
				files: aggregate.files.size,
				cases: totals.tests,
				passed: totals.pass,
				failed: totals.fail,
				skipped: totals.skipped,
				todo: totals.todo,
			},
		};
		outcomeDigest = digest({ kind, ok: true, totals });
	} else if (kind === 'command') {
		inventory = {
			kind,
			files: [],
			counts: { files: 0, cases: 0, passed: 0, failed: 0, skipped: 0, todo: 0 },
			exitCode: 0,
		};
		outcomeDigest = digest({ kind, ok: true, exitCode: 0 });
	} else {
		return { error: `unknown inventory kind ${kind}` };
	}

	return {
		receipt: makeReceipt({
			computation,
			producer,
			verifier,
			suite,
			parts,
			inventory,
			outcome: { ok: true, digest: outcomeDigest },
		}),
	};
}

/**
 * Admit one lane receipt.
 *
 * `producerRun` is trusted metadata read from the API by the caller.
 * `producerVerifier` is recomputed from git objects at the producer's head.
 */
export function admitReceipt({
	receipt,
	parts,
	suite,
	entries,
	manifest,
	policy,
	currentVerifier,
	producerVerifier,
	producerRun,
	expectedInventory,
	env = process.env,
	mainBlobs = {},
	producerInputs = null,
	runner = null,
	store = null,
}) {
	try {
		// A1: trusted producer.
		const producerProblem = producerMatchesRun(receipt, producerRun, policy);
		if (producerProblem) return refusal('A1', producerProblem);
		for (const part of parts) {
			if (!sameProducerOrigin(part.producer, receipt.producer)) {
				return refusal('A1', `part ${part.shard ?? 'all'} comes from another producer attempt`);
			}
		}

		// A2: admitted verifier, recomputed at the producing head and compared
		// with the current policy. A candidate that changes the verifier cannot
		// certify itself.
		if (!currentVerifier || typeof currentVerifier.digest !== 'string') {
			return refusal('A2', 'the current verifier digest is missing');
		}
		if (!producerVerifier || producerVerifier.digest !== currentVerifier.digest) {
			return refusal('A2', 'the producing run used a verifier that is not admitted');
		}
		if (producerVerifier.policyEpoch !== manifest.policyEpoch) {
			return refusal('A2', 'the producing verifier is from another policy epoch');
		}
		if (receipt.verifier?.digest !== currentVerifier.digest) {
			return refusal('A2', 'the receipt names a verifier that is not admitted');
		}

		// A3: exact computation, recomputed from the candidate. A required
		// execution-time input that is absent is a refusal, never a null match.
		// `mainBlobs` is the candidate's independently resolved history input;
		// the producer's inputs are read separately from its execution record.
		const missingInputs = missingExecutionInputs(manifest, suite, mainBlobs);
		if (missingInputs.length > 0) {
			return refusal('A3', `required execution input is missing: ${missingInputs.join(', ')}`);
		}
		const boundInputs = producerInputs ?? executionInputsFromComputation(receipt.computation);
		const missingBound = missingExecutionInputs(manifest, suite, boundInputs);
		if (missingBound.length > 0) {
			return refusal('A3', `producer execution input is missing: ${missingBound.join(', ')}`);
		}
		// A history obligation's freshness is the ledger at the candidate's
		// trusted history input, not whatever the receipt chose to execute with.
		const freshness = freshnessOf(manifest, suite);
		const expectedDeclared = declaredInputBlobs({ manifest, suite, mainBlobs });
		const executedDeclared = declaredInputBlobs({ manifest, suite, mainBlobs: boundInputs });
		if (
			freshness === 'history' &&
			(!same(expectedDeclared, executedDeclared) ||
				!same(expectedDeclared, receipt.computation?.declaredInputs))
		) {
			return refusal('A5', 'a declared history input changed after the producer execution');
		}
		const expected = suiteComputation({
			entries,
			manifest,
			verifier: currentVerifier,
			suite,
			env,
			mainBlobs,
			runner,
		});
		if (receipt.computation?.id !== expected.id) {
			return refusal('A3', 'the receipt computation does not match the candidate');
		}
		if (!same(receipt.computation, expected)) {
			return refusal('A3', 'the receipt computation fields do not match the candidate');
		}

		// A4: complete population, exact union and multiplicity.
		if (!expectedInventory || expectedInventory.kind === 'missing') {
			return refusal('A4', 'the plan has no canonical inventory for this suite');
		}
		if (expectedInventory.kind === 'files') {
			return refusal('A4', 'file-level evidence cannot satisfy exact-case admission');
		}
		if (receipt.inventory?.kind === 'files') {
			return refusal('A4', 'the receipt carries a file-only inventory');
		}
		if (parts.length === 0) return refusal('A4', 'the receipt has no evidence parts');
		const shards = new Set();
		for (const part of parts) {
			const shard = part.shard ?? null;
			if (shard !== null) {
				if (shards.has(shard)) return refusal('A4', `part ${shard} is repeated`);
				shards.add(shard);
			}
		}
		if (expectedInventory.kind === 'cases') {
			const actual = new Map();
			const actualFiles = new Set();
			for (const part of parts) {
				for (const file of part.inventory?.files ?? []) {
					if (actualFiles.has(file.path)) {
						return refusal('A4', `${file.path} is reported by two parts`);
					}
					actualFiles.add(file.path);
					for (const test of file.cases ?? []) {
						if (test.status !== 'passed') {
							return refusal('A4', `${test.id} is ${test.status}`);
						}
						actual.set(test.id, (actual.get(test.id) ?? 0) + 1);
					}
				}
			}
			for (const [id, count] of expectedInventory.cases) {
				if ((actual.get(id) ?? 0) !== count) {
					return refusal(
						'A4',
						`expected ${count} execution(s) of ${id}, saw ${actual.get(id) ?? 0}`,
					);
				}
			}
			for (const [id, count] of actual) {
				if ((expectedInventory.cases.get(id) ?? 0) !== count) {
					return refusal('A4', `unexpected execution of ${id}`);
				}
			}
			for (const path of expectedInventory.files) {
				if (!actualFiles.has(path)) return refusal('A4', `the receipt is missing ${path}`);
			}
			for (const path of actualFiles) {
				if (!expectedInventory.files.includes(path)) {
					return refusal('A4', `the receipt ran undiscovered ${path}`);
				}
			}
		} else if (expectedInventory.kind === 'tap') {
			const actualFiles = new Set();
			for (const part of parts) {
				if (!expectedInventory.shards || parts.length !== expectedInventory.shards) {
					return refusal(
						'A4',
						`the API lane has ${parts.length} parts, expected ${expectedInventory.shards}`,
					);
				}
				for (const file of part.inventory?.files ?? []) {
					if (actualFiles.has(file.path))
						return refusal('A4', `the API lane repeated ${file.path}`);
					actualFiles.add(file.path);
				}
				const tap = part.inventory?.tap;
				if (!tap || tap.parsed !== true || tap.tests === 0 || tap.pass !== tap.tests) {
					return refusal('A4', 'an API part has no clean, complete TAP summary');
				}
				if (tap.fail > 0 || tap.cancelled > 0 || tap.skipped > 0 || tap.todo > 0) {
					return refusal('A4', 'an API part reported a skip, todo or cancellation');
				}
			}
			for (const file of expectedInventory.files) {
				if (!actualFiles.has(file)) return refusal('A4', `the API lane is missing ${file}`);
			}
			for (const file of actualFiles) {
				if (!expectedInventory.files.includes(file))
					return refusal('A4', `the API lane ran ${file}`);
			}
		} else if (expectedInventory.kind === 'command') {
			if (parts.length !== 1) return refusal('A4', 'a command receipt must have exactly one part');
			if (parts[0].inventory.kind !== 'command' || parts[0].inventory.exitCode !== 0) {
				return refusal('A4', 'the command did not exit zero');
			}
		} else {
			return refusal('A4', `unknown expected inventory ${expectedInventory.kind}`);
		}

		// A5: freshness class.
		if (freshness === 'device') {
			return refusal('A5', 'device-dependent obligations are never admitted from a store');
		}
		if (freshness === 'service' && expected.inputRoot.kind !== 'tree') {
			return refusal('A5', 'a service obligation must use the whole tree');
		}
		if (freshness === 'history') {
			// The independent comparison above is the freshness authority. The
			// exact computation still binds the same input below A3.
			if (!same(expected.declaredInputs, receipt.computation?.declaredInputs)) {
				return refusal('A5', 'a declared history input changed');
			}
		}

		// A6: integrity, immutability and quarantine.
		const receiptProblem = verifyReceipt(receipt);
		if (receiptProblem) return refusal('A6', receiptProblem);
		if (store?.isQuarantined?.(receipt.computation.id)) {
			return refusal('A6', 'the computation is quarantined');
		}
		const composed = aggregateParts(parts, {
			suite,
			computation: receipt.computation,
			producer: receipt.producer,
			verifier: receipt.verifier,
		});
		if (composed.error) return refusal('A6', composed.error);
		if (composed.receipt.receiptDigest !== receipt.receiptDigest) {
			return refusal('A6', 'the composed receipt does not match the stored receipt');
		}

		return {
			admitted: true,
			code: null,
			receipt: composed.receipt,
			expected,
			obligations: manifest.obligations
				.filter((obligation) => Object.values(obligation.producers ?? {}).includes(suite))
				.map((obligation) => obligation.id),
		};
	} catch (error) {
		return refusal('A7', `admission failed closed: ${error.message}`);
	}
}

export { WORKFLOW, freshnessOf };
