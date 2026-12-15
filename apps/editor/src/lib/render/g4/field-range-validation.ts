/**
 * G4 · field page range, root-count, retention and boundary validation.
 *
 * Complete sample ranges, root counts, retention metadata and boundary links
 * are checked with the same issue vocabulary as the field page validator.
 */
import {
	issue,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isPositiveInteger,
	type ValidationIssue,
} from './contract';
import { validateBoundaryLink } from './field-page-validation';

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
	const occupied = new Map<string, Set<number>>();
	value.forEach((entry, index) => {
		const base = `${path}[${index}]`;
		const r = entry as Record<string, unknown>;
		if (typeof r !== 'object' || r === null) {
			issues.push(issue(base, 'invalid-sample-range', 'A sample range must be an object.'));
			return;
		}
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
					'First ordinal must be a nonnegative integer.',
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
		const key = `${String(r.sourceId)}|${String(r.replicateId)}`;
		if (isNonNegativeInteger(r.firstOrdinal) && isPositiveInteger(r.count)) {
			rangeTotals.set(key, (rangeTotals.get(key) ?? 0) + r.count);
			const sequenceKey = `${key}|${String(r.sequenceId)}`;
			const ordinals = occupied.get(sequenceKey) ?? new Set<number>();
			for (let ordinal = r.firstOrdinal; ordinal < r.firstOrdinal + r.count; ordinal += 1) {
				if (ordinals.has(ordinal))
					issues.push(
						issue(
							base,
							'overlapping-sample-range',
							'Sample ranges must not overlap within a source/replicate/sequence.',
						),
					);
				ordinals.add(ordinal);
			}
			occupied.set(sequenceKey, ordinals);
		}
	});
	return rangeTotals;
}

export function validateRootCounts(
	value: unknown,
	rangeTotals: ReadonlyMap<string, number>,
	sources: ReadonlySet<string>,
	replicates: ReadonlySet<string>,
	path: string,
	issues: ValidationIssue[],
) {
	if (!Array.isArray(value)) {
		issues.push(
			issue(path, 'missing-root-counts', 'Per-source/replicate root counts are required.'),
		);
		return;
	}
	const rootCounts = new Map<string, Record<string, unknown>>();
	value.forEach((entry, index) => {
		const base = `${path}[${index}]`;
		const c = entry as Record<string, unknown>;
		if (typeof c !== 'object' || c === null) {
			issues.push(issue(base, 'invalid-root-count', 'A root count must be an object.'));
			return;
		}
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
				issue(`${base}.roots`, 'invalid-root-count', 'Roots must be a nonnegative integer.'),
			);
		if (!isNonNegativeInteger(c.misses))
			issues.push(
				issue(`${base}.misses`, 'invalid-miss-count', 'Misses must be a nonnegative integer.'),
			);
		else if (isNonNegativeInteger(c.roots) && c.misses > c.roots)
			issues.push(
				issue(
					`${base}.misses`,
					'misses-exceed-roots',
					'Misses are included in the root count and cannot exceed it.',
				),
			);
		const key = `${String(c.sourceId)}|${String(c.replicateId)}`;
		if (rootCounts.has(key))
			issues.push(
				issue(base, 'duplicate-root-count', 'Root counts must be unique per source/replicate.'),
			);
		rootCounts.set(key, c);
	});
	for (const [key, total] of rangeTotals) {
		const entry = rootCounts.get(key);
		if (!entry) {
			const [sourceId, replicateId] = key.split('|');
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
}

export function validateRetentionAndBoundary(
	retentionValue: unknown,
	blockCount: number,
	boundaryValue: unknown,
	cellIds: ReadonlySet<string>,
	path: string,
	issues: ValidationIssue[],
) {
	const retention = retentionValue as Record<string, unknown> | undefined;
	if (typeof retention !== 'object' || retention === null) {
		issues.push(issue(`${path}.retention`, 'missing-retention', 'Retention metadata is required.'));
	} else {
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
	const boundary = boundaryValue as Record<string, unknown> | undefined;
	if (typeof boundary !== 'object' || boundary === null) {
		issues.push(
			issue(`${path}.boundary`, 'missing-boundary', 'Boundary links and error flags are required.'),
		);
		return;
	}
	if (!Array.isArray(boundary.links))
		issues.push(
			issue(`${path}.boundary.links`, 'invalid-boundary-links', 'Boundary links must be a list.'),
		);
	else {
		const pairs = new Set<string>();
		boundary.links.forEach((link, index) => {
			const base = `${path}.boundary.links[${index}]`;
			validateBoundaryLink(link, base, cellIds, issues);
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
