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

export { canonicalJson };
