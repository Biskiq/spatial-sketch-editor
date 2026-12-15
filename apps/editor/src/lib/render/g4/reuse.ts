/**
 * G4 · edit-scoped dependency reuse for foundation-owned state.
 *
 * Absent or unverified proof defaults to withholding/invalidation. Camera
 * motion preserves world-space incident measurement while invalidating
 * view-dependent state. Accepted scene ABA/Undo and new-project always require
 * fresh install authority even when content bytes recur.
 */
import { freezeContract, isNonEmptyString, isPlainObject } from './contract';

export const FOUNDATION_CHANGE_CLASSES = [
	'camera-or-exposure',
	'gain-only',
	'save-unchanged',
	'optical-dependency-edit',
	'geometry-or-coverage',
	'undo-or-aba',
	'new-project',
] as const;

export type FoundationChangeClass = (typeof FOUNDATION_CHANGE_CLASSES)[number];

export type FoundationArtifactKind =
	| 'accepted-domain'
	| 'incident-measure'
	| 'view-dependent-state';

export type EditReuseProof = {
	readonly change: FoundationChangeClass;
	readonly artifact: FoundationArtifactKind;
	readonly editId: string;
	readonly priorDependencyKey: string;
	readonly currentDependencyKey: string;
	readonly artifactKey: string;
	readonly verified: true;
};

export type ReuseDecisionOutcome = 'reusable' | 'withheld' | 'invalidated';

export type ReuseDecision = {
	readonly artifact: FoundationArtifactKind;
	readonly outcome: ReuseDecisionOutcome;
	readonly requiresFreshAuthority: boolean;
	readonly invalidatesMisses: boolean;
	readonly reason: string;
};

export type ReuseEvaluationContext = {
	readonly editId?: string;
	readonly priorDependencyKey?: string;
	readonly currentDependencyKey?: string;
	readonly artifactKeys?: Partial<Record<FoundationArtifactKind, string>>;
	readonly proofs?: readonly EditReuseProof[];
	/** True when gain-only targets an existing positive committed channel. */
	readonly hasExistingPositiveChannel?: boolean;
};

function matchesEditProof(
	change: FoundationChangeClass,
	artifact: FoundationArtifactKind,
	context: ReuseEvaluationContext,
): boolean {
	const currentArtifactKey = context.artifactKeys?.[artifact];
	if (
		!isNonEmptyString(context.editId) ||
		!isNonEmptyString(context.priorDependencyKey) ||
		!isNonEmptyString(context.currentDependencyKey) ||
		!isNonEmptyString(currentArtifactKey) ||
		!Array.isArray(context.proofs)
	)
		return false;
	return context.proofs.some(
		(proof) =>
			isPlainObject(proof) &&
			proof.verified === true &&
			proof.change === change &&
			proof.artifact === artifact &&
			proof.editId === context.editId &&
			proof.priorDependencyKey === context.priorDependencyKey &&
			proof.currentDependencyKey === context.currentDependencyKey &&
			proof.artifactKey === currentArtifactKey,
	);
}

export function evaluateFoundationReuse(
	change: FoundationChangeClass,
	context: ReuseEvaluationContext = {},
): readonly ReuseDecision[] {
	if (!FOUNDATION_CHANGE_CLASSES.includes(change))
		throw new Error(`Unknown foundation change class: ${String(change)}`);
	if (change === 'camera-or-exposure') {
		return freezeContract([
			{
				artifact: 'accepted-domain',
				outcome: 'reusable',
				requiresFreshAuthority: false,
				invalidatesMisses: false,
				reason: 'Camera motion does not change world domain support.',
			},
			{
				artifact: 'incident-measure',
				outcome: 'reusable',
				requiresFreshAuthority: false,
				invalidatesMisses: false,
				reason: 'Camera motion preserves world-space incident measurement.',
			},
			{
				artifact: 'view-dependent-state',
				outcome: 'invalidated',
				requiresFreshAuthority: false,
				invalidatesMisses: false,
				reason: 'Camera or exposure change invalidates view-dependent results and pending views.',
			},
		]);
	}
	if (change === 'save-unchanged') {
		return freezeContract([
			{
				artifact: 'accepted-domain',
				outcome: 'reusable',
				requiresFreshAuthority: false,
				invalidatesMisses: false,
				reason: 'Save with unchanged accepted inputs preserves domain.',
			},
			{
				artifact: 'incident-measure',
				outcome: 'reusable',
				requiresFreshAuthority: false,
				invalidatesMisses: false,
				reason: 'Save with unchanged accepted inputs preserves incident measure.',
			},
			{
				artifact: 'view-dependent-state',
				outcome: 'reusable',
				requiresFreshAuthority: false,
				invalidatesMisses: false,
				reason: 'Save with unchanged accepted inputs preserves view state.',
			},
		]);
	}
	if (change === 'gain-only') {
		const canReuseChannel =
			context.hasExistingPositiveChannel === true &&
			matchesEditProof('gain-only', 'incident-measure', context);
		return freezeContract([
			{
				artifact: 'accepted-domain',
				outcome: 'reusable',
				requiresFreshAuthority: false,
				invalidatesMisses: false,
				reason: 'Gain-only edit preserves surface support.',
			},
			{
				artifact: 'incident-measure',
				outcome: canReuseChannel ? 'reusable' : 'withheld',
				requiresFreshAuthority: false,
				invalidatesMisses: false,
				reason: canReuseChannel
					? 'Gain-only edit reuses existing positive committed source channel via g/baseGain.'
					: 'Withheld: gain-only reuse requires an existing positive channel and edit-scoped proof.',
			},
			{
				artifact: 'view-dependent-state',
				outcome: 'invalidated',
				requiresFreshAuthority: false,
				invalidatesMisses: false,
				reason: 'Gain change requires recomposing view-dependent outputs.',
			},
		]);
	}
	if (change === 'undo-or-aba' || change === 'new-project') {
		return freezeContract([
			{
				artifact: 'accepted-domain',
				outcome: 'invalidated',
				requiresFreshAuthority: true,
				invalidatesMisses: true,
				reason: 'Accepted scene replacement or ABA requires fresh install authority.',
			},
			{
				artifact: 'incident-measure',
				outcome: 'invalidated',
				requiresFreshAuthority: true,
				invalidatesMisses: true,
				reason: 'Equal content bytes after ABA never confer currency without rebinding.',
			},
			{
				artifact: 'view-dependent-state',
				outcome: 'invalidated',
				requiresFreshAuthority: true,
				invalidatesMisses: true,
				reason: 'View-dependent state is invalidated across accepted scene replacement.',
			},
		]);
	}
	const domainProven = matchesEditProof(change, 'accepted-domain', context);
	const measureProven = matchesEditProof(change, 'incident-measure', context);
	return freezeContract([
		{
			artifact: 'accepted-domain',
			outcome: domainProven ? 'reusable' : 'withheld',
			requiresFreshAuthority: !domainProven,
			invalidatesMisses: !domainProven,
			reason: domainProven
				? 'Edit-scoped verified dependency proof preserves domain support.'
				: 'Withheld: absent or stale edit-scoped proof for domain support.',
		},
		{
			artifact: 'incident-measure',
			outcome: measureProven ? 'reusable' : 'withheld',
			requiresFreshAuthority: false,
			invalidatesMisses: !measureProven,
			reason: measureProven
				? 'Edit-scoped verified dependency proof preserves affected incident histories.'
				: 'Withheld: unknown optical/geometry dependency invalidates affected roots including misses.',
		},
		{
			artifact: 'view-dependent-state',
			outcome: 'invalidated',
			requiresFreshAuthority: false,
			invalidatesMisses: true,
			reason: 'Optical or geometry edit invalidates view-dependent results.',
		},
	]);
}
