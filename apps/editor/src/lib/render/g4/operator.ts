/**
 * G4 · Q-exchange overlap map, operator leases and reflection accounting.
 *
 * The operator is applied only to eligible reflected (class Q) exchange data.
 * Its lease freezes the overlap map, operator and reciprocal generations, Q
 * mask, reflectance and solver options, and the factored operator keyed by
 * matrix and basis generation. An incomplete factorization, or one whose
 * operator, reciprocal generation, basis or reflectance changed, is never
 * reused.
 *
 * A solve carries either an incident-H0 RHS (reflectivity applied once by the
 * solve) or an already-reflected RHS (reflectivity not applied again) with an
 * explicit tag — preventing the existing double-reflection trap. Modes that
 * write caustic RHS/solution data declare that ordinary path sums are
 * unaffected; ordinary sums remain independent of caustic-only updates.
 */
import { PATH_LETTER_BITS, validatePathMask, type PathMask } from './coverage';
import { validateResponseOutputPolicy, type ResponseOutputPolicy } from './response';
import {
	G4_IDENTITY_VERSION,
	assertValid,
	freezeContract,
	issue,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export {
	createOverlapMap,
	readOverlapMap,
	validateOverlapMap,
	type OverlapEntry,
	type OverlapMap,
} from './overlap';

export type OperatorSignature = {
	readonly patches: readonly string[];
	readonly overlapKey: string;
	readonly operatorGeneration: string;
	readonly reciprocalOperatorGeneration: string;
	readonly qMask: PathMask;
	readonly reflectanceKey: string;
	readonly solverOptionsKey: string;
};

export type OperatorFactorEntry = {
	/** Matrix generation key (for example `operatorGeneration/partitionGeneration`). */
	readonly matrixKey: string;
	/** Response/function basis key for the factorization. */
	readonly basisKey: string;
	/** Frozen reciprocal factorization key; empty is not permitted for reuse. */
	readonly reciprocalKey: string;
	readonly key: string;
};

export type OperatorFactorSet = {
	readonly complete: true;
	readonly entries: readonly OperatorFactorEntry[];
};

export type OperatorRhsQuantity = ResponseOutputPolicy;

export type OperatorRhsSolution = {
	readonly rhsId: string;
	readonly rhsInput: 'incident-h0' | 'already-reflected';
	/** True only when the solve itself applied reflectivity exactly once. */
	readonly reflectanceApplied: boolean;
	readonly solutionGeneration: string;
	readonly residual: number;
	readonly bound: number;
	readonly q: OperatorRhsQuantity | null;
	readonly withheld: { readonly reason: string } | null;
};

export type OperatorLease = {
	readonly identityVersion: 1;
	readonly leaseId: string;
	readonly signature: OperatorSignature;
	readonly factors: OperatorFactorSet;
	readonly solutions: readonly OperatorRhsSolution[];
};

function validateOperatorSignature(signature: unknown, path: string, issues: ValidationIssue[]) {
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
		'reflectanceKey',
		'solverOptionsKey',
	] as const)
		if (!isNonEmptyString(s[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-operator-signature', `${key} must be a nonempty string.`),
			);
	for (const problem of validatePathMask(s.qMask, `${path}.qMask`)) issues.push(problem);
	if (Number.isInteger(s.qMask)) {
		const mask = s.qMask as number;
		if ((mask & PATH_LETTER_BITS.Q) === 0)
			issues.push(issue(`${path}.qMask`, 'missing-q-class', 'Q mask must include class Q.'));
		if ((mask & (PATH_LETTER_BITS.S | PATH_LETTER_BITS.U)) !== 0)
			issues.push(
				issue(
					`${path}.qMask`,
					'non-q-in-q-mask',
					'Q exchange mask must not include S or U classes.',
				),
			);
	}
}

function validateSolution(solution: unknown, path: string, issues: ValidationIssue[]) {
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
		if (!outIssues.length) {
			const q = s.q as ResponseOutputPolicy;
			const checkNonneg = (value: number, p: string) => {
				if (!isNonNegativeFinite(value))
					issues.push(
						issue(p, 'negative-solve-output', 'Solve q values must be finite and nonnegative.'),
					);
			};
			if (q.kind === 'rgb')
				q.value.forEach((value, index) => {
					checkNonneg(value, `${path}.q.value[${index}]`);
				});
			else if (q.kind === 'monochromatic') checkNonneg(q.value, `${path}.q.value`);
			else
				q.nodes.forEach((node, index) => {
					checkNonneg(node.value, `${path}.q.nodes[${index}].value`);
				});
		}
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
}

export function validateOperatorLease(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-operator-lease', 'An operator lease is required.'));
		return issues;
	}
	const lease = value as Record<string, unknown>;
	if (lease.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	if (!isNonEmptyString(lease.leaseId))
		issues.push(issue(`${path}.leaseId`, 'invalid-lease-id', 'Lease id is required.'));
	validateOperatorSignature(lease.signature, `${path}.signature`, issues);
	const factors = lease.factors as Record<string, unknown> | undefined;
	if (typeof factors !== 'object' || factors === null) {
		issues.push(issue(`${path}.factors`, 'missing-factors', 'Factor set is required.'));
	} else {
		if (factors.complete !== true)
			issues.push(
				issue(
					`${path}.factors.complete`,
					'incomplete-factorization',
					'An operator lease cannot reuse an incomplete factorization.',
				),
			);
		if (!Array.isArray(factors.entries) || factors.entries.length === 0) {
			issues.push(
				issue(
					`${path}.factors.entries`,
					'missing-factor-entries',
					'At least one factored operator/basis entry is required.',
				),
			);
		} else {
			const keys = new Set<string>();
			factors.entries.forEach((raw, index) => {
				const base = `${path}.factors.entries[${index}]`;
				const entry = raw as Record<string, unknown>;
				if (typeof entry !== 'object' || entry === null) {
					issues.push(issue(base, 'invalid-factor-entry', 'Factor entry must be an object.'));
					return;
				}
				for (const key of ['matrixKey', 'basisKey', 'reciprocalKey', 'key'] as const)
					if (!isNonEmptyString(entry[key]))
						issues.push(
							issue(`${base}.${key}`, 'invalid-factor-key', `${key} must be a nonempty string.`),
						);
				if (isNonEmptyString(entry.matrixKey) && isNonEmptyString(entry.basisKey)) {
					const pair = `${entry.matrixKey}|${entry.basisKey}`;
					if (keys.has(pair))
						issues.push(
							issue(base, 'duplicate-factor-entry', 'Factors must be unique per matrix and basis.'),
						);
					keys.add(pair);
				}
			});
		}
	}
	if (!Array.isArray(lease.solutions)) {
		issues.push(issue(`${path}.solutions`, 'missing-solutions', 'RHS solutions must be a list.'));
	} else {
		const rhsIds = new Set<string>();
		lease.solutions.forEach((solution, index) => {
			validateSolution(solution, `${path}.solutions[${index}]`, issues);
			const id = (solution as Record<string, unknown> | undefined)?.rhsId;
			if (typeof id === 'string') {
				if (rhsIds.has(id))
					issues.push(
						issue(
							`${path}.solutions[${index}].rhsId`,
							'duplicate-rhs-id',
							'RHS ids must be unique per lease.',
						),
					);
				rhsIds.add(id);
			}
		});
	}
	return issues;
}

export function readOperatorLease(value: unknown, path = '$'): ValidationResult<OperatorLease> {
	return resultOf<OperatorLease>(validateOperatorLease(value, path), value);
}

export function createOperatorLease(value: OperatorLease): OperatorLease {
	return freezeContract(assertValid('OperatorLease', readOperatorLease(value)));
}

export function operatorFactorGuardKey(lease: OperatorLease): string {
	const s = lease.signature;
	return JSON.stringify([
		'g4-operator-factors/v1',
		s.patches,
		s.overlapKey,
		s.operatorGeneration,
		s.reciprocalOperatorGeneration,
		s.qMask,
		s.reflectanceKey,
		s.solverOptionsKey,
		lease.factors.entries.map((entry) => [
			entry.matrixKey,
			entry.basisKey,
			entry.reciprocalKey,
			entry.key,
		]),
	]);
}

export type FactorReuseContext = OperatorSignature;

export type FactorReuseDecision = {
	readonly reusable: boolean;
	readonly reasons: readonly string[];
};

/**
 * A frozen lease may reuse factors only if the complete signature — including
 * the reciprocal operator generation — still matches and every factor entry
 * is present with its reciprocal key.
 */
export function canReuseOperatorFactors(
	lease: OperatorLease,
	current: FactorReuseContext,
): FactorReuseDecision {
	const reasons: string[] = [];
	if (!lease.factors.complete) reasons.push('incomplete-factorization');
	if (lease.factors.entries.length === 0) reasons.push('missing-factor-entries');
	const s = lease.signature;
	if (s.overlapKey !== current.overlapKey) reasons.push('overlap-key-changed');
	if (s.operatorGeneration !== current.operatorGeneration)
		reasons.push('operator-generation-changed');
	if (s.reciprocalOperatorGeneration !== current.reciprocalOperatorGeneration)
		reasons.push('reciprocal-operator-generation-changed');
	if (s.qMask !== current.qMask) reasons.push('q-mask-changed');
	if (s.reflectanceKey !== current.reflectanceKey) reasons.push('reflectance-key-changed');
	if (s.solverOptionsKey !== current.solverOptionsKey) reasons.push('solver-options-changed');
	if (JSON.stringify(s.patches) !== JSON.stringify(current.patches))
		reasons.push('patches-changed');
	for (const entry of lease.factors.entries) {
		if (!isNonEmptyString(entry.reciprocalKey)) reasons.push('missing-reciprocal-factor');
		if (!isNonEmptyString(entry.key)) reasons.push('missing-factor-key');
	}
	return { reusable: reasons.length === 0, reasons };
}

/** True when a source RHS tag and reflection flag obey exactly-once reflection. */
export function checkRhsReflection(
	rhsInput: 'incident-h0' | 'already-reflected',
	reflectanceApplied: boolean,
): ValidationResult<true> {
	const valid =
		(rhsInput === 'incident-h0' && reflectanceApplied) ||
		(rhsInput === 'already-reflected' && !reflectanceApplied);
	return valid
		? { ok: true, value: true }
		: {
				ok: false,
				issues: [
					issue(
						'$.rhsInput',
						rhsInput === 'incident-h0' ? 'missing-single-reflection' : 'double-reflection',
						rhsInput === 'incident-h0'
							? 'An incident-H0 RHS must be reflected once.'
							: 'An already-reflected RHS must not be reflected again.',
					),
				],
			};
}

/** A caustic RHS update may only touch caustic exchange data, never ordinary sums. */
export type OrdinaryPathSums = {
	readonly generation: string;
	readonly bytes: number;
	readonly ordinaryPathKey: string;
	readonly isolation: 'independent-of-caustic-rhs';
};

export type CausticRhsUpdate = {
	readonly kind: 'caustic-rhs-only';
	readonly affectsOrdinary: false;
	readonly ordinaryGeneration: string;
	readonly rhsId: string;
	readonly operatorLeaseId: string;
	readonly solutionGeneration: string;
	readonly updateKey: string;
};

export type OrdinaryIsolationResult = {
	readonly ordinary: OrdinaryPathSums;
	readonly update: CausticRhsUpdate;
	readonly ordinaryBytesUnchanged: true;
};

export function applyCausticRhsUpdate(
	ordinary: OrdinaryPathSums,
	update: CausticRhsUpdate,
): ValidationResult<OrdinaryIsolationResult> {
	const issues: ValidationIssue[] = [];
	if (!isNonEmptyString(ordinary.generation) || !isNonEmptyString(ordinary.ordinaryPathKey))
		issues.push(
			issue('$.ordinary', 'invalid-ordinary-sums', 'Ordinary path sums need generation and key.'),
		);
	if (!isNonNegativeInteger(ordinary.bytes))
		issues.push(
			issue(
				'$.ordinary.bytes',
				'invalid-ordinary-bytes',
				'Ordinary bytes must be a nonnegative integer.',
			),
		);
	if (ordinary.isolation !== 'independent-of-caustic-rhs')
		issues.push(
			issue(
				'$.ordinary.isolation',
				'ordinary-not-isolated',
				'Ordinary sums must declare isolation from caustic RHS.',
			),
		);
	if (update.kind !== 'caustic-rhs-only')
		issues.push(
			issue('$.update.kind', 'caustic-update-not-isolated', 'Update must be caustic-rhs-only.'),
		);
	if (update.affectsOrdinary !== false)
		issues.push(
			issue(
				'$.update.affectsOrdinary',
				'caustic-touches-ordinary',
				'Caustic RHS updates must not affect ordinary sums.',
			),
		);
	if (update.ordinaryGeneration !== ordinary.generation)
		issues.push(
			issue(
				'$.update.ordinaryGeneration',
				'ordinary-generation-mismatch',
				'Caustic update must reference the unchanged ordinary generation.',
			),
		);
	for (const key of ['rhsId', 'operatorLeaseId', 'solutionGeneration', 'updateKey'] as const)
		if (!isNonEmptyString(update[key]))
			issues.push(issue(`$.update.${key}`, 'invalid-caustic-update', `${key} is required.`));
	if (issues.length) return { ok: false, issues };
	return {
		ok: true,
		value: { ordinary, update, ordinaryBytesUnchanged: true },
	};
}
