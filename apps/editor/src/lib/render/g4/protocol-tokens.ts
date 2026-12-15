/**
 * G4 · product token and product-kind primitives.
 *
 * Shared by the protocol lifecycle module and the worker/main message
 * contracts. Tokens carry session epoch, generation, lease, request and token
 * identity; generation/lease currency is checked against a token ledger in
 * protocol.ts.
 */
import {
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export type G4ProductKind =
	| 'field-page'
	| 'field-query'
	| 'u-receiver'
	| 'operator-solve'
	| 'publication'
	| 'replay';

export const G4_PRODUCT_KINDS: readonly G4ProductKind[] = [
	'field-page',
	'field-query',
	'u-receiver',
	'operator-solve',
	'publication',
	'replay',
];

export type G4ProductToken = {
	readonly requestId: string;
	readonly sessionEpoch: number;
	readonly generation: number;
	readonly leaseId: string;
	readonly token: string;
};

/** Rotate the per-attempt token while preserving immutable request identity. */
export function rotateProductTokenAttempt(token: G4ProductToken, attempt: number): G4ProductToken {
	if (!isNonNegativeInteger(attempt)) throw new Error('Attempt must be a nonnegative integer.');
	const base = token.token.replace(/#retry:\d+$/, '');
	return { ...token, token: attempt === 0 ? base : `${base}#retry:${attempt}` };
}

export function validateProductToken(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-product-token', 'A G4 product token is required.'));
		return issues;
	}
	const t = value as Record<string, unknown>;
	if (!isNonEmptyString(t.requestId))
		issues.push(issue(`${path}.requestId`, 'invalid-request-id', 'Request id is required.'));
	if (!isNonNegativeInteger(t.sessionEpoch))
		issues.push(
			issue(
				`${path}.sessionEpoch`,
				'invalid-session-epoch',
				'Session epoch must be a nonnegative integer.',
			),
		);
	if (!isNonNegativeInteger(t.generation))
		issues.push(
			issue(
				`${path}.generation`,
				'invalid-generation',
				'Generation must be a nonnegative integer.',
			),
		);
	if (!isNonEmptyString(t.leaseId))
		issues.push(issue(`${path}.leaseId`, 'invalid-lease-id', 'Lease id is required.'));
	if (!isNonEmptyString(t.token))
		issues.push(issue(`${path}.token`, 'invalid-token', 'Token is required.'));
	return issues;
}

export function readProductToken(value: unknown, path = '$'): ValidationResult<G4ProductToken> {
	return resultOf<G4ProductToken>(validateProductToken(value, path), value);
}
