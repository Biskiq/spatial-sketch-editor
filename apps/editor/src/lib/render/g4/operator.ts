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
import { type PathMask } from './coverage';
import { type ResponseOutputPolicy } from './response';
import { validateOperatorSignature, validateSolution } from './operator-validation';
import {
	G4_IDENTITY_VERSION,
	assertValid,
	freezeContract,
	issue,
	isNonEmptyString,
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
	/** Explicit route for the mask; empty Q mask must declare explicit-no-q. */
	readonly qMaskRoute: 'q-exchange' | 'explicit-no-q';
	/** Derive from the single resolved term route assignment. */
	readonly activeSystemKey: string;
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
	/** Empty entries are a valid unaccelerated solve. */
	readonly entries: readonly OperatorFactorEntry[];
};

export type OperatorRhsQuantity = ResponseOutputPolicy;

export type OperatorPatchValidity = {
	readonly patchId: string;
	readonly state: 'valid' | 'withheld';
	readonly reason?: string;
};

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
	/** Per-patch applicability; a valid solve can withhold one sourced component. */
	readonly patchValidity: readonly OperatorPatchValidity[];
};

export type OperatorSolutionReference = {
	readonly leaseId: string;
	readonly rhsId: string;
	readonly solutionGeneration: string;
	readonly patchId: string;
};

export type OperatorLease = {
	readonly identityVersion: 1;
	readonly leaseId: string;
	readonly signature: OperatorSignature;
	/** null or empty entries means the optional D1 acceleration cache is absent. */
	readonly factors: OperatorFactorSet | null;
	readonly solutions: readonly OperatorRhsSolution[];
};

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
	const factors = lease.factors as Record<string, unknown> | null | undefined;
	if (factors !== null && factors !== undefined) {
		if (typeof factors !== 'object') {
			issues.push(
				issue(`${path}.factors`, 'invalid-factors', 'Factor set must be an object or null.'),
			);
		} else {
			if (factors.complete !== true)
				issues.push(
					issue(
						`${path}.factors.complete`,
						'incomplete-factorization',
						'A present factorization must be complete; absent acceleration is expressed by null or empty entries.',
					),
				);
			if (!Array.isArray(factors.entries)) {
				issues.push(
					issue(
						`${path}.factors.entries`,
						'invalid-factor-entries',
						'Factor entries must be a list (empty for an unaccelerated lease).',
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
						const pair = JSON.stringify([entry.matrixKey, entry.basisKey]);
						if (keys.has(pair))
							issues.push(
								issue(
									base,
									'duplicate-factor-entry',
									'Factors must be unique per matrix and basis.',
								),
							);
						keys.add(pair);
					}
				});
			}
		}
	}
	const signature = lease.signature as Record<string, unknown> | undefined;
	const patches = Array.isArray(signature?.patches)
		? signature.patches.filter(isNonEmptyString)
		: [];
	if (!Array.isArray(lease.solutions)) {
		issues.push(issue(`${path}.solutions`, 'missing-solutions', 'RHS solutions must be a list.'));
	} else {
		const rhsIds = new Set<string>();
		lease.solutions.forEach((solution, index) => {
			validateSolution(solution, `${path}.solutions[${index}]`, issues);
			const solutionRecord = solution as Record<string, unknown> | undefined;
			if (Array.isArray(solutionRecord?.patchValidity)) {
				const ids = new Set(
					solutionRecord.patchValidity
						.map((entry) => (entry as Record<string, unknown> | undefined)?.patchId)
						.filter(isNonEmptyString),
				);
				for (const patchId of patches)
					if (!ids.has(patchId))
						issues.push(
							issue(
								`${path}.solutions[${index}].patchValidity`,
								'missing-patch-validity',
								`Solution must declare validity for patch ${patchId}.`,
							),
						);
				for (const patchId of ids)
					if (!patches.includes(patchId))
						issues.push(
							issue(
								`${path}.solutions[${index}].patchValidity`,
								'unknown-patch-validity',
								`Patch ${patchId} is not in the operator signature.`,
							),
						);
			}
			const id = solutionRecord?.rhsId;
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

export function operatorSolutionKey(reference: OperatorSolutionReference): string {
	return JSON.stringify([
		'g4-operator-solution/v1',
		reference.leaseId,
		reference.rhsId,
		reference.solutionGeneration,
		reference.patchId,
	]);
}

export type OperatorSolutionAdmissionReason =
	| 'invalid-reference'
	| 'invalid-lease'
	| 'lease-mismatch'
	| 'rhs-mismatch'
	| 'generation-mismatch'
	| 'withheld-solution'
	| 'patch-missing'
	| 'patch-withheld';

export type OperatorSolutionAdmission =
	| {
			readonly status: 'admitted';
			readonly solution: OperatorRhsSolution;
			readonly reference: OperatorSolutionReference;
	  }
	| {
			readonly status: 'withheld';
			readonly reason: OperatorSolutionAdmissionReason;
			readonly issues: readonly ValidationIssue[];
	  };

/** Resolve one patch's authority from an admitted immutable solution reference. */
export function admitOperatorSolution(
	lease: OperatorLease,
	reference: OperatorSolutionReference,
): OperatorSolutionAdmission {
	const referenceIssues = validateOperatorSolutionReference(reference);
	if (referenceIssues.length)
		return { status: 'withheld', reason: 'invalid-reference', issues: referenceIssues };
	const leaseIssues = validateOperatorLease(lease);
	if (leaseIssues.length)
		return { status: 'withheld', reason: 'invalid-lease', issues: leaseIssues };
	if (lease.leaseId !== reference.leaseId)
		return {
			status: 'withheld',
			reason: 'lease-mismatch',
			issues: [issue('$.leaseId', 'solution-lease-mismatch', 'Solution lease does not match.')],
		};
	const solution = lease.solutions.find((entry) => entry.rhsId === reference.rhsId);
	if (!solution)
		return {
			status: 'withheld',
			reason: 'rhs-mismatch',
			issues: [issue('$.rhsId', 'solution-rhs-missing', 'Solution RHS is absent from the lease.')],
		};
	if (solution.solutionGeneration !== reference.solutionGeneration)
		return {
			status: 'withheld',
			reason: 'generation-mismatch',
			issues: [
				issue(
					'$.solutionGeneration',
					'solution-generation-mismatch',
					'Solution generation does not match.',
				),
			],
		};
	if (solution.q === null || solution.withheld !== null)
		return {
			status: 'withheld',
			reason: 'withheld-solution',
			issues: [issue('$.q', 'withheld-solution', 'The solution is explicitly withheld.')],
		};
	const patch = solution.patchValidity.find((entry) => entry.patchId === reference.patchId);
	if (!patch)
		return {
			status: 'withheld',
			reason: 'patch-missing',
			issues: [
				issue('$.patchId', 'solution-patch-missing', 'The solution does not cover this patch.'),
			],
		};
	if (patch.state === 'withheld')
		return {
			status: 'withheld',
			reason: 'patch-withheld',
			issues: [
				issue(
					'$.patchId',
					'withheld-patch-solution',
					patch.reason ?? 'The solution withholds this patch.',
				),
			],
		};
	return { status: 'admitted', solution, reference };
}

export function operatorFactorGuardKey(lease: OperatorLease): string {
	const s = lease.signature;
	return JSON.stringify([
		'g4-operator-factors/v2',
		s.patches,
		s.overlapKey,
		s.operatorGeneration,
		s.reciprocalOperatorGeneration,
		s.qMask,
		s.qMaskRoute,
		s.activeSystemKey,
		s.reflectanceKey,
		s.solverOptionsKey,
		(lease.factors?.entries ?? []).map((entry) => [
			entry.matrixKey,
			entry.basisKey,
			entry.reciprocalKey,
			entry.key,
		]),
	]);
}

export type FactorEntryExpectation = {
	readonly matrixKey: string;
	readonly basisKey: string;
	readonly reciprocalKey: string;
	readonly key: string;
};

export type FactorReuseContext = OperatorSignature & {
	/** Complete expected entries for the actual requested matrix/basis/reciprocal set. */
	readonly expectedFactors: readonly FactorEntryExpectation[];
};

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
	const actual = lease.factors?.entries ?? [];
	if (lease.factors !== null && lease.factors.complete !== true)
		reasons.push('incomplete-factorization');
	const s = lease.signature;
	if (s.overlapKey !== current.overlapKey) reasons.push('overlap-key-changed');
	if (s.operatorGeneration !== current.operatorGeneration)
		reasons.push('operator-generation-changed');
	if (s.reciprocalOperatorGeneration !== current.reciprocalOperatorGeneration)
		reasons.push('reciprocal-operator-generation-changed');
	if (s.qMask !== current.qMask) reasons.push('q-mask-changed');
	if (s.qMaskRoute !== current.qMaskRoute) reasons.push('q-mask-route-changed');
	if (s.activeSystemKey !== current.activeSystemKey) reasons.push('active-system-changed');
	if (s.reflectanceKey !== current.reflectanceKey) reasons.push('reflectance-key-changed');
	if (s.solverOptionsKey !== current.solverOptionsKey) reasons.push('solver-options-changed');
	if (JSON.stringify(s.patches) !== JSON.stringify(current.patches))
		reasons.push('patches-changed');
	for (const entry of actual) {
		if (!isNonEmptyString(entry.reciprocalKey)) reasons.push('missing-reciprocal-factor');
		if (!isNonEmptyString(entry.key)) reasons.push('missing-factor-key');
	}
	if (!Array.isArray(current.expectedFactors)) {
		reasons.push('missing-expected-factors');
	} else {
		const normalize = (entries: readonly FactorEntryExpectation[]) =>
			JSON.stringify(
				[...entries]
					.map((entry) => [entry.matrixKey, entry.basisKey, entry.reciprocalKey, entry.key])
					.sort(
						(a, b) =>
							String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1])),
					),
			);
		if (actual.length !== current.expectedFactors.length)
			reasons.push('factor-entry-count-changed');
		else if (normalize(actual) !== normalize(current.expectedFactors))
			reasons.push('factor-entry-identity-changed');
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
	/** These declarations are an isolation precondition, not a byte-equality proof. */
	readonly ordinaryIsolationPrecondition: true;
	readonly actualOrdinaryBytesVerified: false;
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
		value: {
			ordinary,
			update,
			ordinaryIsolationPrecondition: true,
			actualOrdinaryBytesVerified: false,
		},
	};
}
