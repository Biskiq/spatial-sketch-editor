/**
 * G4 · sampling plan, spectral sampling design and checked half-open ordinal interval validation.
 */
import {
	G4_BRANCH_MAP_VERSION,
	G4_DIMENSION_MAP_VERSION,
	G4_IDENTITY_VERSION,
	G4_RECIPE_VERSION,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeInteger,
	isPlainObject,
	isPositiveFinite,
	isPositiveInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import {
	SAMPLING_PURPOSES,
	validateProposalOrigin,
	type SamplingPurpose,
} from './random-coordinates';
import type { SamplingPlanSpec } from './sampling-plan';
import {
	G4_SPECTRAL_MAX_NM,
	G4_SPECTRAL_MIN_NM,
	validateSourceUnits,
	type SpectralModel,
} from './units';
import { validateSpectralBundleSpec } from './wavelength-lanes';

const add = (issues: ValidationIssue[], path: string, code: string, message: string): void => {
	issues.push(issue(path, code, message));
};

function validateSamplingLaw(value: unknown, path: string, issues: ValidationIssue[]): void {
	if (!isPlainObject(value)) {
		add(issues, path, 'missing-sampling-law', 'A sampling law is required.');
		return;
	}
	if (!isNonEmptyString(value.lawKey))
		add(issues, `${path}.lawKey`, 'invalid-law-key', 'Sampling law key is required.');
	if (value.kind === 'iid') return;
	if (value.kind === 'rqmc-prefix') {
		if (!isNonEmptyString(value.scrambleKind))
			add(issues, `${path}.scrambleKind`, 'invalid-scramble-kind', 'Scramble kind is required.');
		return;
	}
	if (value.kind === 'mixture') {
		if (
			!Array.isArray(value.componentKeys) ||
			value.componentKeys.length === 0 ||
			!value.componentKeys.every(isNonEmptyString) ||
			new Set(value.componentKeys).size !== value.componentKeys.length
		)
			add(
				issues,
				`${path}.componentKeys`,
				'invalid-mixture-components',
				'Mixture law needs unique nonempty component keys.',
			);
		return;
	}
	add(issues, `${path}.kind`, 'unknown-sampling-law', 'Unknown sampling law kind.');
}

function validateNmRange(
	minNm: unknown,
	maxNm: unknown,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!isFiniteNumber(minNm) || minNm < G4_SPECTRAL_MIN_NM || minNm > G4_SPECTRAL_MAX_NM)
		add(issues, `${path}.minNm`, 'invalid-wavelength-range', 'minNm must lie in 380–780 nm.');
	if (!isFiniteNumber(maxNm) || maxNm < G4_SPECTRAL_MIN_NM || maxNm > G4_SPECTRAL_MAX_NM)
		add(issues, `${path}.maxNm`, 'invalid-wavelength-range', 'maxNm must lie in 380–780 nm.');
	if (isFiniteNumber(minNm) && isFiniteNumber(maxNm) && minNm > maxNm)
		add(issues, path, 'inverted-wavelength-range', 'minNm must not exceed maxNm.');
}

function validateSelectedStratumSpec(
	value: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!isNonNegativeInteger(value.expectedLane))
		add(
			issues,
			`${path}.expectedLane`,
			'invalid-expected-lane',
			'expectedLane must be nonnegative integer.',
		);
	if (!Array.isArray(value.strata) || value.strata.length === 0) {
		add(issues, `${path}.strata`, 'missing-strata', 'selected-stratum requires declared strata.');
		return;
	}
	const seen = new Set<string>();
	let probSum = 0;
	value.strata.forEach((raw, idx) => {
		const base = `${path}.strata[${idx}]`;
		if (!isPlainObject(raw)) {
			add(issues, base, 'invalid-stratum', 'Stratum must be a plain object.');
			return;
		}
		if (!isNonEmptyString(raw.stratumId))
			add(issues, `${base}.stratumId`, 'invalid-stratum-id', 'stratumId is required.');
		else if (seen.has(raw.stratumId))
			add(issues, `${base}.stratumId`, 'duplicate-stratum-id', 'Stratum ids must be unique.');
		else seen.add(raw.stratumId);
		if (!isPositiveFinite(raw.selectionProbability) || raw.selectionProbability > 1)
			add(
				issues,
				`${base}.selectionProbability`,
				'invalid-selection-probability',
				'Probability must be in (0, 1].',
			);
		else probSum += raw.selectionProbability;
		validateNmRange(raw.minNm, raw.maxNm, base, issues);
	});
	if (Math.abs(probSum - 1) > 1e-9)
		add(
			issues,
			`${path}.strata`,
			'stratum-probabilities-not-normalized',
			`selected-stratum probabilities must sum to 1 (got ${probSum}).`,
		);
}

function validateStratifiedBundleSpec(
	value: Record<string, unknown>,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!Array.isArray(value.strata) || value.strata.length === 0) {
		add(issues, `${path}.strata`, 'missing-strata', 'complete-stratified-bundle requires strata.');
		return;
	}
	const seenIds = new Set<string>();
	const seenLanes = new Set<number>();
	value.strata.forEach((raw, idx) => {
		const base = `${path}.strata[${idx}]`;
		if (!isPlainObject(raw)) {
			add(issues, base, 'invalid-stratum', 'Stratum must be a plain object.');
			return;
		}
		if (!isNonEmptyString(raw.stratumId))
			add(issues, `${base}.stratumId`, 'invalid-stratum-id', 'stratumId is required.');
		else if (seenIds.has(raw.stratumId))
			add(issues, `${base}.stratumId`, 'duplicate-stratum-id', 'Stratum ids must be unique.');
		else seenIds.add(raw.stratumId);
		if (!isPositiveInteger(raw.sampleCount))
			add(
				issues,
				`${base}.sampleCount`,
				'invalid-sample-count',
				'sampleCount must be positive integer.',
			);
		if (!isPositiveFinite(raw.selectionProbability) || raw.selectionProbability > 1)
			add(
				issues,
				`${base}.selectionProbability`,
				'invalid-selection-probability',
				'Probability must be in (0, 1].',
			);
		validateNmRange(raw.minNm, raw.maxNm, base, issues);
		if (!Array.isArray(raw.expectedLanes) || !raw.expectedLanes.every(isNonNegativeInteger)) {
			add(
				issues,
				`${base}.expectedLanes`,
				'invalid-expected-lanes',
				'expectedLanes must be nonnegative integers.',
			);
		} else {
			if (isPositiveInteger(raw.sampleCount) && raw.expectedLanes.length !== raw.sampleCount)
				add(
					issues,
					`${base}.expectedLanes`,
					'expected-lanes-count-mismatch',
					'expectedLanes length must equal sampleCount.',
				);
			for (const lane of raw.expectedLanes) {
				if (seenLanes.has(lane))
					add(
						issues,
						`${base}.expectedLanes`,
						'duplicate-expected-lane',
						`Lane ${lane} is assigned more than once across strata.`,
					);
				seenLanes.add(lane);
			}
		}
	});
}

function validateDiscreteQuadratureSpec(
	value: Record<string, unknown>,
	spectral: SpectralModel,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!isNonEmptyString(value.quadratureId))
		add(issues, `${path}.quadratureId`, 'invalid-quadrature-id', 'quadratureId is required.');
	if (!Array.isArray(value.nodes) || value.nodes.length === 0) {
		add(
			issues,
			`${path}.nodes`,
			'missing-quadrature-nodes',
			'At least one quadrature node is required.',
		);
		return;
	}
	if (spectral.kind === 'monochromatic' && value.nodes.length !== 1)
		add(
			issues,
			`${path}.nodes`,
			'monochromatic-node-count',
			'Monochromatic quadrature expects one node.',
		);
	const seenKeys = new Set<string>();
	value.nodes.forEach((raw, idx) => {
		const base = `${path}.nodes[${idx}]`;
		if (!isPlainObject(raw)) {
			add(issues, base, 'invalid-quadrature-node', 'Quadrature node must be a plain object.');
			return;
		}
		if (!isNonEmptyString(raw.nodeKey))
			add(issues, `${base}.nodeKey`, 'invalid-node-key', 'nodeKey is required.');
		else if (seenKeys.has(raw.nodeKey))
			add(issues, `${base}.nodeKey`, 'duplicate-node-key', 'Quadrature nodeKeys must be unique.');
		else seenKeys.add(raw.nodeKey);
		if (
			!isFiniteNumber(raw.wavelengthNm) ||
			raw.wavelengthNm < G4_SPECTRAL_MIN_NM ||
			raw.wavelengthNm > G4_SPECTRAL_MAX_NM
		)
			add(
				issues,
				`${base}.wavelengthNm`,
				'invalid-wavelength',
				'Node wavelength must lie in 380–780 nm.',
			);
		else if (spectral.kind === 'monochromatic' && raw.wavelengthNm !== spectral.wavelengthNm)
			add(
				issues,
				`${base}.wavelengthNm`,
				'monochromatic-wavelength-mismatch',
				'Node must match monochromatic wavelength.',
			);
		if (!isPositiveFinite(raw.nodeWeight))
			add(
				issues,
				`${base}.nodeWeight`,
				'invalid-node-weight',
				'nodeWeight must be positive and finite.',
			);
		if (!isPositiveFinite(raw.selectionProbability) || raw.selectionProbability > 1)
			add(
				issues,
				`${base}.selectionProbability`,
				'invalid-selection-probability',
				'Probability must be in (0, 1].',
			);
		if (raw.expectedLane !== undefined && !isNonNegativeInteger(raw.expectedLane))
			add(
				issues,
				`${base}.expectedLane`,
				'invalid-expected-lane',
				'expectedLane must be nonnegative integer.',
			);
	});
}

function validateSpectralSamplingSpec(
	value: unknown,
	spectral: SpectralModel | undefined,
	path: string,
	issues: ValidationIssue[],
): void {
	if (!spectral) return;
	if (spectral.kind === 'rgb') {
		if (value !== undefined)
			add(
				issues,
				path,
				'unexpected-spectral-sampling',
				'RGB plan must not declare spectralSampling.',
			);
		return;
	}
	if (!isPlainObject(value)) {
		add(
			issues,
			path,
			'missing-spectral-sampling',
			'Spectral plan must declare expected spectralSampling.',
		);
		return;
	}
	const isSharedNodes =
		spectral.kind === 'coupled-spectral' && spectral.quadrature === 'shared-nodes';
	const isCoupledLanes =
		spectral.kind === 'coupled-spectral' && spectral.quadrature === 'coupled-lanes';
	if (isSharedNodes && value.kind !== 'discrete-shared-quadrature') {
		add(
			issues,
			`${path}.kind`,
			'incompatible-quadrature-sampling',
			'shared-nodes requires discrete-shared-quadrature.',
		);
		return;
	}
	if (isCoupledLanes && value.kind === 'discrete-shared-quadrature') {
		add(
			issues,
			`${path}.kind`,
			'incompatible-quadrature-sampling',
			'coupled-lanes forbids discrete-shared-quadrature.',
		);
		return;
	}
	if (
		spectral.kind === 'monochromatic' &&
		value.kind !== 'full-domain-sampling' &&
		value.kind !== 'discrete-shared-quadrature'
	) {
		add(
			issues,
			`${path}.kind`,
			'incompatible-monochromatic-sampling',
			'Monochromatic requires full-domain or discrete quadrature.',
		);
		return;
	}
	if (value.kind === 'full-domain-sampling') {
		validateNmRange(value.minNm, value.maxNm, path, issues);
		if (!isNonNegativeInteger(value.expectedLane))
			add(
				issues,
				`${path}.expectedLane`,
				'invalid-expected-lane',
				'expectedLane must be nonnegative integer.',
			);
		if (
			spectral.kind === 'monochromatic' &&
			(value.minNm !== spectral.wavelengthNm || value.maxNm !== spectral.wavelengthNm)
		)
			add(
				issues,
				path,
				'monochromatic-range-mismatch',
				'Monochromatic range must equal spectral.wavelengthNm.',
			);
		return;
	}
	if (value.kind === 'hero-wavelength-bundle') {
		validateSpectralBundleSpec(value, path, issues);
		return;
	}
	if (value.kind === 'selected-stratum') {
		validateSelectedStratumSpec(value, path, issues);
		return;
	}
	if (value.kind === 'complete-stratified-bundle') {
		validateStratifiedBundleSpec(value, path, issues);
		return;
	}
	if (value.kind === 'discrete-shared-quadrature') {
		validateDiscreteQuadratureSpec(value, spectral, path, issues);
		return;
	}
	add(issues, `${path}.kind`, 'unknown-spectral-sampling', 'Unknown spectralSampling kind.');
}

export function validateCheckedOrdinalIntervals(
	intervals: unknown,
	replicateIds: ReadonlySet<string>,
	path = '$.plannedIntervals',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(intervals) || intervals.length === 0) {
		add(issues, path, 'missing-planned-intervals', 'At least one planned interval is required.');
		return issues;
	}
	const byReplicate = new Map<string, { start: number; end: number; index: number }[]>();
	intervals.forEach((raw, index) => {
		const base = `${path}[${index}]`;
		if (!isPlainObject(raw)) {
			add(issues, base, 'invalid-interval', 'Interval must be a plain object.');
			return;
		}
		if (!isNonEmptyString(raw.replicateId) || !replicateIds.has(raw.replicateId))
			add(
				issues,
				`${base}.replicateId`,
				'unknown-interval-replicate',
				'Interval replicate is not declared.',
			);
		if (!isNonEmptyString(raw.sequenceId))
			add(issues, `${base}.sequenceId`, 'invalid-sequence-id', 'Interval sequence id is required.');
		if (!isNonNegativeInteger(raw.firstOrdinal))
			add(
				issues,
				`${base}.firstOrdinal`,
				'invalid-first-ordinal',
				'First ordinal must be nonnegative safe integer.',
			);
		if (!isPositiveInteger(raw.count))
			add(
				issues,
				`${base}.count`,
				'invalid-interval-count',
				'Interval count must be positive safe integer.',
			);
		validateSamplingLaw(raw.samplingLaw, `${base}.samplingLaw`, issues);
		if (isNonNegativeInteger(raw.firstOrdinal) && isPositiveInteger(raw.count)) {
			const end = raw.firstOrdinal + raw.count;
			if (!Number.isSafeInteger(end)) {
				add(
					issues,
					`${base}.count`,
					'interval-endpoint-overflow',
					'Interval endpoint exceeds safe integer range.',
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
				add(
					issues,
					`${path}[${list[i]!.index}]`,
					'overlapping-ordinal-interval',
					'Planned intervals must not overlap within a replicate, including across sequences.',
				);
		}
	}
	return issues;
}

export function validateSamplingPlanSpec(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		add(issues, path, 'missing-sampling-plan', 'A sampling plan is required.');
		return issues;
	}
	if (value.identityVersion !== G4_IDENTITY_VERSION)
		add(
			issues,
			`${path}.identityVersion`,
			'unsupported-identity-version',
			'Unsupported identity version.',
		);
	if (value.recipeVersion !== G4_RECIPE_VERSION)
		add(
			issues,
			`${path}.recipeVersion`,
			'unsupported-recipe-version',
			'Unsupported recipe version.',
		);
	if (value.dimensionMapVersion !== G4_DIMENSION_MAP_VERSION)
		add(
			issues,
			`${path}.dimensionMapVersion`,
			'unsupported-dimension-map-version',
			'Unsupported dimension map version.',
		);
	if (value.branchMapVersion !== G4_BRANCH_MAP_VERSION)
		add(
			issues,
			`${path}.branchMapVersion`,
			'unsupported-branch-map-version',
			'Unsupported branch map version.',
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
			add(issues, `${path}.${key}`, 'invalid-plan-field', `${key} must be a nonempty string.`);
	const unitIssues = validateSourceUnits(value.units, `${path}.units`);
	issues.push(...unitIssues);
	if (unitIssues.length === 0 && isPlainObject(value.units))
		validateSpectralSamplingSpec(
			value.spectralSampling,
			value.units.spectral as SpectralModel,
			`${path}.spectralSampling`,
			issues,
		);
	if (!isPositiveFinite(value.baseGain))
		add(issues, `${path}.baseGain`, 'invalid-base-gain', 'Base gain must be positive and finite.');
	if (
		!Array.isArray(value.proposalKeys) ||
		value.proposalKeys.length === 0 ||
		!value.proposalKeys.every(isNonEmptyString) ||
		new Set(value.proposalKeys).size !== value.proposalKeys.length
	)
		add(
			issues,
			`${path}.proposalKeys`,
			'invalid-proposal-keys',
			'Proposal keys must be unique nonempty strings.',
		);
	if (
		value.designKind !== 'per-source-complete' &&
		value.designKind !== 'global-source-mixture' &&
		value.designKind !== 'unequal-strata'
	)
		add(issues, `${path}.designKind`, 'unknown-design-kind', 'Unknown sampling design kind.');
	if (!SAMPLING_PURPOSES.includes(value.purpose as SamplingPurpose))
		add(issues, `${path}.purpose`, 'unknown-sampling-purpose', 'Unknown sampling purpose.');
	const replicateIds = new Set<string>();
	const randomizations = new Set<string>();
	if (!Array.isArray(value.replicates) || value.replicates.length === 0) {
		add(
			issues,
			`${path}.replicates`,
			'missing-replicates',
			'At least one independent replicate is required.',
		);
	} else {
		value.replicates.forEach((raw, index) => {
			const base = `${path}.replicates[${index}]`;
			if (!isPlainObject(raw)) {
				add(issues, base, 'invalid-replicate', 'Replicate must be a plain object.');
				return;
			}
			if (!isNonEmptyString(raw.replicateId))
				add(issues, `${base}.replicateId`, 'invalid-replicate-id', 'Replicate id is required.');
			else if (replicateIds.has(raw.replicateId))
				add(
					issues,
					`${base}.replicateId`,
					'duplicate-replicate-id',
					'Replicate ids must be unique.',
				);
			else replicateIds.add(raw.replicateId);
			if (!isNonEmptyString(raw.randomizationId))
				add(
					issues,
					`${base}.randomizationId`,
					'missing-randomization-id',
					'Randomization id is required.',
				);
			else if (randomizations.has(raw.randomizationId))
				add(
					issues,
					`${base}.randomizationId`,
					'duplicate-randomization-id',
					'Replicate randomizations must be independent.',
				);
			else randomizations.add(raw.randomizationId);
		});
	}
	validateProposalOrigin(
		value.proposalOrigin,
		{
			purpose: value.purpose,
			measurementEpoch: value.measurementEpoch,
			proposalEpoch: value.proposalEpoch,
			designEpoch: value.designEpoch,
			randomizationIds: randomizations,
		},
		`${path}.proposalOrigin`,
		issues,
	);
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
