/**
 * G4 · sampling plan and checked half-open ordinal interval validation.
 */
import {
	G4_BRANCH_MAP_VERSION,
	G4_DIMENSION_MAP_VERSION,
	G4_IDENTITY_VERSION,
	G4_RECIPE_VERSION,
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	isPlainObject,
	isPositiveFinite,
	isPositiveInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import { SAMPLING_PURPOSES, type SamplingPurpose } from './random-coordinates';
import type { SamplingPlanSpec } from './sampling-plan';
import { validateSourceUnits } from './units';

function validateSamplingLaw(value: unknown, path: string, issues: ValidationIssue[]): void {
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-sampling-law', 'A sampling law is required.'));
		return;
	}
	if (!isNonEmptyString(value.lawKey))
		issues.push(issue(`${path}.lawKey`, 'invalid-law-key', 'Sampling law key is required.'));
	if (value.kind === 'iid') return;
	if (value.kind === 'rqmc-prefix') {
		if (!isNonEmptyString(value.scrambleKind))
			issues.push(
				issue(`${path}.scrambleKind`, 'invalid-scramble-kind', 'Scramble kind is required.'),
			);
		return;
	}
	if (value.kind === 'mixture') {
		if (
			!Array.isArray(value.componentKeys) ||
			value.componentKeys.length === 0 ||
			!value.componentKeys.every(isNonEmptyString) ||
			new Set(value.componentKeys).size !== value.componentKeys.length
		)
			issues.push(
				issue(
					`${path}.componentKeys`,
					'invalid-mixture-components',
					'Mixture law needs unique nonempty component keys.',
				),
			);
		return;
	}
	issues.push(issue(`${path}.kind`, 'unknown-sampling-law', 'Unknown sampling law kind.'));
}

export function validateCheckedOrdinalIntervals(
	intervals: unknown,
	replicateIds: ReadonlySet<string>,
	path = '$.plannedIntervals',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(intervals) || intervals.length === 0) {
		issues.push(
			issue(path, 'missing-planned-intervals', 'At least one planned interval is required.'),
		);
		return issues;
	}
	const byReplicate = new Map<string, { start: number; end: number; index: number }[]>();
	intervals.forEach((raw, index) => {
		const base = `${path}[${index}]`;
		if (!isPlainObject(raw)) {
			issues.push(issue(base, 'invalid-interval', 'Interval must be a plain object.'));
			return;
		}
		if (!isNonEmptyString(raw.replicateId) || !replicateIds.has(raw.replicateId))
			issues.push(
				issue(
					`${base}.replicateId`,
					'unknown-interval-replicate',
					'Interval replicate is not declared.',
				),
			);
		if (!isNonEmptyString(raw.sequenceId))
			issues.push(
				issue(`${base}.sequenceId`, 'invalid-sequence-id', 'Interval sequence id is required.'),
			);
		if (!isNonNegativeInteger(raw.firstOrdinal))
			issues.push(
				issue(
					`${base}.firstOrdinal`,
					'invalid-first-ordinal',
					'First ordinal must be a nonnegative safe integer.',
				),
			);
		if (!isPositiveInteger(raw.count))
			issues.push(
				issue(
					`${base}.count`,
					'invalid-interval-count',
					'Interval count must be a positive safe integer.',
				),
			);
		validateSamplingLaw(raw.samplingLaw, `${base}.samplingLaw`, issues);
		if (isNonNegativeInteger(raw.firstOrdinal) && isPositiveInteger(raw.count)) {
			const end = raw.firstOrdinal + raw.count;
			if (!Number.isSafeInteger(end)) {
				issues.push(
					issue(
						`${base}.count`,
						'interval-endpoint-overflow',
						'Interval endpoint exceeds safe integer range.',
					),
				);
			} else if (isNonEmptyString(raw.replicateId)) {
				const list = byReplicate.get(raw.replicateId) ?? [];
				list.push({ start: raw.firstOrdinal, end, index });
				byReplicate.set(raw.replicateId, list);
			}
		}
	});
	for (const list of byReplicate.values()) {
		list.sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index);
		for (let i = 1; i < list.length; i += 1) {
			if (list[i]!.start < list[i - 1]!.end)
				issues.push(
					issue(
						`${path}[${list[i]!.index}]`,
						'overlapping-ordinal-interval',
						'Planned intervals must not overlap within a replicate, including across sequences.',
					),
				);
		}
	}
	return issues;
}

export function validateSamplingPlanSpec(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-sampling-plan', 'A sampling plan is required.'));
		return issues;
	}
	if (value.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	if (value.recipeVersion !== G4_RECIPE_VERSION)
		issues.push(
			issue(`${path}.recipeVersion`, 'unsupported-recipe-version', 'Unsupported recipe version.'),
		);
	if (value.dimensionMapVersion !== G4_DIMENSION_MAP_VERSION)
		issues.push(
			issue(
				`${path}.dimensionMapVersion`,
				'unsupported-dimension-map-version',
				'Unsupported dimension map version.',
			),
		);
	if (value.branchMapVersion !== G4_BRANCH_MAP_VERSION)
		issues.push(
			issue(
				`${path}.branchMapVersion`,
				'unsupported-branch-map-version',
				'Unsupported branch map version.',
			),
		);
	for (const key of [
		'snapshotKey',
		'measurementEpoch',
		'sourceId',
		'shapeKey',
		'spectrumKey',
		'mediumKey',
		'physicalRecipeKey',
		'samplingRecipeKey',
		'pdfFamily',
		'proposalEpoch',
		'designEpoch',
	] as const)
		if (!isNonEmptyString(value[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-plan-field', `${key} must be a nonempty string.`),
			);
	for (const problem of validateSourceUnits(value.units, `${path}.units`)) issues.push(problem);
	if (!isPositiveFinite(value.baseGain))
		issues.push(
			issue(`${path}.baseGain`, 'invalid-base-gain', 'Base gain must be positive and finite.'),
		);
	if (
		!Array.isArray(value.proposalKeys) ||
		value.proposalKeys.length === 0 ||
		!value.proposalKeys.every(isNonEmptyString) ||
		new Set(value.proposalKeys).size !== value.proposalKeys.length
	)
		issues.push(
			issue(
				`${path}.proposalKeys`,
				'invalid-proposal-keys',
				'Proposal keys must be unique nonempty strings.',
			),
		);
	if (
		value.designKind !== 'per-source-complete' &&
		value.designKind !== 'global-source-mixture' &&
		value.designKind !== 'unequal-strata'
	)
		issues.push(
			issue(`${path}.designKind`, 'unknown-design-kind', 'Unknown sampling design kind.'),
		);
	if (!SAMPLING_PURPOSES.includes(value.purpose as SamplingPurpose))
		issues.push(issue(`${path}.purpose`, 'unknown-sampling-purpose', 'Unknown sampling purpose.'));
	const replicateIds = new Set<string>();
	const randomizations = new Set<string>();
	if (!Array.isArray(value.replicates) || value.replicates.length === 0) {
		issues.push(
			issue(
				`${path}.replicates`,
				'missing-replicates',
				'At least one independent replicate is required.',
			),
		);
	} else {
		value.replicates.forEach((raw, index) => {
			const base = `${path}.replicates[${index}]`;
			if (!isPlainObject(raw)) {
				issues.push(issue(base, 'invalid-replicate', 'Replicate must be a plain object.'));
				return;
			}
			if (!isNonEmptyString(raw.replicateId))
				issues.push(
					issue(`${base}.replicateId`, 'invalid-replicate-id', 'Replicate id is required.'),
				);
			else if (replicateIds.has(raw.replicateId))
				issues.push(
					issue(`${base}.replicateId`, 'duplicate-replicate-id', 'Replicate ids must be unique.'),
				);
			else replicateIds.add(raw.replicateId);
			if (!isNonEmptyString(raw.randomizationId))
				issues.push(
					issue(
						`${base}.randomizationId`,
						'missing-randomization-id',
						'Randomization id is required.',
					),
				);
			else if (randomizations.has(raw.randomizationId))
				issues.push(
					issue(
						`${base}.randomizationId`,
						'duplicate-randomization-id',
						'Replicate randomizations must be independent.',
					),
				);
			else randomizations.add(raw.randomizationId);
		});
	}
	issues.push(
		...validateCheckedOrdinalIntervals(
			value.plannedIntervals,
			replicateIds,
			`${path}.plannedIntervals`,
		),
	);
	return issues;
}

export function readSamplingPlanSpec(
	value: unknown,
	path = '$',
): ValidationResult<SamplingPlanSpec> {
	return resultOf<SamplingPlanSpec>(validateSamplingPlanSpec(value, path), value);
}
