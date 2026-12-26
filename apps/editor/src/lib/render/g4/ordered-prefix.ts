/**
 * G4 · WS6-correct Slice 1: ordered-prefix admission, addressing and summaries.
 *
 * Ordered-prefix mode admits one immutable IID sequence per
 * (measurement epoch, source, replicate) starting at ordinal zero with a known
 * terminal count. Commits are canonical 256-root blocks (shorter final block
 * only), proven unique by a per-replicate committed frontier instead of a
 * retained launch-key Set. Retained metadata is O(1) per block: a chained
 * 128-bit fingerprint of the ordered root digests plus block counters. Per-root
 * digests, launch identities and full histories are never retained.
 */
import { encodeCanonicalTuple, freezeContract, issue, type ValidationIssue } from './contract';
import type {
	CommittedIntervalRecord,
	OrderedBlockSummary,
	OrderedPrefixSummary,
	OrderedRangeDisposition,
	ReplicateState,
} from './measure-types';
import type { SamplingLaw, SamplingPlanSpec } from './sampling-plan';

export const ORDERED_PREFIX_BLOCK_SIZE = 256;
export const ORDERED_PREFIX_MICRO_BATCH_MAX = 16;
/** Accounted retained metadata per committed block (digest chain + counters). */
export const ORDERED_PREFIX_BLOCK_METADATA_BYTES = 48;
/** Accounted fixed metadata per ordered replicate (frontier, sequence, bounds). */
export const ORDERED_PREFIX_REPLICATE_METADATA_BYTES = 160;

export type OrderedPlanReplicateMeta = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly measurementEpoch: string;
	readonly sequenceId: string;
	readonly terminalCount: number;
	readonly samplingLaw: SamplingLaw;
};

export type OrderedPlanMetaByReplicate = ReadonlyMap<string, OrderedPlanReplicateMeta>;

/**
 * Validate the ordered-prefix plan contract: every declared replicate has
 * exactly one checked IID interval starting at ordinal zero with a positive
 * safe-integer terminal count, and no extra intervals exist.
 */
export function validateOrderedPrefixPlan(spec: SamplingPlanSpec): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const declaredReplicates = new Set(spec.replicates.map((rep) => rep.replicateId));
	if (spec.plannedIntervals.length !== spec.replicates.length) {
		issues.push(
			issue(
				'$.plannedIntervals',
				'ordered-prefix-single-interval-required',
				'Ordered prefix requires exactly one planned interval per declared replicate.',
			),
		);
	}
	for (const replicate of spec.replicates) {
		const base = `$.replicates.${replicate.replicateId}`;
		const intervals = spec.plannedIntervals.filter(
			(interval) => interval.replicateId === replicate.replicateId,
		);
		if (intervals.length !== 1) {
			issues.push(
				issue(
					base,
					'ordered-prefix-single-interval-required',
					`Replicate "${replicate.replicateId}" requires exactly one planned sequence interval, found ${intervals.length}.`,
				),
			);
			continue;
		}
		const interval = intervals[0]!;
		if (interval.firstOrdinal !== 0)
			issues.push(
				issue(
					base,
					'ordered-prefix-must-start-at-zero',
					`Ordered prefix replicate "${replicate.replicateId}" must begin at ordinal zero.`,
				),
			);
		if (interval.samplingLaw.kind !== 'iid')
			issues.push(
				issue(
					base,
					'ordered-prefix-requires-iid',
					`Ordered prefix replicate "${replicate.replicateId}" requires samplingLaw.kind "iid", got "${interval.samplingLaw.kind}".`,
				),
			);
		if (!Number.isSafeInteger(interval.count) || interval.count <= 0)
			issues.push(
				issue(
					base,
					'ordered-prefix-terminal-count-invalid',
					`Ordered prefix replicate "${replicate.replicateId}" requires a positive safe-integer terminal count.`,
				),
			);
		if (typeof interval.sequenceId !== 'string' || interval.sequenceId.length === 0)
			issues.push(
				issue(
					base,
					'ordered-prefix-sequence-required',
					`Ordered prefix replicate "${replicate.replicateId}" requires a sequence id.`,
				),
			);
	}
	for (const interval of spec.plannedIntervals) {
		if (!declaredReplicates.has(interval.replicateId))
			issues.push(
				issue(
					'$.plannedIntervals',
					'ordered-prefix-unknown-replicate',
					`Ordered prefix interval targets undeclared replicate "${interval.replicateId}".`,
				),
			);
	}
	return issues;
}

export function buildOrderedPlanMeta(spec: SamplingPlanSpec): OrderedPlanMetaByReplicate {
	const byReplicate = new Map<string, OrderedPlanReplicateMeta>();
	for (const replicate of spec.replicates) {
		const interval = spec.plannedIntervals.find(
			(candidate) => candidate.replicateId === replicate.replicateId,
		);
		if (!interval) continue;
		byReplicate.set(
			replicate.replicateId,
			freezeContract({
				sourceId: spec.sourceId,
				replicateId: replicate.replicateId,
				measurementEpoch: spec.measurementEpoch,
				sequenceId: interval.sequenceId,
				terminalCount: interval.count,
				samplingLaw: interval.samplingLaw,
			}),
		);
	}
	return byReplicate;
}

export function orderedReplicateMetaFor(
	spec: SamplingPlanSpec | undefined,
	replicateId: string,
): OrderedPlanReplicateMeta | null {
	if (!spec) return null;
	if (!spec.replicates.some((rep) => rep.replicateId === replicateId)) return null;
	const intervals = spec.plannedIntervals.filter(
		(interval) => interval.replicateId === replicateId,
	);
	if (intervals.length !== 1) return null;
	const interval = intervals[0]!;
	if (interval.firstOrdinal !== 0 || interval.samplingLaw.kind !== 'iid') return null;
	if (!Number.isSafeInteger(interval.count) || interval.count <= 0) return null;
	return {
		sourceId: spec.sourceId,
		replicateId,
		measurementEpoch: spec.measurementEpoch,
		sequenceId: interval.sequenceId,
		terminalCount: interval.count,
		samplingLaw: interval.samplingLaw,
	};
}

/**
 * A canonical ordered range starts on a 256-root block boundary and spans the
 * full block, except that the final range ending at the terminal count may be
 * shorter. Milestone counts are divisible by 256 per replicate.
 */
export function isCanonicalOrderedRange(
	firstOrdinal: number,
	count: number,
	terminalCount: number,
): boolean {
	if (!Number.isSafeInteger(terminalCount) || terminalCount <= 0) return false;
	if (!Number.isSafeInteger(firstOrdinal) || !Number.isSafeInteger(count)) return false;
	if (firstOrdinal < 0 || count <= 0) return false;
	if (firstOrdinal >= terminalCount) return false;
	if (firstOrdinal % ORDERED_PREFIX_BLOCK_SIZE !== 0) return false;
	const currentBlock = Math.min(ORDERED_PREFIX_BLOCK_SIZE, terminalCount - firstOrdinal);
	return count === currentBlock;
}

export function isOrderedMilestoneCount(count: number): boolean {
	return Number.isSafeInteger(count) && count >= 0 && count % ORDERED_PREFIX_BLOCK_SIZE === 0;
}

/**
 * Classify a reserved range against the per-replicate committed frontier and
 * block summaries. Never mutates state.
 */
export function classifyOrderedRange(input: {
	readonly existingRep: ReplicateState | undefined;
	readonly meta: OrderedPlanReplicateMeta;
	readonly reservation: {
		readonly sequenceId: string;
		readonly firstOrdinal: number;
		readonly count: number;
	};
}): OrderedRangeDisposition {
	const { existingRep, meta, reservation } = input;
	const ordered = existingRep?.ordered;
	if (ordered) {
		if (
			ordered.measurementEpoch !== meta.measurementEpoch ||
			ordered.sequenceId !== meta.sequenceId ||
			ordered.terminalCount !== meta.terminalCount
		) {
			return freezeContract({
				kind: 'reject',
				reason: 'ordered-plan-meta-mismatch',
				message: 'Committed ordered replicate metadata disagrees with the frozen sampling plan.',
			});
		}
	}
	if (reservation.sequenceId !== meta.sequenceId)
		return freezeContract({
			kind: 'reject',
			reason: 'ordered-sequence-mismatch',
			message: `Ordered reservation sequence "${reservation.sequenceId}" disagrees with planned sequence "${meta.sequenceId}".`,
		});
	if (!isCanonicalOrderedRange(reservation.firstOrdinal, reservation.count, meta.terminalCount))
		return freezeContract({
			kind: 'reject',
			reason: 'noncanonical-ordered-range',
			message: `Ordered range [${reservation.firstOrdinal}, ${reservation.firstOrdinal + reservation.count}) is not a canonical 256-root block (or final shorter block) of terminal count ${meta.terminalCount}.`,
		});
	const frontier = ordered?.nextOrdinal ?? 0;
	if (reservation.firstOrdinal > frontier)
		return freezeContract({
			kind: 'reject',
			reason: 'ordered-gap',
			message: `Ordered range starts at ${reservation.firstOrdinal} beyond committed frontier ${frontier}.`,
		});
	if (reservation.firstOrdinal === frontier) return freezeContract({ kind: 'new' });
	const exact = existingRep?.intervals.find(
		(interval) =>
			interval.firstOrdinal === reservation.firstOrdinal && interval.count === reservation.count,
	);
	if (exact) {
		if (exact.sequenceId !== reservation.sequenceId || !exact.orderedSummary)
			return freezeContract({
				kind: 'reject',
				reason: 'conflicting-duplicate-range',
				message: 'Committed ordered block metadata disagrees with the duplicate delivery.',
			});
		return freezeContract({ kind: 'duplicate', interval: exact });
	}
	return freezeContract({
		kind: 'reject',
		reason: 'overlapping-committed-range',
		message: `Ordered range [${reservation.firstOrdinal}, ${reservation.firstOrdinal + reservation.count}) overlaps committed prefix [0, ${frontier}) without matching a committed block.`,
	});
}

export function buildOrderedPrefixSummary(input: {
	readonly orderedPrefix: boolean;
	readonly spec: SamplingPlanSpec | undefined;
	readonly rep: ReplicateState | undefined;
	readonly isProvisional: boolean;
	readonly sourceId: string;
	readonly replicateId: string;
}): OrderedPrefixSummary | null {
	if (!input.orderedPrefix) return null;
	const meta = orderedReplicateMetaFor(input.spec, input.replicateId);
	if (!meta) return null;
	const ordered = input.rep?.ordered;
	if (ordered) {
		if (
			ordered.measurementEpoch !== meta.measurementEpoch ||
			ordered.sequenceId !== meta.sequenceId ||
			ordered.terminalCount !== meta.terminalCount
		)
			return null;
	}
	const nextOrdinal = ordered?.nextOrdinal ?? 0;
	return freezeContract({
		sourceId: input.sourceId,
		replicateId: input.replicateId,
		measurementEpoch: meta.measurementEpoch,
		sequenceId: meta.sequenceId,
		terminalCount: meta.terminalCount,
		committedRoots: input.rep?.roots ?? 0,
		committedMisses: input.rep?.misses ?? 0,
		committedBlocks: ordered?.blockCount ?? 0,
		nextOrdinal,
		complete: nextOrdinal === meta.terminalCount,
		isProvisional: input.isProvisional,
	});
}

export function* iterateReplicateOrderedBlocks(
	rep: ReplicateState | undefined,
): IterableIterator<OrderedBlockSummary> {
	if (!rep) return;
	for (const interval of rep.intervals) {
		if (!interval.orderedSummary) continue;
		yield freezeContract({
			sequenceId: interval.sequenceId,
			firstOrdinal: interval.firstOrdinal,
			count: interval.count,
			digestChain: interval.orderedSummary.digestChain,
			missCount: interval.orderedSummary.missCount,
			provisionalCount: interval.orderedSummary.provisionalCount,
			omittedMassBound: interval.orderedSummary.omittedMassBound,
		});
	}
}

export function orderedBlockMatchesSummary(
	block: CommittedIntervalRecord,
	summary: {
		readonly digestChain: string;
		readonly missCount: number;
		readonly provisionalCount: number;
		readonly omittedMassBound: number;
	},
): boolean {
	const stored = block.orderedSummary;
	if (!stored) return false;
	return (
		stored.digestChain === summary.digestChain &&
		stored.missCount === summary.missCount &&
		stored.provisionalCount === summary.provisionalCount &&
		stored.omittedMassBound === summary.omittedMassBound
	);
}

export function orderedReservationKey(sourceId: string, replicateId: string): string {
	return encodeCanonicalTuple([sourceId, replicateId]);
}
