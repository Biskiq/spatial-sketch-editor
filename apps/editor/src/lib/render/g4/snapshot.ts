/**
 * G4 · accepted snapshot identity, install currency and edit-scoped reuse.
 *
 * A snapshot pins project/source/asset/acceptance epochs, accepted revision,
 * session identity, content pins, actual digests, units, participants and
 * coverage/contact revisions. Equal content digests can enable reuse only
 * after rebinding; they never confer install currency after Undo or project
 * replacement.
 */
import type { Epoch } from '../optics/types';
import {
	G4_IDENTITY_VERSION,
	assertValid,
	cross3,
	dot3,
	encodeCanonicalTuple,
	freezeContract,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeInteger,
	isPlainObject,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import { validateFieldUnits, type FieldUnits } from './units';

export type ContentDigest = {
	readonly key: string;
	readonly digest: string;
};

export type ContentPin = {
	readonly key: string;
	readonly expectedDigest: string;
	readonly actualDigest: string;
};

export type AcceptedRevision = {
	readonly projectId: string;
	readonly revisionId: string;
};

export type SessionIdentity = {
	readonly id: string;
	readonly epoch: number;
};

export type ParticipantTransform = {
	readonly path: string;
	readonly meshRevision: string;
	/** Invertible column-major 4×4 world transform whose 3×3 det sign matches parity. */
	readonly matrix: readonly number[];
	readonly parity: 1 | -1;
	readonly coverageDigest: string;
	readonly descriptorKey: string;
};

export type AcceptedSnapshot = {
	readonly identityVersion: 1;
	readonly epoch: Epoch;
	readonly acceptedRevision: AcceptedRevision;
	readonly session: SessionIdentity;
	readonly pins: readonly ContentPin[];
	readonly contentDigests: readonly ContentDigest[];
	readonly units: FieldUnits;
	readonly participants: readonly ParticipantTransform[];
	readonly coverage: {
		readonly revision: string;
		readonly contactRevision: string;
		readonly complete: boolean;
		readonly errors: readonly string[];
	};
};

function validateEpoch(epoch: unknown, path: string, issues: ValidationIssue[]): void {
	if (!isPlainObject(epoch)) {
		issues.push(issue(path, 'missing-epoch', 'A V1 epoch is required.'));
		return;
	}
	if (!isNonEmptyString(epoch.project))
		issues.push(issue(`${path}.project`, 'invalid-project', 'Project id is required.'));
	for (const key of ['source', 'assets', 'acceptance'] as const)
		if (!isNonNegativeInteger(epoch[key]))
			issues.push(
				issue(
					`${path}.${key}`,
					'invalid-epoch-counter',
					'Epoch counters must be nonnegative safe integers.',
				),
			);
}

function validateTransformMatrix(
	matrix: unknown,
	parity: unknown,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!Array.isArray(matrix) || matrix.length !== 16 || !matrix.every(isFiniteNumber)) {
		issues.push(issue(path, 'invalid-matrix', 'A finite column-major 4×4 matrix is required.'));
		return;
	}
	const a = [matrix[0]!, matrix[4]!, matrix[8]!] as const;
	const b = [matrix[1]!, matrix[5]!, matrix[9]!] as const;
	const c = [matrix[2]!, matrix[6]!, matrix[10]!] as const;
	const det = dot3(a, cross3(b, c));
	if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
		issues.push(issue(path, 'singular-matrix', 'Participant transform must be invertible.'));
		return;
	}
	if ((parity === 1 || parity === -1) && (det > 0 ? 1 : -1) !== parity)
		issues.push(
			issue(
				path,
				'matrix-parity-mismatch',
				'Participant transform determinant sign must match declared parity.',
			),
		);
}

function validateParticipants(
	participants: unknown,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!Array.isArray(participants)) {
		issues.push(
			issue(
				`${path}.participants`,
				'missing-participants',
				'Participant transforms must be a list.',
			),
		);
		return;
	}
	const paths = new Set<string>();
	participants.forEach((entry, index) => {
		const base = `${path}.participants[${index}]`;
		if (!isPlainObject(entry)) {
			issues.push(issue(base, 'invalid-participant', 'Participant must be a plain object.'));
			return;
		}
		if (!isNonEmptyString(entry.path))
			issues.push(issue(`${base}.path`, 'invalid-occurrence-path', 'Occurrence path is required.'));
		else if (paths.has(entry.path))
			issues.push(
				issue(`${base}.path`, 'duplicate-occurrence-path', 'Occurrence paths must be unique.'),
			);
		else paths.add(entry.path);
		if (!isNonEmptyString(entry.meshRevision))
			issues.push(
				issue(`${base}.meshRevision`, 'invalid-mesh-revision', 'Mesh revision is required.'),
			);
		if (entry.parity !== 1 && entry.parity !== -1)
			issues.push(issue(`${base}.parity`, 'invalid-parity', 'Parity must be 1 or -1.'));
		if (!isNonEmptyString(entry.coverageDigest))
			issues.push(
				issue(`${base}.coverageDigest`, 'missing-coverage-digest', 'Coverage digest is required.'),
			);
		if (!isNonEmptyString(entry.descriptorKey))
			issues.push(
				issue(
					`${base}.descriptorKey`,
					'missing-descriptor-key',
					'Optical descriptor key is required.',
				),
			);
		validateTransformMatrix(entry.matrix, entry.parity, `${base}.matrix`, issues);
	});
}

function validatePinsAndDigests(
	pins: unknown,
	digests: unknown,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!Array.isArray(pins)) {
		issues.push(issue(`${path}.pins`, 'missing-pins', 'Pins must be a list.'));
	} else {
		const seenPins = new Set<string>();
		pins.forEach((pin, index) => {
			const base = `${path}.pins[${index}]`;
			if (!isPlainObject(pin)) {
				issues.push(issue(base, 'invalid-pin', 'Pin must be a plain object.'));
				return;
			}
			if (!isNonEmptyString(pin.key))
				issues.push(issue(`${base}.key`, 'invalid-pin-key', 'Pin key is required.'));
			else if (seenPins.has(pin.key))
				issues.push(issue(`${base}.key`, 'duplicate-pin-key', 'Pin keys must be unique.'));
			else seenPins.add(pin.key);
			if (!isNonEmptyString(pin.expectedDigest))
				issues.push(
					issue(`${base}.expectedDigest`, 'invalid-pin-digest', 'Expected digest is required.'),
				);
			if (!isNonEmptyString(pin.actualDigest))
				issues.push(
					issue(`${base}.actualDigest`, 'invalid-pin-digest', 'Actual digest is required.'),
				);
			if (pin.expectedDigest !== pin.actualDigest)
				issues.push(
					issue(
						`${base}.actualDigest`,
						'pin-digest-mismatch',
						'Accepted snapshot pins must match actual content digests.',
					),
				);
		});
	}
	if (!Array.isArray(digests)) {
		issues.push(
			issue(`${path}.contentDigests`, 'missing-content-digests', 'Content digests must be a list.'),
		);
	} else {
		const seen = new Set<string>();
		digests.forEach((entry, index) => {
			const base = `${path}.contentDigests[${index}]`;
			if (!isPlainObject(entry)) {
				issues.push(issue(base, 'invalid-digest', 'Content digest must be a plain object.'));
				return;
			}
			if (!isNonEmptyString(entry.key))
				issues.push(issue(`${base}.key`, 'invalid-digest-key', 'Digest key is required.'));
			else if (seen.has(entry.key))
				issues.push(
					issue(`${base}.key`, 'duplicate-digest-key', 'Content digest keys must be unique.'),
				);
			else seen.add(entry.key);
			if (!isNonEmptyString(entry.digest))
				issues.push(issue(`${base}.digest`, 'invalid-digest-value', 'Digest value is required.'));
		});
	}
}

export function validateAcceptedSnapshot(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-snapshot', 'An accepted snapshot is required.'));
		return issues;
	}
	if (value.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	validateEpoch(value.epoch, `${path}.epoch`, issues);
	const rev = value.acceptedRevision;
	if (!isPlainObject(rev)) {
		issues.push(
			issue(
				`${path}.acceptedRevision`,
				'missing-accepted-revision',
				'Accepted revision is required.',
			),
		);
	} else {
		if (!isNonEmptyString(rev.projectId))
			issues.push(
				issue(
					`${path}.acceptedRevision.projectId`,
					'invalid-project-id',
					'Project id is required.',
				),
			);
		if (!isNonEmptyString(rev.revisionId))
			issues.push(
				issue(
					`${path}.acceptedRevision.revisionId`,
					'invalid-revision-id',
					'Revision id is required.',
				),
			);
	}
	const session = value.session;
	if (!isPlainObject(session)) {
		issues.push(issue(`${path}.session`, 'missing-session', 'Session identity is required.'));
	} else {
		if (!isNonEmptyString(session.id))
			issues.push(issue(`${path}.session.id`, 'invalid-session-id', 'Session id is required.'));
		if (!isNonNegativeInteger(session.epoch))
			issues.push(
				issue(
					`${path}.session.epoch`,
					'invalid-session-epoch',
					'Session epoch must be a nonnegative safe integer.',
				),
			);
	}
	validatePinsAndDigests(value.pins, value.contentDigests, path, issues);
	for (const problem of validateFieldUnits(value.units, `${path}.units`)) issues.push(problem);
	validateParticipants(value.participants, path, issues);
	const cov = value.coverage;
	if (!isPlainObject(cov)) {
		issues.push(
			issue(`${path}.coverage`, 'missing-coverage-revision', 'Coverage state is required.'),
		);
	} else {
		if (!isNonEmptyString(cov.revision))
			issues.push(
				issue(
					`${path}.coverage.revision`,
					'invalid-coverage-revision',
					'Coverage revision is required.',
				),
			);
		if (!isNonEmptyString(cov.contactRevision))
			issues.push(
				issue(
					`${path}.coverage.contactRevision`,
					'invalid-contact-revision',
					'Contact revision is required.',
				),
			);
		if (typeof cov.complete !== 'boolean')
			issues.push(
				issue(
					`${path}.coverage.complete`,
					'invalid-coverage-complete',
					'Coverage completeness must be boolean.',
				),
			);
		if (!Array.isArray(cov.errors) || !cov.errors.every(isNonEmptyString))
			issues.push(
				issue(
					`${path}.coverage.errors`,
					'invalid-coverage-errors',
					'Coverage errors must be a list of nonempty strings.',
				),
			);
		else if (cov.errors.length > 0 && cov.complete === true)
			issues.push(
				issue(
					`${path}.coverage.complete`,
					'complete-with-errors',
					'Incomplete coverage cannot claim completeness.',
				),
			);
	}
	return issues;
}

export function readAcceptedSnapshot(
	value: unknown,
	path = '$',
): ValidationResult<AcceptedSnapshot> {
	const known = KEYS.has(value as AcceptedSnapshot);
	return resultOf<AcceptedSnapshot>(known ? [] : validateAcceptedSnapshot(value, path), value);
}

/** Keys of snapshots made here. These are frozen all through, so a key never goes stale. */
const KEYS = new WeakMap<AcceptedSnapshot, string | null>();

export function createAcceptedSnapshot(value: AcceptedSnapshot): AcceptedSnapshot {
	if (KEYS.has(value)) return value;
	const snapshot = freezeContract(assertValid('AcceptedSnapshot', readAcceptedSnapshot(value)));
	KEYS.set(snapshot, null);
	return snapshot;
}

/** Exact install currency identity; content digests alone never establish currency. */
export function snapshotCurrencyKey(snapshot: AcceptedSnapshot): string {
	return encodeCanonicalTuple([
		'g4-snapshot-currency/v1',
		snapshot.identityVersion,
		snapshot.epoch.project,
		snapshot.epoch.source,
		snapshot.epoch.assets,
		snapshot.epoch.acceptance,
		snapshot.acceptedRevision.projectId,
		snapshot.acceptedRevision.revisionId,
		snapshot.session.id,
		snapshot.session.epoch,
	]);
}

/** Full canonical snapshot identity (currency + content + participants + coverage). */
export function acceptedSnapshotKey(snapshot: AcceptedSnapshot): string {
	const known = KEYS.get(snapshot);
	if (known) return known;
	const key = encodeCanonicalTuple([
		'g4-accepted-snapshot/v1',
		snapshot.identityVersion,
		snapshot.epoch,
		snapshot.acceptedRevision,
		snapshot.session,
		snapshot.pins,
		snapshot.contentDigests,
		snapshot.units,
		snapshot.participants,
		snapshot.coverage,
	]);
	if (KEYS.has(snapshot)) KEYS.set(snapshot, key);
	return key;
}

export function sameSnapshotCurrency(a: AcceptedSnapshot, b: AcceptedSnapshot): boolean {
	return snapshotCurrencyKey(a) === snapshotCurrencyKey(b);
}

export function sameAcceptedSnapshot(a: AcceptedSnapshot, b: AcceptedSnapshot): boolean {
	return a === b || acceptedSnapshotKey(a) === acceptedSnapshotKey(b);
}

/** Content-digest equality may allow rebinding, never install currency after ABA/Undo. */
export function sameSnapshotContentDigests(a: AcceptedSnapshot, b: AcceptedSnapshot): boolean {
	return (
		encodeCanonicalTuple(['g4-digests', a.pins, a.contentDigests]) ===
		encodeCanonicalTuple(['g4-digests', b.pins, b.contentDigests])
	);
}

export {
	FOUNDATION_CHANGE_CLASSES,
	evaluateFoundationReuse,
	type EditReuseProof,
	type FoundationArtifactKind,
	type FoundationChangeClass,
	type ReuseDecision,
	type ReuseDecisionOutcome,
	type ReuseEvaluationContext,
} from './reuse';
