/**
 * G4 · accepted snapshot identity and validation.
 *
 * A snapshot binds the accepted revision, session, V1 epoch, pins and actual
 * content digests; currency is never inferred from a content hit.
 */
import type { Epoch } from '../optics/types';
import {
	G4_IDENTITY_VERSION,
	cross3,
	dot3,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeInteger,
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
	/** Column-major 4×4 world transform, finite. */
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
		readonly complete: boolean;
		readonly errors: readonly string[];
	};
};

function validateEpoch(epoch: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof epoch !== 'object' || epoch === null) {
		issues.push(issue(path, 'missing-epoch', 'A V1 epoch is required.'));
		return;
	}
	const e = epoch as Record<string, unknown>;
	if (!isNonEmptyString(e.project))
		issues.push(issue(`${path}.project`, 'invalid-project', 'Project id is required.'));
	for (const key of ['source', 'assets', 'acceptance'] as const)
		if (!isNonNegativeInteger(e[key]))
			issues.push(
				issue(
					`${path}.${key}`,
					'invalid-epoch-counter',
					'Epoch counters must be nonnegative integers.',
				),
			);
}

function validateTransformMatrix(matrix: unknown, path: string, issues: ValidationIssue[]) {
	if (!Array.isArray(matrix) || matrix.length !== 16 || !matrix.every(isFiniteNumber)) {
		issues.push(issue(path, 'invalid-matrix', 'A finite column-major 4×4 matrix is required.'));
		return;
	}
	// Invertibility: reject a collapse to a plane/line. Mirrored instances keep sign.
	const m = matrix as number[];
	const a = [m[0]!, m[4]!, m[8]!] as const;
	const b = [m[1]!, m[5]!, m[9]!] as const;
	const c = [m[2]!, m[6]!, m[10]!] as const;
	const bc = cross3(b, c);
	const det = dot3(a, bc);
	if (!Number.isFinite(det) || Math.abs(det) < 1e-12)
		issues.push(issue(path, 'singular-matrix', 'Participant transform must be invertible.'));
}

function validateAcceptedRevision(revision: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof revision !== 'object' || revision === null) {
		issues.push(
			issue(
				`${path}.acceptedRevision`,
				'missing-accepted-revision',
				'Accepted revision is required.',
			),
		);
		return;
	}
	const r = revision as Record<string, unknown>;
	if (!isNonEmptyString(r.projectId))
		issues.push(
			issue(`${path}.acceptedRevision.projectId`, 'invalid-project-id', 'Project id is required.'),
		);
	if (!isNonEmptyString(r.revisionId))
		issues.push(
			issue(
				`${path}.acceptedRevision.revisionId`,
				'invalid-revision-id',
				'Revision id is required.',
			),
		);
}

function validateSessionIdentity(session: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof session !== 'object' || session === null) {
		issues.push(issue(`${path}.session`, 'missing-session', 'Session identity is required.'));
		return;
	}
	const s = session as Record<string, unknown>;
	if (!isNonEmptyString(s.id))
		issues.push(issue(`${path}.session.id`, 'invalid-session-id', 'Session id is required.'));
	if (!isNonNegativeInteger(s.epoch))
		issues.push(
			issue(
				`${path}.session.epoch`,
				'invalid-session-epoch',
				'Session epoch must be a nonnegative integer.',
			),
		);
}

function validatePins(pins: unknown, path: string, issues: ValidationIssue[]) {
	if (!Array.isArray(pins)) {
		issues.push(issue(`${path}.pins`, 'missing-pins', 'Pins must be a list.'));
		return;
	}
	pins.forEach((pin, index) => {
		const p = pin as Record<string, unknown>;
		if (typeof p !== 'object' || p === null) {
			issues.push(issue(`${path}.pins[${index}]`, 'invalid-pin', 'Pin must be an object.'));
			return;
		}
		if (!isNonEmptyString(p.key))
			issues.push(issue(`${path}.pins[${index}].key`, 'invalid-pin-key', 'Pin key is required.'));
		if (!isNonEmptyString(p.expectedDigest))
			issues.push(
				issue(
					`${path}.pins[${index}].expectedDigest`,
					'invalid-pin-digest',
					'Expected digest is required.',
				),
			);
		if (!isNonEmptyString(p.actualDigest))
			issues.push(
				issue(
					`${path}.pins[${index}].actualDigest`,
					'invalid-pin-digest',
					'Actual digest is required.',
				),
			);
		if (p.expectedDigest !== p.actualDigest)
			issues.push(
				issue(
					`${path}.pins[${index}].actualDigest`,
					'pin-digest-mismatch',
					'Accepted snapshot pins must match actual content digests.',
				),
			);
	});
}

function validateContentDigests(digests: unknown, path: string, issues: ValidationIssue[]) {
	if (!Array.isArray(digests)) {
		issues.push(
			issue(`${path}.contentDigests`, 'missing-content-digests', 'Content digests must be a list.'),
		);
		return;
	}
	const seen = new Set<string>();
	digests.forEach((entry, index) => {
		const d = entry as Record<string, unknown>;
		if (typeof d !== 'object' || d === null) {
			issues.push(
				issue(
					`${path}.contentDigests[${index}]`,
					'invalid-digest',
					'Content digest must be an object.',
				),
			);
			return;
		}
		if (!isNonEmptyString(d.key))
			issues.push(
				issue(
					`${path}.contentDigests[${index}].key`,
					'invalid-digest-key',
					'Digest key is required.',
				),
			);
		if (!isNonEmptyString(d.digest))
			issues.push(
				issue(
					`${path}.contentDigests[${index}].digest`,
					'invalid-digest-value',
					'Digest value is required.',
				),
			);
		if (typeof d.key === 'string') {
			if (seen.has(d.key))
				issues.push(
					issue(
						`${path}.contentDigests[${index}].key`,
						'duplicate-digest-key',
						'Content digest keys must be unique.',
					),
				);
			seen.add(d.key);
		}
	});
}

function validateParticipants(participants: unknown, path: string, issues: ValidationIssue[]) {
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
		const p = entry as Record<string, unknown>;
		const base = `${path}.participants[${index}]`;
		if (typeof p !== 'object' || p === null) {
			issues.push(issue(base, 'invalid-participant', 'Participant must be an object.'));
			return;
		}
		if (!isNonEmptyString(p.path))
			issues.push(issue(`${base}.path`, 'invalid-occurrence-path', 'Occurrence path is required.'));
		else if (paths.has(p.path))
			issues.push(
				issue(`${base}.path`, 'duplicate-occurrence-path', 'Occurrence paths must be unique.'),
			);
		else paths.add(p.path);
		if (!isNonEmptyString(p.meshRevision))
			issues.push(
				issue(`${base}.meshRevision`, 'invalid-mesh-revision', 'Mesh revision is required.'),
			);
		if (p.parity !== 1 && p.parity !== -1)
			issues.push(issue(`${base}.parity`, 'invalid-parity', 'Parity must be 1 or -1.'));
		if (!isNonEmptyString(p.coverageDigest))
			issues.push(
				issue(`${base}.coverageDigest`, 'missing-coverage-digest', 'Coverage digest is required.'),
			);
		if (!isNonEmptyString(p.descriptorKey))
			issues.push(
				issue(
					`${base}.descriptorKey`,
					'missing-descriptor-key',
					'Optical descriptor key is required.',
				),
			);
		validateTransformMatrix(p.matrix, `${base}.matrix`, issues);
	});
}

function validateSnapshotCoverage(coverage: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof coverage !== 'object' || coverage === null) {
		issues.push(
			issue(`${path}.coverage`, 'missing-coverage-revision', 'Coverage state is required.'),
		);
		return;
	}
	const c = coverage as Record<string, unknown>;
	if (!isNonEmptyString(c.revision))
		issues.push(
			issue(
				`${path}.coverage.revision`,
				'invalid-coverage-revision',
				'Coverage revision is required.',
			),
		);
	if (typeof c.complete !== 'boolean')
		issues.push(
			issue(
				`${path}.coverage.complete`,
				'invalid-coverage-complete',
				'Coverage completeness must be boolean.',
			),
		);
	if (!Array.isArray(c.errors))
		issues.push(
			issue(
				`${path}.coverage.errors`,
				'invalid-coverage-errors',
				'Coverage errors must be a list.',
			),
		);
	else if (c.errors.length && c.complete === true)
		issues.push(
			issue(
				`${path}.coverage.complete`,
				'complete-with-errors',
				'Incomplete coverage cannot claim completeness.',
			),
		);
}

export function validateAcceptedSnapshot(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-snapshot', 'An accepted snapshot is required.'));
		return issues;
	}
	const s = value as Record<string, unknown>;
	if (s.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	validateEpoch(s.epoch, `${path}.epoch`, issues);
	validateAcceptedRevision(s.acceptedRevision, path, issues);
	validateSessionIdentity(s.session, path, issues);
	validatePins(s.pins, path, issues);
	validateContentDigests(s.contentDigests, path, issues);
	for (const problem of validateFieldUnits(s.units, `${path}.units`)) issues.push(problem);
	validateParticipants(s.participants, path, issues);
	validateSnapshotCoverage(s.coverage, path, issues);
	return issues;
}

export function readAcceptedSnapshot(
	value: unknown,
	path = '$',
): ValidationResult<AcceptedSnapshot> {
	return resultOf<AcceptedSnapshot>(validateAcceptedSnapshot(value, path), value);
}

/** Exact identity of an accepted snapshot; a content hit cannot substitute for it. */
export function acceptedSnapshotKey(snapshot: AcceptedSnapshot): string {
	return JSON.stringify([
		snapshot.identityVersion,
		snapshot.epoch.project,
		snapshot.epoch.source,
		snapshot.epoch.assets,
		snapshot.epoch.acceptance,
		snapshot.acceptedRevision.projectId,
		snapshot.acceptedRevision.revisionId,
		snapshot.session.id,
		snapshot.session.epoch,
		snapshot.pins.map((pin) => [pin.key, pin.expectedDigest, pin.actualDigest]),
		snapshot.contentDigests.map((entry) => [entry.key, entry.digest]),
		snapshot.units,
		snapshot.participants.map((p) => [
			p.path,
			p.meshRevision,
			p.matrix,
			p.parity,
			p.coverageDigest,
			p.descriptorKey,
		]),
		snapshot.coverage.revision,
		snapshot.coverage.complete,
		snapshot.coverage.errors,
	]);
}

export function sameAcceptedSnapshot(a: AcceptedSnapshot, b: AcceptedSnapshot): boolean {
	return acceptedSnapshotKey(a) === acceptedSnapshotKey(b);
}
