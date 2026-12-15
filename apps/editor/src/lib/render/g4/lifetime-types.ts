/**
 * G4 · lifetime invalidation types and action vocabulary.
 */
export type ChangeClass =
	| 'camera-or-exposure'
	| 'gain-only'
	| 'final-response-only'
	| 'source-shape'
	| 'source-spectrum'
	| 'source-position'
	| 'source-direction'
	| 'source-profile'
	| 'geometry'
	| 'roughness'
	| 'ior'
	| 'beer-absorption'
	| 'coverage'
	| 'participant-transform'
	| 'pinned-content'
	| 'lobe-composition'
	| 'weather-fog'
	| 'refinement'
	| 'storage-pressure'
	| 'gesture'
	| 'escape'
	| 'save'
	| 'undo'
	| 'asset-import'
	| 'new-project';

export type ArtifactKind =
	| 'g4-response'
	| 'g4-field'
	| 'g4-u'
	| 'g4-operator'
	| 'g4-replay'
	| 'g4-publication'
	| 'pending-publication'
	| 'ordinary-render'
	| 'ordinary-shadow'
	| 'ordinary-cache';

export type IncumbentOwner = 'render-owner' | 'shadow-owner' | 'transport-owner';

export type LifetimeAction =
	| 'reuse-unconditional'
	| 'reuse-conditional'
	| 'invalidate'
	| 'delegate';

export type ArtifactDecision = {
	readonly artifact: ArtifactKind;
	readonly action: LifetimeAction;
	/** Required for conditional reuse; empty/absent otherwise. */
	readonly dependency?: string;
	/** Required for delegation to the incumbent ordinary owner. */
	readonly delegateTo?: IncumbentOwner;
	readonly reason: string;
};

export type LifetimeRow = {
	readonly change: ChangeClass;
	readonly decisions: readonly ArtifactDecision[];
	readonly retrace: 'none' | 'proposal-only' | 'partial' | 'full';
	readonly note: string;
};

export type DependencyProof = {
	readonly change: ChangeClass;
	readonly artifact: ArtifactKind;
	readonly dependency: string;
	/** Edit identity that produced this proof; a proof cannot span two edits. */
	readonly editId: string;
	readonly artifactKey: string;
	readonly currentArtifactKey: string;
	readonly verified: true;
};

export type InvalidationContext = {
	/** Current edit identity; required whenever a conditional proof is evaluated. */
	readonly editId?: string;
	/** Current key of each artifact generation known to the planner. */
	readonly artifactKeys?: Partial<Record<ArtifactKind, string>>;
	readonly proofs?: readonly DependencyProof[];
};

export type DecisionOutcome = 'reusable' | 'withheld' | 'invalidated' | 'delegated';

export type DecisionResolution = {
	readonly artifact: ArtifactKind;
	readonly action: LifetimeAction;
	readonly outcome: DecisionOutcome;
	readonly dependency?: string;
	readonly delegateTo?: IncumbentOwner;
	readonly reason: string;
};

export type InvalidationPlan = {
	readonly change: ChangeClass;
	readonly decisions: readonly DecisionResolution[];
	readonly reusable: readonly ArtifactKind[];
	readonly withheld: readonly ArtifactKind[];
	readonly invalidated: readonly ArtifactKind[];
	readonly delegated: readonly ArtifactKind[];
	readonly retrace: 'none' | 'proposal-only' | 'partial' | 'full';
	readonly wholeWorldRestart: boolean;
	readonly note: string;
};

export const CHANGE_CLASSES: readonly ChangeClass[] = [
	'camera-or-exposure',
	'gain-only',
	'final-response-only',
	'source-shape',
	'source-spectrum',
	'source-position',
	'source-direction',
	'source-profile',
	'geometry',
	'roughness',
	'ior',
	'beer-absorption',
	'coverage',
	'participant-transform',
	'pinned-content',
	'lobe-composition',
	'weather-fog',
	'refinement',
	'storage-pressure',
	'gesture',
	'escape',
	'save',
	'undo',
	'asset-import',
	'new-project',
];

export const ARTIFACT_KINDS: readonly ArtifactKind[] = [
	'g4-response',
	'g4-field',
	'g4-u',
	'g4-operator',
	'g4-replay',
	'g4-publication',
	'pending-publication',
	'ordinary-render',
	'ordinary-shadow',
	'ordinary-cache',
];
