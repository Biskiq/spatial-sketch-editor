/** The Plan evaluation's parameter boundary and finite-value predicates. */
import type { LayoutVec2 } from '../../geometry/coordinates';
import type { PlanIssue, PlanParameters, PlanSourceContext } from './types';
import { PLAN_SOURCE_KINDS } from './types';

export function isFiniteNumber(value: number): boolean {
	return typeof value === 'number' && Number.isFinite(value);
}

export function finiteVec2(value: LayoutVec2 | undefined): boolean {
	return value !== undefined && isFiniteNumber(value[0]) && isFiniteNumber(value[1]);
}

/** Parameter validation is a defensive boundary, not a second schema for the family. */
export function parameterIssues(
	parameters: PlanParameters,
	context: PlanSourceContext,
): PlanIssue[] {
	const issues: PlanIssue[] = [];
	const push = (path: string, code: string, message: string): void => {
		issues.push({ path, code, message });
	};
	if (!isFiniteNumber(parameters.cutHeightMeters)) {
		push(
			'$.cutHeightMeters',
			'non-finite-number',
			'the cut height must be a finite number of meters relative to the level datum',
		);
	}
	if (!isFiniteNumber(parameters.depthMeters) || parameters.depthMeters <= 0) {
		push(
			'$.depthMeters',
			'out-of-range',
			'the depth is required and must be a finite number of meters greater than zero',
		);
	}
	if (parameters.lateralSpanHalfWidthMeters !== null) {
		if (
			!isFiniteNumber(parameters.lateralSpanHalfWidthMeters) ||
			parameters.lateralSpanHalfWidthMeters <= 0
		) {
			push(
				'$.lateralSpanHalfWidthMeters',
				'out-of-range',
				'a declared lateral span must be a finite half-width greater than zero, or null for unbounded coverage',
			);
		}
	}
	if (parameters.sourceKindFilter !== null) {
		if (parameters.sourceKindFilter.length === 0) {
			push(
				'$.sourceKindFilter',
				'invalid-value',
				'a declared source-kind filter must admit at least one kind, or be null for no filter',
			);
		}
		for (const [index, kind] of parameters.sourceKindFilter.entries()) {
			if (!(PLAN_SOURCE_KINDS as readonly string[]).includes(kind)) {
				push(
					`$.sourceKindFilter[${index}]`,
					'unknown-tag',
					`"${kind}" is not an admitted plan source kind`,
				);
			}
		}
	}
	if (context.generationId.trim() === '') {
		push(
			'$.context.generationId',
			'invalid-identity',
			'the compile generation must be a nonempty identity',
		);
	}
	if (!finiteVec2(context.target)) {
		push(
			'$.context.target',
			'invalid-vector',
			'the inspection target must be a finite project-world XZ pair',
		);
	}
	if (!isFiniteNumber(context.datumMeters)) {
		push(
			'$.context.datumMeters',
			'non-finite-number',
			'the level datum must be a finite number of project-world meters',
		);
	}
	return issues;
}
