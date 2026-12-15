/**
 * G4 · field query admission.
 *
 * Admission is a metadata-only decision over a reconstructed field and query
 * descriptor. It rejects unsupported, missing-functional, missing-coverage or
 * replay-only requests before any field bytes are read. Query kinds cover
 * incident data, local Q exitance, U radiance and propagated Q radiance.
 */
import { validateSurfaceAddress, type SurfaceMeasure } from './address';
import { validateReconstructedField, type ReconstructedField } from './reconstructed';
import {
	lambertSpanForSpectral,
	requiredMomentsForQuery,
	validateResponseDescriptor,
	type MomentRequirement,
	type ResponseDescriptor,
} from './response';
import { validateUReceiverQuery, type UReceiverQuery } from './u-receiver';
import { validateSpectralModel, type SpectralModel } from './units';
import { issue, isNonEmptyString, type ValidationIssue } from './contract';

export type FieldQuery =
	| {
			readonly kind: 'incident';
			readonly measure: SurfaceMeasure;
			readonly spectral: SpectralModel;
			readonly representation: 'power' | 'rgb' | 'spectral-basis';
			readonly sourceFilter: readonly string[] | null;
	  }
	| {
			readonly kind: 'local-q-exitance';
			readonly measure: SurfaceMeasure;
			readonly descriptor: ResponseDescriptor;
	  }
	| {
			readonly kind: 'u-radiance';
			readonly measure: SurfaceMeasure;
			readonly query: UReceiverQuery;
	  }
	| {
			readonly kind: 'propagated-q';
			readonly measure: SurfaceMeasure;
			readonly descriptor: ResponseDescriptor;
			readonly operatorLeaseId: string;
			readonly solutionGeneration: string;
	  };

export type QueryRejectionCode =
	| 'invalid-query'
	| 'invalid-field'
	| 'outside-valid-domain'
	| 'missing-coverage'
	| 'missing-functional'
	| 'unsupported-query'
	| 'spectral-mismatch'
	| 'identity-mismatch'
	| 'replay-only-requires-events';

export type FieldQueryDecision =
	| {
			readonly status: 'admitted';
			readonly requiredMoments: readonly MomentRequirement[];
			readonly source: 'field' | 'replay';
			readonly quality: 'physical-measurement' | 'provisional';
	  }
	| {
			readonly status: 'rejected';
			readonly code: QueryRejectionCode;
			readonly missingFunctional: readonly MomentRequirement[];
			readonly reason: string;
	  };

function rejected(
	code: QueryRejectionCode,
	reason: string,
	missingFunctional: readonly MomentRequirement[] = [],
): FieldQueryDecision {
	return { status: 'rejected', code, missingFunctional: [...missingFunctional], reason };
}

function dedupeMoments(moments: readonly MomentRequirement[]): MomentRequirement[] {
	return [...new Set(moments)];
}

function validateQueryShape(query: unknown): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof query !== 'object' || query === null) {
		issues.push(issue('$', 'missing-field-query', 'A field query is required.'));
		return issues;
	}
	const q = query as Record<string, unknown>;
	if (!['incident', 'local-q-exitance', 'u-radiance', 'propagated-q'].includes(String(q.kind))) {
		issues.push(issue('$.kind', 'unknown-field-query', 'Unknown field query kind.'));
		return issues;
	}
	if (typeof q.measure !== 'object' || q.measure === null)
		issues.push(
			issue('$.measure', 'missing-surface-measure', 'Every field query carries a surface measure.'),
		);
	return issues;
}

function validateMeasuredSurface(measure: SurfaceMeasure): ValidationIssue[] {
	if (!measure || typeof measure !== 'object')
		return [issue('$.measure', 'missing-surface-measure', 'A surface measure is required.')];
	const issues: ValidationIssue[] = [];
	if (!measure.leaf || (measure.leaf.kind !== 'eligible' && measure.leaf.kind !== 'none'))
		issues.push(
			issue('$.measure.leaf', 'missing-leaf-binding', 'A surface measure needs a leaf binding.'),
		);
	if (typeof measure.address !== 'object' || measure.address === null)
		issues.push(
			issue('$.measure.address', 'missing-address', 'A surface measure needs a surface address.'),
		);
	if (measure.leaf?.kind === 'eligible' && !isNonEmptyString(measure.leaf.leafId))
		issues.push(issue('$.measure.leaf.leafId', 'invalid-leaf-id', 'Eligible leaf needs an id.'));
	return issues;
}

type CoverageTerm = 'incident-field' | 'local-q' | 'local-u' | 'propagated-q';

function checkRequired(
	field: ReconstructedField,
	coverageTerm: CoverageTerm,
	required: readonly MomentRequirement[],
): FieldQueryDecision | null {
	const entry = field.coverage.terms[coverageTerm];
	if (entry.status !== 'covered' && entry.status !== 'provisional')
		return rejected('missing-coverage', `Coverage for ${coverageTerm} is ${entry.status}.`);
	if (field.replayOnly)
		return rejected(
			'replay-only-requires-events',
			'Field is replay-only; no stored moments are available.',
			required,
		);
	const missing = required.filter((moment) => !field.moments.includes(moment));
	if (missing.length)
		return rejected(
			'missing-functional',
			`Missing required moments: ${missing.join(', ')}.`,
			missing,
		);
	return null;
}

function admitted(
	field: ReconstructedField,
	required: readonly MomentRequirement[],
	term: CoverageTerm,
): FieldQueryDecision {
	return {
		status: 'admitted',
		requiredMoments: required,
		source: 'field',
		quality:
			field.coverage.terms[term].status === 'provisional' ? 'provisional' : 'physical-measurement',
	};
}

function admitIncident(
	field: ReconstructedField,
	query: Extract<FieldQuery, { kind: 'incident' }>,
): FieldQueryDecision {
	const spectralIssues = validateSpectralModel(query.spectral);
	if (spectralIssues.length)
		return rejected('invalid-query', 'Invalid incident query spectral model.');
	if (JSON.stringify(query.spectral) !== JSON.stringify(field.spectral))
		return rejected(
			'spectral-mismatch',
			'Incident query spectral model differs from the field basis.',
		);
	if (!['power', 'rgb', 'spectral-basis'].includes(query.representation))
		return rejected('invalid-query', 'Unknown incident representation.');
	if (query.sourceFilter !== null) {
		if (!Array.isArray(query.sourceFilter) || !query.sourceFilter.every(isNonEmptyString))
			return rejected('invalid-query', 'Source filter must be null or a list of source ids.');
		if (new Set(query.sourceFilter).size !== query.sourceFilter.length)
			return rejected('invalid-query', 'Source filter must not contain duplicate source ids.');
		if (query.sourceFilter.some((id) => !field.sources.includes(id)))
			return rejected(
				'invalid-query',
				'Source filter names a source outside the field source stratum.',
			);
	}
	const required: MomentRequirement[] =
		query.representation === 'power'
			? ['incident-power']
			: query.representation === 'rgb'
				? ['incident-rgb', 'incident-power']
				: ['spectral-incident-basis', 'incident-power'];
	const rejection = checkRequired(field, 'incident-field', required);
	if (rejection) return rejection;
	return admitted(field, required, 'incident-field');
}

function admitQQuery(
	field: ReconstructedField,
	query: Extract<FieldQuery, { kind: 'local-q-exitance' | 'propagated-q' }>,
): FieldQueryDecision {
	const descriptorIssues = validateResponseDescriptor(query.descriptor);
	if (descriptorIssues.length) return rejected('invalid-query', 'Invalid response descriptor.');
	if (JSON.stringify(query.descriptor.spectral) !== JSON.stringify(field.spectral))
		return rejected(
			'spectral-mismatch',
			'Response descriptor spectral model differs from the field basis.',
		);
	const hasQ = query.descriptor.terms.some(
		(term) => term.class === 'Q' && term.propagation === 'q-exchange',
	);
	if (!hasQ)
		return rejected('unsupported-query', 'No class Q response term exists for this query.');
	if (!query.descriptor.incidentEligible)
		return rejected('unsupported-query', 'Response descriptor withheld incident measurement.');
	const spanRequired = requiredMomentsForQuery(lambertSpanForSpectral(query.descriptor.spectral));
	const required = dedupeMoments([...spanRequired, ...query.descriptor.requiredMoments]);
	const term: CoverageTerm = query.kind === 'local-q-exitance' ? 'local-q' : 'propagated-q';
	if (query.kind === 'propagated-q') {
		if (!isNonEmptyString(query.operatorLeaseId) || !isNonEmptyString(query.solutionGeneration))
			return rejected(
				'invalid-query',
				'Propagated Q query requires an operator lease and solution generation.',
			);
	}
	const rejection = checkRequired(field, term, required);
	if (rejection) return rejection;
	return admitted(field, required, term);
}

function admitURadiance(
	field: ReconstructedField,
	query: Extract<FieldQuery, { kind: 'u-radiance' }>,
): FieldQueryDecision {
	const uIssues = validateUReceiverQuery(query.query);
	if (uIssues.length)
		return rejected('invalid-query', uIssues.map((entry) => entry.code).join(', '));
	const addressIssues = validateSurfaceAddress(query.measure.address);
	if (addressIssues.length)
		return rejected('invalid-query', 'Invalid surface address on U query measure.');
	if (JSON.stringify(query.query.address) !== JSON.stringify(query.measure.address))
		return rejected('invalid-query', 'U query address must match the measured surface address.');
	if (query.measure.leaf.kind !== 'eligible' || query.query.leafId !== query.measure.leaf.leafId)
		return rejected('identity-mismatch', 'U query leaf must match the measured leaf binding.');
	if (query.query.snapshotKey !== field.snapshotKey)
		return rejected(
			'identity-mismatch',
			'U query snapshot differs from the reconstructed field snapshot.',
		);
	if (query.query.fieldGeneration !== field.fieldGeneration)
		return rejected(
			'identity-mismatch',
			'U query field generation differs from the reconstructed field.',
		);
	if (JSON.stringify(query.query.spectral) !== JSON.stringify(field.spectral))
		return rejected('spectral-mismatch', 'U query spectral model differs from the field basis.');
	const required = [...query.query.requiredMoments];
	const rejection = checkRequired(field, 'local-u', required);
	if (rejection) return rejection;
	return admitted(field, required, 'local-u');
}

export function admitFieldQuery(field: ReconstructedField, query: FieldQuery): FieldQueryDecision {
	const fieldIssues = validateReconstructedField(field);
	if (fieldIssues.length)
		return rejected('invalid-field', `Invalid reconstructed field: ${fieldIssues[0]!.code}.`);
	const queryIssues = validateQueryShape(query);
	if (queryIssues.length)
		return rejected('invalid-query', queryIssues.map((entry) => entry.code).join(', '));
	const measureIssues = validateMeasuredSurface(query.measure);
	if (measureIssues.length)
		return rejected('invalid-query', measureIssues.map((entry) => entry.code).join(', '));
	if (query.measure.leaf.kind !== 'eligible')
		return rejected(
			'missing-coverage',
			`Surface has no eligible leaf: ${query.measure.leaf.reason}.`,
		);
	const leafId = query.measure.leaf.leafId;
	if (!field.validDomain.areas.some((entry) => entry.leafId === leafId))
		return rejected(
			'outside-valid-domain',
			`Leaf ${leafId} is outside the reconstructed valid domain.`,
		);
	const coverage = query.measure.coverage;
	if (coverage === 'missing-coverage' || coverage === 'uncertain' || coverage === 'withheld')
		return rejected('missing-coverage', `Surface coverage is ${coverage}.`);
	if (query.kind === 'incident') return admitIncident(field, query);
	if (query.kind === 'local-q-exitance' || query.kind === 'propagated-q')
		return admitQQuery(field, query);
	return admitURadiance(field, query);
}

/** Reported for metadata of a query before any page value is read. */
export function queryRequiredMoments(query: FieldQuery): readonly MomentRequirement[] {
	if (query.kind === 'u-radiance') return query.query.requiredMoments;
	if (query.kind === 'incident') {
		if (query.representation === 'power') return ['incident-power'];
		if (query.representation === 'rgb') return ['incident-rgb', 'incident-power'];
		return ['spectral-incident-basis', 'incident-power'];
	}
	return dedupeMoments([
		...requiredMomentsForQuery(lambertSpanForSpectral(query.descriptor.spectral)),
		...query.descriptor.requiredMoments,
	]);
}
