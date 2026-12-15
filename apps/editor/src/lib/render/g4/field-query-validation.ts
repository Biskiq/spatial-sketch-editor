/** G4 · field query shape, measure and source-evidence validation helpers. */
import { issue, type ValidationIssue } from './contract';
import { validateSurfaceMeasure, type SurfaceMeasure } from './address';
import { sourceMomentKey } from './reconstructed';
import type { MomentRequirement } from './response';
import type {
	CoverageTerm,
	FieldQueryDecision,
	FieldQueryDirectory,
	FieldQueryUnitConversion,
	QueryRejectionCode,
} from './field-query';

export function rejected(
	code: QueryRejectionCode,
	reason: string,
	missingFunctional: readonly MomentRequirement[] = [],
): FieldQueryDecision {
	return Object.freeze({
		status: 'rejected',
		code,
		missingFunctional: Object.freeze([...missingFunctional]),
		reason,
	});
}

export function dedupeMoments(moments: readonly MomentRequirement[]): MomentRequirement[] {
	return [...new Set(moments)];
}

export function validateQueryMeasure(query: unknown): ValidationIssue[] {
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

export function checkRequired(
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

/** Validate the partition-bound surface measure in full before query admission. */
export function validateMeasuredSurface(measure: SurfaceMeasure): ValidationIssue[] {
	return validateSurfaceMeasure(measure, '$.measure');
}

export function validateSelectedSources(
	directory: FieldQueryDirectory,
	sources: readonly string[],
	required: readonly MomentRequirement[],
	leafId: string,
): FieldQueryDecision | null {
	if (sources.length === 0)
		return rejected('invalid-query', 'Selected source set must not be empty.');
	const area = directory.areas.get(leafId);
	for (const sourceId of sources) {
		const samplingRecords = directory.sampling.get(sourceId) ?? [];
		if (samplingRecords.length === 0)
			return rejected(
				'missing-sampling-evidence',
				`Source ${sourceId} has no sampling evidence.`,
				required,
			);
		for (const samplingEntry of samplingRecords) {
			if (samplingEntry.state !== 'sampled' || samplingEntry.roots <= 0)
				return rejected(
					'missing-sampling-evidence',
					`Source ${sourceId} replicate ${String(samplingEntry.replicateId)} has no positive sampled root support.`,
					required,
				);
		}
		for (const samplingEntry of samplingRecords) {
			const allMiss = samplingEntry.misses === samplingEntry.roots;
			for (const moment of required) {
				const record = directory.momentEvidenceByKey.get(
					sourceMomentKey(sourceId, samplingEntry.replicateId, moment),
				);
				if (!record)
					return rejected(
						'missing-functional',
						`Source ${sourceId} replicate ${String(samplingEntry.replicateId)} has no stored ${moment} evidence.`,
						[moment],
					);
				if (!directory.storageValidated) continue;
				if (allMiss) {
					if (record.nonzeroLeaves.has(leafId))
						return rejected(
							'sampled-zero-evidence-mismatch',
							`Source ${sourceId} replicate ${String(samplingEntry.replicateId)} is all-miss but carries nonzero ${moment} evidence for leaf ${leafId}.`,
							[moment],
						);
					continue;
				}
				if (!record.leaves.has(leafId))
					return rejected(
						'missing-functional',
						`Source ${sourceId} replicate ${String(samplingEntry.replicateId)} has no ${moment} value for leaf ${leafId}.`,
						[moment],
					);
				if (area?.coverage === 'sampled-zero' && record.nonzeroLeaves.has(leafId))
					return rejected(
						'sampled-zero-evidence-mismatch',
						`Leaf ${leafId} is sampled-zero but carries nonzero ${moment} evidence.`,
						[moment],
					);
			}
		}
	}
	return null;
}

export function admitted(
	directory: FieldQueryDirectory,
	required: readonly MomentRequirement[],
	term: CoverageTerm,
	selectedSources: readonly string[],
	leafId: string,
	unitConversion: FieldQueryUnitConversion = 'none',
): FieldQueryDecision {
	if (selectedSources.length === 0)
		return rejected('invalid-query', 'Selected source set must not be empty.');
	const termStatus = directory.terms[term].status === 'provisional';
	const area = directory.areas.get(leafId);
	const allSelectedAllMiss =
		selectedSources.length > 0 &&
		selectedSources.every((sourceId) => {
			const samplingRecords = directory.sampling.get(sourceId) ?? [];
			return (
				samplingRecords.length > 0 &&
				samplingRecords.every(
					(entry) =>
						entry.state === 'sampled' &&
						entry.roots > 0 &&
						entry.misses === entry.roots &&
						required.every((moment) => {
							const record = directory.momentEvidenceByKey.get(
								sourceMomentKey(sourceId, entry.replicateId, moment),
							);
							return Boolean(record && !record.nonzeroLeaves.has(leafId));
						}),
				)
			);
		});
	const sampledZero = area?.coverage === 'sampled-zero' || allSelectedAllMiss;
	return Object.freeze({
		status: 'admitted',
		requiredMoments: Object.freeze([...required]),
		source: 'field',
		quality:
			termStatus || !directory.storageValidated
				? 'provisional'
				: sampledZero
					? 'sampled-zero'
					: 'physical-measurement',
		selectedSources: Object.freeze([...selectedSources]),
		unitConversion,
	});
}
