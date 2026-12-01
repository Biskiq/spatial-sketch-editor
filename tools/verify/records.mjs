/**
 * Obligation, computation, receipt and certification record constructors.
 *
 * The three identities stay separate. An obligation record never contains a
 * computation or verifier digest. A computation never contains an obligation
 * verdict. A certification names the map from obligation to computation and
 * receipt, and is the only record that can carry a gate status.
 */
import { SCHEMA_VERSION, canonicalJson, digest } from './canonical.mjs';
import { receiptDigest } from './snapshot.mjs';

export const RECEIPT_SCHEMA = 1;
export const PART_SCHEMA = 1;

export function obligationRecord(manifest, obligation) {
	return {
		schemaVersion: SCHEMA_VERSION,
		kind: 'obligation',
		id: obligation.id,
		manifestVersion: manifest.manifestVersion,
		policyEpoch: manifest.policyEpoch,
		owner: obligation.owner,
		harmClass: obligation.harmClass,
		freshness: obligation.freshness,
		readsDocs: obligation.readsDocs,
		producers: { ...obligation.producers },
		inventory: Object.fromEntries(
			Object.entries(obligation.producers).map(([lane, suite]) => [
				lane,
				manifest.suites.find((entry) => entry.name === suite)?.inventory ?? null,
			]),
		),
		envelope: [...obligation.envelope],
		tests: [...obligation.tests],
		edges: obligation.edges ?? [],
		declaredInputs: obligation.declaredInputs ?? [],
	};
}

export function obligationDigest(manifest, obligation) {
	return digest(obligationRecord(manifest, obligation));
}

export function partRecord({
	computation,
	producer,
	verifier,
	suite,
	shard,
	inventory,
	outcome,
	payloadDigest,
}) {
	const value = {
		schemaVersion: PART_SCHEMA,
		kind: 'receipt-part',
		computationId: computation.id,
		computation,
		producer,
		verifier,
		suite,
		shard: shard ?? null,
		inventory,
		outcome,
		payloadDigest,
	};
	return { ...value, partDigest: digest(value) };
}

export function makeReceipt({ computation, producer, verifier, suite, parts, inventory, outcome }) {
	const partDigests = parts.map((part) => part.partDigest).sort();
	const value = {
		schemaVersion: RECEIPT_SCHEMA,
		kind: 'receipt',
		computation,
		producer,
		verifier,
		suite,
		parts: partDigests,
		inventory,
		outcome,
	};
	return { ...value, receiptDigest: receiptDigest(value) };
}

export function verifyReceipt(receipt) {
	if (receipt === null || typeof receipt !== 'object') return 'receipt is not an object';
	if (receipt.schemaVersion !== RECEIPT_SCHEMA) return 'receipt has an unknown schema version';
	if (receipt.kind !== 'receipt') return 'record is not a receipt';
	if (typeof receipt.computation?.id !== 'string') return 'receipt has no computation identity';
	if (typeof receipt.receiptDigest !== 'string') return 'receipt has no digest';
	if (receiptDigest(receipt) !== receipt.receiptDigest) return 'receipt digest does not verify';
	return null;
}

export function verifyPart(part) {
	if (part === null || typeof part !== 'object') return 'part is not an object';
	if (part.schemaVersion !== PART_SCHEMA) return 'part has an unknown schema version';
	if (part.kind !== 'receipt-part') return 'record is not a receipt part';
	if (typeof part.computationId !== 'string') return 'part has no computation identity';
	if (typeof part.partDigest !== 'string') return 'part has no digest';
	const { partDigest: _ignored, ...rest } = part;
	if (digest(rest) !== part.partDigest) return 'part digest does not verify';
	return null;
}

export function receiptKey(receipt) {
	return `${receipt.computation.id}@${receipt.producer?.runId ?? 'local'}:${receipt.producer?.attempt ?? 0}`;
}

export function certificationRecord({
	purpose,
	headSha,
	baseSha,
	planDigest,
	verifier,
	obligations,
	status = 'complete',
}) {
	const value = {
		schemaVersion: SCHEMA_VERSION,
		kind: 'certification',
		purpose,
		headSha,
		baseSha,
		planDigest,
		verifierDigest: verifier.digest,
		policyEpoch: verifier.policyEpoch,
		obligations,
		status,
	};
	return { ...value, id: digest(value) };
}

/** A certification's id must name its own bytes; any edit is a different record. */
export function certificationIdVerifies(certification) {
	if (certification === null || typeof certification !== 'object') return false;
	if (typeof certification.id !== 'string') return false;
	const { id: _id, producer: _producer, ...value } = certification;
	return digest(value) === certification.id;
}

/**
 * Obligation rows for a certification that did not complete.
 *
 * A failed certification keeps the structured accounting, never only its
 * strings: red-main routing reads these rows. A row whose producer reported a
 * real failure is `failed` (an obligation failure); a row with no verified
 * evidence is `missing` with cause `infrastructure`, because nothing proves
 * the obligation either way.
 */
export function failureRows(accounting, failedSuites = new Set()) {
	return (accounting?.rows ?? []).map((row) => {
		if (row.status === 'satisfied' || row.status === 'not-applicable') {
			return { id: row.id, status: row.status, cause: null, reason: row.reason ?? null };
		}
		const failing = (row.missing ?? []).filter((entry) => failedSuites.has(entry.suite));
		if (failing.length > 0) {
			return {
				id: row.id,
				status: 'failed',
				cause: 'obligation',
				reason: `${failing.map((entry) => entry.suite).join(', ')} reported a failure`,
			};
		}
		return {
			id: row.id,
			status: row.status === 'invalid' ? 'invalid' : 'missing',
			cause: 'infrastructure',
			reason:
				(row.missing ?? [])
					.map((entry) => `${entry.suite}${entry.reason ? `: ${entry.reason}` : ''}`)
					.join('; ') ||
				row.reason ||
				'no verified evidence',
		};
	});
}

/**
 * The record a failed postsubmit or audit writes.
 *
 * `cause` is `obligation` when a producer proved a failure, `infrastructure`
 * when evidence is absent, and `unknown` when the certification could not even
 * reach accounting (for example evidence from another head). Red-main routing
 * treats the last two conservatively.
 */
export function failedCertificationRecord({
	purpose,
	headSha,
	baseSha = null,
	planDigest = null,
	verifier = null,
	accounting = null,
	failures = [],
	failedSuites = new Set(),
	cause = null,
}) {
	const obligations = failureRows(accounting, failedSuites);
	const derived = obligations.some((row) => row.status === 'failed')
		? 'obligation'
		: obligations.some((row) => row.cause === 'infrastructure')
			? 'infrastructure'
			: null;
	const value = {
		schemaVersion: SCHEMA_VERSION,
		kind: 'certification',
		purpose,
		headSha,
		baseSha,
		planDigest,
		verifierDigest: verifier?.digest ?? null,
		policyEpoch: verifier?.policyEpoch ?? null,
		obligations,
		status: 'failed',
		cause: derived ?? cause ?? 'unknown',
		failures: [...failures],
	};
	return { ...value, id: digest(value) };
}

export { canonicalJson };
