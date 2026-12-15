/**
 * G4 · source strata and complete root ranges.
 *
 * A source stratum fixes its proposal generation, unit basis, base gain,
 * independent replicate randomization and complete root ranges. Counting
 * belongs to a committed root, not to a descendant; a complete range includes
 * misses and a zero source may consume no occupancy. Root transaction
 * contracts live in `source-root.ts` and are re-exported here.
 */
import { validateSourceUnits, type SourceUnits } from './units';
import {
	G4_IDENTITY_VERSION,
	assertValid,
	freezeContract,
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	isPositiveFinite,
	isPositiveInteger,
	resultOf,
	type G4IdentityVersion,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export {
	admitRootTransaction,
	admitRootTransactions,
	createRootTransaction,
	readRootTransaction,
	rootTransactionKey,
	sinkAdmissibleForCoupledQuery,
	validateRootAgainstSourceStratum,
	validateRootTransaction,
	type CoupledSpectralNode,
	type DescendantEvent,
	type DescendantOutcome,
	type DescendantStatus,
	type MediumStackEntry,
	type PrefixFlags,
	type RootAdmissionBatch,
	type RootAdmissionResult,
	type RootDescendant,
	type RootExclusion,
	type RootNormalizationCount,
	type RootTransaction,
	type RootTransactionStatus,
	type SinkEvent,
	type SinkEventKind,
	type SinkNormalizationStage,
	type SinkSpectral,
} from './source-root';

export type CompleteRootRange = {
	/** Replicate stream this committed range belongs to. */
	readonly replicateId: string;
	/**
	 * Optional per-interval sampling sequence identity. When omitted, the
	 * stratum's default `sequence.sequenceId` applies.
	 */
	readonly sequenceId?: string;
	/** First root ordinal, inclusive. Ordinals are stable stream positions. */
	readonly firstOrdinal: number;
	/** Number of roots in this range; misses are included in the count. */
	readonly count: number;
	readonly complete: true;
};

export type ReplicateRandomization = {
	readonly replicateId: string;
	/** Independent PRNG stream or RQMC scramble identity. */
	readonly randomizationId: string;
};

export type SourceStratum = {
	readonly identityVersion: G4IdentityVersion;
	readonly sourceId: string;
	/** Accepted scene snapshot this stratum belongs to. */
	readonly snapshotKey: string;
	readonly units: SourceUnits;
	readonly baseGain: number;
	readonly shapeKey: string;
	readonly spectrumKey: string;
	readonly mediumKey: string;
	readonly pdfFamily: string;
	readonly proposalEpoch: string;
	readonly proposalKeys: readonly string[];
	readonly sequence: {
		readonly kind: 'iid' | 'rqmc-prefix' | 'replay';
		readonly sequenceId: string;
		readonly designEpoch: string;
	};
	readonly replicates: readonly ReplicateRandomization[];
	readonly ranges: readonly CompleteRootRange[];
	readonly counts: {
		readonly planned: number;
		/** Sum of range counts; includes misses. */
		readonly completed: number;
		readonly misses: number;
	};
	readonly complete: boolean;
};

export function validateCompleteRootRange(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'invalid-root-range', 'A complete root range is required.'));
		return issues;
	}
	const range = value as Record<string, unknown>;
	if (!isNonEmptyString(range.replicateId))
		issues.push(
			issue(
				`${path}.replicateId`,
				'missing-range-replicate',
				'A committed range must identify its replicate stream.',
			),
		);
	if (range.sequenceId !== undefined && !isNonEmptyString(range.sequenceId))
		issues.push(
			issue(
				`${path}.sequenceId`,
				'invalid-range-sequence',
				'A committed range sequence id must be a nonempty string when specified.',
			),
		);
	if (!isNonNegativeInteger(range.firstOrdinal))
		issues.push(
			issue(
				`${path}.firstOrdinal`,
				'invalid-first-ordinal',
				'First ordinal must be a nonnegative safe integer.',
			),
		);
	if (!isPositiveInteger(range.count))
		issues.push(
			issue(
				`${path}.count`,
				'invalid-root-count',
				'A complete range must contain at least one root.',
			),
		);
	if (
		isNonNegativeInteger(range.firstOrdinal) &&
		isPositiveInteger(range.count) &&
		!Number.isSafeInteger(range.firstOrdinal + range.count)
	)
		issues.push(
			issue(
				`${path}.count`,
				'range-endpoint-overflow',
				'Range endpoint exceeds the safe integer range.',
			),
		);
	if (range.complete !== true)
		issues.push(
			issue(
				`${path}.complete`,
				'incomplete-range',
				'Root ranges must be complete; partial ranges are not committed.',
			),
		);
	return issues;
}

function validateStratumRanges(
	ranges: unknown,
	replicateIds: ReadonlySet<string>,
	path: string,
	issues: ValidationIssue[],
): number {
	let rangeTotal = 0;
	if (!Array.isArray(ranges)) {
		issues.push(issue(`${path}.ranges`, 'missing-ranges', 'Complete root ranges are required.'));
		return rangeTotal;
	}
	const intervals = new Map<string, { start: number; end: number; index: number }[]>();
	ranges.forEach((entry, index) => {
		const base = `${path}.ranges[${index}]`;
		if (typeof entry !== 'object' || entry === null) {
			issues.push(issue(base, 'invalid-root-range', 'A complete root range must be an object.'));
			return;
		}
		for (const problem of validateCompleteRootRange(entry, base)) issues.push(problem);
		const range = entry as Record<string, unknown>;
		if (isNonEmptyString(range.replicateId) && !replicateIds.has(range.replicateId))
			issues.push(
				issue(
					`${base}.replicateId`,
					'unknown-range-replicate',
					'Range replicate is not declared on the stratum.',
				),
			);
		if (isNonNegativeInteger(range.firstOrdinal) && isPositiveInteger(range.count)) {
			const end = range.firstOrdinal + range.count;
			if (!Number.isSafeInteger(end)) return;
			rangeTotal += range.count;
			const key = String(range.replicateId);
			const list = intervals.get(key) ?? [];
			list.push({ start: range.firstOrdinal, end, index });
			intervals.set(key, list);
		}
	});
	for (const list of intervals.values()) {
		list.sort((a, b) => a.start - b.start || a.end - b.end);
		for (let i = 1; i < list.length; i += 1) {
			if (list[i]!.start < list[i - 1]!.end)
				issues.push(
					issue(
						`${path}.ranges[${list[i]!.index}]`,
						'overlapping-root-range',
						'Root ranges must not overlap within a replicate stream.',
					),
				);
		}
	}
	return rangeTotal;
}

export function validateSourceStratum(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-source-stratum', 'A source stratum is required.'));
		return issues;
	}
	const s = value as Record<string, unknown>;
	if (s.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	if (!isNonEmptyString(s.sourceId))
		issues.push(issue(`${path}.sourceId`, 'invalid-source-id', 'Source id is required.'));
	if (!isNonEmptyString(s.snapshotKey))
		issues.push(
			issue(`${path}.snapshotKey`, 'invalid-snapshot-key', 'Source stratum snapshot is required.'),
		);
	for (const problem of validateSourceUnits(s.units, `${path}.units`)) issues.push(problem);
	if (!isPositiveFinite(s.baseGain))
		issues.push(
			issue(`${path}.baseGain`, 'invalid-base-gain', 'Base gain must be positive and finite.'),
		);
	for (const key of ['shapeKey', 'spectrumKey', 'mediumKey', 'pdfFamily', 'proposalEpoch'] as const)
		if (!isNonEmptyString(s[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-source-key', `${key} must be a nonempty string.`),
			);
	if (
		!Array.isArray(s.proposalKeys) ||
		s.proposalKeys.length === 0 ||
		!s.proposalKeys.every(isNonEmptyString)
	)
		issues.push(
			issue(
				`${path}.proposalKeys`,
				'invalid-proposal-keys',
				'At least one proposal key is required.',
			),
		);
	else if (new Set(s.proposalKeys).size !== s.proposalKeys.length)
		issues.push(
			issue(`${path}.proposalKeys`, 'duplicate-proposal-key', 'Proposal keys must be unique.'),
		);
	const sequence = s.sequence as Record<string, unknown> | undefined;
	if (typeof sequence !== 'object' || sequence === null) {
		issues.push(
			issue(`${path}.sequence`, 'missing-sequence', 'A sampling sequence identity is required.'),
		);
	} else {
		if (!['iid', 'rqmc-prefix', 'replay'].includes(String(sequence.kind)))
			issues.push(
				issue(`${path}.sequence.kind`, 'unknown-sequence-kind', 'Unknown sequence kind.'),
			);
		if (!isNonEmptyString(sequence.sequenceId))
			issues.push(
				issue(`${path}.sequence.sequenceId`, 'invalid-sequence-id', 'Sequence id is required.'),
			);
		if (!isNonEmptyString(sequence.designEpoch))
			issues.push(
				issue(`${path}.sequence.designEpoch`, 'invalid-design-epoch', 'Design epoch is required.'),
			);
	}
	const replicates = s.replicates;
	const replicateIds = new Set<string>();
	if (!Array.isArray(replicates) || replicates.length === 0) {
		issues.push(
			issue(
				`${path}.replicates`,
				'missing-replicates',
				'At least one independent replicate is required.',
			),
		);
	} else {
		const randomizationIds = new Set<string>();
		replicates.forEach((entry, index) => {
			const r = entry as Record<string, unknown>;
			const base = `${path}.replicates[${index}]`;
			if (typeof r !== 'object' || r === null) {
				issues.push(issue(base, 'invalid-replicate', 'A replicate must be an object.'));
				return;
			}
			if (!isNonEmptyString(r.replicateId))
				issues.push(
					issue(`${base}.replicateId`, 'invalid-replicate-id', 'Replicate id is required.'),
				);
			else if (replicateIds.has(r.replicateId))
				issues.push(
					issue(`${base}.replicateId`, 'duplicate-replicate-id', 'Replicate ids must be unique.'),
				);
			else replicateIds.add(r.replicateId);
			if (!isNonEmptyString(r.randomizationId))
				issues.push(
					issue(
						`${base}.randomizationId`,
						'missing-randomization-id',
						'Independent randomization id is required.',
					),
				);
			else if (randomizationIds.has(r.randomizationId))
				issues.push(
					issue(
						`${base}.randomizationId`,
						'duplicate-randomization-id',
						'Replicate randomizations must be independent.',
					),
				);
			else randomizationIds.add(r.randomizationId);
		});
	}
	const rangeTotal = validateStratumRanges(s.ranges, replicateIds, path, issues);
	const counts = s.counts as Record<string, unknown> | undefined;
	if (typeof counts !== 'object' || counts === null) {
		issues.push(issue(`${path}.counts`, 'missing-counts', 'Root counts are required.'));
	} else {
		const { planned, completed, misses } = counts;
		if (!isNonNegativeInteger(planned))
			issues.push(
				issue(
					`${path}.counts.planned`,
					'invalid-planned-count',
					'Planned roots must be a nonnegative integer.',
				),
			);
		if (!isNonNegativeInteger(completed))
			issues.push(
				issue(
					`${path}.counts.completed`,
					'invalid-completed-count',
					'Completed roots must be a nonnegative integer.',
				),
			);
		if (!isNonNegativeInteger(misses))
			issues.push(
				issue(`${path}.counts.misses`, 'invalid-misses', 'Misses must be a nonnegative integer.'),
			);
		if (isNonNegativeInteger(completed) && completed !== rangeTotal)
			issues.push(
				issue(
					`${path}.counts.completed`,
					'completed-range-mismatch',
					'Completed count must equal the sum of complete root ranges.',
				),
			);
		if (isNonNegativeInteger(planned) && isNonNegativeInteger(completed) && planned < completed)
			issues.push(
				issue(
					`${path}.counts.planned`,
					'planned-below-completed',
					'Planned roots cannot be below completed roots.',
				),
			);
		if (isNonNegativeInteger(misses) && isNonNegativeInteger(completed) && misses > completed)
			issues.push(
				issue(
					`${path}.counts.misses`,
					'misses-exceed-completed',
					'Misses cannot exceed completed roots (misses are included in that count).',
				),
			);
	}
	if (typeof s.complete !== 'boolean') {
		issues.push(issue(`${path}.complete`, 'invalid-complete-flag', 'complete must be boolean.'));
	} else if (s.complete === true && counts && counts.planned !== counts.completed) {
		issues.push(
			issue(
				`${path}.counts`,
				'complete-stratum-mismatch',
				'A complete stratum has planned equal to completed roots.',
			),
		);
	}
	return issues;
}

export function readSourceStratum(value: unknown, path = '$'): ValidationResult<SourceStratum> {
	return resultOf<SourceStratum>(validateSourceStratum(value, path), value);
}

export function createSourceStratum(value: SourceStratum): SourceStratum {
	return freezeContract(assertValid('SourceStratum', readSourceStratum(value)));
}

/** Exact memoization key; a content hit cannot drop proposal/sequence identity. */
export function sourceStratumKey(stratum: SourceStratum): string {
	return JSON.stringify([
		stratum.identityVersion,
		stratum.sourceId,
		stratum.snapshotKey,
		stratum.units,
		stratum.baseGain,
		stratum.shapeKey,
		stratum.spectrumKey,
		stratum.mediumKey,
		stratum.pdfFamily,
		stratum.proposalEpoch,
		stratum.proposalKeys,
		stratum.sequence,
		stratum.replicates,
		stratum.ranges.map((range) => ({
			replicateId: range.replicateId,
			sequenceId: range.sequenceId ?? stratum.sequence.sequenceId,
			firstOrdinal: range.firstOrdinal,
			count: range.count,
			complete: range.complete,
		})),
		stratum.counts,
		stratum.complete,
	]);
}

export type RootCount = {
	readonly sourceId: string;
	readonly replicateId: string;
	/** Total roots including misses. */
	readonly roots: number;
	readonly misses: number;
};

export function sourceStratumComplete(stratum: SourceStratum): boolean {
	return (
		stratum.complete &&
		stratum.counts.completed === stratum.counts.planned &&
		stratum.ranges.every((range) => range.complete)
	);
}
