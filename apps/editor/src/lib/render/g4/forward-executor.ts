/**
 * G4 Stage 2a · Deterministic root-range executor, conservative allocation
 * bounds, exception-safe ownership retirement, exclusive-flow attribution
 * and fail-closed global source-mixture control (A3, C11, I1).
 */
import type { AllocationCeilings, AllocationPlan } from './allocation';
import { freezeContract } from './contract';
import { spectralBundlePower } from './wavelength-lanes';
import {
	DEFAULT_FORWARD_LIMITS,
	primeForwardPlanSteps,
	traceForwardRoot,
	validateForwardProducerBinding,
	bindingCovers,
	validatedForwardTransportContextFor,
	type ExclusiveEnergyBreakdown,
	type ForwardRootTraceResult,
	type ForwardTransportContext,
	type ProducerBindingCheck,
} from './forward-transport';
import { rootNodeLimit, wavelengthsCanPart } from './forward-surface-address';
import { evaluateExclusiveLedger, type ExclusiveLedgerReport } from './incident-ledgers';
import {
	getRegisteredStoreBasisLayout,
	getRegisteredStoreMemoryCounts,
	isRegisteredOrderedPrefixStore,
	type RangeCommitResult,
	type RawMeasureStore,
} from './measure-store';
import {
	ORDERED_PREFIX_BLOCK_METADATA_BYTES,
	ORDERED_PREFIX_BLOCK_SIZE,
	ORDERED_PREFIX_REPLICATE_METADATA_BYTES,
} from './ordered-prefix';
import type { ForwardBlock } from './forward-blocks';
import type { OwnershipLedger, OwnershipLedgerStatus } from './ownership';
import type { AcceptedSnapshot } from './snapshot';

export type ForwardRangeMemoryBudget = {
	readonly stagingCpuBytes: number;
	readonly retainedCpuBytes: number;
	readonly ceilings: AllocationCeilings;
	readonly headroomBytes: number;
	readonly sharedHeadroomOwner: string;
};

export type ConservativeRangeMemoryBounds = {
	readonly minStagingCpuBytes: number;
	readonly minRetainedCpuBytes: number;
};

export type ForwardRangeMemoryEstimateInput = {
	readonly count: number;
	readonly maxBounces: number;
	/** See `wavelengthsCanPart`. */
	readonly wavelengthsPart?: boolean;
	readonly basisDimension: number;
	readonly leafCount: number;
	readonly domainCount?: number;
	readonly priorReplicateRoots?: number;
	readonly priorReplicateIntervals?: number;
	readonly priorTotalStoreRoots?: number;
	readonly priorReplicateCount?: number;
	readonly isNewReplicate?: boolean;
};

/** One leaf's or domain's moments: sums and packed covariance, with its two arrays and map slot. */
export function momentEntryBytes(dimension: number): number {
	return (dimension + (dimension * (dimension + 1)) / 2) * 8 + 160;
}

/** Most moment entries `count` roots can touch: each path node lands on one leaf and one domain. */
export function touchedMomentEntries(input: {
	readonly count: number;
	readonly maxBounces: number;
	readonly leafCount: number;
	readonly domainCount: number;
}): number {
	const landings = input.count * (input.maxBounces + 1);
	return Math.min(landings, input.leafCount) + Math.min(landings, input.domainCount);
}

/**
 * Conservative worst-case CPU bounds from the actual `RawMeasureStore` layout
 * and simultaneously live staging, history (O(B²) splitAncestry), admission
 * (`PreparedRootItem[]`) and cloned `ReplicateState` commitment structures.
 */
export function computeConservativeForwardRangeBytes(
	input: ForwardRangeMemoryEstimateInput,
): ConservativeRangeMemoryBounds {
	const count = Math.max(0, Math.floor(input.count));
	const maxBounces = Math.max(0, Math.floor(input.maxBounces));
	const nodes = maxBounces + 1;
	const d = Math.max(1, Math.floor(input.basisDimension));
	const leaves = Math.max(1, Math.floor(input.leafCount));
	const domains = Math.max(1, Math.floor(input.domainCount ?? 1));
	const priorRepRoots = Math.max(0, Math.floor(input.priorReplicateRoots ?? 0));
	const priorRepIntervals = Math.max(0, Math.floor(input.priorReplicateIntervals ?? 0));
	const priorStoreRoots = Math.max(priorRepRoots, Math.floor(input.priorTotalStoreRoots ?? 0));
	const priorRepCount = Math.max(0, Math.floor(input.priorReplicateCount ?? 0));
	const isNewRep = input.isNewReplicate ?? priorRepRoots === 0;

	const momentAccumBytes = momentEntryBytes(d);
	const historyNodes = input.wavelengthsPart ? rootNodeLimit(maxBounces) : nodes;
	const perRootHistoryBytes = 384 + historyNodes * 704 + 4 * maxBounces * historyNodes;
	const perRootClosedBytes = 640 + historyNodes * 448;
	const perRootPreparedBytes =
		perRootClosedBytes +
		(Math.min(nodes, leaves) + Math.min(nodes, domains)) * momentAccumBytes +
		256;
	const stagedRepCloneBytes =
		(leaves + domains) * momentAccumBytes + priorRepIntervals * 160 + priorRepRoots * 384 + 512;
	const minStagingCpuBytes =
		count * (perRootHistoryBytes + perRootClosedBytes + perRootPreparedBytes) + stagedRepCloneBytes;

	const totalReplicates = Math.max(1, priorRepCount + (isNewRep ? 1 : 0));
	const totalIntervals = Math.max(totalReplicates, priorRepIntervals + 1);
	const retainedReplicatesBytes = totalReplicates * ((leaves + domains) * momentAccumBytes + 512);
	const retainedRootsBytes =
		priorStoreRoots * 544 + count * (416 + historyNodes * 192) + totalIntervals * 160;
	const minRetainedCpuBytes = retainedReplicatesBytes + retainedRootsBytes + 1024;
	return freezeContract({ minStagingCpuBytes, minRetainedCpuBytes });
}

/**
 * Compact bound for the registered ordered-prefix store path. Both the
 * per-prior-root 544-byte retained term and the per-prior-root 384-byte
 * staging term are removed because the ordered store keeps only accumulated
 * moments and O(1) per-block metadata, with no retained launch-key set or
 * per-root history. Moments exist only where light landed, so they are bounded by
 * the entries held now plus those one range can touch, not by the leaf count. Staging still includes the bounded prepared roots and
 * touched-accumulator delta clone. Never use this unless
 * `isRegisteredOrderedPrefixStore(store)` is true.
 */
export function computeConservativeOrderedPrefixRangeBytes(
	input: ForwardRangeMemoryEstimateInput & {
		readonly priorOrderedBlocks?: number;
		/** Entries the store holds now; without it every leaf of every replicate is assumed lit. */
		readonly momentEntries?: number;
	},
): ConservativeRangeMemoryBounds {
	const count = Math.max(0, Math.floor(input.count));
	const maxBounces = Math.max(0, Math.floor(input.maxBounces));
	const nodes = maxBounces + 1;
	const d = Math.max(1, Math.floor(input.basisDimension));
	const leaves = Math.max(1, Math.floor(input.leafCount));
	const domains = Math.max(1, Math.floor(input.domainCount ?? 1));
	const priorRepRoots = Math.max(0, Math.floor(input.priorReplicateRoots ?? 0));
	const priorRepIntervals = Math.max(0, Math.floor(input.priorReplicateIntervals ?? 0));
	const priorRepCount = Math.max(0, Math.floor(input.priorReplicateCount ?? 0));
	const isNewRep = input.isNewReplicate ?? priorRepRoots === 0;

	// Same prepared-root/history terms; the touched-accumulator delta clone omits
	// the non-retained per-prior-root launch-key/digest term.
	const momentAccumBytes = momentEntryBytes(d);
	const historyNodes = input.wavelengthsPart ? rootNodeLimit(maxBounces) : nodes;
	const perRootHistoryBytes = 384 + historyNodes * 704 + 4 * maxBounces * historyNodes;
	const perRootClosedBytes = 640 + historyNodes * 448;
	const perRootPreparedBytes =
		perRootClosedBytes +
		(Math.min(nodes, leaves) + Math.min(nodes, domains)) * momentAccumBytes +
		256;
	const touched = touchedMomentEntries({
		count,
		maxBounces,
		leafCount: leaves,
		domainCount: domains,
	});
	const stagedRepCloneBytes = touched * momentAccumBytes + priorRepIntervals * 160 + 512;
	const minStagingCpuBytes =
		count * (perRootHistoryBytes + perRootClosedBytes + perRootPreparedBytes) + stagedRepCloneBytes;

	const totalReplicates = Math.max(1, priorRepCount + (isNewRep ? 1 : 0));
	const everyEntry = totalReplicates * (leaves + domains);
	const retainedEntries = Math.min(everyEntry, (input.momentEntries ?? everyEntry) + touched);
	const retainedReplicatesBytes = retainedEntries * momentAccumBytes + totalReplicates * 512;
	const priorBlocks = Math.max(0, Math.floor(input.priorOrderedBlocks ?? 0));
	const newBlocks = Math.ceil(count / ORDERED_PREFIX_BLOCK_SIZE);
	const retainedOrderedMetadataBytes =
		(priorBlocks + newBlocks) * ORDERED_PREFIX_BLOCK_METADATA_BYTES +
		totalReplicates * ORDERED_PREFIX_REPLICATE_METADATA_BYTES;
	const minRetainedCpuBytes = retainedReplicatesBytes + retainedOrderedMetadataBytes + 1024;
	return freezeContract({ minStagingCpuBytes, minRetainedCpuBytes });
}

/**
 * Compute conservative staging and retained CPU bounds from a registered
 * `RawMeasureStore` (deriving basis dimension directly from its registered
 * `BasisLayout`, never from caller-provided numbers).
 */
export function computeForwardRangeMemoryBoundsForStore(input: {
	readonly store: RawMeasureStore;
	readonly transport: Pick<ForwardTransportContext, 'source' | 'domain' | 'scene' | 'spectral'> & {
		readonly limits?: Partial<ForwardTransportContext['limits']>;
	};
	readonly replicateId: string;
	readonly count: number;
}): ConservativeRangeMemoryBounds {
	const layout = getRegisteredStoreBasisLayout(input.store);
	const memCounts = getRegisteredStoreMemoryCounts(
		input.store,
		input.transport.source.sourceId,
		input.replicateId,
	);
	if (!layout || !memCounts) {
		throw new Error(
			'unregistered-measure-store: Cannot derive authoritative basis layout from an unregistered RawMeasureStore.',
		);
	}
	const common = {
		count: input.count,
		maxBounces: input.transport.limits?.maxBounces ?? DEFAULT_FORWARD_LIMITS.maxBounces,
		wavelengthsPart: wavelengthsCanPart(input.transport),
		basisDimension: layout.dimension,
		leafCount: input.transport.domain.listLeafIds().length,
		domainCount: input.transport.domain.listDomainKeys().length,
		priorReplicateRoots: memCounts.priorReplicateRoots,
		priorReplicateIntervals: memCounts.priorReplicateIntervals,
		priorTotalStoreRoots: memCounts.priorTotalStoreRoots,
		priorReplicateCount: memCounts.priorReplicateCount,
		isNewReplicate: memCounts.isNewReplicate,
	};
	if (isRegisteredOrderedPrefixStore(input.store))
		return computeConservativeOrderedPrefixRangeBytes({
			...common,
			priorOrderedBlocks: memCounts.priorOrderedBlocks,
			momentEntries: memCounts.momentEntries,
		});
	return computeConservativeForwardRangeBytes(common);
}

export type ExecuteForwardRangeRequest = {
	readonly transport: ForwardTransportContext;
	readonly ownership: OwnershipLedger;
	readonly store: RawMeasureStore;
	readonly snapshot: AcceptedSnapshot;
	readonly replicateId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly attemptId: string;
	readonly memory: ForwardRangeMemoryBudget;
	/** Optional cancellation probe checked before each root; returns true to abort cleanly. */
	readonly shouldCancel?: (completedInBatch: number) => boolean;
	/** The roots of this range, already traced and admitted. An ordered store only commits them. */
	readonly block?: ForwardBlock;
	/** A binding of `transport` that covers this range, so that it is not made again. */
	readonly binding?: ProducerBindingCheck;
};

export type ForwardRangeAggregateStats = {
	readonly rootsTraced: number;
	readonly rootsAdmitted: number;
	readonly rootsRejected: number;
	readonly queries: number;
	readonly triangles: number;
	readonly deposits: number;
	readonly coincident: number;
	readonly rouletteKills: number;
	readonly truncatedRoots: number;
	readonly unresolvedRoots: number;
	readonly nonPassiveEvents: number;
	readonly sensorTotalPower: number;
	readonly exclusiveLedger: ExclusiveLedgerReport;
	readonly exclusiveBreakdown: ExclusiveEnergyBreakdown;
};

export type ExecuteForwardRangeResult =
	| {
			readonly status: 'committed';
			readonly commit: RangeCommitResult;
			readonly stats: ForwardRangeAggregateStats;
			readonly ownershipStatus: OwnershipLedgerStatus;
			readonly labels: readonly string[];
	  }
	| {
			readonly status: 'cancelled' | 'producer-refused' | 'reservation-refused' | 'commit-refused';
			readonly reason: string;
			readonly stats: ForwardRangeAggregateStats;
			readonly ownershipStatus: OwnershipLedgerStatus;
			readonly labels: readonly string[];
	  };

function buildRangeAllocationPlan(
	planId: string,
	bytes: number,
	category: 'staged-roots' | 'committed-measure',
	generationKey: string,
	memory: ForwardRangeMemoryBudget,
): AllocationPlan {
	return {
		planVersion: 2,
		planId,
		phases: [{ name: 'active', active: true, entryIds: [`${planId}-cpu`] }],
		entries: [
			{
				id: `${planId}-cpu`,
				domain: 'cpu',
				category,
				kind: 'independent',
				bytes,
				generationKey,
				generationState: category === 'committed-measure' ? 'current' : 'incoming',
				provenance: 'g4-stage-2a-forward-range',
				live: true,
			},
		],
		ceilings: memory.ceilings,
		headroomBytes: memory.headroomBytes,
		sharedHeadroomOwner: memory.sharedHeadroomOwner,
		streaming: true,
	};
}

/** Names the first root that ended unresolved, which is what a refused commit rejects. */
export function unresolvedNote(roots: readonly ForwardRootTraceResult[]): string {
	const root = roots.find((entry) => entry.stats.unresolvedReason !== null);
	return root ? ` First unresolved root: ${root.stats.unresolvedReason}.` : '';
}

/** What a block adds up of a root. */
export type RootTally = Pick<
	ForwardRootTraceResult,
	'sensorPower' | 'exclusiveBreakdown' | 'stats' | 'labels' | 'firstCasterOccurrencePath'
> & { readonly closedRoot: unknown };

export function aggregateRoots(roots: readonly RootTally[]): {
	readonly stats: ForwardRangeAggregateStats;
	readonly labels: readonly string[];
} {
	let rootsAdmitted = 0;
	let rootsRejected = 0;
	let queries = 0;
	let triangles = 0;
	let deposits = 0;
	let coincident = 0;
	let rouletteKills = 0;
	let truncatedRoots = 0;
	let unresolvedRoots = 0;
	let nonPassiveEvents = 0;
	let sensorTotalPower = 0;
	let launchPower = 0;
	let diffuseTerminatedPower = 0;
	let absorbedPower = 0;
	let escapedPower = 0;
	let interceptedPower = 0;
	let omittedMassBound = 0;
	let rouletteResidual = 0;
	let passivityExcess = 0;
	const labels = new Set<string>();

	for (const r of roots) {
		if (r.closedRoot) rootsAdmitted += 1;
		else rootsRejected += 1;
		queries += r.stats.queries;
		triangles += r.stats.triangles;
		deposits += r.stats.deposits;
		coincident += r.stats.coincident;
		rouletteKills += r.stats.rouletteKills;
		if (r.stats.truncated) truncatedRoots += 1;
		if (r.stats.unresolved) unresolvedRoots += 1;
		nonPassiveEvents += r.stats.nonPassiveEvents;
		sensorTotalPower += r.sensorPower;
		const b = r.exclusiveBreakdown;
		launchPower += b.launchPower;
		diffuseTerminatedPower += b.diffuseTerminatedPower;
		absorbedPower += b.absorbedPower;
		escapedPower += b.escapedPower;
		interceptedPower += b.interceptedPower;
		omittedMassBound += b.omittedMassBound;
		rouletteResidual += b.rouletteResidual;
		passivityExcess += b.passivityExcess;
		for (const l of r.labels) labels.add(l);
	}

	const ledgerRes = evaluateExclusiveLedger({
		launchPower,
		diffuseTerminatedPower,
		absorbedPower,
		escapedPower,
		interceptedPower,
		omittedMassBound,
		rouletteResidual,
	});
	if (!ledgerRes.ok) {
		throw new Error(
			`Aggregate exclusive ledger failed: ${ledgerRes.issues.map((i) => i.code).join(',')}`,
		);
	}
	return {
		stats: {
			rootsTraced: roots.length,
			rootsAdmitted,
			rootsRejected,
			queries,
			triangles,
			deposits,
			coincident,
			rouletteKills,
			truncatedRoots,
			unresolvedRoots,
			nonPassiveEvents,
			sensorTotalPower,
			exclusiveLedger: ledgerRes.value,
			exclusiveBreakdown: {
				launchPower,
				diffuseTerminatedPower,
				absorbedPower,
				escapedPower,
				interceptedPower,
				omittedMassBound,
				rouletteResidual,
				passivityExcess,
				nonPassiveEvents,
			},
		},
		labels: [...labels].sort(),
	};
}

/**
 * Execute one deterministic root range `[firstOrdinal, firstOrdinal + count)`:
 *  1. Validate producer identity, sampling law and spectral binding BEFORE tracing.
 *  2. Verify declared CPU memory budget meets conservative actual allocation bounds.
 *  3. Reserve the range through `OwnershipLedger.reserveRange`.
 *  4. Trace each root with guaranteed reservation retirement on cancel, refusal or throw.
 *  5. Commit all closed roots atomically into `RawMeasureStore.commitRange`.
 */
export function executeForwardRange(
	request: ExecuteForwardRangeRequest,
): ExecuteForwardRangeResult {
	const steps = forwardRangeSteps(request);
	for (;;) {
		const step = steps.next(true);
		if (step.done) return step.value;
	}
}

/** Roots traced between two cooperative checkpoints. */
export const FORWARD_RANGE_MICRO_BATCH_ROOTS = 8;

/**
 * `executeForwardRange` with a pause point before and after the first root,
 * every `FORWARD_RANGE_MICRO_BATCH_ROOTS` roots and before the commit. A checkpoint
 * resolving false cancels the range; nothing is committed and the reservation
 * is retired.
 */
export async function executeForwardRangeCooperative(
	request: ExecuteForwardRangeRequest,
	checkpoint: () => Promise<boolean>,
): Promise<ExecuteForwardRangeResult> {
	const steps = forwardRangeSteps(request);
	let proceed = true;
	try {
		for (;;) {
			const step = steps.next(proceed);
			if (step.done) return step.value;
			proceed = await checkpoint();
		}
	} finally {
		// A throwing checkpoint still retires the open reservation.
		steps.return(undefined as never);
	}
}

/** One implementation for both drivers; each yield receives whether to proceed. */
function* forwardRangeSteps(
	request: ExecuteForwardRangeRequest,
): Generator<void, ExecuteForwardRangeResult, boolean> {
	const {
		transport,
		ownership,
		store,
		snapshot,
		replicateId,
		firstOrdinal,
		count,
		attemptId,
		memory,
	} = request;

	const refuse = (
		status: 'producer-refused' | 'reservation-refused',
		reason: string,
	): ExecuteForwardRangeResult => {
		const empty = aggregateRoots([]);
		return freezeContract({
			status,
			reason,
			stats: empty.stats,
			ownershipStatus: ownership.getStatus(),
			labels: empty.labels,
		});
	};

	const { block } = request;
	const binding =
		request.binding && bindingCovers(request.binding, transport, replicateId, firstOrdinal, count)
			? request.binding
			: validateForwardProducerBinding(transport, replicateId, firstOrdinal, count);
	if (!binding.ok) return refuse('producer-refused', `${binding.reason}: ${binding.message}`);
	const validatedTransport = validatedForwardTransportContextFor(binding);
	if (!validatedTransport)
		return refuse(
			'producer-refused',
			'unvalidated-forward-binding: Missing immutable validated producer generation for execution.',
		);
	for (const _ of primeForwardPlanSteps(binding)) if (!(yield)) break;
	if (!getRegisteredStoreBasisLayout(store)) {
		return refuse(
			'producer-refused',
			'unregistered-measure-store: Cannot derive authoritative basis layout from an unregistered RawMeasureStore.',
		);
	}
	const bounds = computeForwardRangeMemoryBoundsForStore({
		store,
		transport: validatedTransport,
		replicateId,
		count,
	});
	if (
		memory.stagingCpuBytes < bounds.minStagingCpuBytes ||
		memory.retainedCpuBytes < bounds.minRetainedCpuBytes
	) {
		return refuse(
			'reservation-refused',
			`underdeclared-memory-budget: need staging>=${bounds.minStagingCpuBytes} (got ${memory.stagingCpuBytes}) and retained>=${bounds.minRetainedCpuBytes} (got ${memory.retainedCpuBytes})`,
		);
	}

	const stagingPlan = buildRangeAllocationPlan(
		`stage2a-staging-${attemptId}`,
		memory.stagingCpuBytes,
		'staged-roots',
		`stage-${attemptId}`,
		memory,
	);
	const retainedPlan = buildRangeAllocationPlan(
		`stage2a-retained-${attemptId}`,
		memory.retainedCpuBytes,
		'committed-measure',
		`ret-${attemptId}`,
		memory,
	);

	// The retained bound is the whole store after this commit (every replicate's
	// moments and every prior root), so it replaces the store's previous holding
	// rather than adding to it: one holding per store, never one per range.
	const previousHolding = store
		.listResidentHandles()
		.filter((handle) => ownership.isResidentLive(handle))
		.at(-1);
	const reservation = ownership.reserveRange({
		snapshot,
		plan: validatedTransport.plan,
		replicateId,
		firstOrdinal,
		count,
		attemptId,
		allocationPlan: stagingPlan,
		retainedAllocationPlan: retainedPlan,
		...(previousHolding ? { replacesResident: previousHolding } : {}),
	});

	if (!reservation.ok) {
		const empty = aggregateRoots([]);
		return freezeContract({
			status: 'reservation-refused',
			reason: `${reservation.reason}: ${reservation.message}`,
			stats: empty.stats,
			ownershipStatus: ownership.getStatus(),
			labels: empty.labels,
		});
	}

	let settled = false;
	try {
		const traced: ForwardRootTraceResult[] = [];
		// Ordered stores admit roots as they are traced, so the final commit only
		// publishes prepared moments. A replayed range has no writer and is
		// verified whole by `commitRange`.
		const begun = isRegisteredOrderedPrefixStore(store)
			? store.beginOrderedRange?.(reservation.handle)
			: undefined;
		const writer = begun?.ok ? begun.writer : null;
		let appended = 0;
		let appendFailure: Extract<RangeCommitResult, { ok: false }> | null = null;
		if (block) {
			const append = !block.prepared.ok
				? block.prepared
				: (writer?.appendBlock(block.prepared.value) ?? {
						ok: false as const,
						reason: 'ordered-prefix-required',
						message: 'Only an ordered store takes traced blocks.',
					});
			if (!append.ok) appendFailure = append;
		}
		for (let i = block ? count : 0; i <= count; i += 1) {
			// The first root of a session runs cold and can cost most of a slice alone.
			const paused = i <= 1 || i === count || i % FORWARD_RANGE_MICRO_BATCH_ROOTS === 0;
			if (paused && !block && writer && !appendFailure && traced.length > appended) {
				const append = writer.append(traced.slice(appended).map((r) => r.rawHistory));
				if (append.ok) appended = traced.length;
				else appendFailure = append;
			}
			const proceed = paused ? yield : true;
			if (!proceed || (i < count && request.shouldCancel?.(i))) {
				ownership.cancelReservation(reservation.handle);
				settled = true;
				const agg = block ?? aggregateRoots(traced);
				return freezeContract({
					status: 'cancelled',
					reason: 'cancelled-by-caller',
					stats: agg.stats,
					ownershipStatus: ownership.getStatus(),
					labels: agg.labels,
				});
			}
			if (i < count)
				traced.push(traceForwardRoot(transport, replicateId, firstOrdinal + i, binding));
		}

		const agg = block ?? aggregateRoots(traced);
		if (agg.stats.nonPassiveEvents > 0) {
			ownership.releaseReservation(reservation.handle);
			settled = true;
			return freezeContract({
				status: 'commit-refused',
				reason:
					'non-passive-transport: materially non-passive transport cannot publish a qualified measurement.',
				stats: agg.stats,
				ownershipStatus: ownership.getStatus(),
				labels: agg.labels,
			});
		}
		const commit: RangeCommitResult =
			appendFailure ??
			(writer
				? writer.commit()
				: store.commitRange(
						reservation.handle,
						traced.map((r) => r.rawHistory),
					));
		if (!commit.ok) {
			ownership.releaseReservation(reservation.handle);
			settled = true;
			return freezeContract({
				status: 'commit-refused',
				reason: `${commit.reason}: ${commit.message}${block?.note ?? unresolvedNote(traced)}`,
				stats: agg.stats,
				ownershipStatus: ownership.getStatus(),
				labels: agg.labels,
			});
		}

		settled = true;
		return freezeContract({
			status: 'committed',
			commit,
			stats: agg.stats,
			ownershipStatus: ownership.getStatus(),
			labels: agg.labels,
		});
	} finally {
		if (!settled) {
			ownership.cancelReservation(reservation.handle);
		}
	}
}

export type GlobalMixtureSourceArm = {
	readonly sourceId: string;
	readonly selectionProbability: number;
	readonly transport: ForwardTransportContext;
	readonly replicateId: string;
	readonly firstOrdinal: number;
};

export type GlobalMixtureControlResult =
	| {
			readonly ok: true;
			readonly totalDraws: number;
			readonly drawsBySource: Readonly<Record<string, number>>;
			readonly meanIncidentPowerByLeaf: Readonly<Record<string, number>>;
			readonly totalMeanIncidentPower: number;
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly refusedRoots: number;
			readonly drawsAttempted: number;
	  };

/**
 * Explicit W1/A3 **global source-mixture control**:
 * Draws `totalDraws` global roots selecting source `i` with probability `P_i`,
 * dividing each score by `P_i` and dividing by **global** cumulative `N`
 * (never mixed with per-source `N_i` allocation). Fails closed if any arm
 * fails producer binding or any root is refused/unresolved.
 */
export function runGlobalMixtureControl(
	arms: readonly GlobalMixtureSourceArm[],
	totalDraws: number,
	seed = 0x51a7e2a,
): GlobalMixtureControlResult {
	if (!Number.isInteger(totalDraws) || totalDraws <= 0) {
		throw new Error('Global mixture control requires a positive integer totalDraws.');
	}
	const refuseMix = (
		reason: string,
		refusedRoots: number,
		drawsAttempted: number,
	): GlobalMixtureControlResult =>
		freezeContract({ ok: false, reason, refusedRoots, drawsAttempted });
	let probSum = 0;
	const verifiedBindings = new Map<GlobalMixtureSourceArm, ProducerBindingCheck>();
	for (const arm of arms) {
		if (!(arm.selectionProbability > 0) || !Number.isFinite(arm.selectionProbability)) {
			throw new Error(`Invalid selectionProbability for source ${arm.sourceId}.`);
		}
		if (arm.sourceId !== arm.transport.source.sourceId)
			return refuseMix(`arm-source-mismatch:${arm.sourceId}`, 0, 0);
		const bind = validateForwardProducerBinding(
			arm.transport,
			arm.replicateId,
			arm.firstOrdinal,
			1,
		);
		if (!bind.ok) return refuseMix(`producer-refused:${bind.reason}`, 0, 0);
		verifiedBindings.set(arm, bind);
		probSum += arm.selectionProbability;
	}
	if (Math.abs(probSum - 1) > 1e-9) {
		throw new Error(`Global mixture probabilities must sum to 1 (got ${probSum}).`);
	}

	const drawsBySource: Record<string, number> = {};
	const nextOrdinal: Record<string, number> = {};
	for (const arm of arms) {
		drawsBySource[arm.sourceId] = 0;
		nextOrdinal[arm.sourceId] = arm.firstOrdinal;
	}
	const sumPowerByLeaf = new Map<string, number>();
	let totalPowerSum = 0;

	let state = seed >>> 0;
	const nextU = (): number => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 4294967296;
	};

	for (let k = 0; k < totalDraws; k += 1) {
		const u = nextU();
		let acc = 0;
		let chosen = arms[arms.length - 1]!;
		for (const arm of arms) {
			acc += arm.selectionProbability;
			if (u < acc) {
				chosen = arm;
				break;
			}
		}
		const ord = nextOrdinal[chosen.sourceId]!;
		nextOrdinal[chosen.sourceId] = ord + 1;
		drawsBySource[chosen.sourceId] = (drawsBySource[chosen.sourceId] ?? 0) + 1;

		const token = verifiedBindings.get(chosen)!;
		const res = traceForwardRoot(chosen.transport, chosen.replicateId, ord, token);
		if (!res.closedRoot) {
			const reason = `refused-root-in-mixture:${res.admissionIssues[0]?.code ?? res.stats.unresolvedReason ?? 'unknown'}`;
			return refuseMix(reason, 1, k + 1);
		}
		const invP = 1 / chosen.selectionProbability;
		for (const dep of res.closedRoot.deposits) {
			if (dep.payload.kind === 'rgb-control' && !dep.payload.power)
				return refuseMix('missing-independent-power-channel', 1, k + 1);
			const p =
				dep.payload.kind === 'rgb-control'
					? dep.payload.power!.value
					: dep.payload.kind === 'spectral-bundle'
						? spectralBundlePower(dep.payload)
						: dep.payload.lanes.reduce((s, l) => s + l.extensiveWeight, 0);
			const weighted = p * invP;
			sumPowerByLeaf.set(dep.leafId, (sumPowerByLeaf.get(dep.leafId) ?? 0) + weighted);
			totalPowerSum += weighted;
		}
	}

	const meanIncidentPowerByLeaf: Record<string, number> = {};
	for (const [leafId, sum] of sumPowerByLeaf) {
		meanIncidentPowerByLeaf[leafId] = sum / totalDraws;
	}
	return freezeContract({
		ok: true,
		totalDraws,
		drawsBySource,
		meanIncidentPowerByLeaf,
		totalMeanIncidentPower: totalPowerSum / totalDraws,
	});
}
