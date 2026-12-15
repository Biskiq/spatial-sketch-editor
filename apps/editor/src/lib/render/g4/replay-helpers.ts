/**
 * G4 · replay range validation helper.
 *
 * Shared range checks stay in one place so the replay manifest and field page
 * reject the same incomplete, overlapping or undeclared ranges.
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
	const occupied = new Map<string, Set<number>>();
	ranges.forEach((raw, index) => {
		const base = `${path}[${index}]`;
		const range = raw as Record<string, unknown>;
		if (typeof range !== 'object' || range === null) {
			issues.push(issue(base, 'invalid-replay-range', 'A replay range must be an object.'));
			return;
		}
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
					'First ordinal must be a nonnegative integer.',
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
			const sequenceKey = `${String(range.sourceId)}|${String(range.replicateId)}|${String(range.sequenceId)}`;
			const ordinals = occupied.get(sequenceKey) ?? new Set<number>();
			for (
				let ordinal = range.firstOrdinal;
				ordinal < range.firstOrdinal + range.count;
				ordinal += 1
			) {
				if (ordinals.has(ordinal))
					issues.push(
						issue(
							base,
							'overlapping-replay-range',
							'Replay ranges must not overlap within a source/replicate/sequence.',
						),
					);
				ordinals.add(ordinal);
			}
			occupied.set(sequenceKey, ordinals);
		}
	});
	return issues;
}
