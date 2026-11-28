/**
 * `parameters.ts` — the Section parameter boundary (C.1, N1).
 *
 * Validation is a defensive boundary, not a second schema for the family.
 * Nothing is normalized silently: a non-unit direction, a non-orthogonal pair,
 * a zero depth or an unknown filter kind is refused with its path.
 */
import type { PlanIssue, PlanSourceKind } from '../representation/types';
import { PLAN_SOURCE_KINDS } from '../representation/types';
import type { SectionParameters, SectionSourceContext } from './types';

export function isFiniteSectionNumber(value: number): boolean {
	return typeof value === 'number' && Number.isFinite(value);
}

function isFiniteVec2(value: readonly [number, number]): boolean {
	return isFiniteSectionNumber(value[0]) && isFiniteSectionNumber(value[1]);
}

function isUnit(value: readonly [number, number]): boolean {
	const length = Math.hypot(value[0], value[1]);
	return Math.abs(length - 1) <= 1e-9;
}

function isOrthogonal(left: readonly [number, number], right: readonly [number, number]): boolean {
	return Math.abs(left[0] * right[0] + left[1] * right[1]) <= 1e-9;
}

/**
 * Every reason the parameters or context cannot be evaluated, in a fixed order.
 * The caller turns a list entirely under `$.context` into `invalid-context`.
 */
export function sectionParameterIssues(
	parameters: SectionParameters,
	context: SectionSourceContext,
): PlanIssue[] {
	const issues: PlanIssue[] = [];
	const push = (path: string, code: string, message: string): void => {
		issues.push({ path, code, message });
	};
	if (!isFiniteVec2(parameters.origin)) {
		push('$.origin', 'non-finite-number', 'the cut origin must be a finite project-world XZ pair');
	}
	if (!isFiniteVec2(parameters.along) || !isUnit(parameters.along)) {
		push('$.along', 'invalid-vector', 'along must be a finite unit plan vector');
	}
	if (!isFiniteVec2(parameters.normal) || !isUnit(parameters.normal)) {
		push('$.normal', 'invalid-vector', 'normal must be a finite unit plan vector');
	}
	if (isFiniteVec2(parameters.along) && isFiniteVec2(parameters.normal)) {
		if (!isOrthogonal(parameters.along, parameters.normal)) {
			push('$.normal', 'not-orthogonal', 'normal must be perpendicular to along');
		}
	}
	if (!isFiniteSectionNumber(parameters.halfLength) || parameters.halfLength <= 0) {
		push(
			'$.halfLength',
			'out-of-range',
			'the lateral half-length must be a finite number of metres greater than zero',
		);
	}
	if (!isFiniteSectionNumber(parameters.depthMeters) || parameters.depthMeters <= 0) {
		push(
			'$.depthMeters',
			'out-of-range',
			'the depth is required and must be a finite number of metres greater than zero',
		);
	}
	if (!isFiniteSectionNumber(parameters.datumMeters)) {
		push('$.datumMeters', 'non-finite-number', 'the level datum must be finite');
	}
	if (parameters.sourceKindFilter !== null) {
		const seen = new Set<PlanSourceKind>();
		for (const [index, kind] of parameters.sourceKindFilter.entries()) {
			if (!(PLAN_SOURCE_KINDS as readonly string[]).includes(kind)) {
				push(
					`$.sourceKindFilter[${index}]`,
					'unknown-tag',
					`"${kind}" is not an admitted plan source kind`,
				);
				continue;
			}
			if (seen.has(kind)) {
				push(
					`$.sourceKindFilter[${index}]`,
					'duplicate-tag',
					`"${kind}" is repeated in the source-kind filter`,
				);
			}
			seen.add(kind);
		}
	}
	if (context.generationId.trim() === '') {
		push(
			'$.context.generationId',
			'invalid-identity',
			'the compile generation must be a nonempty identity',
		);
	}
	return issues;
}

/** Refuse invalid parameters/context, or return the issues to report. */
export function sectionParameterRefusal(
	parameters: SectionParameters,
	context: SectionSourceContext,
): {
	readonly code: 'invalid-parameters' | 'invalid-context';
	readonly issues: PlanIssue[];
} | null {
	const issues = sectionParameterIssues(parameters, context);
	if (issues.length === 0) return null;
	const invalidContext = issues.every((issue) => issue.path.startsWith('$.context'));
	return { code: invalidContext ? 'invalid-context' : 'invalid-parameters', issues };
}
