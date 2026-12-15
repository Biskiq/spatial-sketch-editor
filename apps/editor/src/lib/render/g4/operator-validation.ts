/** G4 · operator signature and RHS solution validation. */
import { PATH_LETTER_BITS, validatePathMask } from './coverage';
import { validateNonnegativeResponseScalars, validateResponseOutputPolicy } from './response';
import { issue, isNonEmptyString, isNonNegativeFinite, type ValidationIssue } from './contract';

export function validateOperatorSignature(
	signature: unknown,
	path: string,
	issues: ValidationIssue[],
) {
	if (typeof signature !== 'object' || signature === null) {
		issues.push(issue(path, 'missing-operator-signature', 'An operator signature is required.'));
		return;
	}
	const s = signature as Record<string, unknown>;
	if (!Array.isArray(s.patches) || s.patches.length === 0 || !s.patches.every(isNonEmptyString))
		issues.push(
			issue(`${path}.patches`, 'invalid-patches', 'Patches must be a nonempty list of ids.'),
		);
	else if (new Set(s.patches).size !== s.patches.length)
		issues.push(issue(`${path}.patches`, 'duplicate-patch', 'Patch ids must be unique.'));
	for (const key of [
		'overlapKey',
		'operatorGeneration',
		'reciprocalOperatorGeneration',
		'activeSystemKey',
		'reflectanceKey',
		'solverOptionsKey',
	] as const)
		if (!isNonEmptyString(s[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-operator-signature', `${key} must be a nonempty string.`),
			);
	if (s.qMaskRoute !== 'q-exchange' && s.qMaskRoute !== 'explicit-no-q')
		issues.push(
			issue(
				`${path}.qMaskRoute`,
				'invalid-q-mask-route',
				'Q mask route must be q-exchange or explicit-no-q.',
			),
		);
	for (const problem of validatePathMask(s.qMask, `${path}.qMask`)) issues.push(problem);
	if (Number.isInteger(s.qMask)) {
		const mask = s.qMask as number;
		const hasQ = (mask & PATH_LETTER_BITS.Q) !== 0;
		if ((mask & (PATH_LETTER_BITS.S | PATH_LETTER_BITS.U)) !== 0)
			issues.push(
				issue(
					`${path}.qMask`,
					'non-q-in-q-mask',
					'Q exchange mask must not include S or U classes.',
				),
			);
		if (!hasQ && s.qMaskRoute !== 'explicit-no-q')
			issues.push(
				issue(
					`${path}.qMaskRoute`,
					'missing-empty-mask-route',
					'An empty Q mask requires the explicit-no-q route and no fictitious solve.',
				),
			);
		if (hasQ && s.qMaskRoute === 'explicit-no-q')
			issues.push(
				issue(
					`${path}.qMaskRoute`,
					'q-mask-route-disagrees',
					'A mask with class Q selected cannot declare explicit-no-q.',
				),
			);
	}
}

export function validateSolution(solution: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof solution !== 'object' || solution === null) {
		issues.push(issue(path, 'invalid-rhs-solution', 'RHS solution must be an object.'));
		return;
	}
	const s = solution as Record<string, unknown>;
	if (!isNonEmptyString(s.rhsId))
		issues.push(issue(`${path}.rhsId`, 'invalid-rhs-id', 'RHS id is required.'));
	if (s.rhsInput !== 'incident-h0' && s.rhsInput !== 'already-reflected')
		issues.push(
			issue(
				`${path}.rhsInput`,
				'invalid-rhs-input',
				'RHS input must be incident-h0 or already-reflected.',
			),
		);
	if (typeof s.reflectanceApplied !== 'boolean')
		issues.push(
			issue(
				`${path}.reflectanceApplied`,
				'invalid-reflection-flag',
				'reflectanceApplied must be boolean.',
			),
		);
	else if (s.rhsInput === 'incident-h0' && s.reflectanceApplied !== true)
		issues.push(
			issue(
				`${path}.reflectanceApplied`,
				'missing-single-reflection',
				'An incident-H0 solve must apply reflectivity once.',
			),
		);
	else if (s.rhsInput === 'already-reflected' && s.reflectanceApplied !== false)
		issues.push(
			issue(
				`${path}.reflectanceApplied`,
				'double-reflection',
				'An already-reflected RHS must not apply reflectivity again.',
			),
		);
	if (!isNonEmptyString(s.solutionGeneration))
		issues.push(
			issue(
				`${path}.solutionGeneration`,
				'invalid-solution-generation',
				'Solution generation is required.',
			),
		);
	if (!isNonNegativeFinite(s.residual))
		issues.push(
			issue(`${path}.residual`, 'invalid-residual', 'Residual must be finite and nonnegative.'),
		);
	if (!isNonNegativeFinite(s.bound))
		issues.push(
			issue(`${path}.bound`, 'invalid-bound', 'Residual bound must be finite and nonnegative.'),
		);
	const hasQ = s.q !== null && s.q !== undefined;
	const hasWithheld = s.withheld !== null && s.withheld !== undefined;
	if (hasQ === hasWithheld)
		issues.push(
			issue(
				`${path}`,
				'solution-q-xor-withheld',
				'A RHS solution carries either a q field or an explicit withheld record.',
			),
		);
	if (hasQ) {
		const outIssues = validateResponseOutputPolicy(s.q, `${path}.q`);
		issues.push(...outIssues);
		if (!outIssues.length)
			validateNonnegativeResponseScalars(s.q, `${path}.q`, issues, {
				code: 'negative-solve-output',
				message: 'Solve q values must be finite and nonnegative.',
			});
	}
	if (hasWithheld) {
		const w = s.withheld as Record<string, unknown>;
		if (!isNonEmptyString(w.reason))
			issues.push(
				issue(
					`${path}.withheld.reason`,
					'missing-withheld-reason',
					'Withheld solve needs a reason.',
				),
			);
	}
	if (!Array.isArray(s.patchValidity) || s.patchValidity.length === 0) {
		issues.push(
			issue(
				`${path}.patchValidity`,
				'missing-patch-validity',
				'Every solution must declare per-patch validity.',
			),
		);
	} else {
		const patchIds = new Set<string>();
		s.patchValidity.forEach((raw, index) => {
			const base = `${path}.patchValidity[${index}]`;
			if (typeof raw !== 'object' || raw === null) {
				issues.push(issue(base, 'invalid-patch-validity', 'Patch validity must be an object.'));
				return;
			}
			const entry = raw as Record<string, unknown>;
			if (!isNonEmptyString(entry.patchId))
				issues.push(issue(`${base}.patchId`, 'invalid-patch-id', 'Patch id is required.'));
			else if (patchIds.has(entry.patchId))
				issues.push(issue(base, 'duplicate-patch-validity', 'Patch validity ids must be unique.'));
			else patchIds.add(entry.patchId);
			if (entry.state !== 'valid' && entry.state !== 'withheld')
				issues.push(
					issue(`${base}.state`, 'invalid-patch-state', 'Patch state must be valid or withheld.'),
				);
			else if (entry.state === 'withheld' && !isNonEmptyString(entry.reason))
				issues.push(
					issue(
						`${base}.reason`,
						'missing-patch-withheld-reason',
						'A withheld patch needs a reason.',
					),
				);
		});
	}
}

export function validateOperatorSolutionReference(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-solution-reference', 'A solution reference is required.'));
		return issues;
	}
	const reference = value as Record<string, unknown>;
	for (const key of ['leaseId', 'rhsId', 'solutionGeneration', 'patchId'] as const)
		if (!isNonEmptyString(reference[key]))
			issues.push(issue(`${path}.${key}`, 'invalid-solution-reference', `${key} is required.`));
	return issues;
}

export function operatorSolutionKey(reference: {
	readonly leaseId: string;
	readonly rhsId: string;
	readonly solutionGeneration: string;
	readonly patchId: string;
}): string {
	return JSON.stringify([
		'g4-operator-solution/v1',
		reference.leaseId,
		reference.rhsId,
		reference.solutionGeneration,
		reference.patchId,
	]);
}
