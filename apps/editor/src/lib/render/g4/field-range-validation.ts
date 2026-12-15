/**
 * G4 · field page range, root-count, retention and boundary validation.
 *
 * Complete sample ranges are compared as sorted half-open intervals per
 * source/replicate domain, including across sequences, so one ordinal cannot
 * select two sequences. Validation cost scales with the number of ranges, not
 * the number of emitted ordinals, and safe-integer endpoints are required.
 * Root counts and ranges are reconciled in both directions.
 */
import {
	issue,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isPositiveInteger,
	type ValidationIssue,
} from './contract';
import { validateBoundaryLink, type RootCountInfo } from './field-page-validation';

export function validateRanges(
	value: unknown,
	sources: ReadonlySet<string>,
	replicates: ReadonlySet<string>,
	path: string,
	issues: ValidationIssue[],
): Map<string, number> {
	const rangeTotals = new Map<string, number>();
	if (!Array.isArray(value)) {
		issues.push(issue(path, 'missing-sample-ranges', 'Complete sample ranges are required.'));
		return rangeTotals;
	}
	const intervals = new Map<string, { start: number; end: number; index: number }[]>();
	value.forEach((entry, index) => {
		const base = `${path}[${index}]`;
		if (typeof entry !== 'object' || entry === null) {
			issues.push(issue(base, 'invalid-sample-range', 'A sample range must be an object.'));
			return;
		}
		const r = entry as Record<string, unknown>;
		if (!isNonEmptyString(r.sourceId) || !sources.has(r.sourceId))
			issues.push(
				issue(`${base}.sourceId`, 'unknown-range-source', 'Sample range source is not declared.'),
			);
		if (!isNonEmptyString(r.replicateId) || !replicates.has(r.replicateId))
			issues.push(
				issue(
					`${base}.replicateId`,
					'unknown-range-replicate',
					'Sample range replicate is not declared.',
				),
			);
		if (!isNonEmptyString(r.sequenceId))
			issues.push(
				issue(`${base}.sequenceId`, 'invalid-sequence-id', 'Sample range sequence id is required.'),
			);
		if (!isNonNegativeInteger(r.firstOrdinal))
			issues.push(
				issue(
					`${base}.firstOrdinal`,
					'invalid-first-ordinal',
					'First ordinal must be a nonnegative safe integer.',
				),
			);
		if (!isPositiveInteger(r.count))
			issues.push(
				issue(`${base}.count`, 'invalid-range-count', 'Sample range count must be positive.'),
			);
		if (r.complete !== true)
			issues.push(
				issue(`${base}.complete`, 'incomplete-sample-range', 'Sample ranges must be complete.'),
			);
		if (isNonNegativeInteger(r.firstOrdinal) && isPositiveInteger(r.count)) {
			const key = JSON.stringify([r.sourceId, r.replicateId]);
			const end = r.firstOrdinal + r.count;
			if (!Number.isSafeInteger(end)) {
				issues.push(
					issue(
						`${base}.count`,
						'range-endpoint-overflow',
						'Range endpoint exceeds safe integer range.',
					),
				);
			} else {
				rangeTotals.set(key, (rangeTotals.get(key) ?? 0) + r.count);
				const sequenceKey = JSON.stringify([r.sourceId, r.replicateId]);
				const list = intervals.get(sequenceKey) ?? [];
				list.push({ start: r.firstOrdinal, end, index });
				intervals.set(sequenceKey, list);
			}
		}
	});
	for (const list of intervals.values()) {
		list.sort((a, b) => a.start - b.start || a.end - b.end);
		for (let i = 1; i < list.length; i += 1) {
			if (list[i]!.start < list[i - 1]!.end)
				issues.push(
					issue(
						`${path}[${list[i]!.index}]`,
						'overlapping-sample-range',
						'Sample ranges must not overlap within a source/replicate, including across sequences.',
					),
				);
		}
	}
	return rangeTotals;
}

export function validateRootCounts(
	value: unknown,
	rangeTotals: ReadonlyMap<string, number>,
	sources: ReadonlySet<string>,
	replicates: ReadonlySet<string>,
	path: string,
	issues: ValidationIssue[],
): Map<string, RootCountInfo> {
	const rootCounts = new Map<string, RootCountInfo>();
	if (!Array.isArray(value)) {
		issues.push(
			issue(path, 'missing-root-counts', 'Per-source/replicate root counts are required.'),
		);
		return rootCounts;
	}
	const rawByKey = new Map<string, Record<string, unknown>>();
	value.forEach((entry, index) => {
		const base = `${path}[${index}]`;
		if (typeof entry !== 'object' || entry === null) {
			issues.push(issue(base, 'invalid-root-count', 'A root count must be an object.'));
			return;
		}
		const c = entry as Record<string, unknown>;
		if (!isNonEmptyString(c.sourceId) || !sources.has(c.sourceId))
			issues.push(
				issue(`${base}.sourceId`, 'unknown-count-source', 'Root count source is not declared.'),
			);
		if (!isNonEmptyString(c.replicateId) || !replicates.has(c.replicateId))
			issues.push(
				issue(
					`${base}.replicateId`,
					'unknown-count-replicate',
					'Root count replicate is not declared.',
				),
			);
		if (!isNonNegativeInteger(c.roots))
			issues.push(
				issue(`${base}.roots`, 'invalid-root-count', 'Roots must be a nonnegative safe integer.'),
			);
		if (!isNonNegativeInteger(c.misses))
			issues.push(
				issue(`${base}.misses`, 'invalid-miss-count', 'Misses must be a nonnegative safe integer.'),
			);
		else if (isNonNegativeInteger(c.roots) && c.misses > c.roots)
			issues.push(
				issue(
					`${base}.misses`,
					'misses-exceed-roots',
					'Misses are included in the root count and cannot exceed it.',
				),
			);
		const key = JSON.stringify([c.sourceId, c.replicateId]);
		if (rawByKey.has(key))
			issues.push(
				issue(base, 'duplicate-root-count', 'Root counts must be unique per source/replicate.'),
			);
		rawByKey.set(key, c);
		rootCounts.set(key, {
			roots: isNonNegativeInteger(c.roots) ? c.roots : undefined,
			misses: isNonNegativeInteger(c.misses) ? c.misses : undefined,
		});
	});
	for (const [key, total] of rangeTotals) {
		const entry = rawByKey.get(key);
		if (!entry) {
			const [sourceId, replicateId] = JSON.parse(key) as [string, string];
			issues.push(
				issue(
					path,
					'missing-range-root-count',
					`Missing root count for ${sourceId}/${replicateId}.`,
				),
			);
		} else if (isNonNegativeInteger(entry.roots) && entry.roots !== total)
			issues.push(
				issue(
					path,
					'range-count-mismatch',
					`Root count for ${key} must equal the sum of its sample ranges.`,
				),
			);
	}
	for (const [key, entry] of rawByKey) {
		if (isNonNegativeInteger(entry.roots) && entry.roots > 0 && !rangeTotals.has(key))
			issues.push(
				issue(
					path,
					'root-count-without-range',
					'Positive root counts need complete sample ranges for the same source and replicate.',
				),
			);
	}
	return rootCounts;
}

export function validateRetentionAndBoundary(
	retentionValue: unknown,
	blockCount: number,
	boundaryValue: unknown,
	cellIds: ReadonlySet<string>,
	path: string,
	issues: ValidationIssue[],
) {
	if (typeof retentionValue !== 'object' || retentionValue === null) {
		issues.push(issue(`${path}.retention`, 'missing-retention', 'Retention metadata is required.'));
	} else {
		const retention = retentionValue as Record<string, unknown>;
		if (!['streamed', 'retained-scores', 'replay-only'].includes(String(retention.kind)))
			issues.push(
				issue(`${path}.retention.kind`, 'unknown-retention-kind', 'Unknown field retention class.'),
			);
		if (!isNonEmptyString(retention.replayManifestKey))
			issues.push(
				issue(
					`${path}.retention.replayManifestKey`,
					'invalid-replay-key',
					'A replay manifest key is required.',
				),
			);
		if (retention.logBytes !== undefined && !isNonNegativeFinite(retention.logBytes))
			issues.push(
				issue(
					`${path}.retention.logBytes`,
					'invalid-log-bytes',
					'Log bytes must be finite and nonnegative.',
				),
			);
		if (retention.kind === 'replay-only') {
			if (blockCount > 0)
				issues.push(
					issue(
						`${path}.blocks`,
						'replay-only-with-blocks',
						'A replay-only page stores no field blocks.',
					),
				);
			if (retention.logBytes !== undefined)
				issues.push(
					issue(
						`${path}.retention.logBytes`,
						'replay-only-with-log',
						'A replay-only page retains no score log.',
					),
				);
		}
	}
	if (typeof boundaryValue !== 'object' || boundaryValue === null) {
		issues.push(
			issue(`${path}.boundary`, 'missing-boundary', 'Boundary links and error flags are required.'),
		);
		return;
	}
	const boundary = boundaryValue as Record<string, unknown>;
	if (!Array.isArray(boundary.links))
		issues.push(
			issue(`${path}.boundary.links`, 'invalid-boundary-links', 'Boundary links must be a list.'),
		);
	else {
		const pairs = new Set<string>();
		boundary.links.forEach((link, index) => {
			const base = `${path}.boundary.links[${index}]`;
			validateBoundaryLink(link, base, cellIds, issues);
			if (typeof link !== 'object' || link === null) return;
			const l = link as Record<string, unknown>;
			if (typeof l.from === 'string' && typeof l.to === 'string') {
				const pair = l.from < l.to ? `${l.from}|${l.to}` : `${l.to}|${l.from}`;
				if (pairs.has(pair))
					issues.push(
						issue(base, 'duplicate-boundary-link', 'Boundary links must be unique per cell pair.'),
					);
				pairs.add(pair);
			}
		});
	}
	if (!Array.isArray(boundary.errorFlags) || !boundary.errorFlags.every(isNonEmptyString))
		issues.push(
			issue(
				`${path}.boundary.errorFlags`,
				'invalid-error-flags',
				'Boundary error flags must be nonempty strings.',
			),
		);
}
