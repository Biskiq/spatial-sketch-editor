/**
 * G4 · replay range validation helper.
 *
 * Shared range checks stay in one place so the replay manifest and field page
 * reject the same incomplete, overlapping or undeclared ranges. Intervals are
 * sorted half-open ranges; work scales with ranges, not emitted roots.
 */
import {
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	isPositiveInteger,
	type ValidationIssue,
} from './contract';

export type ReadRangeInput = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly sequenceId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly complete: true;
};

export function validateReadRanges(
	ranges: readonly unknown[],
	sources: ReadonlySet<string>,
	replicates: ReadonlySet<string>,
	path = '$.ranges',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const intervals = new Map<string, { start: number; end: number; index: number }[]>();
	ranges.forEach((raw, index) => {
		const base = `${path}[${index}]`;
		if (typeof raw !== 'object' || raw === null) {
			issues.push(issue(base, 'invalid-replay-range', 'A replay range must be an object.'));
			return;
		}
		const range = raw as Record<string, unknown>;
		if (!isNonEmptyString(range.sourceId) || !sources.has(range.sourceId))
			issues.push(
				issue(`${base}.sourceId`, 'unknown-range-source', 'Replay range source is not declared.'),
			);
		if (!isNonEmptyString(range.replicateId) || !replicates.has(range.replicateId))
			issues.push(
				issue(
					`${base}.replicateId`,
					'unknown-range-replicate',
					'Replay range replicate is not declared.',
				),
			);
		if (!isNonEmptyString(range.sequenceId))
			issues.push(
				issue(`${base}.sequenceId`, 'invalid-sequence-id', 'Replay range sequence id is required.'),
			);
		if (!isNonNegativeInteger(range.firstOrdinal))
			issues.push(
				issue(
					`${base}.firstOrdinal`,
					'invalid-first-ordinal',
					'First ordinal must be a nonnegative safe integer.',
				),
			);
		if (!isPositiveInteger(range.count))
			issues.push(
				issue(`${base}.count`, 'invalid-range-count', 'Replay range count must be positive.'),
			);
		if (range.complete !== true)
			issues.push(
				issue(
					`${base}.complete`,
					'incomplete-replay-range',
					'Replay ranges must be complete; partial roots are not replayed as committed ranges.',
				),
			);
		if (isNonNegativeInteger(range.firstOrdinal) && isPositiveInteger(range.count)) {
			const end = range.firstOrdinal + range.count;
			if (!Number.isSafeInteger(end)) {
				issues.push(
					issue(
						`${base}.count`,
						'range-endpoint-overflow',
						'Range endpoint exceeds safe integer range.',
					),
				);
				return;
			}
			// A root ordinal belongs to one sequence. Overlap across sequences is
			// ambiguous even when each sequence is internally disjoint.
			const sequenceKey = JSON.stringify([range.sourceId, range.replicateId]);
			const list = intervals.get(sequenceKey) ?? [];
			list.push({ start: range.firstOrdinal, end, index });
			intervals.set(sequenceKey, list);
		}
	});
	for (const list of intervals.values()) {
		list.sort((a, b) => a.start - b.start || a.end - b.end);
		for (let i = 1; i < list.length; i += 1) {
			if (list[i]!.start < list[i - 1]!.end)
				issues.push(
					issue(
						`${path}[${list[i]!.index}]`,
						'overlapping-replay-range',
						'Replay ranges must not overlap within a source/replicate, including across sequences.',
					),
				);
		}
	}
	return issues;
}
