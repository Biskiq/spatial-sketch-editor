/**
 * G4 · directed Q-exchange restriction map contract.
 *
 * An overlap map binds source and target partition generations, declared
 * per-leaf measures, directed restriction entries from source patches into
 * target cells, both-side margins, matched remainders and mismatch flags.
 * Source and target domains are separate, so equal local leaf ids in different
 * partitions do not alias. A complete map reconciles every participating row
 * and column: overlap plus explicit excluded or unresolved area must equal the
 * covered measure within its support error. A partial diagnostic map is useful
 * but cannot authorize conservative physical use.
 */
import {
	G4_IDENTITY_VERSION,
	assertValid,
	freezeContract,
	issue,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isPositiveFinite,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export type OverlapLeafMeasure = {
	readonly leafId: string;
	readonly geometricAreaM2: number;
	readonly coveredAreaM2: number;
	/** Covered area explicitly excluded from this exchange map. */
	readonly excludedAreaM2: number;
	/** Covered area whose correspondence is unresolved. */
	readonly unresolvedAreaM2: number;
	readonly supportErrorM2: number;
};

export type OverlapEntry = {
	readonly fromLeafId: string;
	readonly toLeafId: string;
	/** Computed directed overlap area from source patch into the target cell. */
	readonly overlapAreaM2: number;
	/** Conservative geometric bound for the directed pair. */
	readonly geometricBoundM2: number;
	/** Source-side uncertainty margin. */
	readonly sourceMarginM2: number;
	/** Target-side uncertainty margin. */
	readonly targetMarginM2: number;
	/** Matched remainder of the geometric bound not covered by the computed overlap. */
	readonly matchedRemainderM2: number;
	readonly mismatch: boolean;
};

export type OverlapMap = {
	readonly identityVersion: 1;
	readonly generation: string;
	readonly sourcePartitionGeneration: string;
	readonly targetPartitionGeneration: string;
	readonly sourceLeaves: readonly OverlapLeafMeasure[];
	readonly targetLeaves: readonly OverlapLeafMeasure[];
	readonly entries: readonly OverlapEntry[];
	readonly coverage: 'complete' | 'partial-diagnostic';
	readonly conservativeUse: boolean;
	readonly totalOverlapM2: number;
	readonly mismatchCount: number;
};

function validateOverlapLeaves(
	rawLeaves: unknown,
	path: string,
	issues: ValidationIssue[],
): Map<string, OverlapLeafMeasure> {
	const leafMeasures = new Map<string, OverlapLeafMeasure>();
	if (!Array.isArray(rawLeaves) || rawLeaves.length === 0) {
		issues.push(
			issue(path, 'missing-overlap-leaf-measures', 'Per-leaf overlap measures are required.'),
		);
		return leafMeasures;
	}
	rawLeaves.forEach((raw, index) => {
		const base = `${path}[${index}]`;
		if (typeof raw !== 'object' || raw === null) {
			issues.push(issue(base, 'invalid-overlap-leaf-measure', 'Leaf measure must be an object.'));
			return;
		}
		const leaf = raw as Record<string, unknown>;
		if (!isNonEmptyString(leaf.leafId))
			issues.push(issue(`${base}.leafId`, 'invalid-overlap-leaf', 'Leaf id is required.'));
		else if (leafMeasures.has(leaf.leafId))
			issues.push(issue(base, 'duplicate-overlap-leaf', 'Leaf measures must be unique.'));
		if (!isPositiveFinite(leaf.geometricAreaM2))
			issues.push(
				issue(
					`${base}.geometricAreaM2`,
					'invalid-overlap-leaf-area',
					'Geometric area must be positive and finite.',
				),
			);
		for (const key of [
			'coveredAreaM2',
			'excludedAreaM2',
			'unresolvedAreaM2',
			'supportErrorM2',
		] as const)
			if (!isNonNegativeFinite(leaf[key]))
				issues.push(
					issue(
						`${base}.${key}`,
						'invalid-overlap-leaf-area',
						`${key} must be finite and nonnegative.`,
					),
				);
		if (
			isPositiveFinite(leaf.geometricAreaM2) &&
			isNonNegativeFinite(leaf.coveredAreaM2) &&
			leaf.coveredAreaM2 > leaf.geometricAreaM2 + 1e-9
		)
			issues.push(
				issue(
					`${base}.coveredAreaM2`,
					'overlap-covered-exceeds-geometric',
					'Covered area cannot exceed geometric area.',
				),
			);
		if (
			isNonNegativeFinite(leaf.coveredAreaM2) &&
			isNonNegativeFinite(leaf.excludedAreaM2) &&
			isNonNegativeFinite(leaf.unresolvedAreaM2) &&
			isNonNegativeFinite(leaf.supportErrorM2) &&
			leaf.excludedAreaM2 + leaf.unresolvedAreaM2 > leaf.coveredAreaM2 + leaf.supportErrorM2 + 1e-9
		)
			issues.push(
				issue(
					base,
					'overlap-leaf-accounting-exceeds-covered',
					'Excluded and unresolved areas must be part of the covered measure.',
				),
			);
		if (
			isNonEmptyString(leaf.leafId) &&
			isPositiveFinite(leaf.geometricAreaM2) &&
			isNonNegativeFinite(leaf.coveredAreaM2) &&
			isNonNegativeFinite(leaf.excludedAreaM2) &&
			isNonNegativeFinite(leaf.unresolvedAreaM2) &&
			isNonNegativeFinite(leaf.supportErrorM2)
		)
			leafMeasures.set(leaf.leafId, {
				leafId: leaf.leafId,
				geometricAreaM2: leaf.geometricAreaM2,
				coveredAreaM2: leaf.coveredAreaM2,
				excludedAreaM2: leaf.excludedAreaM2,
				unresolvedAreaM2: leaf.unresolvedAreaM2,
				supportErrorM2: leaf.supportErrorM2,
			});
	});
	return leafMeasures;
}

function reconcileLeaf(
	leaf: OverlapLeafMeasure,
	mapped: number,
	path: string,
	side: 'source' | 'target',
	issues: ValidationIssue[],
) {
	const accounted = mapped + leaf.excludedAreaM2 + leaf.unresolvedAreaM2;
	if (Math.abs(accounted - leaf.coveredAreaM2) > leaf.supportErrorM2 + 1e-9)
		issues.push(
			issue(
				`${path}.${side}Leaves`,
				`overlap-${side}-conservation-mismatch`,
				`${side} leaf ${leaf.leafId} accounts for ${accounted} m² but declares ${leaf.coveredAreaM2} m² covered; add overlap, excluded or unresolved area.`,
			),
		);
}

function validateOverlapEntries(
	map: Record<string, unknown>,
	sourceLeaves: Map<string, OverlapLeafMeasure>,
	targetLeaves: Map<string, OverlapLeafMeasure>,
	path: string,
	issues: ValidationIssue[],
) {
	let total = 0;
	let mismatches = 0;
	const pairs = new Set<string>();
	const sourceTotals = new Map<string, number>();
	const targetTotals = new Map<string, number>();
	if (!Array.isArray(map.entries)) {
		issues.push(
			issue(`${path}.entries`, 'missing-overlap-entries', 'Overlap entries must be a list.'),
		);
	} else {
		map.entries.forEach((raw, index) => {
			const base = `${path}.entries[${index}]`;
			if (typeof raw !== 'object' || raw === null) {
				issues.push(issue(base, 'invalid-overlap-entry', 'Overlap entry must be an object.'));
				return;
			}
			const entry = raw as Record<string, unknown>;
			if (!isNonEmptyString(entry.fromLeafId) || !isNonEmptyString(entry.toLeafId))
				issues.push(issue(base, 'invalid-overlap-leaf', 'Overlap entry needs both leaf ids.'));
			else {
				if (!sourceLeaves.has(entry.fromLeafId))
					issues.push(
						issue(
							base,
							'unknown-overlap-source-leaf',
							`Source leaf ${entry.fromLeafId} has no declared measure.`,
						),
					);
				if (!targetLeaves.has(entry.toLeafId))
					issues.push(
						issue(
							base,
							'unknown-overlap-target-leaf',
							`Target leaf ${entry.toLeafId} has no declared measure.`,
						),
					);
				const pair = JSON.stringify([entry.fromLeafId, entry.toLeafId]);
				if (pairs.has(pair))
					issues.push(
						issue(base, 'duplicate-overlap-pair', 'Directed overlap pairs must be unique.'),
					);
				pairs.add(pair);
			}
			for (const key of [
				'overlapAreaM2',
				'geometricBoundM2',
				'sourceMarginM2',
				'targetMarginM2',
				'matchedRemainderM2',
			] as const)
				if (!isNonNegativeFinite(entry[key]))
					issues.push(
						issue(
							`${base}.${key}`,
							'invalid-overlap-value',
							`${key} must be finite and nonnegative.`,
						),
					);
			if (typeof entry.mismatch !== 'boolean')
				issues.push(
					issue(`${base}.mismatch`, 'invalid-mismatch-flag', 'Mismatch must be boolean.'),
				);
			if (
				isNonNegativeFinite(entry.overlapAreaM2) &&
				isNonNegativeFinite(entry.geometricBoundM2) &&
				isNonNegativeFinite(entry.sourceMarginM2) &&
				isNonNegativeFinite(entry.targetMarginM2) &&
				isNonNegativeFinite(entry.matchedRemainderM2)
			) {
				const combinedMargin = entry.sourceMarginM2 + entry.targetMarginM2;
				const remainderResidual = Math.abs(
					entry.overlapAreaM2 + entry.matchedRemainderM2 - entry.geometricBoundM2,
				);
				const boundResidual = Math.abs(entry.overlapAreaM2 - entry.geometricBoundM2);
				const expected = remainderResidual > combinedMargin || boundResidual > combinedMargin;
				if (typeof entry.mismatch === 'boolean' && entry.mismatch !== expected)
					issues.push(
						issue(
							`${base}.mismatch`,
							'mismatch-flag-disagrees',
							'Mismatch flag must match the reported discrepancy beyond both-side margins.',
						),
					);
				if (entry.mismatch === true) mismatches += 1;
				total += entry.overlapAreaM2;
				if (isNonEmptyString(entry.fromLeafId)) {
					sourceTotals.set(
						entry.fromLeafId,
						(sourceTotals.get(entry.fromLeafId) ?? 0) + entry.overlapAreaM2,
					);
					const sourceMeasure = sourceLeaves.get(entry.fromLeafId);
					if (
						sourceMeasure &&
						sourceTotals.get(entry.fromLeafId)! > sourceMeasure.coveredAreaM2 + 1e-9
					)
						issues.push(
							issue(
								base,
								'overlap-source-aggregate-exceeds-area',
								'Sum of directed overlap areas from one source patch cannot exceed its covered area.',
							),
						);
				}
				if (isNonEmptyString(entry.toLeafId)) {
					targetTotals.set(
						entry.toLeafId,
						(targetTotals.get(entry.toLeafId) ?? 0) + entry.overlapAreaM2,
					);
					const targetMeasure = targetLeaves.get(entry.toLeafId);
					if (
						targetMeasure &&
						targetTotals.get(entry.toLeafId)! > targetMeasure.coveredAreaM2 + 1e-9
					)
						issues.push(
							issue(
								base,
								'overlap-target-aggregate-exceeds-area',
								'Sum of directed overlap areas into one target cell cannot exceed its covered area.',
							),
						);
				}
			}
		});
	}
	return { total, mismatches, sourceTotals, targetTotals };
}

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
	for (const key of [
		'generation',
		'sourcePartitionGeneration',
		'targetPartitionGeneration',
	] as const)
		if (!isNonEmptyString(map[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-overlap-generation', `${key} must be a nonempty string.`),
			);
	const sourceLeaves = validateOverlapLeaves(map.sourceLeaves, `${path}.sourceLeaves`, issues);
	const targetLeaves = validateOverlapLeaves(map.targetLeaves, `${path}.targetLeaves`, issues);
	if (map.coverage !== 'complete' && map.coverage !== 'partial-diagnostic')
		issues.push(
			issue(
				`${path}.coverage`,
				'invalid-overlap-coverage',
				'Overlap coverage must be complete or partial-diagnostic.',
			),
		);
	if (typeof map.conservativeUse !== 'boolean')
		issues.push(
			issue(
				`${path}.conservativeUse`,
				'invalid-conservative-use',
				'conservativeUse must be boolean.',
			),
		);
	else if (map.conservativeUse === true && map.coverage !== 'complete')
		issues.push(
			issue(
				`${path}.conservativeUse`,
				'partial-overlap-conservative-use',
				'A partial diagnostic overlap map cannot authorize conservative physical use.',
			),
		);
	const { total, mismatches, sourceTotals, targetTotals } = validateOverlapEntries(
		map,
		sourceLeaves,
		targetLeaves,
		path,
		issues,
	);
	if (map.coverage === 'complete') {
		for (const leaf of sourceLeaves.values())
			reconcileLeaf(leaf, sourceTotals.get(leaf.leafId) ?? 0, path, 'source', issues);
		for (const leaf of targetLeaves.values())
			reconcileLeaf(leaf, targetTotals.get(leaf.leafId) ?? 0, path, 'target', issues);
	}
	if (map.conservativeUse === true && mismatches > 0)
		issues.push(
			issue(
				`${path}.conservativeUse`,
				'conservative-use-with-mismatch',
				'Conservative physical use requires a complete map with no mismatch entries.',
			),
		);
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
				'Total overlap must equal the sum of directed pair overlap areas.',
			),
		);
	if (!isNonNegativeInteger(map.mismatchCount))
		issues.push(
			issue(
				`${path}.mismatchCount`,
				'invalid-mismatch-count',
				'Mismatch count must be a nonnegative safe integer.',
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
