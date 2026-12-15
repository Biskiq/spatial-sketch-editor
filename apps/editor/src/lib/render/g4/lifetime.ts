/**
 * G4 · lifetime validation and invalidation planning.
 *
 * Public entry point. Types and action vocabulary live in `lifetime-types.ts`;
 * the executable change-class matrix lives in `lifetime-matrix.ts`. Each
 * artifact receives one decision: reuse-unconditional, reuse-conditional with a
 * verified dependency proof, invalidate, or delegate to the incumbent ordinary
 * render, shadow or transport owner. Unknown dependencies withhold by default.
 */
import {
	issue,
	isNonEmptyString,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import { G4_LIFETIME_MATRIX } from './lifetime-matrix';
import {
	ARTIFACT_KINDS,
	CHANGE_CLASSES,
	type ArtifactDecision,
	type ArtifactKind,
	type ChangeClass,
	type DecisionOutcome,
	type DecisionResolution,
	type InvalidationContext,
	type InvalidationPlan,
	type LifetimeRow,
} from './lifetime-types';

export {
	ARTIFACT_KINDS,
	CHANGE_CLASSES,
	type ArtifactDecision,
	type ArtifactKind,
	type ChangeClass,
	type DecisionOutcome,
	type DecisionResolution,
	type DependencyProof,
	type IncumbentOwner,
	type InvalidationContext,
	type InvalidationPlan,
	type LifetimeAction,
	type LifetimeRow,
} from './lifetime-types';
export { G4_LIFETIME_MATRIX } from './lifetime-matrix';

export function validateDependencyProof(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'invalid-dependency-proof', 'A dependency proof must be an object.'));
		return issues;
	}
	const p = value as Record<string, unknown>;
	if (!CHANGE_CLASSES.includes(p.change as ChangeClass))
		issues.push(issue(`${path}.change`, 'unknown-change-class', 'Unknown proof change class.'));
	if (!ARTIFACT_KINDS.includes(p.artifact as ArtifactKind))
		issues.push(issue(`${path}.artifact`, 'unknown-artifact-kind', 'Unknown proof artifact kind.'));
	for (const key of ['dependency', 'editId', 'artifactKey', 'currentArtifactKey'] as const)
		if (!isNonEmptyString(p[key]))
			issues.push(issue(`${path}.${key}`, 'invalid-proof-field', `${key} is required.`));
	if (p.verified !== true)
		issues.push(
			issue(`${path}.verified`, 'unverified-proof', 'Dependency proof must be verified.'),
		);
	if (
		isNonEmptyString(p.artifactKey) &&
		isNonEmptyString(p.currentArtifactKey) &&
		p.artifactKey !== p.currentArtifactKey
	)
		issues.push(
			issue(
				`${path}.currentArtifactKey`,
				'stale-proof',
				'Proof artifact key must equal the current artifact key.',
			),
		);
	return issues;
}

export function validateArtifactDecision(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'invalid-artifact-decision', 'An artifact decision is required.'));
		return issues;
	}
	const d = value as Record<string, unknown>;
	if (!ARTIFACT_KINDS.includes(d.artifact as ArtifactKind))
		issues.push(issue(`${path}.artifact`, 'unknown-artifact-kind', 'Unknown artifact kind.'));
	if (
		!['reuse-unconditional', 'reuse-conditional', 'invalidate', 'delegate'].includes(
			String(d.action),
		)
	)
		issues.push(issue(`${path}.action`, 'unknown-lifetime-action', 'Unknown lifetime action.'));
	if (d.action === 'reuse-conditional' && !isNonEmptyString(d.dependency))
		issues.push(
			issue(`${path}.dependency`, 'missing-dependency', 'Conditional reuse needs a dependency.'),
		);
	if (
		d.action === 'delegate' &&
		!['render-owner', 'shadow-owner', 'transport-owner'].includes(String(d.delegateTo))
	)
		issues.push(
			issue(`${path}.delegateTo`, 'missing-delegate-owner', 'Delegation needs an incumbent owner.'),
		);
	if (d.action !== 'reuse-conditional' && d.dependency !== undefined)
		issues.push(
			issue(
				`${path}.dependency`,
				'unexpected-dependency',
				'Dependency only applies to conditional reuse.',
			),
		);
	if (d.action !== 'delegate' && d.delegateTo !== undefined)
		issues.push(
			issue(
				`${path}.delegateTo`,
				'unexpected-delegate-owner',
				'delegateTo only applies to delegation.',
			),
		);
	if (!isNonEmptyString(d.reason))
		issues.push(issue(`${path}.reason`, 'missing-decision-reason', 'A reason is required.'));
	return issues;
}

export function validateLifetimeRow(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'invalid-lifetime-row', 'A lifetime row must be an object.'));
		return issues;
	}
	const rowValue = value as Record<string, unknown>;
	if (!CHANGE_CLASSES.includes(rowValue.change as ChangeClass))
		issues.push(issue(`${path}.change`, 'unknown-change-class', 'Unknown G4 change class.'));
	if (!['none', 'proposal-only', 'partial', 'full'].includes(String(rowValue.retrace)))
		issues.push(issue(`${path}.retrace`, 'invalid-retrace-kind', 'Unknown retrace requirement.'));
	if (!isNonEmptyString(rowValue.note))
		issues.push(issue(`${path}.note`, 'invalid-lifetime-note', 'A lifetime note is required.'));
	if (!Array.isArray(rowValue.decisions)) {
		issues.push(
			issue(`${path}.decisions`, 'missing-decisions', 'Artifact decisions are required.'),
		);
		return issues;
	}
	const seen = new Set<string>();
	rowValue.decisions.forEach((entry, index) => {
		const base = `${path}.decisions[${index}]`;
		for (const problem of validateArtifactDecision(entry, base)) issues.push(problem);
		const artifact = (entry as Record<string, unknown> | undefined)?.artifact;
		if (typeof artifact === 'string') {
			if (seen.has(artifact))
				issues.push(issue(base, 'duplicate-artifact-decision', 'Artifact decision repeated.'));
			seen.add(artifact);
		}
	});
	for (const artifact of ARTIFACT_KINDS)
		if (!seen.has(artifact))
			issues.push(
				issue(
					`${path}.decisions`,
					'missing-artifact-decision',
					`Every row must decide ${artifact}.`,
				),
			);
	return issues;
}

export function readLifetimeRow(value: unknown, path = '$'): ValidationResult<LifetimeRow> {
	return resultOf<LifetimeRow>(validateLifetimeRow(value, path), value);
}

export function lifetimeRow(change: ChangeClass): LifetimeRow {
	const found = G4_LIFETIME_MATRIX.find((entry) => entry.change === change);
	if (!found) throw new Error(`Unknown G4 change class: ${change}`);
	return found;
}

function resolveConditional(
	decision: ArtifactDecision,
	change: ChangeClass,
	context: InvalidationContext,
): DecisionResolution {
	const dependency = decision.dependency!;
	const base = {
		artifact: decision.artifact,
		action: decision.action,
		dependency,
	};
	const currentKey = context.artifactKeys?.[decision.artifact];
	if (!isNonEmptyString(currentKey))
		return {
			...base,
			outcome: 'withheld',
			reason: `Withheld: current artifact key for ${decision.artifact} is unknown.`,
		};
	const proof = context.proofs?.find(
		(entry) =>
			entry.change === change &&
			entry.artifact === decision.artifact &&
			entry.dependency === dependency,
	);
	if (!proof)
		return {
			...base,
			outcome: 'withheld',
			reason: `Withheld: no dependency proof "${dependency}" for ${decision.artifact}.`,
		};
	if (!isNonEmptyString(context.editId) || proof.editId !== context.editId)
		return {
			...base,
			outcome: 'withheld',
			reason: `Withheld: dependency proof "${dependency}" is not scoped to the current edit identity.`,
		};
	if (
		!proof.verified ||
		proof.artifactKey !== proof.currentArtifactKey ||
		proof.artifactKey !== currentKey
	)
		return {
			...base,
			outcome: 'withheld',
			reason: `Withheld: dependency proof "${dependency}" is unverified or stale.`,
		};
	return {
		...base,
		outcome: 'reusable',
		reason: `${decision.reason} Verified proof "${dependency}" matches the current artifact key.`,
	};
}

/** Plan an invalidation with conservative conditional withholding and owner delegation. */
export function planInvalidation(
	change: ChangeClass,
	context: InvalidationContext = {},
): InvalidationPlan {
	const lifetime = lifetimeRow(change);
	const decisions: DecisionResolution[] = lifetime.decisions.map((decision) => {
		if (decision.action === 'invalidate')
			return {
				artifact: decision.artifact,
				action: decision.action,
				outcome: 'invalidated',
				reason: decision.reason,
			};
		if (decision.action === 'reuse-unconditional')
			return {
				artifact: decision.artifact,
				action: decision.action,
				outcome: 'reusable',
				reason: decision.reason,
			};
		if (decision.action === 'delegate')
			return {
				artifact: decision.artifact,
				action: decision.action,
				outcome: 'delegated',
				delegateTo: decision.delegateTo,
				reason: decision.reason,
			};
		return resolveConditional(decision, change, context);
	});
	const pick = (outcome: DecisionOutcome) =>
		decisions.filter((entry) => entry.outcome === outcome).map((entry) => entry.artifact);
	return {
		change,
		decisions,
		reusable: pick('reusable'),
		withheld: pick('withheld'),
		invalidated: pick('invalidated'),
		delegated: pick('delegated'),
		retrace: lifetime.retrace,
		wholeWorldRestart: change === 'new-project' || change === 'pinned-content' || change === 'undo',
		note: lifetime.note,
	};
}

export function validateLifetimeMatrix(): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const seen = new Set<string>();
	for (const entry of G4_LIFETIME_MATRIX) {
		for (const problem of validateLifetimeRow(entry)) issues.push(problem);
		if (seen.has(entry.change))
			issues.push(
				issue('$.matrix', 'duplicate-change-class', `Duplicate change class ${entry.change}.`),
			);
		seen.add(entry.change);
	}
	for (const change of CHANGE_CLASSES)
		if (!seen.has(change))
			issues.push(issue('$.matrix', 'missing-change-class', `Missing lifetime row for ${change}.`));
	return issues;
}
