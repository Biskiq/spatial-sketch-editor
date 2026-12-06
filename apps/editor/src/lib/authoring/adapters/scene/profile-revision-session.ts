/**
 * State machine for one Studio outline revision.
 *
 * The session owns captured source, draft loops, preview and the task's single
 * pointer gesture. It writes nothing until Apply; the pure profile helpers live
 * beside it in `profile-revision-parts`.
 */
import { HOLE_LIMITS, PROFILE_LIMITS } from '@portfolio/geometry-core';
import type { SceneFormEntity } from '@portfolio/project-model/scene';
import {
	planSetFormProfile,
	type SceneOperationContext,
} from '@portfolio/project-model/scene-planning';
import type {
	StageAdapterContext,
	StageAdapterServices,
	StageCandidatePreview,
	StageGhostMesh,
	StagePointerIntent,
} from '$lib/authoring/stage/stage-adapter-host';
import { stageEnvelope, stageScene } from '$lib/authoring/stage/stage-adapter-host';
import { sceneEntityReference } from './placement';
import { assemblyPartOf } from './assembly-commands';
import type { ProfileRevisionSession } from './profile-revision';
import {
	cloneHolesFromSource,
	extentAxis,
	holeByKey,
	holesDirty,
	holesForPayload,
	installPartProfile,
	loopAnchors,
	nearestProfileAnchor,
	partProfileCandidate,
	profileGhost,
	profilePreview,
	profileState,
	rootProfileCandidate,
	sameAnchor,
	sameCapturedSource,
	sourcePoint,
	updateHoleAnchor,
	updateOuterAnchor,
	type ProfileDraftPoint,
	type ProfileRevisionAnchor,
	type ProfileRevisionApplyOutcome,
	type ProfileRevisionHole,
	type ProfileRevisionLoop,
	type ProfileRevisionState,
} from './profile-revision-parts';

type AnchorPatch = { readonly u?: number; readonly v?: number; readonly smooth?: boolean };
type Lease = ReturnType<StageAdapterServices['stage']['acquireGesture']>;

type Press = {
	readonly evaluationId: string;
	readonly lease: Lease;
	readonly loop: ProfileRevisionLoop;
	readonly index: number;
	readonly start: { readonly u: number; readonly v: number };
};

/** CSS radius that still presses an anchor's handle. */
const ANCHOR_HIT_CSS_PX = 14;
const ANCHOR_HIT_COARSE_CSS_PX = 22;

const STALE_SOURCE_MESSAGE =
	'The accepted source changed while the outline task was open. Discard and reopen it.';

/**
 * Whether the captured form is still the accepted one this draft was opened
 * against. The task holds a revision identity from entry, not the latest
 * snapshot: another install, a re-admitted source or an external change must
 * refuse the draft rather than apply it to a newer body.
 */
type CapturedSource = {
	readonly revision: { readonly projectId: string; readonly revisionId: string };
	readonly sceneRevision: string;
};

export class ProfileRevisionSessionController implements ProfileRevisionSession {
	private base: SceneFormEntity | null = null;
	private addressedPart: { rootId: string; componentId: string } | null = null;
	private captured: CapturedSource | null = null;
	private anchors: ProfileRevisionAnchor[] = [];
	private holes: ProfileRevisionHole[] = [];
	private activeLoop: ProfileRevisionLoop = { kind: 'outer' };
	private drawingHole = false;
	private draftPoints: ProfileDraftPoint[] = [];
	/** Monotonic allocator: every new loop and anchor key is drawn from here. */
	private nextKey = 1;
	private extent = 0;
	private refusal: string | null = null;
	private candidate: SceneFormEntity | null = null;
	private proposal: ReturnType<
		StageAdapterServices['stage']['session']['registerProposal']
	> | null = null;
	private press: Press | null = null;
	private readonly listeners = new Set<() => void>();

	constructor(private readonly services: StageAdapterServices) {}

	private notify(): void {
		for (const listener of this.listeners) listener();
	}

	private context(): SceneOperationContext | null {
		if (this.base === null) return null;
		const snapshot = this.services.stage.snapshot();
		return {
			layout: stageEnvelope(snapshot).units.layout.data,
			scene: stageScene(snapshot),
			sourceContentId: snapshot.domain.unitRevisions.scene,
		};
	}

	private liveEntity(): SceneFormEntity | null {
		if (this.base === null) return null;
		if (this.addressedPart !== null) {
			return (
				assemblyPartOf(
					this.services.stage.snapshot(),
					this.addressedPart.rootId,
					this.addressedPart.componentId,
				)?.form ?? null
			);
		}
		const entity = stageScene(this.services.stage.snapshot()).entities.find(
			(entry) => entry.id === this.base!.id,
		);
		return entity?.kind === 'form' ? entity : null;
	}

	private staleReason(): string | null {
		if (this.base === null || this.captured === null) return null;
		const snapshot = this.services.stage.snapshot();
		if (
			snapshot.acceptedRevision.projectId !== this.captured.revision.projectId ||
			snapshot.acceptedRevision.revisionId !== this.captured.revision.revisionId ||
			snapshot.domain.unitRevisions.scene !== this.captured.sceneRevision
		) {
			return STALE_SOURCE_MESSAGE;
		}
		const live = this.liveEntity();
		if (live === null) return 'The object is no longer in the accepted source.';
		return sameCapturedSource(this.base, live) ? null : STALE_SOURCE_MESSAGE;
	}

	private dirty(): boolean {
		if (this.base === null) return false;
		if (this.extent !== this.base.form.generator.extent) return true;
		const existing = this.base.form.generator.outline;
		if (
			this.anchors.length !== existing.length ||
			this.anchors.some((anchor, index) => !sameAnchor(anchor, existing[index]!))
		) {
			return true;
		}
		return holesDirty(this.base.form.generator.holes, this.holes);
	}

	/** Apply one anchor patch to whichever loop currently owns it. */
	private setLoopPoint(
		loop: ProfileRevisionLoop,
		index: number,
		patch: { readonly u?: number; readonly v?: number; readonly smooth?: boolean },
	): void {
		if (loop.kind === 'outer') this.anchors = updateOuterAnchor(this.anchors, index, patch);
		else this.holes = updateHoleAnchor(this.holes, loop.key, index, patch);
	}

	private replan(): void {
		const entity = this.base;
		const stale = this.staleReason();
		if (stale !== null) {
			this.candidate = null;
			this.refusal = stale;
			this.notify();
			this.services.stage.notifySurfaceChange();
			return;
		}
		const operationContext = this.context();
		if (entity === null || operationContext === null) {
			this.candidate = null;
			this.refusal = 'The object is no longer in the accepted source.';
			this.notify();
			this.services.stage.notifySurfaceChange();
			return;
		}
		if (this.addressedPart !== null) {
			this.candidate = partProfileCandidate(entity, this.anchors, this.holes, this.extent);
			this.refusal =
				this.candidate === null
					? 'Check the outline and extent. The revised part must evaluate.'
					: null;
			this.notify();
			this.services.stage.notifySurfaceChange();
			return;
		}
		const revised = rootProfileCandidate(
			operationContext,
			entity,
			this.anchors,
			this.holes,
			this.extent,
		);
		this.candidate = revised.candidate;
		this.refusal = revised.refusal;
		this.notify();
		this.services.stage.notifySurfaceChange();
	}

	private releasePress(): void {
		if (this.press?.lease.kind === 'granted' && this.press.lease.lease.active)
			this.press.lease.lease.release();
		this.press = null;
	}

	private close(): void {
		this.releasePress();
		if (this.proposal !== null && this.proposal.active) this.proposal.release();
		this.proposal = null;
		this.base = null;
		this.addressedPart = null;
		this.captured = null;
		this.anchors = [];
		this.holes = [];
		this.activeLoop = { kind: 'outer' };
		this.drawingHole = false;
		this.draftPoints = [];
		this.extent = 0;
		this.refusal = null;
		this.candidate = null;
		this.notify();
		this.services.stage.notifySurfaceChange();
	}

	open(entityId: string | null, componentId: string | null = null): boolean {
		if (entityId === null) return false;
		const snapshot = this.services.stage.snapshot();
		const entity =
			componentId === null
				? stageScene(snapshot).entities.find((entry) => entry.id === entityId)
				: assemblyPartOf(snapshot, entityId, componentId)?.form;
		if (entity?.kind !== 'form') return false;
		if (this.base !== null) this.close();
		this.base = entity;
		this.addressedPart = componentId === null ? null : { rootId: entityId, componentId };
		const opening = this.services.stage.snapshot();
		this.captured = {
			revision: {
				projectId: opening.acceptedRevision.projectId,
				revisionId: opening.acceptedRevision.revisionId,
			},
			sceneRevision: opening.domain.unitRevisions.scene,
		};
		this.anchors = entity.form.generator.outline.map((anchor) => ({
			key: anchor.key,
			u: anchor.u,
			v: anchor.v,
			smooth: anchor.smooth,
		}));
		this.holes = entity.form.generator.holes.map((hole) => ({
			key: hole.key,
			anchors: hole.outline.map((anchor) => ({
				key: anchor.key,
				u: anchor.u,
				v: anchor.v,
				smooth: false,
			})),
		}));
		this.extent = entity.form.generator.extent;
		this.nextKey = entity.form.nextKey;
		this.activeLoop = { kind: 'outer' };
		this.drawingHole = false;
		this.draftPoints = [];
		this.refusal = null;
		this.candidate = null;
		this.releasePress();
		this.proposal = this.services.stage.session.registerProposal({
			owner: 'scene-profile-revision',
			reason: 'Apply or discard the outline revision first.',
		});
		this.replan();
		return true;
	}

	state(): ProfileRevisionState | null {
		return profileState(
			this.base,
			this.anchors,
			this.holes,
			this.extent,
			this.activeLoop,
			this.drawingHole,
			this.draftPoints,
			this.dirty(),
			this.refusal,
		);
	}

	setAnchor(index: number, patch: AnchorPatch): void {
		if (this.base === null) return;
		this.setLoopPoint({ kind: 'outer' }, index, patch);
		this.replan();
	}

	setHoleAnchor(holeKey: number, index: number, patch: AnchorPatch): void {
		if (this.base === null || holeByKey(this.holes, holeKey)?.anchors[index] === undefined) return;
		this.setLoopPoint({ kind: 'hole', key: holeKey }, index, patch);
		this.replan();
	}

	selectLoop(loop: ProfileRevisionLoop): void {
		if (this.base === null) return;
		if (loop.kind === 'hole' && holeByKey(this.holes, loop.key) === null) return;
		this.activeLoop = loop.kind === 'outer' ? { kind: 'outer' } : { kind: 'hole', key: loop.key };
		this.notify();
	}

	beginHole(): boolean {
		if (this.base === null || this.drawingHole || this.holes.length >= HOLE_LIMITS.maxHoles)
			return false;
		this.releasePress();
		this.drawingHole = true;
		this.draftPoints = [];
		this.notify();
		this.services.stage.notifySurfaceChange();
		return true;
	}

	finishHole(): boolean {
		if (
			this.base === null ||
			!this.drawingHole ||
			this.draftPoints.length < PROFILE_LIMITS.minAnchors
		)
			return false;
		const key = this.nextKey++;
		const outline = this.draftPoints.map((point) => ({
			key: this.nextKey++,
			u: point.u,
			v: point.v,
			smooth: false,
		}));
		this.holes = [...this.holes, { key, anchors: outline }];
		this.activeLoop = { kind: 'hole', key };
		this.drawingHole = false;
		this.draftPoints = [];
		this.replan();
		return true;
	}

	cancelHole(): void {
		if (!this.drawingHole) return;
		this.drawingHole = false;
		this.draftPoints = [];
		this.notify();
		this.services.stage.notifySurfaceChange();
	}

	deleteActiveHole(): boolean {
		if (this.base === null || this.activeLoop.kind !== 'hole') return false;
		const key = this.activeLoop.key;
		if (holeByKey(this.holes, key) === null) return false;
		this.holes = this.holes.filter((hole) => hole.key !== key);
		this.activeLoop = { kind: 'outer' };
		this.drawingHole = false;
		this.draftPoints = [];
		this.replan();
		return true;
	}

	setExtentPhysical(meters: number): void {
		if (this.base === null) return;
		const axis = extentAxis(this.base);
		const factor = this.base.form.scale[axis];
		if (!Number.isFinite(meters) || !(factor > 0)) return;
		this.extent = meters / factor;
		this.replan();
	}

	pointer(intent: StagePointerIntent, adapterContext: StageAdapterContext): boolean {
		const entity = this.base;
		if (entity === null) return false;
		if (this.drawingHole) {
			if (intent.phase === 'cancel') {
				this.drawingHole = false;
				this.draftPoints = [];
				this.notify();
				this.services.stage.notifySurfaceChange();
				return true;
			}
			if (intent.phase === 'down') {
				const point = sourcePoint(entity, adapterContext, intent.css);
				if (point === null) return true;
				this.draftPoints = [...this.draftPoints, point];
				this.notify();
				this.services.stage.notifySurfaceChange();
			}
			// A drawing click never starts an anchor drag; moving and lifting are
			// consumed so the reading cannot scroll or select underneath.
			return true;
		}
		if (intent.phase === 'down') {
			if (this.press !== null) return false;
			const nearest = nearestProfileAnchor({
				entity,
				anchors: this.anchors,
				holes: this.holes,
				context: adapterContext,
				css: intent.css,
			});
			const radius = intent.coarse === true ? ANCHOR_HIT_COARSE_CSS_PX : ANCHOR_HIT_CSS_PX;
			if (nearest === null || nearest.distance > radius) return false;
			const anchor = loopAnchors(this.anchors, this.holes, nearest.loop)[nearest.index]!;
			const lease = this.services.stage.acquireGesture({
				owner: 'scene-profile-revision',
				evaluationId: intent.evaluationId,
				policy: 'cancel-on-reading-change',
			});
			if (lease.kind !== 'granted') {
				this.refusal = `The ${lease.owner} gesture owns the pointer; finish or cancel it first.`;
				this.notify();
				this.services.stage.notifySurfaceChange();
				return false;
			}
			this.activeLoop = nearest.loop;
			this.press = {
				evaluationId: intent.evaluationId,
				lease,
				loop: nearest.loop,
				index: nearest.index,
				start: { u: anchor.u, v: anchor.v },
			};
			this.refusal = null;
			this.notify();
			return true;
		}

		const currentPress = this.press;
		if (currentPress === null) return false;
		if (intent.phase === 'cancel' || intent.evaluationId !== currentPress.evaluationId) {
			this.setLoopPoint(currentPress.loop, currentPress.index, {
				u: currentPress.start.u,
				v: currentPress.start.v,
			});
			this.releasePress();
			this.replan();
			return true;
		}
		if (intent.phase === 'up') {
			this.releasePress();
			this.replan();
			return true;
		}
		const point = sourcePoint(entity, adapterContext, intent.css);
		if (point === null) return true;
		this.setLoopPoint(currentPress.loop, currentPress.index, { u: point.u, v: point.v });
		this.replan();
		return true;
	}

	candidatePreview(): StageCandidatePreview | null {
		const entity = this.base;
		return entity === null
			? null
			: profilePreview({
					entity,
					anchors: this.anchors,
					holes: this.holes,
					draftPoints: this.draftPoints,
					refused: this.refusal !== null,
				});
	}

	ghost(): StageGhostMesh | null {
		return profileGhost(this.candidate);
	}

	async apply(): Promise<ProfileRevisionApplyOutcome> {
		if (this.base === null) return { kind: 'closed' };
		if (!this.dirty()) return { kind: 'no-op' };
		const stale = this.staleReason();
		if (stale !== null) {
			this.refusal = stale;
			this.notify();
			this.services.stage.notifySurfaceChange();
			return { kind: 'refused', message: stale };
		}
		if (this.addressedPart !== null) {
			this.replan();
			const outcome = await installPartProfile(
				this.services,
				this.addressedPart,
				this.candidate,
				this.refusal,
			);
			if (outcome.kind === 'installed') this.close();
			if (outcome.kind === 'refused') {
				this.refusal = outcome.message;
				this.notify();
			}
			return outcome;
		}
		const operationContext = this.context();
		if (operationContext === null) {
			this.refusal = 'The object is no longer in the accepted source.';
			this.notify();
			return { kind: 'refused', message: this.refusal };
		}
		const result = planSetFormProfile({
			context: operationContext,
			entityId: this.base.id,
			outline: this.anchors,
			holes: holesForPayload(this.holes),
			extent: this.extent,
		});
		if (result.kind !== 'candidate') {
			this.refusal = result.kind === 'rejected' ? result.message : null;
			this.notify();
			this.services.stage.notifySurfaceChange();
			return { kind: 'refused', message: this.refusal ?? 'The revision is not valid yet.' };
		}
		const entityId = this.base.id;
		const opening = this.captured;
		if (opening === null) return { kind: 'refused', message: STALE_SOURCE_MESSAGE };
		const outcome = await this.services.authoring.accept({
			version: 1,
			kind: 'set-form-profile',
			operationId: globalThis.crypto.randomUUID(),
			expectedRevision: { ...opening.revision },
			targets: [sceneEntityReference(entityId, opening.sceneRevision)],
			payload: {
				entityId,
				outline: this.anchors.map((anchor) => ({ ...anchor })),
				holes: holesForPayload(this.holes),
				extent: this.extent,
			},
			capturedInputs: [],
			allocatedIds: [],
		});
		if (outcome.kind !== 'installed') {
			this.refusal =
				outcome.kind === 'refused' ? outcome.message : 'The revision was not installed; try again.';
			this.notify();
			return { kind: 'refused', message: this.refusal };
		}
		this.close();
		return { kind: 'installed' };
	}

	discard(): void {
		this.close();
	}

	hasWork(): boolean {
		return this.base !== null;
	}

	dispose(): void {
		this.listeners.clear();
		this.releasePress();
		if (this.proposal !== null && this.proposal.active) this.proposal.release();
		this.proposal = null;
		this.base = null;
		this.captured = null;
		this.anchors = [];
		this.holes = [];
		this.activeLoop = { kind: 'outer' };
		this.drawingHole = false;
		this.draftPoints = [];
		this.candidate = null;
		this.refusal = null;
	}

	subscribe(listener: () => void) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
}

export function createProfileRevisionSessionController(
	services: StageAdapterServices,
): ProfileRevisionSession {
	return new ProfileRevisionSessionController(services);
}
