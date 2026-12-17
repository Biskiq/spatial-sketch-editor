/**
 * G4 · Authority 5 internal registries and continuous resident holding transitions.
 */
import {
	admitSimultaneousAllocation,
	type AllocationCeilings,
	type AllocationFrameSummary,
	type AllocationPlan,
	type AllocationRefusal,
} from './allocation';
import { freezeContract } from './contract';
import type {
	CommitRightCheckResult,
	OwnershipLedger,
	RangeReservationHandle,
	ResidentAdmissionResult,
	ResidentCommitResult,
	ResidentHoldingHandle,
	ResidentHoldingKind,
} from './ownership';
import { acceptedSnapshotKey, readAcceptedSnapshot, type AcceptedSnapshot } from './snapshot';

export type InternalReservation = {
	readonly ledger: OwnershipLedger;
	readonly handle: RangeReservationHandle;
	readonly allocationPlan: AllocationPlan;
	readonly retainedSourcePlan: AllocationPlan;
	readonly replacesResidentId: string | null;
	state: 'active' | 'revoked' | 'released' | 'consumed';
};

export type ResidentReleaseReason = 'store-released' | 'snapshot-released';

export type ResidentOwnerBinding = {
	readonly token: object;
	readonly onRelease: (reason?: ResidentReleaseReason) => void;
	/** When true, advancing the ledger snapshot releases this holding eagerly. */
	readonly releaseOnSnapshotAdvance?: boolean;
};

export type InternalResident = {
	readonly ledger: OwnershipLedger;
	readonly handle: ResidentHoldingHandle;
	readonly sourcePlan: AllocationPlan;
	readonly ownerToken: object | null;
	readonly onRelease: ((reason?: ResidentReleaseReason) => void) | null;
	readonly releaseOnSnapshotAdvance: boolean;
	allocationPlan: AllocationPlan;
	lifecycle: 'current' | 'retained' | 'released';
};

export type InternalLedger = {
	readonly policyCeilings: AllocationCeilings;
	currentSnapshot: AcceptedSnapshot;
	currentSnapshotKey: string;
	installGeneration: number;
	nextReservationSeq: number;
	nextResidentSeq: number;
	readonly reservations: Map<string, InternalReservation>;
	readonly residents: Map<string, InternalResident>;
};

export const REGISTERED_LEDGERS = new WeakMap<OwnershipLedger, InternalLedger>();
export const REGISTERED_RESERVATIONS = new WeakMap<RangeReservationHandle, InternalReservation>();
export const REGISTERED_RESIDENTS = new WeakMap<ResidentHoldingHandle, InternalResident>();

export function buildResidentPlan(
	sourcePlan: AllocationPlan,
	holdingId: string,
	lifecycle: 'current' | 'retained',
): AllocationPlan {
	const entries = sourcePlan.entries.map((entry) => ({
		...entry,
		generationState:
			entry.kind === 'shared'
				? entry.generationState
				: lifecycle === 'retained'
					? ('retained' as const)
					: entry.generationState === 'incoming'
						? ('current' as const)
						: entry.generationState,
	}));
	const liveIds = entries.filter((entry) => entry.live).map((entry) => entry.id);
	return freezeContract({
		planVersion: 2,
		planId: `resident-${holdingId}`,
		phases: [{ name: 'resident', active: true, entryIds: liveIds }],
		entries,
		ceilings: sourcePlan.ceilings,
		headroomBytes: sourcePlan.headroomBytes,
		sharedHeadroomOwner: sourcePlan.sharedHeadroomOwner,
		streaming: sourcePlan.streaming,
	});
}

export function activeReservationPlans(
	state: InternalLedger,
	excludeReservationId?: string,
): AllocationPlan[] {
	const plans: AllocationPlan[] = [];
	for (const res of state.reservations.values()) {
		if (res.state === 'active' && res.handle.reservationId !== excludeReservationId)
			plans.push(res.allocationPlan);
	}
	return plans;
}

export function liveResidentPlans(
	state: InternalLedger,
	excludeHoldingId?: string | null,
): AllocationPlan[] {
	const plans: AllocationPlan[] = [];
	for (const res of state.residents.values()) {
		if (res.lifecycle !== 'released' && res.handle.holdingId !== excludeHoldingId)
			plans.push(res.allocationPlan);
	}
	return plans;
}

export function peakBytesOfPlans(
	plans: readonly AllocationPlan[],
	policyCeilings: AllocationCeilings,
): Readonly<Record<'cpu' | 'gpu', number>> {
	if (plans.length === 0) return { cpu: 0, gpu: 0 };
	const frame = admitSimultaneousAllocation(plans, {
		policyCeilings,
		incompatibleTimelines: 'conservative-overlap',
	});
	return frame.ok ? { ...frame.peakBytes } : { cpu: 0, gpu: 0 };
}

export function checkCommitRightInternal(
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

/** Pre-check commit transition without mutating ownership or consuming the handle. */
export function inspectCommitTransitionInternal(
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
	const previewResident = buildResidentPlan(
		internal.retainedSourcePlan,
		`preview-${state.nextResidentSeq}`,
		'current',
	);
	const postCommitPlans = [
		...liveResidentPlans(state, internal.replacesResidentId),
		...activeReservationPlans(state, handle.reservationId),
		previewResident,
	];
	const admission = admitSimultaneousAllocation(postCommitPlans, {
		policyCeilings: state.policyCeilings,
		incompatibleTimelines: 'conservative-overlap',
	});
	if (!admission.ok)
		return {
			ok: false,
			reason: 'allocation-refused',
			message: admission.reason,
			refusal: admission,
		};
	return check;
}

/**
 * Single atomic ownership transition at commit: consumes the one-use commit
 * right and registers its resident committed holding simultaneously so memory
 * accounting never drops to zero while committed storage remains resident.
 */
export function commitReservationToResidentInternal(
	ledger: OwnershipLedger,
	handle: RangeReservationHandle,
	expectedSnapshot: AcceptedSnapshot,
	owner?: ResidentOwnerBinding,
): ResidentCommitResult {
	const state = REGISTERED_LEDGERS.get(ledger);
	if (!state)
		return {
			ok: false,
			reason: 'unknown-reservation',
			message: 'Ownership ledger is not registered.',
		};
	const pre = inspectCommitTransitionInternal(ledger, handle, expectedSnapshot);
	if (!pre.ok) return pre;
	const internal = REGISTERED_RESERVATIONS.get(handle)!;
	const holdingId = `hold-${state.installGeneration}-${state.nextResidentSeq++}`;
	const residentPlan = buildResidentPlan(internal.retainedSourcePlan, holdingId, 'current');
	const postCommitPlans = [
		...liveResidentPlans(state, internal.replacesResidentId),
		...activeReservationPlans(state, handle.reservationId),
		residentPlan,
	];
	const admission = admitSimultaneousAllocation(postCommitPlans, {
		policyCeilings: state.policyCeilings,
		incompatibleTimelines: 'conservative-overlap',
	});
	if (!admission.ok)
		return {
			ok: false,
			reason: 'allocation-refused',
			message: admission.reason,
			refusal: admission,
		};

	internal.state = 'consumed';
	state.reservations.delete(handle.reservationId);
	let replacedExternalCallback: ((reason?: ResidentReleaseReason) => void) | null = null;
	if (internal.replacesResidentId) {
		const prior = state.residents.get(internal.replacesResidentId);
		if (prior && prior.lifecycle !== 'released') {
			prior.lifecycle = 'released';
			state.residents.delete(internal.replacesResidentId);
			const sameOwner = owner !== undefined && prior.ownerToken === owner.token;
			if (!sameOwner && prior.onRelease) replacedExternalCallback = prior.onRelease;
		}
	}
	const residentHandle: ResidentHoldingHandle = Object.freeze({
		contract: 'g4-resident-holding/v1',
		holdingId,
		kind: 'committed-measure',
		installGeneration: handle.installGeneration,
		snapshotKey: handle.snapshotKey,
		planId: residentPlan.planId,
	});
	const residentRecord: InternalResident = {
		ledger,
		handle: residentHandle,
		sourcePlan: internal.retainedSourcePlan,
		ownerToken: owner?.token ?? null,
		onRelease: owner?.onRelease ?? null,
		releaseOnSnapshotAdvance: owner?.releaseOnSnapshotAdvance === true,
		allocationPlan: residentPlan,
		lifecycle: 'current',
	};
	REGISTERED_RESIDENTS.set(residentHandle, residentRecord);
	state.residents.set(holdingId, residentRecord);
	if (replacedExternalCallback) replacedExternalCallback();
	return Object.freeze({
		ok: true,
		handle,
		residentHandle,
		admission: freezeContract(admission as AllocationFrameSummary),
	});
}

/** Consume a reservation for an idempotent duplicate (no new resident storage added). */
export function consumeTransientCommitRightInternal(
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

/** Admit and register an independent retained snapshot or resident holding under ceilings. */
export function admitResidentHoldingInternal(
	ledger: OwnershipLedger,
	snapshot: AcceptedSnapshot,
	kind: ResidentHoldingKind,
	planInput: AllocationPlan,
	owner?: ResidentOwnerBinding,
): ResidentAdmissionResult {
	const state = REGISTERED_LEDGERS.get(ledger);
	if (!state)
		return {
			ok: false,
			reason: 'invalid-snapshot',
			message: 'Ownership ledger is not registered.',
		};
	const snapRes = readAcceptedSnapshot(snapshot);
	if (!snapRes.ok)
		return {
			ok: false,
			reason: 'invalid-snapshot',
			message: 'Invalid snapshot for resident holding.',
		};
	const holdingId = `hold-${state.installGeneration}-${state.nextResidentSeq++}`;
	const lifecycle = kind === 'committed-measure' ? 'current' : 'retained';
	const residentPlan = buildResidentPlan(planInput, holdingId, lifecycle);
	const allPlans = [...liveResidentPlans(state), ...activeReservationPlans(state), residentPlan];
	const admission = admitSimultaneousAllocation(allPlans, {
		policyCeilings: state.policyCeilings,
		incompatibleTimelines: 'conservative-overlap',
	});
	if (!admission.ok)
		return freezeContract({
			ok: false,
			reason: 'allocation-refused',
			message: admission.reason,
			refusal: admission as AllocationRefusal,
		});
	const handle: ResidentHoldingHandle = Object.freeze({
		contract: 'g4-resident-holding/v1',
		holdingId,
		kind,
		installGeneration: state.installGeneration,
		snapshotKey: acceptedSnapshotKey(snapRes.value),
		planId: residentPlan.planId,
	});
	const record: InternalResident = {
		ledger,
		handle,
		sourcePlan: freezeContract(planInput),
		ownerToken: owner?.token ?? null,
		onRelease: owner?.onRelease ?? null,
		releaseOnSnapshotAdvance: owner?.releaseOnSnapshotAdvance === true,
		allocationPlan: residentPlan,
		lifecycle,
	};
	REGISTERED_RESIDENTS.set(handle, record);
	state.residents.set(holdingId, record);
	return Object.freeze({ ok: true, handle, admission: freezeContract(admission) });
}

/** Summarize committed bytes and shared headroom metadata for deriving snapshot footprint. */
export function summarizeResidentFootprintInternal(
	ledger: OwnershipLedger,
	handles: readonly ResidentHoldingHandle[],
): {
	readonly cpuBytes: number;
	readonly gpuBytes: number;
	readonly headroomBytes: number;
	readonly sharedHeadroomOwner: string;
	readonly ceilings: AllocationCeilings;
} {
	const state = REGISTERED_LEDGERS.get(ledger);
	const fallbackCeilings: AllocationCeilings = state?.policyCeilings ?? { cpu: 0, gpu: 0 };
	let headroomBytes = 0;
	let sharedHeadroomOwner = 'g4-ledger';
	const anyPlan =
		(state &&
			[...state.residents.values()].find((r) => r.lifecycle !== 'released')?.allocationPlan) ??
		(state && [...state.reservations.values()].find((r) => r.state === 'active')?.allocationPlan);
	if (anyPlan) {
		headroomBytes = anyPlan.headroomBytes;
		sharedHeadroomOwner = anyPlan.sharedHeadroomOwner;
	}
	const livePlans: AllocationPlan[] = [];
	for (const h of handles) {
		const rec = REGISTERED_RESIDENTS.get(h);
		if (rec && rec.ledger === ledger && rec.lifecycle !== 'released')
			livePlans.push(rec.allocationPlan);
	}
	if (livePlans.length === 0)
		return {
			cpuBytes: 0,
			gpuBytes: 0,
			headroomBytes,
			sharedHeadroomOwner,
			ceilings: fallbackCeilings,
		};
	const frame = admitSimultaneousAllocation(livePlans, {
		policyCeilings: fallbackCeilings,
		incompatibleTimelines: 'conservative-overlap',
	});
	// A retained read snapshot clones only the store's own non-shared storage; shared incumbents stay deduplicated.
	const cpuBytes = frame.ok
		? frame.breakdown.cpu.independentBytes + frame.breakdown.cpu.transferBytes
		: 0;
	const gpuBytes = frame.ok
		? frame.breakdown.gpu.independentBytes + frame.breakdown.gpu.transferBytes
		: 0;
	return {
		cpuBytes,
		gpuBytes,
		headroomBytes,
		sharedHeadroomOwner,
		ceilings: fallbackCeilings,
	};
}
