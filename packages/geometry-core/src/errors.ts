/** A typed geometry-core refusal carrying the profile issues that caused it. */

export type ProfileIssueCode =
	| 'too-few-anchors'
	| 'too-many-anchors'
	| 'non-finite'
	| 'out-of-range'
	| 'duplicate-key'
	| 'edge-too-short'
	| 'collinear'
	| 'self-intersecting'
	| 'clockwise'
	| 'too-many-holes'
	| 'too-many-vertices'
	| 'too-few-hole-anchors'
	| 'curved-hole'
	| 'hole-outside'
	| 'hole-touching'
	| 'hole-nesting'
	| 'cap-not-conforming'
	| 'cap-coverage-mismatch'
	| 'revolve-negative-radius'
	| 'revolve-unsupported-topology'
	| 'revolve-geometry-limit';

export type ProfileIssue = {
	readonly code: ProfileIssueCode;
	readonly anchorKeys: readonly number[];
};

export class GeometryCoreError extends Error {
	readonly issues: readonly ProfileIssue[];

	constructor(message: string, issues: readonly ProfileIssue[] = []) {
		super(message);
		this.name = 'GeometryCoreError';
		this.issues = issues;
	}
}
