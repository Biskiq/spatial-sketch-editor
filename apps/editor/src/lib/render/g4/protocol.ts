/**
 * G4 · product protocol token, lifecycle and install/retry barriers.
 *
 * The worker/main product protocol has a bounded set of message families
 * (`install`, `request`, `cancel`, `release`, `response`), a lifecycle state
 * machine, a single worker retry after a crash, an explicit main-thread
 * install barrier, and generation/lease tracking that rejects late, stale,
 * future and ABA-reused tokens.
 *
 * Lifecycle/retry and token primitives live in protocol-lifecycle.ts and
 * protocol-tokens.ts; this module re-exports them explicitly and owns the
 * message, install-barrier and token-ledger contracts.
 */
import {
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import {
	G4_LIFECYCLE_STATUSES,
	G4_LIFECYCLE_TRANSITIONS,
	G4_WORKER_RETRY_RULE,
	acceptLifecycleCompletion,
	decideWorkerRetry,
	transitionLifecycleRecord,
	validateLifecycleRecord,
	validateLifecycleTransition,
	type G4LifecycleStatus,
	type LifecycleRecord,
	type WorkerFailureKind,
	type WorkerRetryDecision,
} from './protocol-lifecycle';
import {
	G4_PRODUCT_KINDS,
	readProductToken,
	validateProductToken,
	type G4ProductKind,
	type G4ProductToken,
} from './protocol-tokens';

export {
	G4_LIFECYCLE_STATUSES,
	G4_LIFECYCLE_TRANSITIONS,
	G4_WORKER_RETRY_RULE,
	acceptLifecycleCompletion,
	decideWorkerRetry,
	transitionLifecycleRecord,
	validateLifecycleRecord,
	validateLifecycleTransition,
	type G4LifecycleStatus,
	type LifecycleRecord,
	type WorkerFailureKind,
	type WorkerRetryDecision,
};
export {
	G4_PRODUCT_KINDS,
	readProductToken,
	validateProductToken,
	type G4ProductKind,
	type G4ProductToken,
};

export type G4MessageFamily = 'install' | 'request' | 'cancel' | 'release' | 'response';

export const G4_MESSAGE_FAMILIES: readonly G4MessageFamily[] = [
	'install',
	'request',
	'cancel',
	'release',
	'response',
];

export type G4InstallBarrier = {
	readonly barrierId: string;
	readonly baseGeneration: number;
	readonly targetGeneration: number;
	readonly assetKeys: readonly string[];
	readonly snapshotKey: string;
	readonly ready: boolean;
};

export function validateInstallBarrier(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-install-barrier', 'An install barrier is required.'));
		return issues;
	}
	const b = value as Record<string, unknown>;
	if (!isNonEmptyString(b.barrierId))
		issues.push(issue(`${path}.barrierId`, 'invalid-barrier-id', 'Barrier id is required.'));
	if (!isNonNegativeInteger(b.baseGeneration))
		issues.push(
			issue(
				`${path}.baseGeneration`,
				'invalid-base-generation',
				'Base generation must be a nonnegative integer.',
			),
		);
	if (
		!isNonNegativeInteger(b.targetGeneration) ||
		!(
			Number.isInteger(b.targetGeneration) &&
			(b.targetGeneration as number) > (b.baseGeneration as number)
		)
	)
		issues.push(
			issue(
				`${path}.targetGeneration`,
				'invalid-target-generation',
				'Target generation must advance beyond base generation.',
			),
		);
	if (!Array.isArray(b.assetKeys) || !b.assetKeys.every(isNonEmptyString))
		issues.push(
			issue(
				`${path}.assetKeys`,
				'invalid-asset-keys',
				'Asset keys must be a list of nonempty ids.',
			),
		);
	else if (new Set(b.assetKeys).size !== b.assetKeys.length)
		issues.push(issue(`${path}.assetKeys`, 'duplicate-asset-key', 'Asset keys must be unique.'));
	if (!isNonEmptyString(b.snapshotKey))
		issues.push(issue(`${path}.snapshotKey`, 'invalid-snapshot-key', 'Snapshot key is required.'));
	if (typeof b.ready !== 'boolean')
		issues.push(issue(`${path}.ready`, 'invalid-barrier-ready', 'Barrier ready must be boolean.'));
	return issues;
}

export function readInstallBarrier(value: unknown, path = '$'): ValidationResult<G4InstallBarrier> {
	return resultOf<G4InstallBarrier>(validateInstallBarrier(value, path), value);
}

export type G4ProductRequest =
	| {
			readonly family: 'install';
			readonly requestId: string;
			readonly token: G4ProductToken;
			readonly barrier: G4InstallBarrier;
	  }
	| {
			readonly family: 'request';
			readonly requestId: string;
			readonly token: G4ProductToken;
			readonly product: G4ProductKind;
			readonly payloadKey: string;
	  }
	| {
			readonly family: 'cancel';
			readonly requestId: string;
			readonly token: G4ProductToken;
			readonly targetRequestId: string;
			readonly reason: string;
	  }
	| {
			readonly family: 'release';
			readonly requestId: string;
			readonly token: G4ProductToken;
			readonly leaseId: string;
	  };

export type G4ProductResponse = {
	readonly family: 'response';
	readonly requestId: string;
	readonly token: G4ProductToken;
	readonly status: G4LifecycleStatus;
	readonly productGeneration: number | null;
	readonly result: 'value' | 'partial' | 'fallback' | 'withheld' | 'none';
	readonly retryCount: number;
	readonly reason?: string;
};

export type G4ProductMessage = G4ProductRequest | G4ProductResponse;

function validateRequestCommon(
	message: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
) {
	if (!isNonEmptyString(message.requestId))
		issues.push(issue(`${path}.requestId`, 'invalid-request-id', 'Request id is required.'));
	for (const problem of validateProductToken(message.token, `${path}.token`)) issues.push(problem);
	const token = message.token as Record<string, unknown> | undefined;
	if (token && typeof token.requestId === 'string' && message.requestId !== token.requestId)
		issues.push(
			issue(
				`${path}.token.requestId`,
				'request-token-mismatch',
				'Message request id must match its token.',
			),
		);
}

export function validateProductMessage(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-product-message', 'A G4 product message is required.'));
		return issues;
	}
	const m = value as Record<string, unknown>;
	if (!G4_MESSAGE_FAMILIES.includes(m.family as G4MessageFamily)) {
		issues.push(issue(`${path}.family`, 'unknown-message-family', 'Unknown G4 message family.'));
		return issues;
	}
	if (m.family === 'response') {
		validateRequestCommon(m, path, issues);
		if (!G4_LIFECYCLE_STATUSES.includes(m.status as G4LifecycleStatus))
			issues.push(
				issue(`${path}.status`, 'unknown-lifecycle-status', 'Unknown response lifecycle status.'),
			);
		if (m.productGeneration !== null && !isNonNegativeInteger(m.productGeneration))
			issues.push(
				issue(
					`${path}.productGeneration`,
					'invalid-product-generation',
					'Product generation must be null or a nonnegative integer.',
				),
			);
		if (!['value', 'partial', 'fallback', 'withheld', 'none'].includes(String(m.result)))
			issues.push(
				issue(`${path}.result`, 'invalid-response-result', 'Unknown product response result.'),
			);
		if (!isNonNegativeInteger(m.retryCount))
			issues.push(
				issue(
					`${path}.retryCount`,
					'invalid-retry-count',
					'Retry count must be a nonnegative integer.',
				),
			);
		if (m.status === 'failed' || m.status === 'refused' || m.status === 'cancelled') {
			if ((m.status === 'failed' || m.status === 'refused') && !isNonEmptyString(m.reason))
				issues.push(
					issue(
						`${path}.reason`,
						'missing-failure-reason',
						'Failed/refused responses need a reason.',
					),
				);
			if (m.productGeneration !== null && m.productGeneration !== undefined)
				issues.push(
					issue(
						`${path}.productGeneration`,
						'failure-with-product-generation',
						'Failed, refused or cancelled responses cannot carry a product generation.',
					),
				);
			if (m.result === 'value' || m.result === 'partial')
				issues.push(
					issue(
						`${path}.result`,
						'failure-with-value-result',
						'Failed, refused or cancelled responses cannot carry a value or partial result.',
					),
				);
		}
		return issues;
	}
	validateRequestCommon(m, path, issues);
	if (m.family === 'install') {
		for (const problem of validateInstallBarrier(m.barrier, `${path}.barrier`))
			issues.push(problem);
	} else if (m.family === 'request') {
		if (!G4_PRODUCT_KINDS.includes(m.product as G4ProductKind))
			issues.push(issue(`${path}.product`, 'unknown-product-kind', 'Unknown G4 product kind.'));
		if (!isNonEmptyString(m.payloadKey))
			issues.push(
				issue(`${path}.payloadKey`, 'invalid-payload-key', 'Request payload key is required.'),
			);
	} else if (m.family === 'cancel') {
		if (!isNonEmptyString(m.targetRequestId))
			issues.push(
				issue(
					`${path}.targetRequestId`,
					'invalid-target-request',
					'Cancel target request id is required.',
				),
			);
		if (!isNonEmptyString(m.reason))
			issues.push(
				issue(`${path}.reason`, 'missing-cancel-reason', 'Cancel message needs a reason.'),
			);
	} else if (m.family === 'release') {
		if (!isNonEmptyString(m.leaseId))
			issues.push(issue(`${path}.leaseId`, 'invalid-lease-id', 'Release lease id is required.'));
	}
	return issues;
}

export function readProductMessage(value: unknown, path = '$'): ValidationResult<G4ProductMessage> {
	return resultOf<G4ProductMessage>(validateProductMessage(value, path), value);
}

export type TokenRejectionCode =
	| 'stale-epoch'
	| 'stale-generation'
	| 'future-generation'
	| 'aba-lease-reuse'
	| 'lease-mismatch'
	| 'request-mismatch'
	| 'token-mismatch'
	| 'revoked'
	| 'install-request-mismatch';

export const MAX_RETIRED_LEASE_IDS = 16 as const;

export type ExpectedInstall = {
	readonly requestId: string;
	readonly barrierId: string;
	readonly snapshotKey: string;
	readonly assetKeys: readonly string[];
	readonly targetGeneration: number;
};

export type TokenLedger = {
	readonly sessionEpoch: number;
	readonly generation: number;
	readonly leaseId: string;
	readonly requestId: string;
	readonly token: string;
	readonly retiredLeaseIds: readonly string[];
	/** Existing worker's expected install; a mismatched acknowledgement cannot advance. */
	readonly expectedInstall: ExpectedInstall | null;
	readonly revoked: boolean;
};

/** Revoke token authority after cancellation; late responses can no longer pass. */
export function revokeTokenAuthority(ledger: TokenLedger): TokenLedger {
	return { ...ledger, revoked: true };
}

export function revokeTokenForCancel(
	ledger: TokenLedger,
	cancel: { readonly targetRequestId: string },
): TokenLedger {
	if (cancel.targetRequestId === ledger.requestId) return revokeTokenAuthority(ledger);
	if (ledger.expectedInstall?.requestId === cancel.targetRequestId)
		return { ...ledger, expectedInstall: null };
	return ledger;
}

export type TokenCheck =
	| { readonly accepted: true; readonly token: G4ProductToken }
	| { readonly accepted: false; readonly code: TokenRejectionCode; readonly reason: string };

/** Check a token against the current generation/lease and retired lease history. */
export function checkProductToken(ledger: TokenLedger, incoming: G4ProductToken): TokenCheck {
	const issues = validateProductToken(incoming);
	if (issues.length) return { accepted: false, code: 'token-mismatch', reason: issues[0]!.message };
	if (ledger.revoked)
		return {
			accepted: false,
			code: 'revoked',
			reason: 'Token authority was revoked by cancellation or supersession.',
		};
	if (incoming.sessionEpoch !== ledger.sessionEpoch)
		return {
			accepted: false,
			code: 'stale-epoch',
			reason: 'Token belongs to a stale session epoch.',
		};
	if (ledger.retiredLeaseIds.includes(incoming.leaseId))
		return {
			accepted: false,
			code: 'aba-lease-reuse',
			reason: 'Lease id was retired and cannot be reused (ABA).',
		};
	if (incoming.generation < ledger.generation)
		return {
			accepted: false,
			code: 'stale-generation',
			reason: 'Token belongs to an older generation.',
		};
	if (incoming.generation > ledger.generation) {
		if (
			incoming.generation === ledger.generation + 1 &&
			ledger.expectedInstall !== null &&
			ledger.expectedInstall !== undefined &&
			incoming.requestId !== ledger.expectedInstall.requestId
		)
			return {
				accepted: false,
				code: 'install-request-mismatch',
				reason: 'Token request does not match the expected installation.',
			};
		return {
			accepted: false,
			code: 'future-generation',
			reason: 'Token generation has not passed the install barrier.',
		};
	}
	if (incoming.leaseId !== ledger.leaseId)
		return {
			accepted: false,
			code: 'lease-mismatch',
			reason: 'Token lease does not match the current lease.',
		};
	if (incoming.requestId !== ledger.requestId)
		return {
			accepted: false,
			code: 'request-mismatch',
			reason: 'Token request id does not match the current request.',
		};
	if (incoming.token !== ledger.token)
		return {
			accepted: false,
			code: 'token-mismatch',
			reason: 'Token value does not match the current request.',
		};
	return { accepted: true, token: incoming };
}

/**
 * Advance the ledger after a ready install barrier. The old lease is retired
 * and can never be reused; target generation must be exactly current + 1.
 */
export function advanceTokenLedger(
	ledger: TokenLedger,
	next: G4ProductToken,
	barrier: G4InstallBarrier,
): ValidationResult<TokenLedger> {
	const issues: ValidationIssue[] = [];
	for (const problem of validateInstallBarrier(barrier)) issues.push(problem);
	for (const problem of validateProductToken(next)) issues.push(problem);
	if (issues.length) return { ok: false, issues };
	if (barrier.baseGeneration !== ledger.generation)
		issues.push(
			issue(
				'$.barrier.baseGeneration',
				'barrier-base-mismatch',
				'Install barrier must start from the current generation.',
			),
		);
	const expected = ledger.expectedInstall;
	if (!expected) {
		issues.push(
			issue(
				'$.expectedInstall',
				'missing-expected-install',
				'No expected installation is bound to this worker; an unrelated acknowledgement cannot advance the ledger.',
			),
		);
	} else {
		if (barrier.barrierId !== expected.barrierId)
			issues.push(
				issue(
					'$.barrier.barrierId',
					'unexpected-install-barrier',
					'Barrier id does not match the expected installation.',
				),
			);
		if (barrier.snapshotKey !== expected.snapshotKey)
			issues.push(
				issue(
					'$.barrier.snapshotKey',
					'unexpected-install-snapshot',
					'Snapshot key does not match the expected installation.',
				),
			);
		if (JSON.stringify(barrier.assetKeys) !== JSON.stringify(expected.assetKeys))
			issues.push(
				issue(
					'$.barrier.assetKeys',
					'unexpected-install-assets',
					'Asset keys do not match the expected installation.',
				),
			);
		if (barrier.targetGeneration !== expected.targetGeneration)
			issues.push(
				issue(
					'$.barrier.targetGeneration',
					'unexpected-install-target',
					'Target generation does not match the expected installation.',
				),
			);
		if (next.requestId !== expected.requestId)
			issues.push(
				issue(
					'$.requestId',
					'unexpected-install-request',
					'New token request identity does not match the expected installation.',
				),
			);
	}
	if (barrier.targetGeneration !== next.generation)
		issues.push(
			issue(
				'$.barrier.targetGeneration',
				'barrier-target-mismatch',
				'Install barrier target must match the new token generation.',
			),
		);
	if (next.generation !== ledger.generation + 1)
		issues.push(
			issue(
				'$.generation',
				'non-sequential-generation',
				'Generations advance by exactly one at an install barrier.',
			),
		);
	if (next.sessionEpoch !== ledger.sessionEpoch)
		issues.push(
			issue('$.sessionEpoch', 'session-epoch-mismatch', 'Install cannot change the session epoch.'),
		);
	if (barrier.ready !== true)
		issues.push(
			issue(
				'$.barrier.ready',
				'install-not-ready',
				'Install barrier is not ready; worker cannot start.',
			),
		);
	if (ledger.retiredLeaseIds.includes(next.leaseId) || next.leaseId === ledger.leaseId)
		issues.push(
			issue(
				'$.leaseId',
				'aba-lease-reuse',
				'New generation must use a fresh lease id; old lease ids are retired.',
			),
		);
	if (issues.length) return { ok: false, issues };
	return {
		ok: true,
		value: {
			sessionEpoch: next.sessionEpoch,
			generation: next.generation,
			leaseId: next.leaseId,
			requestId: next.requestId,
			token: next.token,
			retiredLeaseIds: [...ledger.retiredLeaseIds, ledger.leaseId].slice(-MAX_RETIRED_LEASE_IDS),
			expectedInstall: null,
			revoked: false,
		},
	};
}
