/**
 * G4 · field query admission.
 *
 * Capability preflight uses a bound directory derived once from immutable field
 * metadata: field/partition/basis generation, surface binding, leaf areas,
 * term coverage, functional/source availability and sampling evidence. It
 * never reads stored numeric values. Domain areas and their coverage states
 * are authoritative over caller surface labels.
 */
import { validateSurfaceAddress, type CoverageState, type SurfaceMeasure } from './address';
import {
	validateReconstructedFieldMetadata,
	type ReconstructedField,
	type ReconstructedMoment,
} from './reconstructed';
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
	| 'missing-sampling-evidence'
	| 'unsupported-query'
	| 'spectral-mismatch'
	| 'identity-mismatch'
	| 'unit-mismatch'
	| 'replay-only-requires-events';

export type FieldQueryQuality = 'physical-measurement' | 'provisional' | 'sampled-zero';

export type FieldQueryDecision =
	| {
			readonly status: 'admitted';
			readonly requiredMoments: readonly MomentRequirement[];
			readonly source: 'field' | 'replay';
			readonly quality: FieldQueryQuality;
			readonly selectedSources: readonly string[];
	  }
	| {
			readonly status: 'rejected';
			readonly code: QueryRejectionCode;
			readonly missingFunctional: readonly MomentRequirement[];
			readonly reason: string;
	  };

export type FieldAreaRecord = {
	readonly leafId: string;
	readonly areaM2: number;
	readonly coverage: CoverageState;
};

export type FieldSamplingRecord = {
	readonly sourceId: string;
	readonly replicateId: string | null;
	readonly roots: number;
	readonly misses: number;
	readonly state: 'sampled' | 'unobserved' | 'withheld';
};

export type FieldQueryDirectory = {
	readonly snapshotKey: string;
	readonly fieldGeneration: string;
	readonly partitionGeneration: string;
	readonly basisGeneration: string;
	readonly spectral: SpectralModel;
	readonly units: ReconstructedField['units'];
	readonly binding: ReconstructedField['binding'];
	readonly moments: ReadonlySet<MomentRequirement>;
	readonly sources: readonly string[];
	readonly areas: ReadonlyMap<string, FieldAreaRecord>;
	readonly sampling: ReadonlyMap<string, readonly FieldSamplingRecord[]>;
	readonly sourceMoments: ReadonlyMap<string, readonly ReconstructedMoment[]>;
	readonly terms: ReconstructedField['coverage']['terms'];
	readonly operatorKey: string | null;
	readonly solutionGeneration: string | null;
	readonly replayOnly: boolean;
};

type DirectoryResult =
	| { readonly ok: true; readonly directory: FieldQueryDirectory }
	| { readonly ok: false; readonly issues: readonly ValidationIssue[] };

const directoryCache = new WeakMap<object, DirectoryResult>();

/** Metadata-only preflight directory. Validated storage metadata is cached by immutable field identity. */
export function fieldQueryDirectory(field: ReconstructedField): DirectoryResult {
	const cached = directoryCache.get(field as unknown as object);
	if (cached) return cached;
	const metadataIssues = validateReconstructedFieldMetadata(field);
	if (metadataIssues.length) {
		const result: DirectoryResult = { ok: false, issues: metadataIssues };
		directoryCache.set(field as unknown as object, result);
		return result;
	}
	const areas = new Map<string, FieldAreaRecord>();
	for (const area of field.validDomain.areas)
		areas.set(area.leafId, {
			leafId: area.leafId,
			areaM2: area.areaM2,
			coverage: area.coverage,
		});
	const sampling = new Map<string, FieldSamplingRecord[]>();
	for (const entry of field.sampling) {
		const list = sampling.get(entry.sourceId) ?? [];
		list.push(entry);
		sampling.set(entry.sourceId, list);
	}
	const sourceMoments = new Map<string, ReconstructedMoment[]>();
	for (const moment of field.sourceMoments) {
		const list = sourceMoments.get(moment.sourceId) ?? [];
		list.push(moment);
		sourceMoments.set(moment.sourceId, list);
	}
	const directory: FieldQueryDirectory = {
		snapshotKey: field.snapshotKey,
		fieldGeneration: field.fieldGeneration,
		partitionGeneration: field.partitionGeneration,
		basisGeneration: field.basisGeneration,
		spectral: field.spectral,
		units: field.units,
		binding: field.binding,
		moments: new Set(field.moments),
		sources: [...field.sources],
		areas,
		sampling,
		sourceMoments,
		terms: field.coverage.terms,
		operatorKey: field.reconstruction.operatorKey,
		solutionGeneration: field.reconstruction.solutionGeneration,
		replayOnly: field.replayOnly,
	};
	const result: DirectoryResult = { ok: true, directory };
	directoryCache.set(field as unknown as object, result);
	return result;
}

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

function validateQueryMeasure(query: unknown): ValidationIssue[] {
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

function sourceSampled(directory: FieldQueryDirectory, sourceId: string): boolean {
	const entries = directory.sampling.get(sourceId);
	if (!entries || entries.length === 0) return false;
	if (entries.some((entry) => entry.state === 'withheld' || entry.state === 'unobserved'))
		return entries.some(
			(entry) => entry.state === 'sampled' && entry.roots > 0 && entry.misses <= entry.roots,
		);
	return entries.some(
		(entry) => entry.state === 'sampled' && entry.roots > 0 && entry.misses <= entry.roots,
	);
}

function sourceAllMiss(directory: FieldQueryDirectory, sourceId: string): boolean {
	const entries = directory.sampling.get(sourceId);
	return Boolean(
		entries &&
			entries.length > 0 &&
			entries.every(
				(entry) => entry.state === 'sampled' && entry.roots > 0 && entry.misses === entry.roots,
			),
	);
}

function validateSelectedSources(
	directory: FieldQueryDirectory,
	sources: readonly string[],
	required: readonly MomentRequirement[],
	leafId: string,
): FieldQueryDecision | null {
	for (const sourceId of sources) {
		if (!sourceSampled(directory, sourceId))
			return rejected(
				'missing-sampling-evidence',
				`Source ${sourceId} has no positive sampled root support.`,
				required,
			);
		const moments = directory.sourceMoments.get(sourceId) ?? [];
		const allMiss = sourceAllMiss(directory, sourceId);
		for (const moment of required) {
			const records = moments.filter((entry) => entry.moment === moment);
			if (records.length === 0)
				return rejected(
					'missing-functional',
					`Source ${sourceId} has no stored ${moment} evidence.`,
					[moment],
				);
			const hasLeafValue = records.some((entry) =>
				entry.values.some((value) => value.leafId === leafId),
			);
			if (!allMiss && !hasLeafValue)
				return rejected(
					'missing-functional',
					`Source ${sourceId} has no ${moment} value for leaf ${leafId}.`,
					[moment],
				);
		}
	}
	return null;
}

function checkRequired(
	directory: FieldQueryDirectory,
	coverageTerm: CoverageTerm,
	required: readonly MomentRequirement[],
): FieldQueryDecision | null {
	const entry = directory.terms[coverageTerm];
	if (entry.status !== 'covered' && entry.status !== 'provisional')
		return rejected('missing-coverage', `Coverage for ${coverageTerm} is ${entry.status}.`);
	if (directory.replayOnly)
		return rejected(
			'replay-only-requires-events',
			'Field is replay-only; no stored moments are available.',
			required,
		);
	const missing = required.filter((moment) => !directory.moments.has(moment));
	if (missing.length)
		return rejected(
			'missing-functional',
			`Missing required moments: ${missing.join(', ')}.`,
			missing,
		);
	return null;
}

function admitted(
	directory: FieldQueryDirectory,
	required: readonly MomentRequirement[],
	term: CoverageTerm,
	selectedSources: readonly string[],
	leafId: string,
): FieldQueryDecision {
	const termStatus = directory.terms[term].status === 'provisional';
	const area = directory.areas.get(leafId);
	const sampledZero =
		area?.coverage === 'sampled-zero' ||
		selectedSources.every((sourceId) => sourceAllMiss(directory, sourceId));
	return {
		status: 'admitted',
		requiredMoments: required,
		source: 'field',
		quality: termStatus ? 'provisional' : sampledZero ? 'sampled-zero' : 'physical-measurement',
		selectedSources,
	};
}

function admitIncident(
	directory: FieldQueryDirectory,
	query: Extract<FieldQuery, { kind: 'incident' }>,
	leafId: string,
): FieldQueryDecision {
	const spectralIssues = validateSpectralModel(query.spectral);
	if (spectralIssues.length)
		return rejected('invalid-query', 'Invalid incident query spectral model.');
	if (JSON.stringify(query.spectral) !== JSON.stringify(directory.spectral))
		return rejected(
			'spectral-mismatch',
			'Incident query spectral model differs from the field basis.',
		);
	if (!['power', 'rgb', 'spectral-basis'].includes(query.representation))
		return rejected('invalid-query', 'Unknown incident representation.');
	const measure = query.measure as unknown as Record<string, unknown>;
	if (measure.unitsMeasurement !== undefined && measure.unitsMeasurement !== 'incident')
		return rejected('unit-mismatch', 'Incident query measure is not an incident measurement.');
	if (
		query.representation === 'power'
			? directory.units.measure !== 'power' && directory.units.measure !== 'incident-density'
			: directory.units.measure !== 'incident-density'
	)
		return rejected(
			'unit-mismatch',
			`Incident ${query.representation} query requires incident-density field units, got ${directory.units.measure}.`,
		);
	let selectedSources: readonly string[];
	if (query.sourceFilter !== null) {
		if (!Array.isArray(query.sourceFilter) || !query.sourceFilter.every(isNonEmptyString))
			return rejected('invalid-query', 'Source filter must be null or a list of source ids.');
		if (query.sourceFilter.length === 0)
			return rejected('invalid-query', 'Incident source filter must not be empty.');
		if (new Set(query.sourceFilter).size !== query.sourceFilter.length)
			return rejected('invalid-query', 'Source filter must not contain duplicate source ids.');
		if (query.sourceFilter.some((id) => !directory.sources.includes(id)))
			return rejected(
				'invalid-query',
				'Source filter names a source outside the field source stratum.',
			);
		selectedSources = query.sourceFilter;
	} else {
		selectedSources = directory.sources;
	}
	const required: MomentRequirement[] =
		query.representation === 'power'
			? ['incident-power']
			: query.representation === 'rgb'
				? ['incident-rgb', 'incident-power']
				: ['spectral-incident-basis', 'incident-power'];
	const rejection = checkRequired(directory, 'incident-field', required);
	if (rejection) return rejection;
	const evidenceRejection = validateSelectedSources(directory, selectedSources, required, leafId);
	if (evidenceRejection) return evidenceRejection;
	return admitted(directory, required, 'incident-field', selectedSources, leafId);
}

function admitQQuery(
	directory: FieldQueryDirectory,
	query: Extract<FieldQuery, { kind: 'local-q-exitance' | 'propagated-q' }>,
	leafId: string,
): FieldQueryDecision {
	const descriptorIssues = validateResponseDescriptor(query.descriptor);
	if (descriptorIssues.length) return rejected('invalid-query', 'Invalid response descriptor.');
	if (JSON.stringify(query.descriptor.spectral) !== JSON.stringify(directory.spectral))
		return rejected(
			'spectral-mismatch',
			'Response descriptor spectral model differs from the field basis.',
		);
	if (query.descriptor.materialGeneration !== directory.binding.materialGeneration)
		return rejected(
			'identity-mismatch',
			'Response descriptor material generation differs from the field binding.',
		);
	if (query.descriptor.side !== directory.binding.side)
		return rejected(
			'identity-mismatch',
			'Response descriptor side differs from the field binding.',
		);
	if (query.descriptor.frame.frameGeneration !== directory.binding.frameGeneration)
		return rejected(
			'identity-mismatch',
			'Response descriptor frame generation differs from the field binding.',
		);
	const expectedMeasure =
		query.kind === 'local-q-exitance'
			? directory.units.measure === 'exitance'
			: directory.units.measure === 'exitance' || directory.units.measure === 'radiance';
	if (!expectedMeasure)
		return rejected(
			'unit-mismatch',
			`Q query is incompatible with field units measure ${directory.units.measure}.`,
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
		if (directory.operatorKey === null || directory.solutionGeneration === null)
			return rejected(
				'identity-mismatch',
				'Propagated Q query requires a stored operator and solution on the field.',
			);
		if (query.operatorLeaseId !== directory.operatorKey)
			return rejected(
				'identity-mismatch',
				'Propagated Q operator lease differs from the current field operator.',
			);
		if (query.solutionGeneration !== directory.solutionGeneration)
			return rejected(
				'identity-mismatch',
				'Propagated Q solution generation differs from the current field solution.',
			);
	}
	const rejection = checkRequired(directory, term, required);
	if (rejection) return rejection;
	const selectedSources = directory.sources;
	const evidenceRejection = validateSelectedSources(directory, selectedSources, required, leafId);
	if (evidenceRejection) return evidenceRejection;
	return admitted(directory, required, term, selectedSources, leafId);
}

function admitURadiance(
	directory: FieldQueryDirectory,
	query: Extract<FieldQuery, { kind: 'u-radiance' }>,
	leafId: string,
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
	if (query.query.snapshotKey !== directory.snapshotKey)
		return rejected(
			'identity-mismatch',
			'U query snapshot differs from the reconstructed field snapshot.',
		);
	if (query.query.fieldGeneration !== directory.fieldGeneration)
		return rejected(
			'identity-mismatch',
			'U query field generation differs from the reconstructed field.',
		);
	if (query.query.materialGeneration !== directory.binding.materialGeneration)
		return rejected(
			'identity-mismatch',
			'U query material generation differs from the field binding.',
		);
	if (query.query.responseGeneration !== directory.binding.responseGeneration)
		return rejected(
			'identity-mismatch',
			'U query response generation differs from the field binding.',
		);
	if (query.query.frameGeneration !== directory.binding.frameGeneration)
		return rejected(
			'identity-mismatch',
			'U query frame generation differs from the field binding.',
		);
	if (query.query.address.side !== directory.binding.side)
		return rejected('identity-mismatch', 'U query surface side differs from the field binding.');
	if (JSON.stringify(query.query.spectral) !== JSON.stringify(directory.spectral))
		return rejected('spectral-mismatch', 'U query spectral model differs from the field basis.');
	if (JSON.stringify(query.query.units) !== JSON.stringify(directory.units))
		return rejected('unit-mismatch', 'U query units differ from the reconstructed field units.');
	if (directory.units.measure !== 'radiance')
		return rejected('unit-mismatch', 'U radiance admission requires radiance field units.');
	let selectedSources: readonly string[];
	if (query.query.sourceFilter === null) {
		selectedSources = directory.sources;
	} else {
		if (query.query.sourceFilter.length === 0)
			return rejected('invalid-query', 'U source filter must not be empty.');
		if (query.query.sourceFilter.some((id) => !directory.sources.includes(id)))
			return rejected('invalid-query', 'U source filter names a source outside the field.');
		selectedSources = query.query.sourceFilter;
	}
	const required = [...query.query.requiredMoments];
	const rejection = checkRequired(directory, 'local-u', required);
	if (rejection) return rejection;
	const evidenceRejection = validateSelectedSources(directory, selectedSources, required, leafId);
	if (evidenceRejection) return evidenceRejection;
	return admitted(directory, required, 'local-u', selectedSources, leafId);
}

export function admitFieldQuery(field: ReconstructedField, query: FieldQuery): FieldQueryDecision {
	const directoryResult = fieldQueryDirectory(field);
	if (!directoryResult.ok)
		return rejected(
			'invalid-field',
			`Invalid reconstructed field: ${directoryResult.issues[0]!.code}.`,
		);
	const directory = directoryResult.directory;
	const queryIssues = validateQueryMeasure(query);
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
	const area = directory.areas.get(leafId);
	if (!area)
		return rejected(
			'outside-valid-domain',
			`Leaf ${leafId} is outside the reconstructed valid domain.`,
		);
	if (
		area.coverage === 'missing-coverage' ||
		area.coverage === 'uncertain' ||
		area.coverage === 'withheld'
	)
		return rejected('missing-coverage', `Field area coverage is ${area.coverage}.`);
	// Field area state is authoritative; a caller's supported label cannot override it.
	if (area.areaM2 <= 0) return rejected('missing-coverage', 'Field area has no positive measure.');
	if (query.kind === 'incident') return admitIncident(directory, query, leafId);
	if (query.kind === 'local-q-exitance' || query.kind === 'propagated-q')
		return admitQQuery(directory, query, leafId);
	return admitURadiance(directory, query, leafId);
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

export type { FieldQueryDirectory as BoundFieldQueryDirectory };
