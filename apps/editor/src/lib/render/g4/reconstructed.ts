/**
 * G4 · reconstructed fields.
 *
 * A reconstructed field is immutable, normalized against complete root counts
 * and labeled with partition/basis generations, valid domain, bandwidth and
 * reconstruction settings, error metadata, coverage, replay key and whether it
 * is replay-only. It carries no alias to mutable field pages.
 */
import {
	validateBasisLayout,
	validateMomentRequirements,
	type BasisLayout,
} from './moment-validation';
import {
	samplingEvidenceKey,
	sourceMomentKey,
	validateSourceMoments,
	valueIsNonzero,
} from './reconstructed-moment-validation';
import type { MomentRequirement } from './response';
import {
	admitOperatorSolution,
	validateOperatorLease,
	validateOperatorSolutionReference,
	type OperatorLease,
	type OperatorSolutionReference,
} from './operator';
import {
	validateFieldUnits,
	validateSpectralModel,
	type FieldUnits,
	type SpectralModel,
} from './units';
import { validateCoverageMask, type CoverageMask } from './coverage';
import type { CoverageState } from './address';
import {
	G4_IDENTITY_VERSION,
	G4_RECIPE_VERSION,
	assertValid,
	freezeContract,
	issue,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isPositiveFinite,
	resultOf,
	type G4IdentityVersion,
	type G4RecipeVersion,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export type ReconstructedArea = {
	readonly leafId: string;
	readonly areaM2: number;
	readonly supportErrorM2: number;
	readonly coverage: CoverageState;
};

export type ReconstructedMoment = {
	readonly sourceId: string;
	/** null means aggregated over all replicates with complete root counts. */
	readonly replicateId: string | null;
	readonly moment: MomentRequirement;
	/** Scalar for one-dimensional moments; channel vector in basis-layout order otherwise. */
	readonly values: readonly {
		readonly leafId: string;
		readonly value: number | readonly number[];
	}[];
};

export type SamplingEvidence = {
	readonly sourceId: string;
	/** null aggregates all replicates with complete root counts. */
	readonly replicateId: string | null;
	readonly roots: number;
	readonly misses: number;
	readonly state: 'sampled' | 'unobserved' | 'withheld';
};

export type ReconstructedField = {
	readonly recipeVersion: G4RecipeVersion;
	readonly identityVersion: G4IdentityVersion;
	readonly snapshotKey: string;
	readonly fieldGeneration: string;
	readonly partitionGeneration: string;
	readonly basisGeneration: string;
	readonly spectral: SpectralModel;
	readonly units: FieldUnits;
	readonly moments: readonly MomentRequirement[];
	readonly basisLayout: BasisLayout;
	readonly binding: {
		readonly materialGeneration: string;
		readonly responseGeneration: string;
		readonly frameGeneration: string;
		readonly side: 'front' | 'back';
	};
	readonly sources: readonly string[];
	readonly sourceMoments: readonly ReconstructedMoment[];
	readonly sampling: readonly SamplingEvidence[];
	readonly validDomain: {
		readonly leafIds: readonly string[];
		readonly areas: readonly ReconstructedArea[];
	};
	readonly reconstruction: {
		readonly settingsKey: string;
		readonly operatorKey: string | null;
		readonly solutionGeneration: string | null;
		/** Admitted immutable solution authority; required for propagated Q. */
		readonly solution: {
			readonly lease: OperatorLease;
			readonly reference: OperatorSolutionReference;
		} | null;
		readonly bandwidthKey: string;
		readonly errorFlags: readonly string[];
	};
	readonly error: {
		readonly relativeBound: number | null;
		readonly labels: readonly string[];
	};
	readonly coverage: CoverageMask;
	readonly replayManifestKey: string;
	readonly replayOnly: boolean;
};

function validateDomain(value: unknown, path: string, issues: ValidationIssue[]): Set<string> {
	const leafIds = new Set<string>();
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-valid-domain', 'Valid domain is required.'));
		return leafIds;
	}
	const domain = value as Record<string, unknown>;
	if (
		!Array.isArray(domain.leafIds) ||
		domain.leafIds.length === 0 ||
		!domain.leafIds.every(isNonEmptyString)
	)
		issues.push(
			issue(`${path}.leafIds`, 'invalid-valid-leaf-ids', 'Valid domain leaf ids must be nonempty.'),
		);
	else
		domain.leafIds.forEach((leafId, index) => {
			if (leafIds.has(leafId))
				issues.push(
					issue(
						`${path}.leafIds[${index}]`,
						'duplicate-leaf-id',
						'Valid domain leaf ids must be unique.',
					),
				);
			leafIds.add(leafId);
		});
	if (!Array.isArray(domain.areas)) {
		issues.push(issue(`${path}.areas`, 'missing-domain-areas', 'Valid domain areas are required.'));
		return leafIds;
	}
	const areaLeaves = new Set<string>();
	domain.areas.forEach((area, index) => {
		const base = `${path}.areas[${index}]`;
		const a = area as Record<string, unknown>;
		if (typeof a !== 'object' || a === null) {
			issues.push(issue(base, 'invalid-domain-area', 'Domain area must be an object.'));
			return;
		}
		if (!isNonEmptyString(a.leafId) || !leafIds.has(a.leafId))
			issues.push(
				issue(
					`${base}.leafId`,
					'unknown-domain-leaf',
					'Domain area leaf is not in validDomain.leafIds.',
				),
			);
		else if (areaLeaves.has(a.leafId))
			issues.push(
				issue(`${base}.leafId`, 'duplicate-domain-area', 'Each leaf has one domain area.'),
			);
		else areaLeaves.add(a.leafId);
		if (!isPositiveFinite(a.areaM2))
			issues.push(
				issue(`${base}.areaM2`, 'invalid-domain-area', 'Domain area must be positive and finite.'),
			);
		if (!isNonNegativeFinite(a.supportErrorM2))
			issues.push(
				issue(
					`${base}.supportErrorM2`,
					'invalid-domain-error',
					'Domain support error must be finite and nonnegative.',
				),
			);
		else if (isPositiveFinite(a.areaM2) && a.supportErrorM2 > a.areaM2 + 1e-9)
			issues.push(
				issue(
					`${base}.supportErrorM2`,
					'domain-error-exceeds-area',
					'Domain support error cannot exceed its area.',
				),
			);
		if (
			!['supported', 'sampled-zero', 'missing-coverage', 'uncertain', 'withheld'].includes(
				String(a.coverage),
			)
		)
			issues.push(
				issue(`${base}.coverage`, 'unknown-coverage-state', 'Unknown domain coverage state.'),
			);
	});
	if (leafIds.size && areaLeaves.size !== leafIds.size)
		issues.push(
			issue(
				`${path}.areas`,
				'domain-area-mismatch',
				'Domain areas must cover every valid leaf exactly once.',
			),
		);
	return leafIds;
}

function validateSampling(
	value: unknown,
	sources: ReadonlySet<string>,
	path: string,
	issues: ValidationIssue[],
) {
	if (!Array.isArray(value)) {
		issues.push(issue(path, 'missing-sampling-evidence', 'Sampling evidence is required.'));
		return;
	}
	const keys = new Set<string>();
	value.forEach((raw, index) => {
		const base = `${path}[${index}]`;
		if (typeof raw !== 'object' || raw === null) {
			issues.push(issue(base, 'invalid-sampling-evidence', 'Sampling evidence must be an object.'));
			return;
		}
		const s = raw as Record<string, unknown>;
		if (!isNonEmptyString(s.sourceId) || !sources.has(s.sourceId))
			issues.push(
				issue(`${base}.sourceId`, 'unknown-sampling-source', 'Sampling source is not declared.'),
			);
		if (s.replicateId !== null && !isNonEmptyString(s.replicateId))
			issues.push(
				issue(
					`${base}.replicateId`,
					'invalid-sampling-replicate',
					'Replicate id must be null or a nonempty string.',
				),
			);
		if (!isNonNegativeInteger(s.roots))
			issues.push(
				issue(
					`${base}.roots`,
					'invalid-sampling-roots',
					'Sampling roots must be a nonnegative safe integer.',
				),
			);
		if (!isNonNegativeInteger(s.misses))
			issues.push(
				issue(
					`${base}.misses`,
					'invalid-sampling-misses',
					'Sampling misses must be a nonnegative safe integer.',
				),
			);
		else if (isNonNegativeInteger(s.roots) && s.misses > s.roots)
			issues.push(
				issue(`${base}.misses`, 'sampling-misses-exceed-roots', 'Misses cannot exceed roots.'),
			);
		if (!['sampled', 'unobserved', 'withheld'].includes(String(s.state)))
			issues.push(
				issue(`${base}.state`, 'invalid-sampling-state', 'Unknown sampling evidence state.'),
			);
		const key = JSON.stringify([s.sourceId, s.replicateId]);
		if (keys.has(key))
			issues.push(
				issue(
					base,
					'duplicate-sampling-evidence',
					'Sampling evidence must be unique per source and replicate.',
				),
			);
		keys.add(key);
	});
}

function validateReconstructionMetadata(value: unknown, path: string, issues: ValidationIssue[]) {
	const reconstruction = value as Record<string, unknown> | undefined;
	if (typeof reconstruction !== 'object' || reconstruction === null) {
		issues.push(issue(path, 'missing-reconstruction', 'Reconstruction metadata is required.'));
		return;
	}
	if (!isNonEmptyString(reconstruction.settingsKey))
		issues.push(
			issue(
				`${path}.settingsKey`,
				'invalid-settings-key',
				'Reconstruction settings key is required.',
			),
		);
	if (reconstruction.operatorKey !== null && !isNonEmptyString(reconstruction.operatorKey))
		issues.push(
			issue(
				`${path}.operatorKey`,
				'invalid-operator-key',
				'Operator key must be null or a nonempty string.',
			),
		);
	if (
		reconstruction.solutionGeneration !== null &&
		!isNonEmptyString(reconstruction.solutionGeneration)
	)
		issues.push(
			issue(
				`${path}.solutionGeneration`,
				'invalid-solution-generation',
				'Solution generation must be null or a nonempty string.',
			),
		);
	if (reconstruction.solution !== null) {
		const solution = reconstruction.solution as Record<string, unknown> | undefined;
		if (typeof solution !== 'object' || solution === null) {
			issues.push(
				issue(
					`${path}.solution`,
					'invalid-solution-authority',
					'Solution authority must be an object or null.',
				),
			);
		} else {
			const lease = solution.lease as OperatorLease;
			const reference = solution.reference as OperatorSolutionReference;
			for (const problem of validateOperatorLease(lease, `${path}.solution.lease`))
				issues.push(problem);
			for (const problem of validateOperatorSolutionReference(
				reference,
				`${path}.solution.reference`,
			))
				issues.push(problem);
			const admission = admitOperatorSolution(lease, reference);
			if (admission.status !== 'admitted')
				issues.push(
					issue(
						`${path}.solution`,
						'withheld-solution',
						`Reconstructed field cannot embed a withheld solution (${admission.reason}).`,
					),
				);
			if (reconstruction.operatorKey !== reference.leaseId)
				issues.push(
					issue(
						`${path}.operatorKey`,
						'solution-lease-mismatch',
						'Operator key must match the admitted solution lease.',
					),
				);
			if (reconstruction.solutionGeneration !== reference.solutionGeneration)
				issues.push(
					issue(
						`${path}.solutionGeneration`,
						'solution-generation-mismatch',
						'Solution generation must match the admitted solution reference.',
					),
				);
		}
	}
	if (!isNonEmptyString(reconstruction.bandwidthKey))
		issues.push(
			issue(`${path}.bandwidthKey`, 'invalid-bandwidth-key', 'Bandwidth key is required.'),
		);
	if (
		!Array.isArray(reconstruction.errorFlags) ||
		!reconstruction.errorFlags.every(isNonEmptyString)
	)
		issues.push(
			issue(`${path}.errorFlags`, 'invalid-error-flags', 'Error flags must be nonempty strings.'),
		);
}

function validateErrorMetadata(value: unknown, path: string, issues: ValidationIssue[]) {
	const error = value as Record<string, unknown> | undefined;
	if (typeof error !== 'object' || error === null) {
		issues.push(issue(path, 'missing-error', 'Error metadata is required.'));
		return;
	}
	if (error.relativeBound !== null && !isNonNegativeFinite(error.relativeBound))
		issues.push(
			issue(
				`${path}.relativeBound`,
				'invalid-error-bound',
				'Relative error bound must be null or finite and nonnegative.',
			),
		);
	if (
		!Array.isArray(error.labels) ||
		error.labels.length === 0 ||
		!error.labels.every(isNonEmptyString)
	)
		issues.push(
			issue(
				`${path}.labels`,
				'invalid-error-labels',
				'Error labels must be a nonempty list of strings.',
			),
		);
}

export function validateReconstructedFieldMetadata(value: unknown, path = '$'): ValidationIssue[] {
	return validateReconstructedFieldInternal(value, path, false);
}

export function validateReconstructedField(value: unknown, path = '$'): ValidationIssue[] {
	return validateReconstructedFieldInternal(value, path, true);
}

function validateReconstructedFieldInternal(
	value: unknown,
	path: string,
	checkValues: boolean,
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-reconstructed-field', 'A reconstructed field is required.'));
		return issues;
	}
	const f = value as Record<string, unknown>;
	if (f.recipeVersion !== G4_RECIPE_VERSION)
		issues.push(
			issue(`${path}.recipeVersion`, 'unsupported-recipe-version', 'Unsupported recipe version.'),
		);
	if (f.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	for (const key of [
		'snapshotKey',
		'fieldGeneration',
		'partitionGeneration',
		'basisGeneration',
	] as const)
		if (!isNonEmptyString(f[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-field-identity', `${key} must be a nonempty string.`),
			);
	for (const problem of validateSpectralModel(f.spectral, `${path}.spectral`)) issues.push(problem);
	for (const problem of validateFieldUnits(f.units, `${path}.units`)) issues.push(problem);
	validateMomentRequirements(f.moments, `${path}.moments`, issues);
	const fieldMoments = Array.isArray(f.moments) ? (f.moments as MomentRequirement[]) : [];
	const layout = validateBasisLayout(f.basisLayout, fieldMoments, `${path}.basisLayout`, issues);
	const binding = f.binding as Record<string, unknown> | undefined;
	if (typeof binding !== 'object' || binding === null) {
		issues.push(
			issue(`${path}.binding`, 'missing-field-binding', 'Field binding metadata is required.'),
		);
	} else {
		for (const key of ['materialGeneration', 'responseGeneration', 'frameGeneration'] as const)
			if (!isNonEmptyString(binding[key]))
				issues.push(
					issue(`${path}.binding.${key}`, 'invalid-field-binding', `${key} is required.`),
				);
		if (binding.side !== 'front' && binding.side !== 'back')
			issues.push(
				issue(`${path}.binding.side`, 'invalid-field-side', 'Side must be front or back.'),
			);
	}
	const sources = new Set<string>();
	if (!Array.isArray(f.sources) || f.sources.length === 0 || !f.sources.every(isNonEmptyString))
		issues.push(issue(`${path}.sources`, 'invalid-sources', 'At least one source id is required.'));
	else
		for (const source of f.sources) {
			sources.add(source);
		}
	const leafIds = validateDomain(f.validDomain, `${path}.validDomain`, issues);
	const areaCoverage = new Map<string, CoverageState>();
	const domain = f.validDomain as Record<string, unknown> | undefined;
	if (domain && Array.isArray(domain.areas))
		for (const raw of domain.areas) {
			if (typeof raw !== 'object' || raw === null) continue;
			const area = raw as Record<string, unknown>;
			if (typeof area.leafId === 'string' && typeof area.coverage === 'string')
				areaCoverage.set(area.leafId, area.coverage as CoverageState);
		}
	validateSourceMoments(
		f.sourceMoments,
		leafIds,
		sources,
		fieldMoments,
		layout,
		areaCoverage,
		f.sampling,
		`${path}.sourceMoments`,
		issues,
		checkValues,
	);
	validateSampling(f.sampling, sources, `${path}.sampling`, issues);
	validateReconstructionMetadata(f.reconstruction, `${path}.reconstruction`, issues);
	validateErrorMetadata(f.error, `${path}.error`, issues);
	for (const problem of validateCoverageMask(f.coverage, `${path}.coverage`)) issues.push(problem);
	if (!isNonEmptyString(f.replayManifestKey))
		issues.push(
			issue(
				`${path}.replayManifestKey`,
				'invalid-replay-key',
				'A replay manifest key is required.',
			),
		);
	if (typeof f.replayOnly !== 'boolean')
		issues.push(issue(`${path}.replayOnly`, 'invalid-replay-only', 'replayOnly must be boolean.'));
	return issues;
}

export function readReconstructedField(
	value: unknown,
	path = '$',
): ValidationResult<ReconstructedField> {
	return resultOf<ReconstructedField>(validateReconstructedField(value, path), value);
}

export type OwnedMomentLeafEvidence = {
	readonly leaves: ReadonlySet<string>;
	readonly nonzeroLeaves: ReadonlySet<string>;
};

export type OwnedFieldEvidence = {
	readonly momentByKey: ReadonlyMap<string, OwnedMomentLeafEvidence>;
};

const ownedReconstructedFields = new WeakMap<object, OwnedFieldEvidence>();

/** True only for fields created by this module and therefore deeply frozen. */
export function isOwnedReconstructedField(field: ReconstructedField): boolean {
	return ownedReconstructedFields.has(field as unknown as object);
}

/**
 * Returns the precomputed leaf presence and nonzero evidence built once at
 * validated ownership transfer, or null for unowned provisional fields.
 */
export function readOwnedFieldEvidence(field: ReconstructedField): OwnedFieldEvidence | null {
	return ownedReconstructedFields.get(field as unknown as object) ?? null;
}

function buildOwnedFieldEvidence(field: ReconstructedField): OwnedFieldEvidence {
	const momentByKey = new Map<string, OwnedMomentLeafEvidence>();
	for (const moment of field.sourceMoments) {
		const leaves = new Set<string>();
		const nonzeroLeaves = new Set<string>();
		for (const entry of moment.values) {
			leaves.add(entry.leafId);
			if (valueIsNonzero(entry.value)) nonzeroLeaves.add(entry.leafId);
		}
		momentByKey.set(
			sourceMomentKey(moment.sourceId, moment.replicateId, moment.moment),
			Object.freeze({ leaves, nonzeroLeaves }),
		);
	}
	return Object.freeze({ momentByKey });
}

export function createReconstructedField(value: ReconstructedField): ReconstructedField {
	const field = freezeContract(assertValid('ReconstructedField', readReconstructedField(value)));
	ownedReconstructedFields.set(field as unknown as object, buildOwnedFieldEvidence(field));
	return field;
}

export { samplingEvidenceKey, sourceMomentKey };
