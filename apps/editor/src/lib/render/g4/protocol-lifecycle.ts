/**
 * G4 · product lifecycle states, worker retry rule and lifecycle records.
 *
 * Defines the bounded lifecycle state machine, the single post-crash worker
 * retry and the records validated/transitioned by the main thread. Token and
 * product-kind primitives live in protocol-tokens.ts to keep this module free
 * of runtime cycles with protocol.ts.
 */
import {
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import {
	G4_PRODUCT_KINDS,
	rotateProductTokenAttempt,
	validateProductToken,
	type G4ProductKind,
	type G4ProductToken,
} from './protocol-tokens';

export type G4LifecycleStatus =
	| 'queued'
	| 'running'
	| 'partial'
	| 'complete'
	| 'cancelled'
	| 'superseded'
	| 'released'
	| 'failed'
	| 'refused'
	| 'restarting';

export const G4_LIFECYCLE_STATUSES: readonly G4LifecycleStatus[] = [
	'queued',
	'running',
	'partial',
	'complete',
	'cancelled',
	'superseded',
	'released',
	'failed',
	'refused',
	'restarting',
];

export const G4_LIFECYCLE_TRANSITIONS: Readonly<
	Record<G4LifecycleStatus, readonly G4LifecycleStatus[]>
> = {
	queued: ['running', 'cancelled', 'superseded', 'failed', 'refused'],
	running: ['partial', 'complete', 'cancelled', 'superseded', 'failed', 'restarting'],
	partial: ['running', 'complete', 'cancelled', 'superseded', 'failed', 'released', 'restarting'],
	complete: ['superseded', 'released'],
	cancelled: ['released'],
	superseded: ['released'],
	failed: ['released'],
	refused: ['released'],
	restarting: ['queued', 'running', 'cancelled', 'superseded', 'failed'],
	released: [],
};

export function validateLifecycleTransition(from: unknown, to: unknown): ValidationResult<true> {
	if (
		!G4_LIFECYCLE_STATUSES.includes(from as G4LifecycleStatus) ||
		!G4_LIFECYCLE_STATUSES.includes(to as G4LifecycleStatus)
	)
		return {
			ok: false,
			issues: [issue('$.status', 'unknown-lifecycle-status', 'Unknown G4 lifecycle status.')],
		};
	const allowed = G4_LIFECYCLE_TRANSITIONS[from as G4LifecycleStatus];
	if (!allowed.includes(to as G4LifecycleStatus))
		return {
			ok: false,
			issues: [
				issue(
					'$.status',
					'illegal-lifecycle-transition',
					`Lifecycle transition ${String(from)} → ${String(to)} is not allowed.`,
				),
			],
		};
	return { ok: true, value: true };
}

/** Exactly at most one worker retry, and only after a worker crash. */
export const G4_WORKER_RETRY_RULE = {
	maxRetries: 1,
	eligibleFailure: 'worker-crash',
	noRetryFailures: ['cancelled', 'superseded', 'refused', 'deterministic-failure'],
} as const;

export type WorkerFailureKind =
	| 'worker-crash'
	| 'cancelled'
	| 'superseded'
	| 'refused'
	| 'deterministic-failure';

export type WorkerRetryDecision =
	| { readonly retry: true; readonly nextRetryCount: 1; readonly reason: 'worker-crash' }
	| {
			readonly retry: false;
			readonly nextRetryCount: number;
			readonly reason: WorkerFailureKind | 'retry-exhausted';
	  };

export function decideWorkerRetry(
	retryCount: number,
	failure: WorkerFailureKind,
): WorkerRetryDecision {
	if (
		!Number.isInteger(retryCount) ||
		retryCount < 0 ||
		retryCount > G4_WORKER_RETRY_RULE.maxRetries
	)
		return { retry: false, nextRetryCount: retryCount, reason: 'retry-exhausted' };
	if (failure === 'worker-crash' && retryCount === 0)
		return { retry: true, nextRetryCount: 1, reason: 'worker-crash' };
	if (failure === 'worker-crash')
		return { retry: false, nextRetryCount: retryCount, reason: 'retry-exhausted' };
	return { retry: false, nextRetryCount: retryCount, reason: failure };
}

export type LifecycleRecord = {
	readonly token: G4ProductToken;
	readonly product: G4ProductKind;
	readonly status: G4LifecycleStatus;
	readonly retryCount: number;
	readonly productGeneration: number | null;
	/** Cancellation or supersession revokes the token so late completions fail. */
	readonly revoked: boolean;
	readonly reason?: string;
};

export function validateLifecycleRecord(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-lifecycle-record', 'A lifecycle record is required.'));
		return issues;
	}
	const r = value as Record<string, unknown>;
	for (const problem of validateProductToken(r.token, `${path}.token`)) issues.push(problem);
	if (!G4_PRODUCT_KINDS.includes(r.product as G4ProductKind))
		issues.push(issue(`${path}.product`, 'unknown-product-kind', 'Unknown G4 product kind.'));
	if (!G4_LIFECYCLE_STATUSES.includes(r.status as G4LifecycleStatus))
		issues.push(issue(`${path}.status`, 'unknown-lifecycle-status', 'Unknown lifecycle status.'));
	if (
		!isNonNegativeInteger(r.retryCount) ||
		(r.retryCount as number) > G4_WORKER_RETRY_RULE.maxRetries
	)
		issues.push(issue(`${path}.retryCount`, 'invalid-retry-count', 'Retry count must be 0 or 1.'));
	if (r.productGeneration !== null && !isNonNegativeInteger(r.productGeneration))
		issues.push(
			issue(
				`${path}.productGeneration`,
				'invalid-product-generation',
				'Product generation must be null or nonnegative.',
			),
		);
	if (typeof r.revoked !== 'boolean')
		issues.push(issue(`${path}.revoked`, 'invalid-revocation-flag', 'revoked must be boolean.'));
	if ((r.status === 'cancelled' || r.status === 'superseded') && r.revoked !== true)
		issues.push(
			issue(
				`${path}.revoked`,
				'cancelled-token-not-revoked',
				'Cancelled/superseded records must revoke token authority.',
			),
		);
	if (r.status === 'failed' || r.status === 'refused') {
		if (!isNonEmptyString(r.reason))
			issues.push(
				issue(
					`${path}.reason`,
					'missing-failure-reason',
					'Failed/refused lifecycle records need a reason.',
				),
			);
	}
	return issues;
}

export function transitionLifecycleRecord(
	record: LifecycleRecord,
	next: {
		readonly status: G4LifecycleStatus;
		readonly retryCount?: number;
		readonly productGeneration?: number | null;
		readonly reason?: string;
	},
): ValidationResult<LifecycleRecord> {
	const baseIssues = validateLifecycleRecord(record);
	if (baseIssues.length) return { ok: false, issues: baseIssues };
	const transition = validateLifecycleTransition(record.status, next.status);
	if (!transition.ok) return transition;
	let retryCount = next.retryCount ?? record.retryCount;
	let token = record.token;
	if (next.status === 'restarting') {
		if (record.retryCount >= G4_WORKER_RETRY_RULE.maxRetries)
			return {
				ok: false,
				issues: [
					issue(
						'$.status',
						'retry-exhausted',
						'Only one worker crash retry is permitted; restarting again is refused.',
					),
				],
			};
		retryCount = record.retryCount + 1;
		if (next.retryCount !== undefined && next.retryCount !== retryCount)
			return {
				ok: false,
				issues: [
					issue(
						'$.retryCount',
						'retry-count-not-consumed',
						'Restart must consume the retry budget atomically.',
					),
				],
			};
		token = rotateProductTokenAttempt(record.token, retryCount);
	} else if (next.retryCount !== undefined && next.retryCount !== record.retryCount) {
		return {
			ok: false,
			issues: [
				issue(
					'$.retryCount',
					'retry-count-mismatch',
					'Only a restart may consume the retry budget; other transitions cannot reset or advance it.',
				),
			],
		};
	}
	const revoked = record.revoked || next.status === 'cancelled' || next.status === 'superseded';
	const candidate: LifecycleRecord = {
		token,
		product: record.product,
		status: next.status,
		retryCount,
		productGeneration:
			next.productGeneration === undefined ? record.productGeneration : next.productGeneration,
		revoked,
		...(next.reason !== undefined ? { reason: next.reason } : {}),
	};
	const nextIssues = validateLifecycleRecord(candidate);
	if (nextIssues.length) return { ok: false, issues: nextIssues };
	return { ok: true, value: candidate };
}

const COMPLETION_STATUSES: readonly G4LifecycleStatus[] = [
	'partial',
	'complete',
	'failed',
	'refused',
	'cancelled',
];

/** Accept a worker completion only for the current live attempt identity. */
export function acceptLifecycleCompletion(
	record: LifecycleRecord,
	completion: {
		readonly token: G4ProductToken;
		readonly status: G4LifecycleStatus;
		readonly retryCount: number;
	},
): ValidationResult<LifecycleRecord> {
	const issues = validateLifecycleRecord(record);
	if (record.revoked)
		issues.push(
			issue('$.revoked', 'token-revoked', 'Cancelled or superseded request token is revoked.'),
		);
	if (
		completion.token.requestId !== record.token.requestId ||
		completion.token.sessionEpoch !== record.token.sessionEpoch ||
		completion.token.generation !== record.token.generation ||
		completion.token.leaseId !== record.token.leaseId ||
		completion.token.token !== record.token.token
	)
		issues.push(
			issue(
				'$.token',
				'obsolete-attempt-token',
				'Completion token does not match the current attempt.',
			),
		);
	if (completion.retryCount !== record.retryCount)
		issues.push(
			issue(
				'$.retryCount',
				'obsolete-attempt-retry',
				'Completion retry count does not match the current attempt.',
			),
		);
	if (!COMPLETION_STATUSES.includes(completion.status))
		issues.push(
			issue(
				'$.status',
				'invalid-completion-status',
				'A completion must be partial, complete, failed, refused or cancelled.',
			),
		);
	if (record.status === 'released')
		issues.push(
			issue('$.status', 'already-released', 'A released request accepts no further completions.'),
		);
	if (issues.length) return { ok: false, issues };
	// Consume the legal transition once; a late completion cannot be applied to
	// a failed, refused, queued, restarting or already-complete record.
	return transitionLifecycleRecord(record, {
		status: completion.status,
		retryCount: completion.retryCount,
	});
}
