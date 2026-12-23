/**
 * G4 · Authority 5: Current install ownership, range reservation, continuous
 * resident memory accounting and one-use commit rights.
 */
import {
	assertValid,
	freezeContract,
	isDeeplyFrozen,
	isNonEmptyString,
	isNonNegativeInteger,
	isPositiveInteger,
	type ValidationIssue,
} from './contract';
import {
	admitSimultaneousAllocation,
	readAllocationPlan,
	type AllocationCeilings,
	type AllocationFrameSummary,
	type AllocationPlan,
	type AllocationRefusal,
} from './allocation';
import {
	REGISTERED_LEDGERS,
	REGISTERED_RESERVATIONS,
	REGISTERED_RESIDENTS,
	activeReservationPlans,
	admitResidentHoldingInternal,
	buildResidentPlan,
	checkCommitRightInternal,
	commitReservationToResidentInternal,
	consumeTransientCommitRightInternal,
	inspectCommitTransitionInternal,
	liveResidentPlans,
	peakBytesOfPlans,
	summarizeResidentFootprintInternal,
	type InternalLedger,
	type InternalReservation,
	type InternalResident,
} from './ownership-residents';
import { getRegisteredPlanSpec, type SamplingPlan } from './sampling-plan';
import {
	acceptedSnapshotKey,
	readAcceptedSnapshot,
	sameAcceptedSnapshot,
	sameSnapshotCurrency,
	type AcceptedSnapshot,
} from './snapshot';

export {
	admitResidentHoldingInternal,
	commitReservationToResidentInternal,
	consumeTransientCommitRightInternal,
	inspectCommitTransitionInternal,
	summarizeResidentFootprintInternal,
};

export type ResidentHoldingKind = 'committed-measure' | 'retained-snapshot' | 'retained-generation';

export type ResidentHoldingHandle = {
	readonly contract: 'g4-resident-holding/v1';
	readonly holdingId: string;
	readonly kind: ResidentHoldingKind;
	readonly installGeneration: number;
	readonly snapshotKey: string;
	readonly planId: string;
};

export type RangeReservationRequest = {
	readonly snapshot: AcceptedSnapshot;
	readonly plan: SamplingPlan;
	readonly replicateId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly attemptId: string;
	readonly allocationPlan: AllocationPlan;
	readonly retainedAllocationPlan?: AllocationPlan;
	readonly replacesResident?: ResidentHoldingHandle;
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
				| 'invalid-replacement-resident'
				| 'allocation-refused';
			readonly message: string;
			readonly refusal?: AllocationRefusal;
			readonly issues?: readonly ValidationIssue[];
	  };

export type ReleaseResult =
	| { readonly ok: true; readonly status: 'released' | 'already-released' }
	| {
			readonly ok: false;
			readonly reason:
				| 'unknown-reservation'
				| 'unknown-resident'
				| 'wrong-ledger'
				| 'already-consumed'
				| 'revoked';
	  };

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
				| 'stale-install-generation'
				| 'allocation-refused';
			readonly message: string;
			readonly refusal?: AllocationRefusal;
	  };

export type ResidentCommitResult =
	| {
			readonly ok: true;
			readonly handle: RangeReservationHandle;
			readonly residentHandle: ResidentHoldingHandle;
			readonly admission: AllocationFrameSummary;
	  }
	| {
			readonly ok: false;
			readonly reason:
				| 'unknown-reservation'
				| 'wrong-ledger'
				| 'revoked'
				| 'already-consumed'
				| 'released'
				| 'stale-snapshot'
				| 'stale-install-generation'
				| 'allocation-refused';
			readonly message: string;
			readonly refusal?: AllocationRefusal;
	  };

export type ResidentAdmissionResult =
	| {
			readonly ok: true;
			readonly handle: ResidentHoldingHandle;
			readonly admission: AllocationFrameSummary;
	  }
	| {
			readonly ok: false;
			readonly reason: 'allocation-refused' | 'invalid-snapshot';
			readonly message: string;
			readonly refusal?: AllocationRefusal;
	  };

export type OwnershipLedgerStatus = {
	readonly installGeneration: number;
	readonly snapshotKey: string;
	readonly activeReservationCount: number;
	readonly activeReservationIds: readonly string[];
	readonly residentHoldingCount: number;
	readonly residentHoldingIds: readonly string[];
	readonly retainedHoldingCount: number;
	readonly retainedHoldingIds: readonly string[];
	readonly peakReservedBytes: Readonly<Record<'cpu' | 'gpu', number>>;
	readonly peakResidentBytes: Readonly<Record<'cpu' | 'gpu', number>>;
	readonly peakLiveBytes: Readonly<Record<'cpu' | 'gpu', number>>;
};

export type OwnershipLedger = {
	readonly contract: 'g4-ownership-ledger/v1';
	getStatus(): OwnershipLedgerStatus;
	isCurrentSnapshot(snapshot: AcceptedSnapshot): boolean;
	advanceSnapshot(nextSnapshot: AcceptedSnapshot): {
		readonly installGeneration: number;
		readonly snapshotKey: string;
		readonly revokedReservationIds: readonly string[];
		readonly retainedHoldingIds: readonly string[];
	};
	reserveRange(request: RangeReservationRequest): ReservationResult;
	cancelReservation(handle: RangeReservationHandle): ReleaseResult;
	releaseReservation(handle: RangeReservationHandle): ReleaseResult;
	releaseResident(handle: ResidentHoldingHandle): ReleaseResult;
	isResidentLive(handle: ResidentHoldingHandle): boolean;
	inspectCommitRight(
		handle: RangeReservationHandle,
		expectedSnapshot: AcceptedSnapshot,
	): CommitRightCheckResult;
};

export function isRegisteredOwnershipLedger(value: unknown): value is OwnershipLedger {
	return (
		typeof value === 'object' && value !== null && REGISTERED_LEDGERS.has(value as OwnershipLedger)
	);
}

export function isRegisteredResidentHolding(value: unknown): value is ResidentHoldingHandle {
	return (
		typeof value === 'object' &&
		value !== null &&
		REGISTERED_RESIDENTS.has(value as ResidentHoldingHandle)
	);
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
			message: 'attemptId must be nonempty.',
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
	let replacesResidentId: string | null = null;
	if (request.replacesResident !== undefined) {
		const target = REGISTERED_RESIDENTS.get(request.replacesResident);
		if (!target || target.ledger !== ledger || target.lifecycle === 'released')
			return freezeContract({
				ok: false,
				reason: 'invalid-replacement-resident',
				message: 'Replacement target must be a live resident holding owned by this ledger.',
			});
		replacesResidentId = target.handle.holdingId;
	}
	const stagingCheck = readAllocationPlan(request.allocationPlan);
	if (!stagingCheck.ok)
		return freezeContract({
			ok: false,
			reason: 'allocation-refused',
			message: 'Invalid reservation allocationPlan.',
			issues: stagingCheck.issues,
		});
	const retainedSource = request.retainedAllocationPlan ?? request.allocationPlan;
	if (request.retainedAllocationPlan !== undefined) {
		const retCheck = readAllocationPlan(request.retainedAllocationPlan);
		if (!retCheck.ok)
			return freezeContract({
				ok: false,
				reason: 'allocation-refused',
				message: 'Invalid retainedAllocationPlan.',
				issues: retCheck.issues,
			});
	}
	const allPlans = [
		...liveResidentPlans(state),
		...activeReservationPlans(state),
		request.allocationPlan,
	];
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
	if (request.retainedAllocationPlan !== undefined) {
		const previewResident = buildResidentPlan(
			retainedSource,
			`preview-${state.nextResidentSeq}`,
			'current',
		);
		const steady = admitSimultaneousAllocation(
			[
				...liveResidentPlans(state, replacesResidentId),
				...activeReservationPlans(state),
				previewResident,
			],
			{ policyCeilings: state.policyCeilings, incompatibleTimelines: 'conservative-overlap' },
		);
		if (!steady.ok)
			return freezeContract({
				ok: false,
				reason: 'allocation-refused',
				message: steady.reason,
				refusal: steady,
			});
	}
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
		retainedSourcePlan: freezeContract(retainedSource),
		replacesResidentId,
		state: 'active',
	};
	REGISTERED_RESERVATIONS.set(handle, internal);
	state.reservations.set(reservationId, internal);
	return Object.freeze({ ok: true, handle, admission: freezeContract(admission) });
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
		nextResidentSeq: 1,
		reservations: new Map<string, InternalReservation>(),
		residents: new Map<string, InternalResident>(),
	};
	/** The last snapshot found current, and the current one it was compared with. */
	let knownCurrent: {
		readonly snapshot: AcceptedSnapshot;
		readonly current: AcceptedSnapshot;
	} | null = null;

	const releaseOwnReservation = (handle: RangeReservationHandle): ReleaseResult => {
		const record = REGISTERED_RESERVATIONS.get(handle);
		if (!record) return { ok: false, reason: 'unknown-reservation' };
		if (record.ledger !== ledger) return { ok: false, reason: 'wrong-ledger' };
		if (record.state === 'released') return { ok: true, status: 'already-released' };
		if (record.state === 'consumed') return { ok: false, reason: 'already-consumed' };
		if (record.state === 'revoked') return { ok: false, reason: 'revoked' };
		record.state = 'released';
		state.reservations.delete(handle.reservationId);
		return { ok: true, status: 'released' };
	};

	const releaseResident = (handle: ResidentHoldingHandle): ReleaseResult => {
		const record = REGISTERED_RESIDENTS.get(handle);
		if (!record) return { ok: false, reason: 'unknown-resident' };
		if (record.ledger !== ledger) return { ok: false, reason: 'wrong-ledger' };
		if (record.lifecycle === 'released') return { ok: true, status: 'already-released' };
		record.lifecycle = 'released';
		state.residents.delete(handle.holdingId);
		if (record.onRelease) record.onRelease('store-released');
		return { ok: true, status: 'released' };
	};

	const isResidentLive = (handle: ResidentHoldingHandle): boolean => {
		const record = REGISTERED_RESIDENTS.get(handle);
		return record !== undefined && record.ledger === ledger && record.lifecycle !== 'released';
	};

	const ledger: OwnershipLedger = Object.freeze({
		contract: 'g4-ownership-ledger/v1',
		getStatus(): OwnershipLedgerStatus {
			const activeIds = [...state.reservations.values()]
				.filter((r) => r.state === 'active')
				.map((r) => r.handle.reservationId);
			const liveRes = [...state.residents.values()].filter((r) => r.lifecycle !== 'released');
			const residentHoldingIds = liveRes.map((r) => r.handle.holdingId);
			const retainedHoldingIds = liveRes
				.filter((r) => r.lifecycle === 'retained')
				.map((r) => r.handle.holdingId);
			const resPlans = activeReservationPlans(state);
			const residentPlans = liveResidentPlans(state);
			return freezeContract({
				installGeneration: state.installGeneration,
				snapshotKey: state.currentSnapshotKey,
				activeReservationCount: activeIds.length,
				activeReservationIds: activeIds,
				residentHoldingCount: residentHoldingIds.length,
				residentHoldingIds,
				retainedHoldingCount: retainedHoldingIds.length,
				retainedHoldingIds,
				peakReservedBytes: peakBytesOfPlans(resPlans, state.policyCeilings),
				peakResidentBytes: peakBytesOfPlans(residentPlans, state.policyCeilings),
				peakLiveBytes: peakBytesOfPlans([...residentPlans, ...resPlans], state.policyCeilings),
			});
		},
		isCurrentSnapshot(snapshot: AcceptedSnapshot): boolean {
			// Every cell read asks this; the comparison encodes the whole scene snapshot.
			if (snapshot === knownCurrent?.snapshot && knownCurrent.current === state.currentSnapshot)
				return true;
			const parsed = readAcceptedSnapshot(snapshot);
			if (!parsed.ok) return false;
			const same =
				sameSnapshotCurrency(parsed.value, state.currentSnapshot) &&
				sameAcceptedSnapshot(parsed.value, state.currentSnapshot);
			if (same && isDeeplyFrozen(snapshot))
				knownCurrent = { snapshot, current: state.currentSnapshot };
			return same;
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
			const retainedHoldingIds: string[] = [];
			const snapshotReleased: InternalResident[] = [];
			for (const [id, record] of state.residents.entries()) {
				if (record.releaseOnSnapshotAdvance) {
					record.lifecycle = 'released';
					state.residents.delete(id);
					snapshotReleased.push(record);
					continue;
				}
				if (record.lifecycle === 'current') {
					record.lifecycle = 'retained';
					record.allocationPlan = buildResidentPlan(
						record.sourcePlan,
						record.handle.holdingId,
						'retained',
					);
				}
				if (record.lifecycle === 'retained') retainedHoldingIds.push(record.handle.holdingId);
			}
			for (const record of snapshotReleased) record.onRelease?.('snapshot-released');
			return freezeContract({
				installGeneration: state.installGeneration,
				snapshotKey: state.currentSnapshotKey,
				revokedReservationIds,
				retainedHoldingIds,
			});
		},
		reserveRange: (request: RangeReservationRequest) =>
			reserveRangeInternal(ledger, state, request),
		cancelReservation: releaseOwnReservation,
		releaseReservation: releaseOwnReservation,
		releaseResident,
		isResidentLive,
		inspectCommitRight: (handle: RangeReservationHandle, expectedSnapshot: AcceptedSnapshot) =>
			checkCommitRightInternal(ledger, state, handle, expectedSnapshot),
	});
	REGISTERED_LEDGERS.set(ledger, state);
	return ledger;
}
