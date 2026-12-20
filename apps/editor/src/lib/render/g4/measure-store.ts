/**
 * G4 · Authority 4: Atomic range commitment over one private committed draw set.
 *
 * Every committed count (`N_ir`, `N_i`), sequence provenance subtotal, replay
 * interval list and scoped raw read is derived from this single committed set.
 * Complete numerical accumulation and ownership transition admissibility are
 * staged and verified BEFORE the single irreversible commit point; failed,
 * cancelled, overflowed, malformed or stale commits leave both store state and
 * reservation ownership completely unchanged.
 */
import { readAllocationPlan, type AllocationEntry, type AllocationPlan } from './allocation';
import {
	G4ContractError,
	assertValid,
	compareCodeUnits,
	encodeCanonicalTuple,
	freezeContract,
} from './contract';
import { getRegisteredDomainSnapshot, isRegisteredAcceptedDomain } from './domain';
import { createMeasureReader } from './measure-read';
import {
	checkIntervalConflict,
	prepareAndValidateBatch,
	stageReplicateTransition,
} from './measure-stage';
import {
	cloneStoreState,
	type CertifiedClaim,
	type CommittedCountsSnapshot,
	type DomainIntegralRequest,
	type RangeCommitResult,
	type RawMeasureReader,
	type RawMeasureStore,
	type RawMeasureStoreConfig,
	type RawReadRequest,
	type ReadSnapshotResult,
	type ReplicateState,
	type ScopedDomainIntegralResult,
	type ScopedFunctional,
	type ScopedRawReadResult,
	type SequenceProvenanceCount,
	type SourceContributionSummary,
	type SourceReplicateCount,
	type SourceTotalCount,
	type SpectralDualMapper,
	type StoreSnapshotData,
	type SupportSelector,
} from './measure-types';
import {
	admitResidentHoldingInternal,
	commitReservationToResidentInternal,
	consumeTransientCommitRightInternal,
	inspectCommitTransitionInternal,
	isRegisteredOwnershipLedger,
	summarizeResidentFootprintInternal,
	type RangeReservationHandle,
	type ReleaseResult,
	type ResidentHoldingHandle,
} from './ownership';
import {
	getRegisteredPlanSpec,
	isEstimationPurpose,
	isRegisteredSamplingPlan,
	type SamplingPlan,
	type SamplingPlanSpec,
} from './sampling-plan';
import type { AcceptedSnapshot } from './snapshot';
import {
	readBasisLayout,
	samePowerBasis,
	validateBasisUnitsCompatibility,
	validateQualifiedUnitConversion,
	type BasisLayout,
} from './units';

export type {
	CertifiedClaim,
	CommittedCountsSnapshot,
	DomainIntegralRequest,
	RangeCommitResult,
	RawMeasureReader,
	RawMeasureStore,
	RawMeasureStoreConfig,
	RawReadRequest,
	ReadSnapshotResult,
	ScopedDomainIntegralResult,
	ScopedFunctional,
	ScopedRawReadResult,
	SequenceProvenanceCount,
	SourceContributionSummary,
	SourceReplicateCount,
	SourceTotalCount,
	SpectralDualMapper,
	SupportSelector,
};

type StoreRuntime = {
	readonly config: RawMeasureStoreConfig;
	readonly layout: BasisLayout;
	readonly domainSnapshot: AcceptedSnapshot;
	readonly plansBySource: ReadonlyMap<string, SamplingPlan>;
	readonly planSpecsBySource: ReadonlyMap<string, SamplingPlanSpec>;
	readonly allSourceIds: readonly string[];
	readonly replicates: Map<string, ReplicateState>;
	readonly committedLaunchKeys: Set<string>;
	readonly residentHandles: ResidentHoldingHandle[];
	readonly ownerToken: object;
	readonly retire: () => void;
	readonly isRetired: () => boolean;
	generation: number;
	isProvisional: boolean;
	omittedMassBound: number;
	storeReleased: boolean;
	nextSnapshotSeq: number;
};

function commitRangeOnRuntime(
	rt: StoreRuntime,
	reservation: RangeReservationHandle,
	rawRoots: readonly unknown[],
): RangeCommitResult {
	if (rt.isRetired())
		return freezeContract({
			ok: false,
			reason: 'store-released',
			message: 'Cannot commit to a released RawMeasureStore.',
		});
	const rightCheck = rt.config.ownership.inspectCommitRight(reservation, rt.domainSnapshot);
	if (!rightCheck.ok)
		return freezeContract({ ok: false, reason: rightCheck.reason, message: rightCheck.message });
	const plan = rt.plansBySource.get(reservation.sourceId);
	const planSpec = rt.planSpecsBySource.get(reservation.sourceId);
	if (!plan || !planSpec || plan.planKey !== reservation.planKey)
		return freezeContract({
			ok: false,
			reason: 'unknown-plan',
			message: 'Reservation plan is not registered in this RawMeasureStore.',
		});

	const prepared = prepareAndValidateBatch(
		reservation,
		rawRoots,
		plan,
		planSpec,
		rt.layout,
		rt.domainSnapshot.units.source,
		rt.config,
	);
	if (!prepared.ok) return prepared.failure;
	const { ordered, digests } = prepared.batch;

	const repKey = encodeCanonicalTuple([reservation.sourceId, reservation.replicateId]);
	const conflict = checkIntervalConflict(rt.replicates.get(repKey), reservation, digests);
	if (conflict === 'conflicting-duplicate-range' || conflict === 'overlapping-committed-range')
		return freezeContract({
			ok: false,
			reason: conflict,
			message:
				conflict === 'conflicting-duplicate-range'
					? 'Duplicate interval delivery disagrees with previously committed roots.'
					: 'Unequal overlapping ranges cannot replace committed roots.',
		});
	if (conflict === 'idempotent-duplicate') {
		const consumed = consumeTransientCommitRightInternal(
			rt.config.ownership,
			reservation,
			rt.domainSnapshot,
		);
		if (!consumed.ok)
			return freezeContract({ ok: false, reason: consumed.reason, message: consumed.message });
		return freezeContract({
			ok: true,
			generation: rt.generation,
			committedCount: 0,
			missCount: 0,
			idempotentDuplicate: true,
			quality: rt.isProvisional ? 'provisional' : 'exact',
		});
	}
	if (ordered.some((entry) => rt.committedLaunchKeys.has(entry.root.launchKey)))
		return freezeContract({
			ok: false,
			reason: 'duplicate-launch-identity',
			message: 'Launch identity was already committed.',
		});

	const staged = stageReplicateTransition(
		rt.replicates.get(repKey),
		reservation,
		prepared.batch,
		rt.layout.dimension,
		rt.generation,
		rt.isProvisional,
		rt.omittedMassBound,
	);
	if (!staged.ok) return staged.failure;

	const preOwnership = inspectCommitTransitionInternal(
		rt.config.ownership,
		reservation,
		rt.domainSnapshot,
	);
	if (!preOwnership.ok)
		return freezeContract({
			ok: false,
			reason: preOwnership.reason,
			message: preOwnership.message,
			...(preOwnership.refusal ? { refusal: preOwnership.refusal } : {}),
		});

	const committedRight = commitReservationToResidentInternal(
		rt.config.ownership,
		reservation,
		rt.domainSnapshot,
		{ token: rt.ownerToken, onRelease: rt.retire },
	);
	if (!committedRight.ok)
		return freezeContract({
			ok: false,
			reason: committedRight.reason,
			message: committedRight.message,
			...(committedRight.refusal ? { refusal: committedRight.refusal } : {}),
		});

	rt.replicates.set(repKey, staged.stagedRep);
	for (const entry of ordered) rt.committedLaunchKeys.add(entry.root.launchKey);
	// Drop any same-store holding atomically replaced by this commit before recording the new handle.
	for (let i = rt.residentHandles.length - 1; i >= 0; i--) {
		if (!rt.config.ownership.isResidentLive(rt.residentHandles[i]!))
			rt.residentHandles.splice(i, 1);
	}
	rt.residentHandles.push(committedRight.residentHandle);
	rt.isProvisional = staged.nextProvisional;
	rt.omittedMassBound = staged.nextOmittedMassBound;
	rt.generation = staged.nextGeneration;
	return freezeContract({
		ok: true,
		generation: rt.generation,
		committedCount: ordered.length,
		missCount: staged.missCount,
		idempotentDuplicate: false,
		quality: rt.isProvisional ? 'provisional' : 'exact',
		residentHoldingId: committedRight.residentHandle.holdingId,
	});
}

function buildSnapshotAllocationPlan(
	generation: number,
	snapSeq: number,
	footprint: {
		readonly cpuBytes: number;
		readonly gpuBytes: number;
		readonly headroomBytes: number;
		readonly sharedHeadroomOwner: string;
		readonly ceilings: Readonly<Record<'cpu' | 'gpu', number>>;
	},
): AllocationPlan {
	const entries: AllocationEntry[] = [];
	if (footprint.cpuBytes > 0)
		entries.push({
			id: `snap-${generation}-${snapSeq}-cpu`,
			domain: 'cpu',
			category: 'retained-generation',
			kind: 'independent',
			bytes: footprint.cpuBytes,
			generationKey: `gen-${generation}-snap-${snapSeq}`,
			generationState: 'retained',
			provenance: 'g4-read-snapshot',
			live: true,
		});
	if (footprint.gpuBytes > 0)
		entries.push({
			id: `snap-${generation}-${snapSeq}-gpu`,
			domain: 'gpu',
			category: 'retained-generation',
			kind: 'independent',
			bytes: footprint.gpuBytes,
			generationKey: `gen-${generation}-snap-${snapSeq}`,
			generationState: 'retained',
			provenance: 'g4-read-snapshot',
			live: true,
		});
	return {
		planVersion: 2,
		planId: `g4-read-snapshot-${generation}-${snapSeq}`,
		phases: [{ name: 'retained', active: true, entryIds: entries.map((e) => e.id) }],
		entries,
		ceilings: footprint.ceilings,
		headroomBytes: footprint.headroomBytes,
		sharedHeadroomOwner: footprint.sharedHeadroomOwner,
		streaming: true,
	};
}

function tryCreateReadSnapshotOnRuntime(
	rt: StoreRuntime,
	allocationPlanInput?: AllocationPlan,
): ReadSnapshotResult {
	if (rt.isRetired())
		return freezeContract({
			ok: false,
			reason: 'store-released',
			message: 'Cannot create a retained read snapshot from a released store.',
		});
	let snapshotPlan: AllocationPlan;
	if (allocationPlanInput !== undefined) {
		const parsed = readAllocationPlan(allocationPlanInput);
		if (!parsed.ok)
			return freezeContract({
				ok: false,
				reason: 'invalid-allocation-plan',
				message: 'Retained snapshot allocationPlan is invalid.',
				issues: parsed.issues,
			});
		snapshotPlan = parsed.value;
	} else {
		const fp = summarizeResidentFootprintInternal(rt.config.ownership, rt.residentHandles);
		snapshotPlan = buildSnapshotAllocationPlan(rt.generation, rt.nextSnapshotSeq++, fp);
	}
	let snapReleased = false;
	let snapData: StoreSnapshotData | null = null;
	const retireSnap = (): void => {
		snapReleased = true;
		snapData?.replicates.clear();
	};
	const snapOwnerToken = Object.freeze({});
	const admitted = admitResidentHoldingInternal(
		rt.config.ownership,
		rt.domainSnapshot,
		'retained-snapshot',
		snapshotPlan,
		{
			token: snapOwnerToken,
			onRelease: retireSnap,
		},
	);
	if (!admitted.ok)
		return freezeContract({
			ok: false,
			reason: 'allocation-refused',
			message: admitted.message,
			...(admitted.refusal ? { refusal: admitted.refusal } : {}),
		});
	const isSnapReleased = () => snapReleased || !rt.config.ownership.isResidentLive(admitted.handle);
	const snap = cloneStoreState(rt.generation, rt.isProvisional, rt.omittedMassBound, rt.replicates);
	snapData = snap;
	const reader = createMeasureReader(
		snap,
		rt.config.domain,
		rt.config.ownership,
		rt.layout,
		rt.planSpecsBySource,
		rt.allSourceIds,
		false,
		{
			residentHoldingId: admitted.handle.holdingId,
			isReleased: isSnapReleased,
			release: () => {
				if (isSnapReleased()) {
					retireSnap();
					return { ok: true, status: 'already-released' };
				}
				retireSnap();
				return rt.config.ownership.releaseResident(admitted.handle);
			},
		},
	);
	return Object.freeze({
		ok: true,
		reader,
		residentHandle: admitted.handle,
		admission: admitted.admission,
	});
}

const REGISTERED_STORES = new WeakMap<RawMeasureStore, StoreRuntime>();

export function getRegisteredStoreBasisLayout(store: RawMeasureStore): BasisLayout | null {
	return REGISTERED_STORES.get(store)?.layout ?? null;
}

/** O(replicates) memory-bound counters avoiding O(intervals) snapshot copies per slice. */
export function getRegisteredStoreMemoryCounts(
	store: RawMeasureStore,
	sourceId: string,
	replicateId: string,
): {
	readonly priorReplicateRoots: number;
	readonly priorReplicateIntervals: number;
	readonly priorTotalStoreRoots: number;
	readonly priorReplicateCount: number;
	readonly isNewReplicate: boolean;
} | null {
	const rt = REGISTERED_STORES.get(store);
	if (!rt) return null;
	const repKey = encodeCanonicalTuple([sourceId, replicateId]);
	const existingRep = rt.replicates.get(repKey);
	let priorTotalStoreRoots = 0;
	for (const rep of rt.replicates.values()) priorTotalStoreRoots += rep.roots;
	return {
		priorReplicateRoots: existingRep?.roots ?? 0,
		priorReplicateIntervals: existingRep?.intervals.length ?? 0,
		priorTotalStoreRoots,
		priorReplicateCount: rt.replicates.size,
		isNewReplicate: existingRep === undefined,
	};
}

export function createRawMeasureStore(config: RawMeasureStoreConfig): RawMeasureStore {
	if (!isRegisteredAcceptedDomain(config.domain))
		throw new Error('RawMeasureStore requires a registered AcceptedDomain.');
	if (!isRegisteredOwnershipLedger(config.ownership))
		throw new Error('RawMeasureStore requires a registered OwnershipLedger.');
	const layout = freezeContract(assertValid('BasisLayout', readBasisLayout(config.basisLayout)));
	const domainSnapshot = getRegisteredDomainSnapshot(config.domain)!;
	if (!config.ownership.isCurrentSnapshot(domainSnapshot))
		throw new Error('RawMeasureStore domain snapshot is stale relative to OwnershipLedger.');
	const basisUnitIssues = validateBasisUnitsCompatibility(layout, domainSnapshot.units.source);
	if (basisUnitIssues.length > 0)
		throw new G4ContractError(
			'RawMeasureStore basisLayout is incompatible with accepted snapshot units.',
			basisUnitIssues,
		);
	if (config.unitConversion !== undefined) {
		const convIssues = validateQualifiedUnitConversion(config.unitConversion, '$.unitConversion');
		if (convIssues.length > 0)
			throw new G4ContractError('Invalid QualifiedUnitConversion on RawMeasureStore.', convIssues);
	}
	if (!Array.isArray(config.plans) || config.plans.length === 0)
		throw new Error('RawMeasureStore requires at least one registered SamplingPlan.');

	const plansBySource = new Map<string, SamplingPlan>();
	const planSpecsBySource = new Map<string, SamplingPlanSpec>();
	for (const plan of config.plans) {
		if (!isRegisteredSamplingPlan(plan))
			throw new Error('Every plan passed to RawMeasureStore must be registered.');
		const spec = getRegisteredPlanSpec(plan)!;
		if (spec.snapshotKey !== config.domain.snapshotKey)
			throw new Error(`Plan for source ${spec.sourceId} disagrees with domain snapshot.`);
		if (spec.designKind !== 'per-source-complete')
			throw new Error(
				`Unsupported sampling design "${spec.designKind}"; only per-source-complete is supported.`,
			);
		if (!isEstimationPurpose(spec.purpose))
			throw new Error(`Non-estimation purpose "${spec.purpose}" cannot enter RawMeasureStore.`);
		if (spec.proposalOrigin?.kind === 'in-sample-fitted')
			throw new Error(
				`Source "${spec.sourceId}" proposal was fitted on its own reported samples and cannot enter RawMeasureStore.`,
			);
		if (!samePowerBasis(spec.units, domainSnapshot.units.source))
			throw new Error(
				`Source "${spec.sourceId}" units disagree with accepted snapshot power basis.`,
			);
		if (plansBySource.has(spec.sourceId))
			throw new Error(`Duplicate sampling plan for source "${spec.sourceId}".`);
		plansBySource.set(spec.sourceId, plan);
		planSpecsBySource.set(spec.sourceId, spec);
	}

	const residentHandles: ResidentHoldingHandle[] = [];
	const ownerToken = Object.freeze({});
	const retireStore = (): void => {
		if (rt.storeReleased) return;
		rt.storeReleased = true;
		const handles = rt.residentHandles.splice(0, rt.residentHandles.length);
		rt.replicates.clear();
		rt.committedLaunchKeys.clear();
		for (const handle of handles) rt.config.ownership.releaseResident(handle);
	};
	const isStoreRetired = (): boolean => {
		if (rt.storeReleased) return true;
		if (rt.residentHandles.some((h) => !rt.config.ownership.isResidentLive(h))) {
			retireStore();
			return true;
		}
		return false;
	};
	const rt: StoreRuntime = {
		config,
		layout,
		domainSnapshot,
		plansBySource,
		planSpecsBySource,
		allSourceIds: Object.freeze([...plansBySource.keys()].sort(compareCodeUnits)),
		replicates: new Map<string, ReplicateState>(),
		committedLaunchKeys: new Set<string>(),
		residentHandles,
		ownerToken,
		retire: retireStore,
		isRetired: isStoreRetired,
		generation: 0,
		isProvisional: false,
		omittedMassBound: 0,
		storeReleased: false,
		nextSnapshotSeq: 1,
	};

	const releaseStore = (): ReleaseResult => {
		if (isStoreRetired()) return { ok: true, status: 'already-released' };
		retireStore();
		return { ok: true, status: 'released' };
	};

	const liveReader = () =>
		createMeasureReader(
			{
				generation: rt.generation,
				isProvisional: rt.isProvisional,
				omittedMassBound: rt.omittedMassBound,
				replicates: rt.replicates,
			},
			rt.config.domain,
			rt.config.ownership,
			rt.layout,
			rt.planSpecsBySource,
			rt.allSourceIds,
			true,
			{ residentHoldingId: null, isReleased: isStoreRetired, release: releaseStore },
		);

	const handle: RawMeasureStore = Object.freeze({
		contract: 'g4-raw-measure-store/v1',
		getGeneration: () => rt.generation,
		isReleased: isStoreRetired,
		release: releaseStore,
		listResidentHandles: () =>
			Object.freeze(rt.residentHandles.filter((h) => rt.config.ownership.isResidentLive(h))),
		commitRange: (reservation: RangeReservationHandle, rawRoots: readonly unknown[]) =>
			commitRangeOnRuntime(rt, reservation, rawRoots),
		getCommittedCounts: () => liveReader().getCommittedCounts(),
		deriveReplayMetadata: (sourceId: string) => liveReader().deriveReplayMetadata(sourceId),
		readRawMeasure: (request: RawReadRequest) => liveReader().readRawMeasure(request),
		readDomainIntegral: (request: DomainIntegralRequest) =>
			liveReader().readDomainIntegral(request),
		tryCreateReadSnapshot: (allocationPlan?: AllocationPlan) =>
			tryCreateReadSnapshotOnRuntime(rt, allocationPlan),
		createReadSnapshot(allocationPlan?: AllocationPlan): RawMeasureReader {
			const res = tryCreateReadSnapshotOnRuntime(rt, allocationPlan);
			if (!res.ok) throw new G4ContractError(res.message, res.issues ?? []);
			return res.reader;
		},
	});
	REGISTERED_STORES.set(handle, rt);
	return handle;
}
