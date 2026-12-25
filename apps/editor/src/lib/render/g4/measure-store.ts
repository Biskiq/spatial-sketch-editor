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
	type ValidationIssue,
} from './contract';
import { getRegisteredDomainSnapshot, isRegisteredAcceptedDomain } from './domain';
import { createMeasureReader } from './measure-read';
import {
	admitRootForReservation,
	checkIntervalConflict,
	createOrderedDigestChain,
	prepareAndValidateBatch,
	momentsOfDeposits,
	projectRootToPreparedItem,
	stageReplicateTransition,
	summarizeOrderedPreparedBlock,
	type PreparedRootItem,
} from './measure-stage';
import { outerProductUpperTriangle } from './moments';
import {
	buildOrderedPlanMeta,
	buildOrderedPrefixSummary,
	classifyOrderedRange,
	iterateReplicateOrderedBlocks,
	orderedBlockMatchesSummary,
	orderedReplicateMetaFor,
	orderedReservationKey,
	ORDERED_PREFIX_MICRO_BATCH_MAX,
	validateOrderedPrefixPlan,
	type OrderedPlanReplicateMeta,
} from './ordered-prefix';
import {
	addLaunchToAccumChecked,
	cloneStoreState,
	makeAccum,
	type CertifiedClaim,
	type CommittedCountsSnapshot,
	type CommittedIntervalRecord,
	type DomainIntegralRequest,
	type MomentAccum,
	type OrderedBlockSummary,
	type OrderedPrefixSummary,
	type OrderedRangeAppendResult,
	type OrderedRangeBeginResult,
	type OrderedBlockPreparation,
	type OrderedRangeWriter,
	type OrderedRootRange,
	type PreparedLight,
	type PreparedRootOf,
	type PreparedOrderedBlock,
	type PrepareOrderedResult,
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
	/** Arbitrary-order dedup Set; null in ordered-prefix mode (frontier proves uniqueness). */
	readonly committedLaunchKeys: Set<string> | null;
	readonly orderedPrefix: boolean;
	readonly orderedMetaBySource: ReadonlyMap<string, ReadonlyMap<string, OrderedPlanReplicateMeta>>;
	readonly countsCache: { generation: number; snapshot: CommittedCountsSnapshot | null };
	readonly residentHandles: ResidentHoldingHandle[];
	readonly ownerToken: object;
	readonly retire: () => void;
	readonly isRetired: () => boolean;
	generation: number;
	isProvisional: boolean;
	omittedMassBound: number;
	storeReleased: boolean;
	nextSnapshotSeq: number;
	/** Guard against recursive commit/replay while deterministic replay runs. */
	replayDepth: number;
};

type PreparedOrderedRoot = {
	readonly ordinal: number;
	readonly digest: string;
	readonly miss: boolean;
	readonly provisional: boolean;
	readonly omittedMassBound: number;
	readonly moments: Omit<PreparedRootItem, 'root'>;
};

function orderedFailure(
	reason: string,
	message: string,
	issues?: readonly ValidationIssue[],
): RangeCommitResult {
	return freezeContract({
		ok: false,
		reason,
		message,
		...(issues ? { issues } : {}),
	});
}

function orderedBeginFailure(
	reason: string,
	message: string,
	issues?: readonly ValidationIssue[],
): OrderedRangeBeginResult {
	return freezeContract({
		ok: false,
		reason,
		message,
		...(issues ? { issues } : {}),
	});
}

function orderedAppendFailure(
	reason: string,
	message: string,
	issues?: readonly ValidationIssue[],
): OrderedRangeAppendResult {
	return freezeContract({
		ok: false,
		reason,
		message,
		...(issues ? { issues } : {}),
	});
}

function commitRangeOnRuntime(
	rt: StoreRuntime,
	reservation: RangeReservationHandle,
	rawRoots: readonly unknown[],
): RangeCommitResult {
	if (rt.orderedPrefix) return commitOrderedRangeOnRuntime(rt, reservation, rawRoots);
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
	if (ordered.some((entry) => rt.committedLaunchKeys?.has(entry.root.launchKey) ?? false))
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

	staged.apply(rt.replicates, repKey);
	for (const entry of ordered) rt.committedLaunchKeys?.add(entry.root.launchKey);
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

function resolveOrderedContext(
	rt: StoreRuntime,
	reservation: RangeReservationHandle,
):
	| {
			readonly ok: true;
			readonly plan: SamplingPlan;
			readonly planSpec: SamplingPlanSpec;
			readonly meta: OrderedPlanReplicateMeta;
	  }
	| { readonly ok: false; readonly failure: RangeCommitResult } {
	const plan = rt.plansBySource.get(reservation.sourceId);
	const planSpec = rt.planSpecsBySource.get(reservation.sourceId);
	if (!plan || !planSpec || plan.planKey !== reservation.planKey)
		return {
			ok: false,
			failure: orderedFailure(
				'unknown-plan',
				'Reservation plan is not registered in this RawMeasureStore.',
			),
		};
	const meta = rt.orderedMetaBySource.get(reservation.sourceId)?.get(reservation.replicateId);
	if (
		!meta ||
		meta.sourceId !== reservation.sourceId ||
		meta.replicateId !== reservation.replicateId
	)
		return {
			ok: false,
			failure: orderedFailure(
				'unknown-ordered-replicate',
				`Ordered replicate "${reservation.replicateId}" for source "${reservation.sourceId}" is not declared by one IID sequence.`,
			),
		};
	return { ok: true, plan, planSpec, meta };
}

/** Admit one raw root and reduce it to what the store adds up. */
function prepareOrderedRoot(
	rt: StoreRuntime,
	range: OrderedRootRange & { readonly sequenceId: string },
	plan: SamplingPlan,
	planSpec: SamplingPlanSpec,
	rawRoot: unknown,
	index: number,
): PrepareOrderedResult<PreparedOrderedRoot> {
	const refusal = (failure: RangeCommitResult) =>
		failure as Extract<RangeCommitResult, { readonly ok: false }>;
	const admitted = admitRootForReservation({
		rawRoot,
		index,
		reservation: range,
		plan,
		planSpec,
		config: rt.config,
		requireOrderedLaunchIdentity: true,
	});
	if (!admitted.ok) return refusal(admitted.failure);
	const { root } = admitted;
	const projected = projectRootToPreparedItem(
		root,
		planSpec,
		rt.layout,
		rt.domainSnapshot.units.source,
		rt.config,
	);
	if (!projected.ok) return refusal(projected.failure);
	const provisional = root.quality === 'provisional-truncated';
	const { root: _, ...moments } = projected.item;
	return {
		ok: true,
		value: {
			ordinal: root.draw.ordinal,
			digest: root.canonicalDigest,
			miss: root.isAllMiss,
			provisional,
			omittedMassBound: provisional ? root.omittedMassBound : 0,
			moments,
		},
	};
}

function lightPacker() {
	const names = new Map<string, number>();
	const place: number[] = [];
	const sums: number[] = [];
	const ends: number[] = [];
	const packer = {
		add(name: string, sum: Iterable<number>): void {
			let index = names.get(name);
			if (index === undefined) names.set(name, (index = names.size));
			place.push(index);
			sums.push(...sum);
		},
		/** The light of one root of another block. */
		copy(from: PreparedLight, index: number, dimension: number): void {
			for (let i = index === 0 ? 0 : from.ends[index - 1]!; i < from.ends[index]!; i++)
				packer.add(
					from.names[from.place[i]!]!,
					from.sums.subarray(i * dimension, (i + 1) * dimension),
				);
		},
		endRoot: () => void ends.push(place.length),
		pack: (): PreparedLight => ({
			names: [...names.keys()],
			place: Uint32Array.from(place),
			sums: Float64Array.from(sums),
			ends: Uint32Array.from(ends),
		}),
	};
	return packer;
}

function prepareOrderedBlockOnRuntime(
	rt: StoreRuntime,
	range: OrderedRootRange,
): PrepareOrderedResult<OrderedBlockPreparation> {
	const plan = rt.plansBySource.get(range.sourceId);
	const planSpec = rt.planSpecsBySource.get(range.sourceId);
	const meta = rt.orderedMetaBySource.get(range.sourceId)?.get(range.replicateId);
	if (!rt.orderedPrefix || !plan || !planSpec || !meta)
		return {
			ok: false,
			reason: 'unknown-ordered-replicate',
			message: `Ordered replicate "${range.replicateId}" for source "${range.sourceId}" is not declared by one IID sequence.`,
		};
	const { sequenceId } = meta;
	const { sourceId, replicateId, firstOrdinal, count } = range;
	const chain = createOrderedDigestChain(sequenceId, firstOrdinal, count);
	const leaves = lightPacker();
	const domains = lightPacker();
	const omitted: number[] = [];
	let missCount = 0;
	let next = 0;
	const take = (
		miss: boolean,
		omittedMassBound: number | null,
		from: PreparedOrderedRoot['moments'] | PreparedRootOf,
	) => {
		next += 1;
		if (miss) missCount += 1;
		if (omittedMassBound !== null) omitted.push(omittedMassBound);
		if ('block' in from) {
			leaves.copy(from.block.leaves, from.index, rt.layout.dimension);
			domains.copy(from.block.domains, from.index, rt.layout.dimension);
		} else {
			for (const [leafId, sum] of from.leafSums) leaves.add(leafId, sum);
			for (const [key, sum] of from.domainSums) domains.add(key, sum);
		}
		leaves.endRoot();
		domains.endRoot();
	};
	return {
		ok: true,
		value: {
			add(rawRoots) {
				for (const rawRoot of rawRoots) {
					const prepared = prepareOrderedRoot(
						rt,
						{ sourceId, replicateId, firstOrdinal, count, sequenceId },
						plan,
						planSpec,
						rawRoot,
						next,
					);
					if (!prepared.ok) return prepared;
					const root = prepared.value;
					if (root.ordinal !== firstOrdinal + next)
						return {
							ok: false,
							reason: 'block-out-of-order',
							message: `Expected ordinal ${firstOrdinal + next}, got ${root.ordinal}.`,
						};
					chain.text(root.digest);
					take(root.miss, root.provisional ? root.omittedMassBound : null, root.moments);
				}
				return { ok: true, value: null };
			},
			record({ words, miss, omittedMassBound, deposits }) {
				let from: Parameters<typeof take>[2];
				if ('block' in deposits) from = deposits;
				else {
					const moments = momentsOfDeposits(
						{ deposits, ordinal: firstOrdinal + next },
						planSpec,
						rt.layout,
						rt.domainSnapshot.units.source,
						rt.config,
					);
					if (!moments.ok)
						return moments.failure as Extract<RangeCommitResult, { readonly ok: false }>;
					from = moments.value;
				}
				chain.uints(words);
				take(miss, omittedMassBound, from);
				return { ok: true, value: null };
			},
			finish: () =>
				next === count
					? {
							ok: true,
							value: {
								sourceId,
								replicateId,
								firstOrdinal,
								count,
								sequenceId,
								digestChain: chain.digest(),
								missCount,
								provisional: omitted,
								leaves: leaves.pack(),
								domains: domains.pack(),
							},
						}
					: {
							ok: false,
							reason: 'incomplete-range-coverage',
							message: `The block has ${next} of ${count} roots.`,
						},
		},
	};
}

function createOrderedRangeWriter(
	rt: StoreRuntime,
	reservation: RangeReservationHandle,
	plan: SamplingPlan,
	planSpec: SamplingPlanSpec,
): OrderedRangeWriter {
	const repKey = orderedReservationKey(reservation.sourceId, reservation.replicateId);
	const baseRep = rt.replicates.get(repKey);
	const d = rt.layout.dimension;
	const rangeStart = reservation.firstOrdinal;
	const rangeEnd = reservation.firstOrdinal + reservation.count;
	let state: 'active' | 'committed' | 'cancelled' | 'poisoned' = 'active';
	let poison: {
		readonly reason: string;
		readonly message: string;
		readonly issues?: readonly ValidationIssue[];
	} | null = null;
	const touchedLeaves = new Map<string, MomentAccum>();
	const touchedDomains = new Map<string, MomentAccum>();
	const touchedSeqs = new Map<string, { roots: number; misses: number }>();
	const pending = new Map<number, PreparedOrderedRoot>();
	const provisionalOmittedInOrder: number[] = [];
	let nextApplyOrdinal = rangeStart;
	let receivedCount = 0;
	let appliedCount = 0;
	let missCount = 0;
	let provisionalCount = 0;
	let blockOmittedMassBound = 0;
	/** Set when the whole range came as one block, which holds its own chain. */
	let blockChain: string | null = null;
	const digestChain = createOrderedDigestChain(
		reservation.sequenceId,
		reservation.firstOrdinal,
		reservation.count,
	);

	const clearPrivate = (): void => {
		touchedLeaves.clear();
		touchedDomains.clear();
		touchedSeqs.clear();
		pending.clear();
		provisionalOmittedInOrder.length = 0;
	};

	const poisonWriter = (
		reason: string,
		message: string,
		issues?: readonly ValidationIssue[],
	): void => {
		state = 'poisoned';
		poison = { reason, message, ...(issues ? { issues } : {}) };
		clearPrivate();
	};

	const poisonResult = (): RangeCommitResult => {
		const p = poison!;
		return orderedFailure(p.reason, p.message, p.issues);
	};

	const poisonAppendResult = (): OrderedRangeAppendResult => {
		const p = poison!;
		return orderedAppendFailure(p.reason, p.message, p.issues);
	};

	const ensureLeafAccum = (leafId: string): MomentAccum => {
		let acc = touchedLeaves.get(leafId);
		if (!acc) {
			const prior = baseRep?.byLeaf.get(leafId);
			acc = prior ? { sumX: [...prior.sumX], sumXX: [...prior.sumXX] } : makeAccum(d);
			touchedLeaves.set(leafId, acc);
		}
		return acc;
	};

	const ensureDomainAccum = (domKey: string): MomentAccum => {
		let acc = touchedDomains.get(domKey);
		if (!acc) {
			const prior = baseRep?.byDomain.get(domKey);
			acc = prior ? { sumX: [...prior.sumX], sumXX: [...prior.sumXX] } : makeAccum(d);
			touchedDomains.set(domKey, acc);
		}
		return acc;
	};

	const countRoots = (count: number, misses: number): boolean => {
		const seqId = reservation.sequenceId;
		let seq = touchedSeqs.get(seqId);
		if (!seq) {
			const prior = baseRep?.bySequence.get(seqId);
			seq = prior ? { roots: prior.roots, misses: prior.misses } : { roots: 0, misses: 0 };
			touchedSeqs.set(seqId, seq);
		}
		seq.roots += count;
		if (!Number.isSafeInteger(seq.roots)) {
			poisonWriter('numerical-overflow', 'Sequence root count exceeded safe integer range.');
			return false;
		}
		seq.misses += misses;
		missCount += misses;
		return true;
	};

	const addToLeaf = (leafId: string, sum: readonly number[], outer: readonly number[]) => {
		if (addLaunchToAccumChecked(ensureLeafAccum(leafId), sum, outer)) return true;
		poisonWriter(
			'numerical-overflow',
			`Accumulated leaf moments overflowed finite range on leaf "${leafId}".`,
		);
		return false;
	};

	const addToDomain = (domainKey: string, sum: readonly number[], outer: readonly number[]) => {
		if (addLaunchToAccumChecked(ensureDomainAccum(domainKey), sum, outer)) return true;
		poisonWriter(
			'numerical-overflow',
			`Accumulated domain moments overflowed finite range on domain "${domainKey}".`,
		);
		return false;
	};

	const applyMoments = ({
		leafSums,
		leafOuters,
		domainSums,
		domainOuters,
	}: PreparedOrderedRoot['moments']) => {
		for (const [leafId, sum] of leafSums)
			if (!addToLeaf(leafId, sum, leafOuters.get(leafId)!)) return false;
		for (const [key, sum] of domainSums)
			if (!addToDomain(key, sum, domainOuters.get(key)!)) return false;
		return true;
	};

	const applyLight = ({ names, place, sums }: PreparedLight, add: typeof addToLeaf): boolean => {
		const { dimension } = rt.layout;
		for (let i = 0; i < place.length; i++) {
			const sum = Array.from(sums.subarray(i * dimension, (i + 1) * dimension));
			if (!add(names[place[i]!]!, sum, outerProductUpperTriangle(sum))) return false;
		}
		return true;
	};

	const applyProvisional = (bound: number): boolean => {
		provisionalCount += 1;
		const nextBound = blockOmittedMassBound + bound;
		if (!Number.isFinite(nextBound)) {
			poisonWriter('numerical-overflow', 'Accumulated omittedMassBound overflowed finite range.');
			return false;
		}
		blockOmittedMassBound = nextBound;
		provisionalOmittedInOrder.push(bound);
		return true;
	};

	const applyRoot = (root: PreparedOrderedRoot): boolean => {
		if (!countRoots(1, root.miss ? 1 : 0) || !applyMoments(root.moments)) return false;
		if (root.provisional && !applyProvisional(root.omittedMassBound)) return false;
		digestChain.text(root.digest);
		appliedCount += 1;
		nextApplyOrdinal += 1;
		return true;
	};

	const drain = (): void => {
		while (state === 'active') {
			const delta = pending.get(nextApplyOrdinal);
			if (!delta) break;
			pending.delete(nextApplyOrdinal);
			if (!applyRoot(delta)) break;
		}
	};

	const append = (rawRoots: readonly unknown[]): OrderedRangeAppendResult => {
		if (state === 'poisoned') return poisonAppendResult();
		if (state !== 'active')
			return orderedAppendFailure('ordered-writer-closed', 'Ordered writer is no longer active.');
		if (
			!Array.isArray(rawRoots) ||
			rawRoots.length < 1 ||
			rawRoots.length > ORDERED_PREFIX_MICRO_BATCH_MAX
		) {
			poisonWriter(
				'invalid-micro-batch',
				`Ordered micro-batch requires 1..${ORDERED_PREFIX_MICRO_BATCH_MAX} roots, got ${Array.isArray(rawRoots) ? rawRoots.length : 0}.`,
			);
			return poisonAppendResult();
		}
		if (receivedCount + rawRoots.length > reservation.count) {
			poisonWriter(
				'ordered-stream-overflow',
				`Ordered stream would exceed reserved count ${reservation.count} with ${receivedCount + rawRoots.length} roots.`,
			);
			return poisonAppendResult();
		}
		for (let i = 0; i < rawRoots.length; i++) {
			let rawRoot: unknown;
			try {
				rawRoot = rawRoots[i];
			} catch (err) {
				poisonWriter(
					'invalid-root-history',
					`Root at index ${i} threw: ${err instanceof Error ? err.message : String(err)}`,
				);
				return poisonAppendResult();
			}
			const prepared = prepareOrderedRoot(rt, reservation, plan, planSpec, rawRoot, i);
			if (!prepared.ok) {
				poisonWriter(prepared.reason, prepared.message, prepared.issues);
				return poisonAppendResult();
			}
			const root = prepared.value;
			if (pending.has(root.ordinal) || root.ordinal < nextApplyOrdinal) {
				poisonWriter(
					'duplicate-root-in-range',
					`Duplicate launch ordinal ${root.ordinal} in ordered reserved range.`,
				);
				return poisonAppendResult();
			}
			pending.set(root.ordinal, root);
			receivedCount += 1;
			drain();
			if (state !== 'active') return poisonAppendResult();
		}
		return freezeContract({
			ok: true,
			appended: rawRoots.length,
			received: receivedCount,
			count: reservation.count,
		});
	};

	const appendBlock = (block: PreparedOrderedBlock): OrderedRangeAppendResult => {
		if (state === 'poisoned') return poisonAppendResult();
		if (state !== 'active')
			return orderedAppendFailure('ordered-writer-closed', 'Ordered writer is no longer active.');
		if (
			receivedCount > 0 ||
			block.sourceId !== reservation.sourceId ||
			block.replicateId !== reservation.replicateId ||
			block.sequenceId !== reservation.sequenceId ||
			block.firstOrdinal !== reservation.firstOrdinal ||
			block.count !== reservation.count
		) {
			poisonWriter('block-reservation-mismatch', 'The block is not the reserved range.');
			return poisonAppendResult();
		}
		if (!countRoots(block.count, block.missCount)) return poisonAppendResult();
		if (!applyLight(block.leaves, addToLeaf) || !applyLight(block.domains, addToDomain))
			return poisonAppendResult();
		for (const bound of block.provisional)
			if (!applyProvisional(bound)) return poisonAppendResult();
		blockChain = block.digestChain;
		receivedCount = appliedCount = block.count;
		nextApplyOrdinal = rangeEnd;
		return freezeContract({
			ok: true,
			appended: block.count,
			received: receivedCount,
			count: reservation.count,
		});
	};

	const commit = (options?: { readonly shouldCancel?: () => boolean }): RangeCommitResult => {
		if (state === 'poisoned') return poisonResult();
		if (state !== 'active')
			return orderedFailure('ordered-writer-closed', 'Ordered writer is no longer active.');
		if (options?.shouldCancel?.() === true) {
			const cancelled = rt.config.ownership.cancelReservation(reservation);
			state = 'cancelled';
			clearPrivate();
			return orderedFailure(
				'cancelled-by-caller',
				`Ordered range commit was cancelled before commit (reservation ${cancelled.ok ? cancelled.status : cancelled.reason}).`,
			);
		}
		if (rt.isRetired())
			return orderedFailure('store-released', 'Cannot commit to a released RawMeasureStore.');
		if (
			receivedCount !== reservation.count ||
			pending.size !== 0 ||
			appliedCount !== reservation.count ||
			nextApplyOrdinal !== rangeEnd
		)
			return orderedFailure(
				'incomplete-range-coverage',
				`Ordered range has ${receivedCount}/${reservation.count} roots received and ${appliedCount} applied.`,
			);
		const rightCheck = rt.config.ownership.inspectCommitRight(reservation, rt.domainSnapshot);
		if (!rightCheck.ok) return orderedFailure(rightCheck.reason, rightCheck.message);
		const context = resolveOrderedContext(rt, reservation);
		if (!context.ok) return context.failure;
		const existingRep = rt.replicates.get(repKey);
		const disposition = classifyOrderedRange({
			existingRep,
			meta: context.meta,
			reservation,
		});
		if (disposition.kind !== 'new')
			return orderedFailure(
				disposition.kind === 'duplicate' ? 'ordered-range-superseded' : disposition.reason,
				disposition.kind === 'duplicate'
					? 'Ordered range was already committed before this writer committed.'
					: disposition.message,
			);
		const nextGeneration = rt.generation + 1;
		if (!Number.isSafeInteger(nextGeneration))
			return orderedFailure('numerical-overflow', 'Store generation exceeded safe integer range.');
		const nextRoots = (existingRep?.roots ?? 0) + reservation.count;
		if (!Number.isSafeInteger(nextRoots))
			return orderedFailure(
				'numerical-overflow',
				'Committed root count exceeded safe integer range.',
			);
		const nextMisses = (existingRep?.misses ?? 0) + missCount;
		if (!Number.isSafeInteger(nextMisses))
			return orderedFailure(
				'numerical-overflow',
				'Committed miss count exceeded safe integer range.',
			);
		let nextOmittedMassBound = rt.omittedMassBound;
		for (const value of provisionalOmittedInOrder) {
			const next = nextOmittedMassBound + value;
			if (!Number.isFinite(next))
				return orderedFailure(
					'numerical-overflow',
					'Accumulated omittedMassBound overflowed finite range.',
				);
			nextOmittedMassBound = next;
		}
		const nextProvisional = rt.isProvisional || provisionalCount > 0;
		const preOwnership = inspectCommitTransitionInternal(
			rt.config.ownership,
			reservation,
			rt.domainSnapshot,
		);
		if (!preOwnership.ok) return orderedFailure(preOwnership.reason, preOwnership.message);
		const committedRight = commitReservationToResidentInternal(
			rt.config.ownership,
			reservation,
			rt.domainSnapshot,
			{ token: rt.ownerToken, onRelease: rt.retire },
		);
		if (!committedRight.ok) return orderedFailure(committedRight.reason, committedRight.message);
		const interval: CommittedIntervalRecord = {
			sequenceId: reservation.sequenceId,
			firstOrdinal: reservation.firstOrdinal,
			count: reservation.count,
			samplingLaw: context.meta.samplingLaw,
			rootDigests: [],
			orderedSummary: freezeContract({
				digestChain: blockChain ?? digestChain.digest(),
				missCount,
				provisionalCount,
				omittedMassBound: blockOmittedMassBound,
			}),
		};
		let target = existingRep;
		if (!target) {
			target = {
				sourceId: reservation.sourceId,
				replicateId: reservation.replicateId,
				roots: 0,
				misses: 0,
				byDomain: new Map(),
				byLeaf: new Map(),
				bySequence: new Map(),
				intervals: [],
				ordered: {
					measurementEpoch: context.meta.measurementEpoch,
					sequenceId: context.meta.sequenceId,
					terminalCount: context.meta.terminalCount,
					nextOrdinal: reservation.firstOrdinal,
					blockCount: 0,
				},
			};
			rt.replicates.set(repKey, target);
		}
		target.roots = nextRoots;
		target.misses = nextMisses;
		for (const [k, v] of touchedSeqs) target.bySequence.set(k, v);
		for (const [k, v] of touchedLeaves) target.byLeaf.set(k, v);
		for (const [k, v] of touchedDomains) target.byDomain.set(k, v);
		target.intervals.push(interval);
		if (!target.ordered)
			target.ordered = {
				measurementEpoch: context.meta.measurementEpoch,
				sequenceId: context.meta.sequenceId,
				terminalCount: context.meta.terminalCount,
				nextOrdinal: reservation.firstOrdinal,
				blockCount: 0,
			};
		target.ordered.nextOrdinal = rangeEnd;
		target.ordered.blockCount += 1;
		for (let i = rt.residentHandles.length - 1; i >= 0; i--) {
			if (!rt.config.ownership.isResidentLive(rt.residentHandles[i]!))
				rt.residentHandles.splice(i, 1);
		}
		rt.residentHandles.push(committedRight.residentHandle);
		rt.isProvisional = nextProvisional;
		rt.omittedMassBound = nextOmittedMassBound;
		rt.generation = nextGeneration;
		state = 'committed';
		return freezeContract({
			ok: true,
			generation: rt.generation,
			committedCount: reservation.count,
			missCount,
			idempotentDuplicate: false,
			quality: rt.isProvisional ? 'provisional' : 'exact',
			residentHoldingId: committedRight.residentHandle.holdingId,
		});
	};

	const cancel = () => {
		if (state === 'committed' || state === 'cancelled')
			return { ok: false as const, reason: 'unknown-reservation' as const };
		const result = rt.config.ownership.cancelReservation(reservation);
		state = 'cancelled';
		clearPrivate();
		return result;
	};

	const writer: OrderedRangeWriter = {
		reservation,
		count: reservation.count,
		get receivedCount() {
			return receivedCount;
		},
		append,
		appendBlock,
		commit,
		cancel,
	};
	return Object.freeze(writer);
}

function beginOrderedWriterOnRuntime(
	rt: StoreRuntime,
	reservation: RangeReservationHandle,
): OrderedRangeBeginResult {
	if (!rt.orderedPrefix)
		return orderedBeginFailure(
			'ordered-prefix-required',
			'RawMeasureStore is not configured in ordered-prefix mode.',
		);
	if (rt.isRetired())
		return orderedBeginFailure(
			'store-released',
			'Cannot begin an ordered range on a released RawMeasureStore.',
		);
	if (rt.replayDepth > 0)
		return orderedBeginFailure(
			'replay-reentrancy-refused',
			'Cannot begin an ordered range during deterministic replay verification.',
		);
	const rightCheck = rt.config.ownership.inspectCommitRight(reservation, rt.domainSnapshot);
	if (!rightCheck.ok) return orderedBeginFailure(rightCheck.reason, rightCheck.message);
	const context = resolveOrderedContext(rt, reservation);
	if (!context.ok) {
		const failure = context.failure;
		if (!failure.ok) return orderedBeginFailure(failure.reason, failure.message, failure.issues);
		return orderedBeginFailure('unknown-plan', 'Reservation plan is not registered.');
	}
	const repKey = orderedReservationKey(reservation.sourceId, reservation.replicateId);
	const disposition = classifyOrderedRange({
		existingRep: rt.replicates.get(repKey),
		meta: context.meta,
		reservation,
	});
	if (disposition.kind === 'reject')
		return orderedBeginFailure(disposition.reason, disposition.message);
	if (disposition.kind === 'duplicate')
		return orderedBeginFailure(
			'duplicate-ordered-range',
			'Ordered range is already committed; use commitRange with deterministic replay verification.',
		);
	return {
		ok: true,
		writer: createOrderedRangeWriter(rt, reservation, context.plan, context.planSpec),
	};
}

function verifyOrderedDuplicateRangeOnRuntime(
	rt: StoreRuntime,
	reservation: RangeReservationHandle,
	rawRoots: readonly unknown[],
	plan: SamplingPlan,
	planSpec: SamplingPlanSpec,
	committedInterval: CommittedIntervalRecord,
): RangeCommitResult {
	let suppliedPrepared: ReturnType<typeof prepareAndValidateBatch>;
	try {
		suppliedPrepared = prepareAndValidateBatch(
			reservation,
			rawRoots,
			plan,
			planSpec,
			rt.layout,
			rt.domainSnapshot.units.source,
			rt.config,
			{ requireOrderedLaunchIdentity: true },
		);
	} catch (err) {
		return orderedFailure(
			'invalid-root-history',
			`Duplicate ordered delivery threw: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
	if (!suppliedPrepared.ok) return suppliedPrepared.failure;
	const suppliedDigests = suppliedPrepared.batch.digests;
	if (suppliedDigests.length !== reservation.count)
		return orderedFailure(
			'conflicting-duplicate-range',
			'Duplicate interval delivery did not produce one canonical digest per root.',
		);
	if (committedInterval.rootDigests.length > 0) {
		if (
			committedInterval.rootDigests.length !== suppliedDigests.length ||
			!committedInterval.rootDigests.every((digest, index) => digest === suppliedDigests[index])
		)
			return orderedFailure(
				'conflicting-duplicate-range',
				'Duplicate interval canonical root digests disagree with previously committed roots.',
			);
	}
	const suppliedSummary = summarizeOrderedPreparedBlock(
		suppliedPrepared.batch.ordered,
		suppliedPrepared.batch.digests,
		reservation.sequenceId,
		reservation.firstOrdinal,
		reservation.count,
	);
	if (!orderedBlockMatchesSummary(committedInterval, suppliedSummary))
		return orderedFailure(
			'conflicting-duplicate-range',
			'Duplicate interval delivery disagrees with previously committed roots.',
		);
	if (rt.replayDepth > 0)
		return orderedFailure(
			'replay-reentrancy-refused',
			'Cannot verify an ordered replay during another replay verification.',
		);
	const replay = rt.config.replayOrderedBlock;
	if (!replay)
		return orderedFailure(
			'ordered-replay-required',
			'Duplicate ordered range requires deterministic live-plan replay identity; no replayOrderedBlock hook is registered.',
		);
	let replayedRoots: readonly unknown[];
	rt.replayDepth += 1;
	try {
		replayedRoots = replay({
			sourceId: reservation.sourceId,
			replicateId: reservation.replicateId,
			sequenceId: reservation.sequenceId,
			measurementEpoch: planSpec.measurementEpoch,
			planKey: plan.planKey,
			firstOrdinal: reservation.firstOrdinal,
			count: reservation.count,
			plan,
			planSpec,
		});
	} catch (err) {
		return orderedFailure(
			'replay-failed',
			`Deterministic ordered block replay threw: ${err instanceof Error ? err.message : String(err)}`,
		);
	} finally {
		rt.replayDepth -= 1;
	}
	if (!Array.isArray(replayedRoots) || replayedRoots.length !== reservation.count)
		return orderedFailure(
			'replay-failed',
			`Deterministic ordered block replay returned ${Array.isArray(replayedRoots) ? replayedRoots.length : 0} roots; expected ${reservation.count}.`,
		);
	let replayPrepared: ReturnType<typeof prepareAndValidateBatch>;
	try {
		replayPrepared = prepareAndValidateBatch(
			reservation,
			replayedRoots,
			plan,
			planSpec,
			rt.layout,
			rt.domainSnapshot.units.source,
			rt.config,
			{ requireOrderedLaunchIdentity: true },
		);
	} catch (err) {
		return orderedFailure(
			'replay-failed',
			`Deterministic ordered block replay validation threw: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
	if (!replayPrepared.ok)
		return orderedFailure(
			'replay-failed',
			`Deterministic ordered block replay failed validation: ${replayPrepared.failure.ok ? 'unknown' : replayPrepared.failure.reason}.`,
		);
	const replayDigests = replayPrepared.batch.digests;
	if (
		replayDigests.length !== suppliedDigests.length ||
		!replayDigests.every((digest, index) => digest === suppliedDigests[index])
	)
		return orderedFailure(
			'conflicting-duplicate-range',
			'Deterministic ordered block replay disagrees with delivered canonical root digests in order.',
		);
	if (committedInterval.rootDigests.length > 0) {
		if (
			committedInterval.rootDigests.length !== replayDigests.length ||
			!committedInterval.rootDigests.every((digest, index) => digest === replayDigests[index])
		)
			return orderedFailure(
				'conflicting-duplicate-range',
				'Deterministic ordered block replay disagrees with previously committed canonical root digests.',
			);
	}
	const replaySummary = summarizeOrderedPreparedBlock(
		replayPrepared.batch.ordered,
		replayPrepared.batch.digests,
		reservation.sequenceId,
		reservation.firstOrdinal,
		reservation.count,
	);
	if (!orderedBlockMatchesSummary(committedInterval, replaySummary))
		return orderedFailure(
			'conflicting-duplicate-range',
			'Deterministic ordered block replay disagrees with previously committed roots.',
		);
	const consumed = consumeTransientCommitRightInternal(
		rt.config.ownership,
		reservation,
		rt.domainSnapshot,
	);
	if (!consumed.ok) return orderedFailure(consumed.reason, consumed.message);
	return freezeContract({
		ok: true,
		generation: rt.generation,
		committedCount: 0,
		missCount: 0,
		idempotentDuplicate: true,
		quality: rt.isProvisional ? 'provisional' : 'exact',
	});
}

function commitOrderedRangeOnRuntime(
	rt: StoreRuntime,
	reservation: RangeReservationHandle,
	rawRoots: readonly unknown[],
): RangeCommitResult {
	if (rt.isRetired())
		return orderedFailure('store-released', 'Cannot commit to a released RawMeasureStore.');
	if (rt.replayDepth > 0)
		return orderedFailure(
			'replay-reentrancy-refused',
			'Cannot commit an ordered range during deterministic replay verification.',
		);
	const rightCheck = rt.config.ownership.inspectCommitRight(reservation, rt.domainSnapshot);
	if (!rightCheck.ok) return orderedFailure(rightCheck.reason, rightCheck.message);
	const context = resolveOrderedContext(rt, reservation);
	if (!context.ok) return context.failure;
	if (!Array.isArray(rawRoots) || rawRoots.length !== reservation.count)
		return orderedFailure(
			'range-count-mismatch',
			`Expected ${reservation.count} closed roots for reserved range, got ${Array.isArray(rawRoots) ? rawRoots.length : 0}.`,
		);
	const repKey = orderedReservationKey(reservation.sourceId, reservation.replicateId);
	const disposition = classifyOrderedRange({
		existingRep: rt.replicates.get(repKey),
		meta: context.meta,
		reservation,
	});
	if (disposition.kind === 'reject') return orderedFailure(disposition.reason, disposition.message);
	if (disposition.kind === 'duplicate')
		return verifyOrderedDuplicateRangeOnRuntime(
			rt,
			reservation,
			rawRoots,
			context.plan,
			context.planSpec,
			disposition.interval,
		);
	const begin = beginOrderedWriterOnRuntime(rt, reservation);
	if (!begin.ok) return orderedFailure(begin.reason, begin.message, begin.issues);
	const writer = begin.writer;
	for (let offset = 0; offset < rawRoots.length; offset += ORDERED_PREFIX_MICRO_BATCH_MAX) {
		let chunk: readonly unknown[];
		try {
			chunk = rawRoots.slice(offset, offset + ORDERED_PREFIX_MICRO_BATCH_MAX);
		} catch (err) {
			return orderedFailure(
				'invalid-root-history',
				`Root at index ${offset} threw: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
		const appended = writer.append(chunk);
		if (!appended.ok) return orderedFailure(appended.reason, appended.message, appended.issues);
	}
	return writer.commit();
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
		{ orderedPrefix: rt.orderedPrefix },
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

/** True only for the registered compact ordered-prefix store path. */
export function isRegisteredOrderedPrefixStore(store: RawMeasureStore): boolean {
	return REGISTERED_STORES.get(store)?.orderedPrefix === true;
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
	readonly isOrderedPrefix: boolean;
	readonly priorOrderedBlocks: number;
	readonly priorFrontierOrdinal: number;
	readonly priorTerminalCount: number;
	/** Leaves and domains with moments, summed over all replicates. */
	readonly momentEntries: number;
} | null {
	const rt = REGISTERED_STORES.get(store);
	if (!rt) return null;
	const repKey = encodeCanonicalTuple([sourceId, replicateId]);
	const existingRep = rt.replicates.get(repKey);
	let priorTotalStoreRoots = 0;
	let priorOrderedBlocks = 0;
	let momentEntries = 0;
	for (const rep of rt.replicates.values()) {
		momentEntries += rep.byLeaf.size + rep.byDomain.size;
		priorTotalStoreRoots += rep.roots;
		if (rt.orderedPrefix) priorOrderedBlocks += rep.ordered?.blockCount ?? rep.intervals.length;
	}
	const meta = rt.orderedPrefix
		? orderedReplicateMetaFor(rt.planSpecsBySource.get(sourceId), replicateId)
		: null;
	return {
		priorReplicateRoots: existingRep?.roots ?? 0,
		priorReplicateIntervals: existingRep?.intervals.length ?? 0,
		priorTotalStoreRoots,
		priorReplicateCount: rt.replicates.size,
		isNewReplicate: existingRep === undefined,
		isOrderedPrefix: rt.orderedPrefix,
		priorOrderedBlocks,
		priorFrontierOrdinal: existingRep?.ordered?.nextOrdinal ?? 0,
		priorTerminalCount: existingRep?.ordered?.terminalCount ?? meta?.terminalCount ?? 0,
		momentEntries,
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

	const orderedPrefix = config.orderedPrefix === true;
	if (config.replayOrderedBlock !== undefined && typeof config.replayOrderedBlock !== 'function')
		throw new Error('RawMeasureStore replayOrderedBlock must be a function when provided.');
	const orderedMetaBySource = new Map<string, ReadonlyMap<string, OrderedPlanReplicateMeta>>();
	if (orderedPrefix) {
		const issues: ValidationIssue[] = [];
		const seenOrderedReplicateKeys = new Set<string>();
		for (const plan of config.plans) {
			const spec = getRegisteredPlanSpec(plan)!;
			const planIssues = validateOrderedPrefixPlan(spec);
			issues.push(...planIssues);
			const meta = buildOrderedPlanMeta(spec);
			for (const replicateId of meta.keys()) {
				const key = encodeCanonicalTuple([spec.measurementEpoch, spec.sourceId, replicateId]);
				if (seenOrderedReplicateKeys.has(key))
					issues.push({
						path: '$.plans',
						code: 'ordered-prefix-duplicate-sequence',
						message: `Duplicate ordered sequence for (measurementEpoch, source, replicate) key ${key}.`,
					});
				seenOrderedReplicateKeys.add(key);
			}
			orderedMetaBySource.set(spec.sourceId, meta);
		}
		if (issues.length > 0)
			throw new G4ContractError(
				'Ordered prefix mode requires one immutable IID sequence per replicate starting at ordinal zero.',
				issues,
			);
	}

	const residentHandles: ResidentHoldingHandle[] = [];
	const ownerToken = Object.freeze({});
	const retireStore = (): void => {
		if (rt.storeReleased) return;
		rt.storeReleased = true;
		const handles = rt.residentHandles.splice(0, rt.residentHandles.length);
		rt.replicates.clear();
		rt.committedLaunchKeys?.clear();
		rt.countsCache.generation = Number.NaN;
		rt.countsCache.snapshot = null;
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
		committedLaunchKeys: orderedPrefix ? null : new Set<string>(),
		orderedPrefix,
		orderedMetaBySource,
		countsCache: { generation: Number.NaN, snapshot: null },
		residentHandles,
		ownerToken,
		retire: retireStore,
		isRetired: isStoreRetired,
		generation: 0,
		isProvisional: false,
		omittedMassBound: 0,
		storeReleased: false,
		nextSnapshotSeq: 1,
		replayDepth: 0,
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
			{ orderedPrefix: rt.orderedPrefix, countsCache: rt.countsCache },
		);

	const orderedSummaryFor = (
		sourceId: string,
		replicateId: string,
	): OrderedPrefixSummary | null => {
		if (!rt.orderedPrefix) return null;
		const rep = rt.replicates.get(orderedReservationKey(sourceId, replicateId));
		return buildOrderedPrefixSummary({
			orderedPrefix: true,
			spec: rt.planSpecsBySource.get(sourceId),
			rep,
			isProvisional: rt.isProvisional,
			sourceId,
			replicateId,
		});
	};
	const orderedBlocksFor = (
		sourceId: string,
		replicateId: string,
	): Iterable<OrderedBlockSummary> => {
		if (!rt.orderedPrefix) return [][Symbol.iterator]();
		const rep = rt.replicates.get(orderedReservationKey(sourceId, replicateId));
		return iterateReplicateOrderedBlocks(rep);
	};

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
		readUnlitSupport: (leafId: string, expectedPartitionGeneration?: string) =>
			liveReader().readUnlitSupport?.(leafId, expectedPartitionGeneration) ?? null,
		readReplicateLeafSums: (sourceId: string, leafIds: readonly string[]) => {
			if (isStoreRetired()) return null;
			const replicates = [...rt.replicates.values()]
				.filter((rep) => rep.sourceId === sourceId)
				.sort((a, b) => compareCodeUnits(a.replicateId, b.replicateId));
			if (replicates.length === 0) return null;
			const { dimension } = rt.layout;
			const sums = new Float64Array(replicates.length * leafIds.length * dimension);
			let offset = 0;
			for (const rep of replicates)
				for (const leafId of leafIds) {
					const accum = rep.byLeaf.get(leafId);
					if (accum) sums.set(accum.sumX, offset);
					offset += dimension;
				}
			return { roots: replicates.map((rep) => rep.roots), dimension, sums };
		},
		tryCreateReadSnapshot: (allocationPlan?: AllocationPlan) =>
			tryCreateReadSnapshotOnRuntime(rt, allocationPlan),
		createReadSnapshot(allocationPlan?: AllocationPlan): RawMeasureReader {
			const res = tryCreateReadSnapshotOnRuntime(rt, allocationPlan);
			if (!res.ok) throw new G4ContractError(res.message, res.issues ?? []);
			return res.reader;
		},
		isOrderedPrefix: () => rt.orderedPrefix,
		beginOrderedRange: (reservation: RangeReservationHandle) =>
			beginOrderedWriterOnRuntime(rt, reservation),
		prepareOrderedBlock: (range: OrderedRootRange) => prepareOrderedBlockOnRuntime(rt, range),
		getOrderedPrefixSummary: orderedSummaryFor,
		iterateOrderedBlocks: orderedBlocksFor,
	});
	REGISTERED_STORES.set(handle, rt);
	return handle;
}
