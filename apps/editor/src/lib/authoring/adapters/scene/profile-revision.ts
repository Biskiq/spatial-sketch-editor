/**
 * The Object Studio outline revision: one pending generator candidate.
 *
 * "Edit outline" is *generator editing*, not a section through the evaluated
 * body. This session holds the draft outline and extent captured from one
 * accepted form, previews every change through the same `set-form-profile`
 * planner Apply submits, and owns the task's one drag gesture. It writes no
 * source until Apply, allocates no identity, and changes no plane, key,
 * `nextKey` or whole-form scale.
 *
 * The profile plane's arithmetic is session work: a plan form's anchors live in
 * local X/Z at the form's base, an elevation form's in local X/Y. Camera still
 * owns the projection and the ray; this module only intersects the generator's
 * own plane and converts the hit to local source coordinates.
 */
import {} from '@portfolio/project-model/scene-planning';
import type {
	StageAdapterContext,
	StageAdapterServices,
	StageCandidatePreview,
	StageGhostMesh,
	StagePointerIntent,
} from '$lib/authoring/stage/stage-adapter-host';

import {
	type ProfileDraftPoint,
	type ProfileRevisionAnchor,
	type ProfileRevisionApplyOutcome,
	type ProfileRevisionHole,
	type ProfileRevisionLoop,
	type ProfileRevisionState,
} from './profile-revision-parts';
import { createProfileRevisionSessionController } from './profile-revision-session';
export type {
	ProfileDraftPoint,
	ProfileRevisionAnchor,
	ProfileRevisionApplyOutcome,
	ProfileRevisionHole,
	ProfileRevisionLoop,
	ProfileRevisionState,
} from './profile-revision-parts';

export type ProfileRevisionSession = {
	/** Capture one accepted form's generator. `false` leaves the task empty. */
	open(entityId: string | null, componentId?: string | null): boolean;
	state(): ProfileRevisionState | null;
	setAnchor(
		index: number,
		patch: { readonly u?: number; readonly v?: number; readonly smooth?: boolean },
	): void;
	/** Replace a vertex of one existing hole loop, keeping its key and order. */
	setHoleAnchor(
		holeKey: number,
		index: number,
		patch: { readonly u?: number; readonly v?: number },
	): void;
	selectLoop(loop: ProfileRevisionLoop): void;
	/** Enter `Draw hole`: pointer clicks add source-plane points. */
	beginHole(): boolean;
	/** Commit the draft at three or more points with fresh loop and anchor keys. */
	finishHole(): boolean;
	cancelHole(): void;
	/** Remove the selected hole; its identity is retired, never reused. */
	deleteActiveHole(): boolean;
	setExtentPhysical(meters: number): void;
	pointer(intent: StagePointerIntent, context: StageAdapterContext): boolean;
	candidatePreview(): StageCandidatePreview | null;
	ghost(): StageGhostMesh | null;
	apply(): Promise<ProfileRevisionApplyOutcome>;
	discard(): void;
	hasWork(): boolean;
	/** The instrument's one subscription to this binding's session. */
	subscribe(listener: () => void): () => void;
	dispose(): void;
};

let current: ProfileRevisionSession | null = null;

/** Publish the binding's one session; a retiring one only clears itself. */
export function publishProfileRevision(
	next: ProfileRevisionSession | null,
	retiring?: ProfileRevisionSession,
): void {
	if (next === null && retiring !== current) return;
	current = next;
}

export function profileRevisionSession(): ProfileRevisionSession | null {
	return current;
}

export function createProfileRevisionSession(
	services: StageAdapterServices,
): ProfileRevisionSession {
	return createProfileRevisionSessionController(services);
}
