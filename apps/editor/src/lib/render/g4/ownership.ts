/**
 * G4 · Authority 5: Current install ownership, range reservation and one-use commit right.
 *
 * Binds each range reservation to the live accepted snapshot, sampling plan,
 * exact ordinal interval, attempt identity and simultaneous memory admission.
 */
import {
	assertValid,
	freezeContract,
	isNonEmptyString,
	isNonNegativeInteger,
	isPositiveInteger,
	type ValidationIssue,
} from './contract';
import {
	admitSimultaneousAllocation,
	type AllocationCeilings,
	type AllocationFrameSummary,
	type AllocationPlan,
	type AllocationRefusal,
} from './allocation';
import { getRegisteredPlanSpec, type SamplingPlan } from './sampling-plan';
import {
	acceptedSnapshotKey,
	readAcceptedSnapshot,
	sameAcceptedSnapshot,
	sameSnapshotCurrency,
	type AcceptedSnapshot,
} from './snapshot';

export type RangeReservationRequest = {
	readonly snapshot: AcceptedSnapshot;
	readonly plan: SamplingPlan;
	readonly replicateId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly attemptId: string;
	readonly allocationPlan: AllocationPlan;
};

export type RangeReservationHandle = {
	readonly contract: 'g4-range-reservation/v1';
	readonly reservationId: string;
	readonly installGeneration: number;
	readonly snapshotKey: string;
	readonly planKey: string;
	readonly sourceId: string;
	readonly replicateId: string;
	readonly sequenceId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly attemptId: string;
};

export type ReservationResult =
	| {
			readonly ok: true;
			readonly handle: RangeReservationHandle;
			readonly admission: AllocationFrameSummary;
	  }
	| {
			readonly ok: false;
			readonly reason:
				| 'stale-snapshot'
				| 'unregistered-plan'
				| 'plan-snapshot-mismatch'
				| 'invalid-interval'
				| 'invalid-attempt'
				| 'allocation-refused';
			readonly message: string;
			readonly refusal?: AllocationRefusal;
			readonly issues?: readonly ValidationIssue[];
	  };

export type ReleaseResult =
	| { readonly ok: true; readonly status: 'released' | 'already-released' }
	| { readonly ok: false; readonly reason: 'unknown-reservation' | 'wrong-ledger' };

export type CommitRightCheckResult =
	| { readonly ok: true; readonly handle: RangeReservationHandle }
	| {
			readonly ok: false;
			readonly reason:
				| 'unknown-reservation'
				| 'wrong-ledger'
				| 'revoked'
				| 'already-consumed'
				| 'released'
				| 'stale-snapshot'
				| 'stale-install-generation';
			readonly message: string;
	  };

export type OwnershipLedgerStatus = {
	readonly installGeneration: number;
	readonly snapshotKey: string;
	readonly activeReservationCount: number;
	readonly activeReservationIds: readonly string[];
	readonly peakReservedBytes: Readonly<Record<'cpu' | 'gpu', number>>;
};

export type OwnershipLedger = {
	readonly contract: 'g4-ownership-ledger/v1';
	getStatus(): OwnershipLedgerStatus;
	isCurrentSnapshot(snapshot: AcceptedSnapshot): boolean;
	advanceSnapshot(nextSnapshot: AcceptedSnapshot): {
		readonly installGeneration: number;
		readonly snapshotKey: string;
		readonly revokedReservationIds: readonly string[];
	};
	reserveRange(request: RangeReservationRequest): ReservationResult;
	cancelReservation(handle: RangeReservationHandle): ReleaseResult;
	releaseReservation(handle: RangeReservationHandle): ReleaseResult;
	inspectCommitRight(
		handle: RangeReservationHandle,
		expectedSnapshot: AcceptedSnapshot,
	): CommitRightCheckResult;
};

type InternalReservation = {
	readonly ledger: OwnershipLedger;
	readonly handle: RangeReservationHandle;
	readonly allocationPlan: AllocationPlan;
	state: 'active' | 'revoked' | 'released' | 'consumed';
};

type InternalLedger = {
	readonly policyCeilings: AllocationCeilings;
	currentSnapshot: AcceptedSnapshot;
	currentSnapshotKey: string;
	installGeneration: number;
	nextReservationSeq: number;
	readonly reservations: Map<string, InternalReservation>;
};

const REGISTERED_LEDGERS = new WeakMap<OwnershipLedger, InternalLedger>();
const REGISTERED_RESERVATIONS = new WeakMap<RangeReservationHandle, InternalReservation>();

export function isRegisteredOwnershipLedger(value: unknown): value is OwnershipLedger {
	return (
		typeof value === 'object' && value !== null && REGISTERED_LEDGERS.has(value as OwnershipLedger)
	);
}

function activePlansOf(state: InternalLedger): AllocationPlan[] {
	const plans: AllocationPlan[] = [];
	for (const res of state.reservations.values())
		if (res.state === 'active') plans.push(res.allocationPlan);
	return plans;
}

function checkCommitRightInternal(
	ledger: OwnershipLedger,
	state: InternalLedger,
	handle: RangeReservationHandle,
	expectedSnapshot: AcceptedSnapshot,
): CommitRightCheckResult {
	const record = REGISTERED_RESERVATIONS.get(handle);
	if (!record)
		return {
			ok: false,
			reason: 'unknown-reservation',
			message: 'Reservation handle is forged or unknown.',
		};
	if (record.ledger !== ledger)
		return { ok: false, reason: 'wrong-ledger', message: 'Reservation belongs to another ledger.' };
	if (record.state === 'revoked')
		return {
			ok: false,
			reason: 'revoked',
			message: 'Reservation commit right was revoked by a newer install.',
		};
	if (record.state === 'released')
		return {
			ok: false,
			reason: 'released',
			message: 'Reservation was cancelled or released before commit.',
		};
	if (record.state === 'consumed')
		return {
			ok: false,
			reason: 'already-consumed',
			message: 'One-use commit right has already been consumed.',
		};
	if (handle.installGeneration !== state.installGeneration)
		return {
			ok: false,
			reason: 'stale-install-generation',
			message: 'Reservation install generation is stale.',
		};
	if (!ledger.isCurrentSnapshot(expectedSnapshot))
		return {
			ok: false,
			reason: 'stale-snapshot',
			message: 'Expected snapshot is no longer current.',
		};
	if (acceptedSnapshotKey(expectedSnapshot) !== handle.snapshotKey)
		return {
			ok: false,
			reason: 'stale-snapshot',
			message: 'Reservation snapshot disagrees with expected snapshot.',
		};
	return { ok: true, handle };
}

function reserveRangeInternal(
	ledger: OwnershipLedger,
	state: InternalLedger,
	request: RangeReservationRequest,
): ReservationResult {
	const snapRes = readAcceptedSnapshot(request.snapshot);
	if (!snapRes.ok)
		return freezeContract({
			ok: false,
			reason: 'stale-snapshot',
			message: 'Invalid snapshot on reservation request.',
			issues: snapRes.issues,
		});
	if (
		!sameSnapshotCurrency(snapRes.value, state.currentSnapshot) ||
		!sameAcceptedSnapshot(snapRes.value, state.currentSnapshot)
	)
		return freezeContract({
			ok: false,
			reason: 'stale-snapshot',
			message: 'Reservation snapshot does not match the current accepted install.',
		});
	const spec = getRegisteredPlanSpec(request.plan);
	if (!spec)
		return freezeContract({
			ok: false,
			reason: 'unregistered-plan',
			message: 'Sampling plan must be registered.',
		});
	if (spec.snapshotKey !== state.currentSnapshotKey)
		return freezeContract({
			ok: false,
			reason: 'plan-snapshot-mismatch',
			message: 'Sampling plan snapshot disagrees with current accepted install.',
		});
	if (!isNonEmptyString(request.attemptId))
		return freezeContract({
			ok: false,
			reason: 'invalid-attempt',
			message: 'attemptId must be a nonempty string.',
		});
	if (!isNonNegativeInteger(request.firstOrdinal) || !isPositiveInteger(request.count))
		return freezeContract({
			ok: false,
			reason: 'invalid-interval',
			message: 'Interval requires nonnegative firstOrdinal and positive count.',
		});
	const planned = request.plan.isIntervalPlanned(
		request.replicateId,
		request.firstOrdinal,
		request.count,
	);
	if (!planned.ok)
		return freezeContract({
			ok: false,
			reason: 'invalid-interval',
			message: 'Requested range is not covered by one planned interval.',
			issues: planned.issues,
		});
	const allPlans = [...activePlansOf(state), request.allocationPlan];
	const admission = admitSimultaneousAllocation(allPlans, {
		policyCeilings: state.policyCeilings,
		incompatibleTimelines: 'conservative-overlap',
	});
	if (!admission.ok)
		return freezeContract({
			ok: false,
			reason: 'allocation-refused',
			message: admission.reason,
			refusal: admission,
		});
	const reservationId = `res-${state.installGeneration}-${state.nextReservationSeq++}`;
	const handle: RangeReservationHandle = Object.freeze({
		contract: 'g4-range-reservation/v1',
		reservationId,
		installGeneration: state.installGeneration,
		snapshotKey: state.currentSnapshotKey,
		planKey: request.plan.planKey,
		sourceId: spec.sourceId,
		replicateId: request.replicateId,
		sequenceId: planned.value.sequenceId,
		firstOrdinal: request.firstOrdinal,
		count: request.count,
		attemptId: request.attemptId,
	});
	const internal: InternalReservation = {
		ledger,
		handle,
		allocationPlan: freezeContract(request.allocationPlan),
		state: 'active',
	};
	REGISTERED_RESERVATIONS.set(handle, internal);
	state.reservations.set(reservationId, internal);
	return Object.freeze({ ok: true, handle, admission: freezeContract(admission) });
}

/** Internal capability consumed ONLY at the single atomic commit point. */
export function consumeCommitRightInternal(
	ledger: OwnershipLedger,
	handle: RangeReservationHandle,
	expectedSnapshot: AcceptedSnapshot,
): CommitRightCheckResult {
	const state = REGISTERED_LEDGERS.get(ledger);
	if (!state)
		return {
			ok: false,
			reason: 'unknown-reservation',
			message: 'Ownership ledger is not registered.',
		};
	const check = checkCommitRightInternal(ledger, state, handle, expectedSnapshot);
	if (!check.ok) return check;
	const internal = REGISTERED_RESERVATIONS.get(handle)!;
	internal.state = 'consumed';
	state.reservations.delete(handle.reservationId);
	return check;
}

export function createOwnershipLedger(
	initialSnapshotInput: AcceptedSnapshot,
	policyCeilingsInput: AllocationCeilings,
): OwnershipLedger {
	const initialSnapshot = freezeContract(
		assertValid('AcceptedSnapshot', readAcceptedSnapshot(initialSnapshotInput)),
	);
	if (
		!isNonNegativeInteger(policyCeilingsInput?.cpu) ||
		!isNonNegativeInteger(policyCeilingsInput?.gpu)
	)
		throw new Error('Ownership ledger requires nonnegative safe-integer cpu and gpu ceilings.');
	const state: InternalLedger = {
		policyCeilings: Object.freeze({ cpu: policyCeilingsInput.cpu, gpu: policyCeilingsInput.gpu }),
		currentSnapshot: initialSnapshot,
		currentSnapshotKey: acceptedSnapshotKey(initialSnapshot),
		installGeneration: 1,
		nextReservationSeq: 1,
		reservations: new Map<string, InternalReservation>(),
	};

	const releaseOwn = (handle: RangeReservationHandle): ReleaseResult => {
		const record = REGISTERED_RESERVATIONS.get(handle);
		if (!record) return { ok: false, reason: 'unknown-reservation' };
		if (record.ledger !== ledger) return { ok: false, reason: 'wrong-ledger' };
		if (record.state === 'released') return { ok: true, status: 'already-released' };
		record.state = 'released';
		state.reservations.delete(handle.reservationId);
		return { ok: true, status: 'released' };
	};

	const ledger: OwnershipLedger = Object.freeze({
		contract: 'g4-ownership-ledger/v1',
		getStatus(): OwnershipLedgerStatus {
			const plans = activePlansOf(state);
			const activeIds = [...state.reservations.values()]
				.filter((r) => r.state === 'active')
				.map((r) => r.handle.reservationId);
			const frame = plans.length
				? admitSimultaneousAllocation(plans, {
						policyCeilings: state.policyCeilings,
						incompatibleTimelines: 'conservative-overlap',
					})
				: null;
			return freezeContract({
				installGeneration: state.installGeneration,
				snapshotKey: state.currentSnapshotKey,
				activeReservationCount: activeIds.length,
				activeReservationIds: activeIds,
				peakReservedBytes: frame?.ok ? { ...frame.peakBytes } : { cpu: 0, gpu: 0 },
			});
		},
		isCurrentSnapshot(snapshot: AcceptedSnapshot): boolean {
			const parsed = readAcceptedSnapshot(snapshot);
			if (!parsed.ok) return false;
			return (
				sameSnapshotCurrency(parsed.value, state.currentSnapshot) &&
				sameAcceptedSnapshot(parsed.value, state.currentSnapshot)
			);
		},
		advanceSnapshot(nextSnapshotInput: AcceptedSnapshot) {
			const nextSnapshot = freezeContract(
				assertValid('AcceptedSnapshot', readAcceptedSnapshot(nextSnapshotInput)),
			);
			state.currentSnapshot = nextSnapshot;
			state.currentSnapshotKey = acceptedSnapshotKey(nextSnapshot);
			state.installGeneration += 1;
			const revokedReservationIds: string[] = [];
			for (const [id, record] of state.reservations.entries()) {
				if (record.state === 'active') {
					record.state = 'revoked';
					revokedReservationIds.push(id);
				}
				state.reservations.delete(id);
			}
			return freezeContract({
				installGeneration: state.installGeneration,
				snapshotKey: state.currentSnapshotKey,
				revokedReservationIds,
			});
		},
		reserveRange: (request: RangeReservationRequest) =>
			reserveRangeInternal(ledger, state, request),
		cancelReservation: releaseOwn,
		releaseReservation: releaseOwn,
		inspectCommitRight: (handle: RangeReservationHandle, expectedSnapshot: AcceptedSnapshot) =>
			checkCommitRightInternal(ledger, state, handle, expectedSnapshot),
	});
	REGISTERED_LEDGERS.set(ledger, state);
	return ledger;
}
