/**
 * G4 · domain partition validation (leaf schema and half-open non-overlap).
 */
import {
	G4_IDENTITY_VERSION,
	encodeCanonicalTuple,
	issue,
	isFiniteNumber,
	freezeContract,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isPlainObject,
	isPositiveFinite,
	type ValidationIssue,
} from './contract';
import { createChartBoxIndex } from './chart-box-index';
import { drainSteps } from '../optics/cooperative';
import type { DomainLeaf, SupportCoverageStatus, SupportRectBounds } from './domain';
import { acceptedSnapshotKey, type AcceptedSnapshot, type ParticipantTransform } from './snapshot';
import { IMPLICIT_MATERIAL_GROUP } from './surface-address';

const CHART_KEYS = new WeakMap<DomainLeaf, string>();
const FROZEN_LEAVES = new WeakSet<object>();

/** A leaf that can never change. One that this returned is returned as it is. */
export function freezeDomainLeaf(leaf: DomainLeaf): DomainLeaf {
	if (FROZEN_LEAVES.has(leaf)) return leaf;
	const frozen = freezeContract(leaf);
	FROZEN_LEAVES.add(frozen);
	return frozen;
}

export function chartKeyOfLeaf(leaf: DomainLeaf): string {
	const known = CHART_KEYS.get(leaf);
	if (known !== undefined) return known;
	const key = encodedChartKey(leaf);
	if (FROZEN_LEAVES.has(leaf)) CHART_KEYS.set(leaf, key);
	return key;
}

function encodedChartKey(leaf: DomainLeaf): string {
	if (leaf.chart.kind === 's1-chart')
		return encodeCanonicalTuple([
			leaf.domainKey,
			leaf.occurrencePath,
			leaf.side,
			leaf.component,
			's1-chart',
			leaf.chart.chartId,
		]);
	return encodeCanonicalTuple([
		leaf.domainKey,
		leaf.occurrencePath,
		leaf.side,
		leaf.component,
		'triangle-barycentric',
		leaf.chart.activeRange,
		leaf.chart.group,
		leaf.chart.triangle,
	]);
}

function rectsOverlapHalfOpen(a: SupportRectBounds, b: SupportRectBounds): boolean {
	return a.uMin < b.uMax && b.uMin < a.uMax && a.vMin < b.vMax && b.vMin < a.vMax;
}

/**
 * Leaves found valid in all that is their own, and lists of leaves of one chart found not to overlap,
 * by the first of them. Neither can change once frozen, so neither is checked twice.
 */
const VALID_LEAVES = new WeakSet<object>();
const APART = new WeakMap<DomainLeaf, readonly DomainLeaf[]>();

const knownValid = (
	raw: unknown,
	participants: ReadonlyMap<string, ParticipantTransform>,
	seenLeafIds: Set<string>,
): DomainLeaf | null => {
	if (typeof raw !== 'object' || raw === null || !VALID_LEAVES.has(raw)) return null;
	const leaf = raw as DomainLeaf;
	if (seenLeafIds.has(leaf.leafId)) return null;
	if (participants.get(leaf.occurrencePath)?.meshRevision !== leaf.meshRevision) return null;
	seenLeafIds.add(leaf.leafId);
	return leaf;
};

function validateDomainLeaf(
	raw: unknown,
	base: string,
	participants: ReadonlyMap<string, ParticipantTransform>,
	seenLeafIds: Set<string>,
	issues: ValidationIssue[],
): DomainLeaf | null {
	if (!isPlainObject(raw)) {
		issues.push(issue(base, 'invalid-domain-leaf', 'A domain leaf must be a plain object.'));
		return null;
	}
	const startIssues = issues.length;
	if (!isNonEmptyString(raw.leafId))
		issues.push(issue(`${base}.leafId`, 'invalid-leaf-id', 'Leaf id is required.'));
	else if (seenLeafIds.has(raw.leafId))
		issues.push(issue(`${base}.leafId`, 'duplicate-leaf-id', 'Leaf ids must be unique.'));
	else seenLeafIds.add(raw.leafId);
	if (!isNonEmptyString(raw.domainKey))
		issues.push(issue(`${base}.domainKey`, 'invalid-domain-key', 'Domain key is required.'));
	if (!isNonEmptyString(raw.occurrencePath))
		issues.push(
			issue(`${base}.occurrencePath`, 'invalid-occurrence-path', 'Occurrence path is required.'),
		);
	else {
		const participant = participants.get(raw.occurrencePath);
		if (!participant)
			issues.push(
				issue(
					`${base}.occurrencePath`,
					'unknown-participant',
					'Leaf occurrence is not in snapshot.',
				),
			);
		else if (raw.meshRevision !== participant.meshRevision)
			issues.push(
				issue(
					`${base}.meshRevision`,
					'mesh-revision-mismatch',
					'Leaf mesh revision disagrees with snapshot.',
				),
			);
	}
	if (!isNonEmptyString(raw.meshRevision))
		issues.push(
			issue(`${base}.meshRevision`, 'invalid-mesh-revision', 'Mesh revision is required.'),
		);
	if (raw.side !== 'front' && raw.side !== 'back')
		issues.push(issue(`${base}.side`, 'invalid-side', 'Side must be front or back.'));
	if (!isNonEmptyString(raw.component))
		issues.push(issue(`${base}.component`, 'invalid-component', 'Component is required.'));
	const chart = raw.chart;
	if (!isPlainObject(chart)) {
		issues.push(issue(`${base}.chart`, 'missing-chart', 'Leaf chart domain is required.'));
	} else if (chart.kind === 's1-chart') {
		if (!isNonEmptyString(chart.chartId))
			issues.push(issue(`${base}.chart.chartId`, 'invalid-chart-id', 'Chart id is required.'));
	} else if (chart.kind === 'triangle-barycentric') {
		if (!isNonNegativeInteger(chart.activeRange))
			issues.push(
				issue(
					`${base}.chart.activeRange`,
					'invalid-index',
					'activeRange must be nonnegative integer.',
				),
			);
		if (!(isNonNegativeInteger(chart.group) || chart.group === IMPLICIT_MATERIAL_GROUP))
			issues.push(
				issue(
					`${base}.chart.group`,
					'invalid-material-group',
					'group must be nonnegative integer or -1.',
				),
			);
		if (!isNonNegativeInteger(chart.triangle))
			issues.push(
				issue(`${base}.chart.triangle`, 'invalid-index', 'triangle must be nonnegative integer.'),
			);
	} else {
		issues.push(issue(`${base}.chart.kind`, 'unknown-chart-kind', 'Unknown leaf chart kind.'));
	}
	const bounds = raw.bounds;
	if (!isPlainObject(bounds)) {
		issues.push(issue(`${base}.bounds`, 'missing-bounds', 'Half-open bounds are required.'));
	} else {
		for (const key of ['uMin', 'uMax', 'vMin', 'vMax'] as const)
			if (!isFiniteNumber(bounds[key]))
				issues.push(issue(`${base}.bounds.${key}`, 'invalid-bound', 'Bounds must be finite.'));
		if (isFiniteNumber(bounds.uMin) && isFiniteNumber(bounds.uMax) && !(bounds.uMax > bounds.uMin))
			issues.push(issue(`${base}.bounds`, 'empty-bounds', 'uMax must exceed uMin.'));
		if (isFiniteNumber(bounds.vMin) && isFiniteNumber(bounds.vMax) && !(bounds.vMax > bounds.vMin))
			issues.push(issue(`${base}.bounds`, 'empty-bounds', 'vMax must exceed vMin.'));
	}
	if (!isPositiveFinite(raw.geometricAreaM2))
		issues.push(
			issue(
				`${base}.geometricAreaM2`,
				'invalid-geometric-area',
				'Geometric area must be positive.',
			),
		);
	if (!isNonNegativeFinite(raw.coveredAreaM2))
		issues.push(
			issue(`${base}.coveredAreaM2`, 'invalid-covered-area', 'Covered area must be nonnegative.'),
		);
	if (
		isPositiveFinite(raw.geometricAreaM2) &&
		isNonNegativeFinite(raw.coveredAreaM2) &&
		raw.coveredAreaM2 > raw.geometricAreaM2 + 1e-9
	)
		issues.push(
			issue(
				`${base}.coveredAreaM2`,
				'covered-area-exceeds-geometric',
				'Covered area cannot exceed geometric area.',
			),
		);
	if (!isNonNegativeFinite(raw.supportErrorM2))
		issues.push(
			issue(
				`${base}.supportErrorM2`,
				'invalid-support-error',
				'Support error must be nonnegative.',
			),
		);
	if (
		isNonNegativeFinite(raw.coveredAreaM2) &&
		isNonNegativeFinite(raw.supportErrorM2) &&
		raw.supportErrorM2 > raw.coveredAreaM2 + 1e-9
	)
		issues.push(
			issue(
				`${base}.supportErrorM2`,
				'support-error-exceeds-covered',
				'Support error cannot exceed covered area.',
			),
		);
	const validStatuses: readonly SupportCoverageStatus[] = [
		'supported',
		'unavailable',
		'excluded',
		'uncertain',
	];
	if (!validStatuses.includes(raw.coverageStatus as SupportCoverageStatus))
		issues.push(
			issue(
				`${base}.coverageStatus`,
				'unknown-coverage-status',
				'Unknown support coverage status.',
			),
		);
	if (
		raw.coverageStatus === 'supported' &&
		isNonNegativeFinite(raw.coveredAreaM2) &&
		!(raw.coveredAreaM2 > 0)
	)
		issues.push(
			issue(
				`${base}.coveredAreaM2`,
				'supported-zero-area',
				'Supported leaf must have positive covered area.',
			),
		);
	return issues.length === startIssues ? (raw as unknown as DomainLeaf) : null;
}

/** Leaves handled between two pauses of a paused partition walk. */
export const DOMAIN_STEP_LEAVES = 64;

export function validateDomainPartition(
	partitionInput: unknown,
	snapshot: AcceptedSnapshot,
	path = '$',
): ValidationIssue[] {
	return drainSteps(validateDomainPartitionSteps(partitionInput, snapshot, path));
}

/** The caller must not change the partition until the last step. */
export function* validateDomainPartitionSteps(
	partitionInput: unknown,
	snapshot: AcceptedSnapshot,
	path = '$',
): Generator<void, ValidationIssue[], void> {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(partitionInput)) {
		issues.push(issue(path, 'missing-domain-partition', 'A domain partition is required.'));
		return issues;
	}
	const snapKey = acceptedSnapshotKey(snapshot);
	if (partitionInput.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	if (!isNonEmptyString(partitionInput.partitionGeneration))
		issues.push(
			issue(
				`${path}.partitionGeneration`,
				'invalid-partition-generation',
				'Partition generation is required.',
			),
		);
	if (partitionInput.snapshotKey !== snapKey)
		issues.push(
			issue(
				`${path}.snapshotKey`,
				'snapshot-key-mismatch',
				'Partition snapshot key must match accepted snapshot.',
			),
		);
	if (partitionInput.coverageRevision !== snapshot.coverage.revision)
		issues.push(
			issue(
				`${path}.coverageRevision`,
				'coverage-revision-mismatch',
				'Partition coverage revision must match snapshot.',
			),
		);
	if (partitionInput.contactRevision !== snapshot.coverage.contactRevision)
		issues.push(
			issue(
				`${path}.contactRevision`,
				'contact-revision-mismatch',
				'Partition contact revision must match snapshot.',
			),
		);
	if (!Array.isArray(partitionInput.leaves) || partitionInput.leaves.length === 0) {
		issues.push(
			issue(`${path}.leaves`, 'missing-leaves', 'Domain partition needs at least one leaf.'),
		);
		return issues;
	}
	const participants = new Map(snapshot.participants.map((p) => [p.path, p]));
	const seenLeafIds = new Set<string>();
	const byChartDomain = new Map<string, { leaf: DomainLeaf; index: number }[]>();
	const leaves: readonly unknown[] = partitionInput.leaves;
	for (let index = 0; index < leaves.length; index++) {
		if (index % DOMAIN_STEP_LEAVES === DOMAIN_STEP_LEAVES - 1) yield;
		let leaf = knownValid(leaves[index], participants, seenLeafIds);
		if (!leaf) {
			const base = `${path}.leaves[${index}]`;
			leaf = validateDomainLeaf(leaves[index], base, participants, seenLeafIds, issues);
			if (!leaf) continue;
			if (FROZEN_LEAVES.has(leaf)) VALID_LEAVES.add(leaf);
		}
		const key = chartKeyOfLeaf(leaf);
		const group = byChartDomain.get(key);
		if (group) group.push({ leaf, index });
		else byChartDomain.set(key, [{ leaf, index }]);
	}
	// A regular base puts thousands of leaves in one chart, too many to compare in pairs.
	for (const group of byChartDomain.values()) {
		yield;
		const first = group[0]!.leaf;
		const apart = APART.get(first);
		if (apart?.length === group.length && group.every(({ leaf }, i) => leaf === apart[i])) continue;
		const issuesBefore = issues.length;
		const boxes = group.map(({ leaf: { bounds } }) => ({
			minU: bounds.uMin,
			maxU: bounds.uMax,
			minV: bounds.vMin,
			maxV: bounds.vMax,
		}));
		const boxIndex = createChartBoxIndex(boxes);
		for (let k = 0; k < group.length; k++) {
			if (k % DOMAIN_STEP_LEAVES === DOMAIN_STEP_LEAVES - 1) yield;
			const { leaf, index } = group[k]!;
			for (const j of boxIndex.query(boxes[k]!)) {
				const other = group[j]!.leaf;
				if (j < k && rectsOverlapHalfOpen(other.bounds, leaf.bounds))
					issues.push(
						issue(
							`${path}.leaves[${index}]`,
							'overlapping-domain-leaves',
							`Leaf ${leaf.leafId} overlaps ${other.leafId} in half-open chart bounds.`,
						),
					);
			}
		}
		if (issues.length === issuesBefore && group.every(({ leaf }) => VALID_LEAVES.has(leaf)))
			APART.set(
				first,
				group.map(({ leaf }) => leaf),
			);
	}
	return issues;
}
