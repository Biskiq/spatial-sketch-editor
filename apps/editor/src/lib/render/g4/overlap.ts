/**
 * G4 · Q-exchange overlap map contract.
 *
 * An overlap map binds one generation and partition generation to symmetric
 * leaf-pair overlaps, conservative geometric bounds, margins and mismatch
 * flags. Totals and mismatch counts are validated against the entries.
 */
import {
	G4_IDENTITY_VERSION,
	assertValid,
	freezeContract,
	issue,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export type OverlapEntry = {
	readonly fromLeafId: string;
	readonly toLeafId: string;
	/** Computed overlap area between the two cells. */
	readonly overlapAreaM2: number;
	/** Conservative geometric bound for the pair. */
	readonly geometricBoundM2: number;
	/** Area uncertainty/margin; a discrepancy beyond it is a mismatch. */
	readonly marginM2: number;
	readonly mismatch: boolean;
};

export type OverlapMap = {
	readonly identityVersion: 1;
	readonly generation: string;
	readonly partitionGeneration: string;
	readonly entries: readonly OverlapEntry[];
	readonly totalOverlapM2: number;
	readonly mismatchCount: number;
};

export function validateOverlapMap(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-overlap-map', 'An overlap map is required.'));
		return issues;
	}
	const map = value as Record<string, unknown>;
	if (map.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	if (!isNonEmptyString(map.generation))
		issues.push(
			issue(
				`${path}.generation`,
				'invalid-overlap-generation',
				'Overlap map generation is required.',
			),
		);
	if (!isNonEmptyString(map.partitionGeneration))
		issues.push(
			issue(
				`${path}.partitionGeneration`,
				'invalid-partition-generation',
				'Partition generation is required.',
			),
		);
	let total = 0;
	let mismatches = 0;
	const pairs = new Set<string>();
	if (!Array.isArray(map.entries)) {
		issues.push(
			issue(`${path}.entries`, 'missing-overlap-entries', 'Overlap entries must be a list.'),
		);
	} else {
		map.entries.forEach((raw, index) => {
			const base = `${path}.entries[${index}]`;
			const entry = raw as Record<string, unknown>;
			if (typeof entry !== 'object' || entry === null) {
				issues.push(issue(base, 'invalid-overlap-entry', 'Overlap entry must be an object.'));
				return;
			}
			if (!isNonEmptyString(entry.fromLeafId) || !isNonEmptyString(entry.toLeafId))
				issues.push(issue(base, 'invalid-overlap-leaf', 'Overlap entry needs both leaf ids.'));
			else {
				if (entry.fromLeafId === entry.toLeafId)
					issues.push(
						issue(base, 'self-overlap', 'An exchange overlap pair needs two different leaves.'),
					);
				const pair =
					entry.fromLeafId < entry.toLeafId
						? `${entry.fromLeafId}|${entry.toLeafId}`
						: `${entry.toLeafId}|${entry.fromLeafId}`;
				if (pairs.has(pair))
					issues.push(issue(base, 'duplicate-overlap-pair', 'Overlap pairs must be unique.'));
				pairs.add(pair);
			}
			if (!isNonNegativeFinite(entry.overlapAreaM2))
				issues.push(
					issue(
						`${base}.overlapAreaM2`,
						'invalid-overlap-area',
						'Overlap area must be finite and nonnegative.',
					),
				);
			if (!isNonNegativeFinite(entry.geometricBoundM2))
				issues.push(
					issue(
						`${base}.geometricBoundM2`,
						'invalid-overlap-bound',
						'Geometric bound must be finite and nonnegative.',
					),
				);
			if (!isNonNegativeFinite(entry.marginM2))
				issues.push(
					issue(
						`${base}.marginM2`,
						'invalid-overlap-margin',
						'Area margin must be finite and nonnegative.',
					),
				);
			if (typeof entry.mismatch !== 'boolean')
				issues.push(
					issue(`${base}.mismatch`, 'invalid-mismatch-flag', 'Mismatch must be boolean.'),
				);
			if (
				isNonNegativeFinite(entry.overlapAreaM2) &&
				isNonNegativeFinite(entry.geometricBoundM2) &&
				isNonNegativeFinite(entry.marginM2)
			) {
				const expected =
					Math.abs(entry.overlapAreaM2 - entry.geometricBoundM2) > entry.marginM2 + 1e-12;
				if (typeof entry.mismatch === 'boolean' && entry.mismatch !== expected)
					issues.push(
						issue(
							`${base}.mismatch`,
							'mismatch-flag-disagrees',
							'Mismatch flag must match the reported discrepancy and margin.',
						),
					);
				if (entry.mismatch === true) mismatches += 1;
				total += entry.overlapAreaM2;
			}
		});
	}
	if (!isNonNegativeFinite(map.totalOverlapM2))
		issues.push(
			issue(
				`${path}.totalOverlapM2`,
				'invalid-overlap-total',
				'Total overlap area must be finite and nonnegative.',
			),
		);
	else if (Math.abs(map.totalOverlapM2 - total) > 1e-9)
		issues.push(
			issue(
				`${path}.totalOverlapM2`,
				'overlap-total-mismatch',
				'Total overlap must equal the sum of pair overlap areas.',
			),
		);
	if (!isNonNegativeInteger(map.mismatchCount))
		issues.push(
			issue(
				`${path}.mismatchCount`,
				'invalid-mismatch-count',
				'Mismatch count must be a nonnegative integer.',
			),
		);
	else if (map.mismatchCount !== mismatches)
		issues.push(
			issue(
				`${path}.mismatchCount`,
				'mismatch-count-disagrees',
				'Mismatch count must equal the number of flagged entries.',
			),
		);
	return issues;
}

export function readOverlapMap(value: unknown, path = '$'): ValidationResult<OverlapMap> {
	return resultOf<OverlapMap>(validateOverlapMap(value, path), value);
}

export function createOverlapMap(value: OverlapMap): OverlapMap {
	return freezeContract(assertValid('OverlapMap', readOverlapMap(value)));
}
