/**
 * G4 · Authority 4 types, checked accumulation state, unit-verified deposit
 * projection and linear functional projection.
 */
import type { AllocationFrameSummary, AllocationPlan, AllocationRefusal } from './allocation';
import {
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isPlainObject,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import type { AcceptedDomain, ResolvedSupport, SurfaceAddress } from './domain';
import type { BoundIncidentDeposit } from './incident-history';
import { upperTriangleLength, type MeanCovarianceResult } from './moments';
import type {
	OwnershipLedger,
	RangeReservationHandle,
	ReleaseResult,
	ResidentHoldingHandle,
} from './ownership';
import type {
	CommittedIntervalSummary,
	SamplingLaw,
	SamplingPlan,
	SamplingPlanSpec,
	SerializedReplayMetadata,
} from './sampling-plan';
import type { BasisLayout, QualifiedUnitConversion } from './units';

export type SpectralDualMapper = (wavelengthNm: number) => readonly number[];

export type OrderedBlockSummary = {
	readonly sequenceId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly digestChain: string;
	readonly missCount: number;
	readonly provisionalCount: number;
	readonly omittedMassBound: number;
};

export type OrderedBlockRecordSummary = {
	readonly digestChain: string;
	readonly missCount: number;
	readonly provisionalCount: number;
	readonly omittedMassBound: number;
};

export type OrderedPrefixSummary = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly measurementEpoch: string;
	readonly sequenceId: string;
	readonly terminalCount: number;
	readonly committedRoots: number;
	readonly committedMisses: number;
	readonly committedBlocks: number;
	readonly nextOrdinal: number;
	readonly complete: boolean;
	readonly isProvisional: boolean;
};

export type OrderedReplayBlockInput = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly sequenceId: string;
	readonly measurementEpoch: string;
	readonly planKey: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly plan: SamplingPlan;
	readonly planSpec: SamplingPlanSpec;
};

export type OrderedRangeDisposition =
	| { readonly kind: 'new' }
	| { readonly kind: 'duplicate'; readonly interval: CommittedIntervalRecord }
	| { readonly kind: 'reject'; readonly reason: string; readonly message: string };

export type OrderedRangeAppendResult =
	| {
			readonly ok: true;
			readonly appended: number;
			readonly received: number;
			readonly count: number;
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly issues?: readonly ValidationIssue[];
	  };

/** Light that roots brought, one entry for each root and place it reached, in root order. */
export type PreparedLight = {
	/** Leaf ids or domain keys, each once. */
	readonly names: readonly string[];
	/** Index into `names`, one per entry. */
	readonly place: Uint32Array;
	/** One vector per entry. */
	readonly sums: Float64Array;
	/** Entries up to the end of each root. */
	readonly ends: Uint32Array;
};

/** Consecutive planned roots of one source and replicate. */
export type OrderedRootRange = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly firstOrdinal: number;
	readonly count: number;
};

/**
 * What an ordered store takes from one block of admitted roots. Plain data, so another worker may
 * prepare it; the digest chain names every root in it, also those that lit nothing.
 */
export type PreparedOrderedBlock = OrderedRootRange & {
	readonly sequenceId: string;
	readonly digestChain: string;
	readonly missCount: number;
	/** Omitted mass bound of each provisional root, in order. */
	readonly provisional: readonly number[];
	readonly leaves: PreparedLight;
	readonly domains: PreparedLight;
};

/** A root that was traced without a history; whoever traced it vouches for it. */
export type RecordedRoot = {
	/** What names its result: the same words mean the same root. */
	readonly words: Uint32Array;
	readonly miss: boolean;
	/** The light it may lack, or `null` when it is whole. */
	readonly omittedMassBound: number | null;
	/** Where it left light, or the root of another block that left the same. */
	readonly deposits: readonly MeasuredDeposit[] | PreparedRootOf;
};
export type PreparedRootOf = { readonly block: PreparedOrderedBlock; readonly index: number };
export type MeasuredDeposit = Pick<
	BoundIncidentDeposit,
	'eventId' | 'leafId' | 'domainKey' | 'payload'
>;

export type OrderedBlockPreparation = {
	/** Admit the next roots of the block, in order. */
	add(rawRoots: readonly unknown[]): PrepareOrderedResult<null>;
	/** Take the next root of the block as it was recorded. */
	record(root: RecordedRoot): PrepareOrderedResult<null>;
	/** The block once every root is in. */
	finish(): PrepareOrderedResult<PreparedOrderedBlock>;
};

export type PrepareOrderedResult<T> =
	| { readonly ok: true; readonly value: T }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly issues?: readonly ValidationIssue[];
	  };

export type OrderedRangeWriter = {
	readonly reservation: RangeReservationHandle;
	readonly count: number;
	readonly receivedCount: number;
	append(rawRoots: readonly unknown[]): OrderedRangeAppendResult;
	/** Append the whole range as one block that `prepareOrderedBlock` made, here or in a helper. */
	appendBlock(block: PreparedOrderedBlock): OrderedRangeAppendResult;
	commit(options?: { readonly shouldCancel?: () => boolean }): RangeCommitResult;
	cancel(): ReleaseResult;
};

export type OrderedRangeBeginResult =
	| { readonly ok: true; readonly writer: OrderedRangeWriter }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly issues?: readonly ValidationIssue[];
	  };

export type RawMeasureStoreConfig = {
	readonly domain: AcceptedDomain;
	readonly ownership: OwnershipLedger;
	readonly basisLayout: BasisLayout;
	readonly plans: readonly SamplingPlan[];
	readonly allowBoundedTruncation?: boolean;
	readonly spectralDualMap?: SpectralDualMapper;
	readonly unitConversion?: QualifiedUnitConversion;
	/** WS6-correct Slice 1: compact ordered-prefix accumulation mode. */
	readonly orderedPrefix?: boolean;
	/**
	 * Deterministic replay of one already-committed ordered block from the
	 * frozen, live plan. Required to accept a duplicate ordered block delivery;
	 * returns the <= reservation.count closed roots in ordinal order.
	 */
	readonly replayOrderedBlock?: (input: OrderedReplayBlockInput) => readonly unknown[];
};

export type RangeCommitResult =
	| {
			readonly ok: true;
			readonly generation: number;
			readonly committedCount: number;
			readonly missCount: number;
			readonly idempotentDuplicate: boolean;
			readonly quality: 'exact' | 'provisional';
			readonly residentHoldingId?: string;
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly issues?: readonly ValidationIssue[];
			readonly refusal?: AllocationRefusal;
	  };

export type ReadSnapshotResult =
	| {
			readonly ok: true;
			readonly reader: RawMeasureReader;
			readonly residentHandle: ResidentHoldingHandle;
			readonly admission: AllocationFrameSummary;
	  }
	| {
			readonly ok: false;
			readonly reason: 'allocation-refused' | 'store-released' | 'invalid-allocation-plan';
			readonly message: string;
			readonly refusal?: AllocationRefusal;
			readonly issues?: readonly ValidationIssue[];
	  };

export type SourceReplicateCount = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly roots: number;
	readonly misses: number;
};

export type SourceTotalCount = {
	readonly sourceId: string;
	readonly roots: number;
	readonly misses: number;
};

export type SequenceProvenanceCount = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly sequenceId: string;
	readonly roots: number;
	readonly misses: number;
};

export type CommittedCountsSnapshot = {
	readonly generation: number;
	readonly bySourceReplicate: readonly SourceReplicateCount[];
	readonly bySource: readonly SourceTotalCount[];
	readonly bySequenceProvenance: readonly SequenceProvenanceCount[];
	readonly committedIntervals: readonly CommittedIntervalSummary[];
};

export type ScopedFunctional =
	| { readonly kind: 'basis-channels' }
	| { readonly kind: 'power' }
	| {
			readonly kind: 'linear-functional';
			readonly weights: readonly number[];
			readonly unit: string;
	  };

export type SupportSelector =
	| {
			readonly kind: 'address';
			readonly address: SurfaceAddress;
			readonly domainKey?: string;
			readonly expectedPartitionGeneration?: string;
	  }
	| {
			readonly kind: 'leaf';
			readonly leafId: string;
			readonly expectedPartitionGeneration?: string;
	  };

export type RawReadRequest = {
	readonly support: SupportSelector;
	readonly functional: ScopedFunctional;
	readonly sourceFilter: readonly string[] | null;
	readonly gains: Readonly<Record<string, number>>;
	readonly allowProvisional?: boolean;
	/** `false` for a caller that only wants the light: its covariance is most of a read. */
	readonly covariance?: false;
};

export type DomainIntegralRequest = {
	readonly domainKey?: string;
	readonly expectedPartitionGeneration?: string;
	readonly functional: ScopedFunctional;
	readonly sourceFilter: readonly string[] | null;
	readonly gains: Readonly<Record<string, number>>;
	readonly allowProvisional?: boolean;
};

export type SourceContributionSummary = {
	readonly sourceId: string;
	readonly roots: number;
	readonly misses: number;
	readonly baseGain: number;
	readonly currentGain: number;
	readonly gainFactor: number;
	readonly rawDensityBase: readonly number[];
	readonly scaledDensity: readonly number[];
	readonly integratedFluxBase: readonly number[];
	readonly integratedFluxScaled: readonly number[];
	/** Sampling-law-aware covariance of `integratedFluxBase` in basis coordinates. */
	readonly integratedFluxCovarianceBase: MeanCovarianceResult;
};

export type MissingReplicateEntry = {
	readonly sourceId: string;
	readonly replicateId: string;
};

export type ScopedRawReadResult =
	| {
			readonly status: 'pending';
			readonly generation: number;
			readonly leafId: string;
			readonly pendingSourceIds: readonly string[];
			readonly missingReplicates: readonly MissingReplicateEntry[];
			readonly reason: string;
	  }
	| {
			readonly status: 'unavailable';
			readonly generation: number;
			readonly reason: string;
			readonly allowedFallback: string;
			readonly message: string;
	  }
	| {
			readonly status: 'measured' | 'provisional';
			readonly generation: number;
			readonly basisKey: string;
			readonly support: ResolvedSupport;
			readonly selectedSourceIds: readonly string[];
			readonly channelUnits: readonly string[];
			readonly sourceContributions: readonly SourceContributionSummary[];
			readonly combinedDensity: readonly number[];
			readonly combinedIntegratedFlux: readonly number[];
			readonly isSampledZero: boolean;
			readonly omittedMassBound: number;
	  };

export type ScopedDomainIntegralResult =
	| {
			readonly status: 'pending';
			readonly generation: number;
			readonly domainKey: string;
			readonly pendingSourceIds: readonly string[];
			readonly missingReplicates: readonly MissingReplicateEntry[];
			readonly reason: string;
	  }
	| {
			readonly status: 'unavailable';
			readonly generation: number;
			readonly reason: string;
			readonly allowedFallback: string;
			readonly message: string;
	  }
	| {
			readonly status: 'measured' | 'provisional';
			readonly generation: number;
			readonly basisKey: string;
			readonly domainKey: string;
			readonly leafIds: readonly string[];
			readonly totalCoveredAreaM2: number;
			readonly selectedSourceIds: readonly string[];
			readonly channelUnits: readonly string[];
			readonly sourceContributions: readonly {
				readonly sourceId: string;
				readonly roots: number;
				readonly misses: number;
				readonly baseGain: number;
				readonly currentGain: number;
				readonly gainFactor: number;
				readonly integratedFluxBase: readonly number[];
				readonly integratedFluxScaled: readonly number[];
				readonly integratedCovarianceBase: MeanCovarianceResult;
			}[];
			readonly combinedIntegratedFlux: readonly number[];
			readonly isSampledZero: boolean;
			readonly omittedMassBound: number;
	  };

/** Separate scoped certification record; a measured read never mints this type. */
export type CertifiedClaim = {
	readonly contract: 'g4-certified-claim/v1';
	readonly modelKey: string;
	readonly errorMeasure: string;
	readonly controlReference: string;
	readonly confidenceLevel: number;
	readonly domainKey: string;
};

export type RawMeasureReader = {
	readonly generation: number;
	readonly residentHoldingId: string | null;
	isReleased(): boolean;
	release(): ReleaseResult;
	getCommittedCounts(): CommittedCountsSnapshot;
	deriveReplayMetadata(sourceId: string): ValidationResult<SerializedReplayMetadata>;
	readRawMeasure(request: RawReadRequest): ScopedRawReadResult;
	readDomainIntegral(request: DomainIntegralRequest): ScopedDomainIntegralResult;
	/** The covered area of a leaf on which no root landed; null for a lit or unknown leaf. */
	readUnlitSupport?(
		leafId: string,
		expectedPartitionGeneration?: string,
	): { readonly coveredAreaM2: number } | null;
	/** Ordered-prefix summaries are additive; arbitrary-order readers omit them. */
	getOrderedPrefixSummary?(sourceId: string, replicateId: string): OrderedPrefixSummary | null;
	iterateOrderedBlocks?(sourceId: string, replicateId: string): Iterable<OrderedBlockSummary>;
};

/** Base-gain sums over all launched roots, laid out `[replicate][leaf][channel]`. */
export type ReplicateLeafSums = {
	readonly roots: readonly number[];
	readonly dimension: number;
	readonly sums: Float64Array;
};

export type RawMeasureStore = {
	readonly contract: 'g4-raw-measure-store/v1';
	getGeneration(): number;
	isReleased(): boolean;
	release(): ReleaseResult;
	listResidentHandles(): readonly ResidentHoldingHandle[];
	commitRange(reservation: RangeReservationHandle, rawRoots: readonly unknown[]): RangeCommitResult;
	getCommittedCounts(): CommittedCountsSnapshot;
	deriveReplayMetadata(sourceId: string): ValidationResult<SerializedReplayMetadata>;
	readRawMeasure(request: RawReadRequest): ScopedRawReadResult;
	readUnlitSupport?: RawMeasureReader['readUnlitSupport'];
	readDomainIntegral(request: DomainIntegralRequest): ScopedDomainIntegralResult;
	/** Raw replicate sums on the named leaves; null for a retired store or unknown source. */
	readReplicateLeafSums(sourceId: string, leafIds: readonly string[]): ReplicateLeafSums | null;
	tryCreateReadSnapshot(allocationPlan?: AllocationPlan): ReadSnapshotResult;
	createReadSnapshot(allocationPlan?: AllocationPlan): RawMeasureReader;
	/** WS6-correct Slice 1 ordered-prefix extensions (additive). */
	isOrderedPrefix?(): boolean;
	beginOrderedRange?(reservation: RangeReservationHandle): OrderedRangeBeginResult;
	/** Admit traced roots and reduce them to what this store takes. The store does not change. */
	prepareOrderedBlock?(range: OrderedRootRange): PrepareOrderedResult<OrderedBlockPreparation>;
	getOrderedPrefixSummary?(sourceId: string, replicateId: string): OrderedPrefixSummary | null;
	iterateOrderedBlocks?(sourceId: string, replicateId: string): Iterable<OrderedBlockSummary>;
};

export type MomentAccum = {
	sumX: number[];
	sumXX: number[];
};

export type CommittedIntervalRecord = {
	readonly sequenceId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly samplingLaw: SamplingLaw;
	readonly rootDigests: readonly string[];
	/** O(1) per-block ordered summary; absent in arbitrary-order mode. */
	readonly orderedSummary?: OrderedBlockRecordSummary;
};

export type ReplicateState = {
	readonly sourceId: string;
	readonly replicateId: string;
	roots: number;
	misses: number;
	readonly byDomain: Map<string, MomentAccum>;
	readonly byLeaf: Map<string, MomentAccum>;
	readonly bySequence: Map<string, { roots: number; misses: number }>;
	readonly intervals: CommittedIntervalRecord[];
	/** Ordered-prefix frontier metadata; absent in arbitrary-order mode. */
	ordered?: {
		readonly measurementEpoch: string;
		readonly sequenceId: string;
		readonly terminalCount: number;
		nextOrdinal: number;
		blockCount: number;
	};
};

export type StoreSnapshotData = {
	readonly generation: number;
	readonly isProvisional: boolean;
	readonly omittedMassBound: number;
	readonly replicates: Map<string, ReplicateState>;
};

export function makeAccum(d: number): MomentAccum {
	return {
		sumX: new Array<number>(d).fill(0),
		sumXX: new Array<number>(upperTriangleLength(d)).fill(0),
	};
}

/** Add one launch vector and its prechecked outer product; returns false on overflow. */
export function addLaunchToAccumChecked(
	acc: MomentAccum,
	vec: readonly number[],
	outer: readonly number[],
): boolean {
	for (let i = 0; i < vec.length; i++) {
		const next = acc.sumX[i]! + vec[i]!;
		if (!Number.isFinite(next)) return false;
		acc.sumX[i] = next;
	}
	for (let k = 0; k < outer.length; k++) {
		const next = acc.sumXX[k]! + outer[k]!;
		if (!Number.isFinite(next)) return false;
		acc.sumXX[k] = next;
	}
	return true;
}

export function cloneReplicateState(rep: ReplicateState): ReplicateState {
	const byDomain = new Map<string, MomentAccum>();
	for (const [domKey, acc] of rep.byDomain.entries())
		byDomain.set(domKey, { sumX: [...acc.sumX], sumXX: [...acc.sumXX] });
	const byLeaf = new Map<string, MomentAccum>();
	for (const [leafId, acc] of rep.byLeaf.entries())
		byLeaf.set(leafId, { sumX: [...acc.sumX], sumXX: [...acc.sumXX] });
	const bySequence = new Map<string, { roots: number; misses: number }>();
	for (const [seq, counts] of rep.bySequence.entries())
		bySequence.set(seq, { roots: counts.roots, misses: counts.misses });
	return {
		sourceId: rep.sourceId,
		replicateId: rep.replicateId,
		roots: rep.roots,
		misses: rep.misses,
		byDomain,
		byLeaf,
		bySequence,
		intervals: rep.intervals.map((iv) => ({ ...iv, rootDigests: [...iv.rootDigests] })),
		...(rep.ordered ? { ordered: { ...rep.ordered } } : {}),
	};
}

export function cloneStoreState(
	generation: number,
	isProvisional: boolean,
	omittedMassBound: number,
	replicates: ReadonlyMap<string, ReplicateState>,
): StoreSnapshotData {
	const copied = new Map<string, ReplicateState>();
	for (const [key, rep] of replicates.entries()) copied.set(key, cloneReplicateState(rep));
	return { generation, isProvisional, omittedMassBound, replicates: copied };
}

export function projectFunctionalVector(
	vec: readonly number[],
	layout: BasisLayout,
	functional: ScopedFunctional,
): ValidationResult<{ readonly values: readonly number[]; readonly units: readonly string[] }> {
	if (functional.kind === 'basis-channels')
		return { ok: true, value: { values: [...vec], units: layout.channels.map((c) => c.unit) } };
	if (functional.kind === 'power') {
		const idx = layout.channels.findIndex((c) => c.kind === 'power');
		if (idx < 0)
			return {
				ok: false,
				issues: [
					issue(
						'$.functional',
						'missing-power-channel',
						'No power channel is present in this basis; watts are never inferred by summing RGB.',
					),
				],
			};
		return { ok: true, value: { values: [vec[idx]!], units: [layout.channels[idx]!.unit] } };
	}
	if (functional.kind === 'linear-functional') {
		if (
			!Array.isArray(functional.weights) ||
			functional.weights.length !== layout.dimension ||
			!functional.weights.every(isFiniteNumber) ||
			!isNonEmptyString(functional.unit)
		)
			return {
				ok: false,
				issues: [
					issue(
						'$.functional',
						'invalid-linear-functional',
						'Linear functional requires matching finite weights and unit.',
					),
				],
			};
		const activeUnits = new Set<string>();
		let dot = 0;
		for (let i = 0; i < layout.dimension; i++) {
			const w = functional.weights[i]!;
			if (w !== 0) activeUnits.add(layout.channels[i]!.unit);
			dot += w * vec[i]!;
			if (!Number.isFinite(dot))
				return {
					ok: false,
					issues: [
						issue(
							'$.functional',
							'numerical-overflow',
							'Linear functional evaluation overflowed finite range.',
						),
					],
				};
		}
		if (activeUnits.size > 1)
			return {
				ok: false,
				issues: [
					issue(
						'$.functional.weights',
						'incompatible-functional-units',
						`Linear functional combines channels with incompatible units: ${[...activeUnits].join(', ')}.`,
					),
				],
			};
		return { ok: true, value: { values: [dot], units: [functional.unit] } };
	}
	return {
		ok: false,
		issues: [issue('$.functional', 'unknown-functional', 'Unknown read functional.')],
	};
}

export function validateSourceFilterAndGains(
	sourceFilter: readonly string[] | null,
	gains: Readonly<Record<string, number>>,
	allSourceIds: readonly string[],
): ValidationResult<readonly string[]> {
	let selected: readonly string[];
	if (sourceFilter === null) {
		selected = allSourceIds;
	} else {
		if (!Array.isArray(sourceFilter) || sourceFilter.length === 0)
			return {
				ok: false,
				issues: [
					issue(
						'$.sourceFilter',
						'empty-source-filter',
						'Explicit sourceFilter must be nonempty (use null for all).',
					),
				],
			};
		const seen = new Set<string>();
		for (const id of sourceFilter) {
			if (!isNonEmptyString(id))
				return {
					ok: false,
					issues: [
						issue('$.sourceFilter', 'invalid-source-id', 'Source filter ids must be nonempty.'),
					],
				};
			if (seen.has(id))
				return {
					ok: false,
					issues: [
						issue('$.sourceFilter', 'duplicate-source-filter', `Duplicate source id "${id}".`),
					],
				};
			if (!allSourceIds.includes(id))
				return {
					ok: false,
					issues: [issue('$.sourceFilter', 'unknown-source', `Source "${id}" is not registered.`)],
				};
			seen.add(id);
		}
		selected = [...sourceFilter];
	}
	if (!isPlainObject(gains))
		return { ok: false, issues: [issue('$.gains', 'missing-gains', 'Gains map is required.')] };
	for (const id of selected) {
		if (!isNonNegativeFinite(gains[id]))
			return {
				ok: false,
				issues: [
					issue(
						`$.gains.${id}`,
						'invalid-gain',
						`Gain for "${id}" must be finite and nonnegative.`,
					),
				],
			};
	}
	return { ok: true, value: selected };
}
