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
	if (rt.storeReleased)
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
	if (rt.storeReleased)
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
	const admitted = admitResidentHoldingInternal(
		rt.config.ownership,
		rt.domainSnapshot,
		'retained-snapshot',
		snapshotPlan,
	);
	if (!admitted.ok)
		return freezeContract({
			ok: false,
			reason: 'allocation-refused',
			message: admitted.message,
			...(admitted.refusal ? { refusal: admitted.refusal } : {}),
		});
	let snapReleased = false;
	const snap = cloneStoreState(rt.generation, rt.isProvisional, rt.omittedMassBound, rt.replicates);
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
			isReleased: () => snapReleased,
			release: () => {
				if (snapReleased) return { ok: true, status: 'already-released' };
				snapReleased = true;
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

export function createRawMeasureStore(config: RawMeasureStoreConfig): RawMeasureStore {
	if (!isRegisteredAcceptedDomain(config.domain))
		throw new Error('RawMeasureStore requires a registered AcceptedDomain.');
	if (!isRegisteredOwnershipLedger(config.ownership))
		throw new Error('RawMeasureStore requires a registered OwnershipLedger.');
	const layout = freezeContract(assertValid('BasisLayout', readBasisLayout(config.basisLayout)));
	const domainSnapshot = getRegisteredDomainSnapshot(config.domain)!;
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
		if (!samePowerBasis(spec.units, domainSnapshot.units.source))
			throw new Error(
				`Source "${spec.sourceId}" units disagree with accepted snapshot power basis.`,
			);
		if (plansBySource.has(spec.sourceId))
			throw new Error(`Duplicate sampling plan for source "${spec.sourceId}".`);
		plansBySource.set(spec.sourceId, plan);
		planSpecsBySource.set(spec.sourceId, spec);
	}

	const rt: StoreRuntime = {
		config,
		layout,
		domainSnapshot,
		plansBySource,
		planSpecsBySource,
		allSourceIds: Object.freeze([...plansBySource.keys()].sort(compareCodeUnits)),
		replicates: new Map<string, ReplicateState>(),
		committedLaunchKeys: new Set<string>(),
		residentHandles: [],
		generation: 0,
		isProvisional: false,
		omittedMassBound: 0,
		storeReleased: false,
		nextSnapshotSeq: 1,
	};

	const releaseStore = (): ReleaseResult => {
		if (rt.storeReleased) return { ok: true, status: 'already-released' };
		rt.storeReleased = true;
		for (const handle of rt.residentHandles) rt.config.ownership.releaseResident(handle);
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
			{ residentHoldingId: null, isReleased: () => rt.storeReleased, release: releaseStore },
		);

	return Object.freeze({
		contract: 'g4-raw-measure-store/v1',
		getGeneration: () => rt.generation,
		isReleased: () => rt.storeReleased,
		release: releaseStore,
		listResidentHandles: () => Object.freeze([...rt.residentHandles]),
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
}
