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
	isOwnedReconstructedField,
	readOwnedFieldEvidence,
	samplingEvidenceKey,
	sourceMomentKey,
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
import {
	admitOperatorSolutionForPatches,
	operatorSolutionKey,
	validateOperatorSolutionReference,
	type OperatorSolutionReference,
} from './operator';
import { validateUReceiverQuery, type UReceiverQuery } from './u-receiver';
import { validateSpectralModel, type SpectralModel } from './units';
import { isNonEmptyString, type ValidationIssue } from './contract';
import {
	admitted,
	checkRequired,
	dedupeMoments,
	rejected,
	validateMeasuredSurface,
	validateQueryMeasure,
	validateSelectedSources,
} from './field-query-validation';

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
			readonly solution: OperatorSolutionReference;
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
	| 'solution-withheld'
	| 'sampled-zero-evidence-mismatch'
	| 'replay-only-requires-events';

export type FieldQueryQuality = 'physical-measurement' | 'provisional' | 'sampled-zero';

/**
 * Explicit exitance-to-radiance conversion boundary:
 * - `'exitance-to-radiance-div-pi'`: field stores reflected exitance `L_Q / B_c` (W/m²),
 *   so the consumer divides by π once to obtain radiance `H_Q = (L_Q + B_c - b_c) / π`.
 * - `'none'`: field already matches the requested physical unit; do not divide by π again.
 */
export type FieldQueryUnitConversion = 'none' | 'exitance-to-radiance-div-pi';

export type FieldQueryDecision =
	| {
			readonly status: 'admitted';
			readonly requiredMoments: readonly MomentRequirement[];
			readonly source: 'field' | 'replay';
			readonly quality: FieldQueryQuality;
			readonly selectedSources: readonly string[];
			readonly unitConversion: FieldQueryUnitConversion;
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

export type FieldMomentEvidence = {
	readonly record: ReconstructedMoment;
	readonly leaves: ReadonlySet<string>;
	readonly nonzeroLeaves: ReadonlySet<string>;
	readonly sampled: boolean;
	readonly allMiss: boolean;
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
	readonly samplingByKey: ReadonlyMap<string, FieldSamplingRecord>;
	readonly sourceMoments: ReadonlyMap<string, readonly ReconstructedMoment[]>;
	readonly momentEvidenceByKey: ReadonlyMap<string, FieldMomentEvidence>;
	readonly terms: ReconstructedField['coverage']['terms'];
	readonly operatorKey: string | null;
	readonly solutionGeneration: string | null;
	readonly solution: ReconstructedField['reconstruction']['solution'];
	readonly storageValidated: boolean;
	readonly replayOnly: boolean;
};

type DirectoryResult =
	| { readonly ok: true; readonly directory: FieldQueryDirectory }
	| { readonly ok: false; readonly issues: readonly ValidationIssue[] };

const directoryCache = new WeakMap<object, DirectoryResult>();
const EMPTY_LEAF_SET: ReadonlySet<string> = new Set();

function internalFieldQueryDirectory(field: ReconstructedField): DirectoryResult {
	const owned = isOwnedReconstructedField(field);
	const cached = owned ? directoryCache.get(field as unknown as object) : undefined;
	if (cached) return cached;
	// A mutable reader result is inspected as metadata only and never cached;
	// physical admission requires an owned immutable generation.
	const metadataIssues = validateReconstructedFieldMetadata(field);
	if (metadataIssues.length) {
		const result: DirectoryResult = Object.freeze({
			ok: false as const,
			issues: Object.freeze([...metadataIssues]),
		});
		if (owned) directoryCache.set(field as unknown as object, result);
		return result;
	}
	const ownedEvidence = owned ? readOwnedFieldEvidence(field) : null;
	const areas = new Map<string, FieldAreaRecord>();
	for (const area of field.validDomain.areas)
		areas.set(
			area.leafId,
			Object.freeze({
				leafId: area.leafId,
				areaM2: area.areaM2,
				coverage: area.coverage,
			}),
		);
	const sampling = new Map<string, FieldSamplingRecord[]>();
	const samplingByKey = new Map<string, FieldSamplingRecord>();
	for (const entry of field.sampling) {
		const record = Object.freeze({
			sourceId: entry.sourceId,
			replicateId: entry.replicateId,
			roots: entry.roots,
			misses: entry.misses,
			state: entry.state,
		});
		const list = sampling.get(entry.sourceId) ?? [];
		list.push(record);
		sampling.set(entry.sourceId, list);
		samplingByKey.set(samplingEvidenceKey(entry.sourceId, entry.replicateId), record);
	}
	const frozenSampling = new Map<string, readonly FieldSamplingRecord[]>();
	for (const [sourceId, list] of sampling) frozenSampling.set(sourceId, Object.freeze(list));
	const sourceMoments = new Map<string, ReconstructedMoment[]>();
	const momentEvidenceByKey = new Map<string, FieldMomentEvidence>();
	for (const moment of field.sourceMoments) {
		const list = sourceMoments.get(moment.sourceId) ?? [];
		list.push(moment);
		sourceMoments.set(moment.sourceId, list);
		const key = sourceMomentKey(moment.sourceId, moment.replicateId, moment.moment);
		const evidence = samplingByKey.get(samplingEvidenceKey(moment.sourceId, moment.replicateId));
		// Owned fields reuse the leaf/nonzero evidence computed once at validated
		// ownership transfer. Unowned provisional fields never read payload values
		// during metadata-only preflight.
		const precomputed = ownedEvidence?.momentByKey.get(key);
		const sampled = Boolean(evidence && evidence.state === 'sampled' && evidence.roots > 0);
		const allMiss = Boolean(sampled && evidence && evidence.misses === evidence.roots);
		momentEvidenceByKey.set(
			key,
			Object.freeze({
				record: moment,
				leaves: precomputed?.leaves ?? EMPTY_LEAF_SET,
				nonzeroLeaves: precomputed?.nonzeroLeaves ?? EMPTY_LEAF_SET,
				sampled,
				allMiss,
			}),
		);
	}
	const directory: FieldQueryDirectory = Object.freeze({
		snapshotKey: field.snapshotKey,
		fieldGeneration: field.fieldGeneration,
		partitionGeneration: field.partitionGeneration,
		basisGeneration: field.basisGeneration,
		spectral: field.spectral,
		units: field.units,
		binding: field.binding,
		moments: new Set(field.moments),
		sources: Object.freeze([...field.sources]),
		areas,
		sampling: frozenSampling,
		samplingByKey,
		sourceMoments,
		momentEvidenceByKey,
		terms: field.coverage.terms,
		operatorKey: field.reconstruction.operatorKey,
		solutionGeneration: field.reconstruction.solutionGeneration,
		solution: field.reconstruction.solution,
		storageValidated: owned,
		replayOnly: field.replayOnly,
	});
	const result: DirectoryResult = Object.freeze({ ok: true as const, directory });
	if (owned) directoryCache.set(field as unknown as object, result);
	return result;
}

/** Metadata-only preflight directory. Returns an isolated snapshot; cached index stays private. */
export function fieldQueryDirectory(field: ReconstructedField): DirectoryResult {
	const result = internalFieldQueryDirectory(field);
	if (!result.ok) return { ok: false, issues: [...result.issues] };
	const d = result.directory;
	return {
		ok: true,
		directory: Object.freeze({
			...d,
			moments: new Set(d.moments),
			sources: Object.freeze([...d.sources]),
			areas: new Map(d.areas),
			sampling: new Map(d.sampling),
			samplingByKey: new Map(d.samplingByKey),
			sourceMoments: new Map(d.sourceMoments),
			momentEvidenceByKey: new Map(d.momentEvidenceByKey),
		}),
	};
}

export type CoverageTerm = 'incident-field' | 'local-q' | 'local-u' | 'propagated-q';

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
		const referenceIssues = validateOperatorSolutionReference(query.solution);
		if (referenceIssues.length)
			return rejected(
				'invalid-query',
				'Propagated Q query requires a complete solution reference.',
			);
		if (directory.solution === null)
			return rejected(
				'identity-mismatch',
				'Propagated Q query requires an admitted solution on the field.',
			);
		if (operatorSolutionKey(query.solution) !== operatorSolutionKey(directory.solution.reference))
			return rejected(
				'identity-mismatch',
				'Propagated Q solution reference differs from the current field solution.',
			);
		const contributingPatches = [
			...new Set(
				query.measure.exchangeOverlaps
					.filter((overlap) => overlap.areaM2 > 0)
					.map((overlap) => overlap.key),
			),
		];
		if (contributingPatches.length === 0)
			return rejected(
				'solution-withheld',
				'Propagated Q query measure has no positive exchange patch overlap.',
			);
		if (!contributingPatches.includes(query.solution.patchId))
			return rejected(
				'identity-mismatch',
				`Propagated Q solution patch ${query.solution.patchId} is not on the measured exchange support.`,
			);
		const admission = admitOperatorSolutionForPatches(
			directory.solution.lease,
			query.solution,
			contributingPatches,
		);
		if (admission.status !== 'admitted')
			return rejected(
				'solution-withheld',
				`Propagated Q solution is not admitted: ${admission.reason}.`,
			);
	}
	const rejection = checkRequired(directory, term, required);
	if (rejection) return rejection;
	const selectedSources = directory.sources;
	const evidenceRejection = validateSelectedSources(directory, selectedSources, required, leafId);
	if (evidenceRejection) return evidenceRejection;
	const unitConversion: FieldQueryUnitConversion =
		query.kind === 'propagated-q' && directory.units.measure === 'exitance'
			? 'exitance-to-radiance-div-pi'
			: 'none';
	return admitted(directory, required, term, selectedSources, leafId, unitConversion);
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
	const directoryResult = internalFieldQueryDirectory(field);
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
	const addressIssues = validateSurfaceAddress(query.measure.address);
	if (addressIssues.length)
		return rejected('invalid-query', 'Invalid surface address on the measured surface.');
	if (query.measure.address.side !== directory.binding.side)
		return rejected(
			'identity-mismatch',
			'Measured surface side differs from the reconstructed field binding.',
		);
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
