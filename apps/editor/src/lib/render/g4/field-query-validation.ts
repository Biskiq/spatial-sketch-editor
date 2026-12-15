/** G4 · field query shape and measure validation helpers. */
import { issue, isNonEmptyString, type ValidationIssue } from './contract';
import type { SurfaceMeasure } from './address';
import type { MomentRequirement } from './response';
import type {
	CoverageTerm,
	FieldQueryDecision,
	FieldQueryDirectory,
	QueryRejectionCode,
} from './field-query';

export function rejected(
	code: QueryRejectionCode,
	reason: string,
	missingFunctional: readonly MomentRequirement[] = [],
): FieldQueryDecision {
	return { status: 'rejected', code, missingFunctional: [...missingFunctional], reason };
}

export function dedupeMoments(moments: readonly MomentRequirement[]): MomentRequirement[] {
	return [...new Set(moments)];
}

export function valueIsNonzero(value: unknown): boolean {
	if (typeof value === 'number') return value !== 0;
	return Array.isArray(value) && value.some((entry) => entry !== 0);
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

export function validateMeasuredSurface(measure: SurfaceMeasure): ValidationIssue[] {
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
