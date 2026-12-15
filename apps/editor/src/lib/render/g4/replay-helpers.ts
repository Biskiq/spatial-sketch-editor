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

export type DrawPlanReplayInput = {
	readonly snapshotKey: string;
	readonly sourceIds: readonly string[];
	readonly random: {
		readonly designEpoch: string;
		readonly replicates: readonly {
			readonly replicateId: string;
			readonly randomizationId: string;
		}[];
	};
	readonly ranges: readonly ReadRangeInput[];
};

export type DrawPlanStratumInput = {
	readonly sourceId: string;
	readonly snapshotKey: string;
	readonly sequence: { readonly sequenceId: string; readonly designEpoch: string };
	readonly replicates: readonly {
		readonly replicateId: string;
		readonly randomizationId: string;
	}[];
	readonly ranges: readonly {
		readonly replicateId: string;
		readonly sequenceId?: string;
		readonly firstOrdinal: number;
		readonly count: number;
	}[];
};

/**
 * Verify that a replay manifest and a source stratum consume the exact same
 * committed draw plan (snapshot, design epoch, replicate randomizations, and
 * per-interval sequence assignments).
 */
export function validateReplayStratumAgreement(
	manifest: DrawPlanReplayInput,
	stratum: DrawPlanStratumInput,
	path = '$',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (manifest.snapshotKey !== stratum.snapshotKey)
		issues.push(
			issue(
				`${path}.snapshotKey`,
				'draw-plan-snapshot-mismatch',
				'Replay manifest and source stratum must bind the same snapshot.',
			),
		);
	if (!manifest.sourceIds.includes(stratum.sourceId))
		issues.push(
			issue(
				`${path}.sourceId`,
				'draw-plan-source-missing',
				'Source stratum source is absent from the replay manifest.',
			),
		);
	if (manifest.random.designEpoch !== stratum.sequence.designEpoch)
		issues.push(
			issue(
				`${path}.designEpoch`,
				'draw-plan-design-mismatch',
				'Replay manifest and source stratum must share one design epoch.',
			),
		);
	const manifestReplicates = new Map(
		manifest.random.replicates.map((entry) => [entry.replicateId, entry.randomizationId]),
	);
	for (const rep of stratum.replicates) {
		const expected = manifestReplicates.get(rep.replicateId);
		if (expected === undefined)
			issues.push(
				issue(
					`${path}.replicates`,
					'draw-plan-replicate-missing',
					`Replicate ${rep.replicateId} is missing from the replay manifest.`,
				),
			);
		else if (expected !== rep.randomizationId)
			issues.push(
				issue(
					`${path}.replicates`,
					'draw-plan-randomization-mismatch',
					`Replicate ${rep.replicateId} randomization differs between replay and stratum.`,
				),
			);
	}
	const manifestRanges = manifest.ranges
		.filter((range) => range.sourceId === stratum.sourceId)
		.map((range) =>
			JSON.stringify([range.replicateId, range.sequenceId, range.firstOrdinal, range.count]),
		)
		.sort();
	const stratumRanges = stratum.ranges
		.map((range) =>
			JSON.stringify([
				range.replicateId,
				range.sequenceId ?? stratum.sequence.sequenceId,
				range.firstOrdinal,
				range.count,
			]),
		)
		.sort();
	if (
		manifestRanges.length !== stratumRanges.length ||
		manifestRanges.some((entry, idx) => entry !== stratumRanges[idx])
	)
		issues.push(
			issue(
				`${path}.ranges`,
				'draw-plan-range-sequence-mismatch',
				'Replay manifest and source stratum committed intervals/sequences must match identically.',
			),
		);
	return issues;
}
