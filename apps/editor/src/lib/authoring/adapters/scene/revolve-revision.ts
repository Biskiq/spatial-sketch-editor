/**
 * Object Studio revolve revision: pending generator candidate for a full-turn
 * native solid (root form or assembly part).
 *
 * Mirrors `ProfileRevisionSessionController`: captures revision identity on open,
 * registers a pending proposal, restores cancelled gestures, separates literal
 * component writes from evaluated geometry, and validates complete assembly
 * candidates (including driven ports) before Apply.
 */
import { PROFILE_LIMITS } from '@portfolio/geometry-core';
import type { SceneFormEntity, SceneRevolveAxis } from '@portfolio/project-model/scene';
import {
	type StageAdapterContext,
	type StageAdapterServices,
	type StageCandidatePreview,
	type StageGhostMesh,
	type StageInstrumentContent,
	type StagePointerIntent,
} from '$lib/authoring/stage/stage-adapter-host';
import {
	applyRadialScale,
	applyRevolveCandidate,
	buildRevolvePreview,
	degToRad,
	hitRevolveMeridian,
	partRevolveCandidate,
	pickRevolveHandle,
	radialScaleFor,
	radToDeg,
	resolveRevolveTarget,
	revolveGhost,
	rootRevolveCandidate,
	sameCapturedRevolveSource,
	sceneContextOf,
	type CapturedRevolveTarget,
	type RevolveRevisionAnchor,
} from './revolve-revision-parts';
import SceneRevolveRevisionInstrument from './SceneRevolveRevisionInstrument.svelte';

export type { RevolveRevisionAnchor } from './revolve-revision-parts';

const HANDLE_PICK_RADIUS_PX = 14;
const HANDLE_PICK_COARSE_RADIUS_PX = 22;
const STALE_SOURCE_MESSAGE =
	'The accepted source changed while the revolve task was open. Discard and reopen it.';

export type RevolveRevisionState = {
	readonly entityId: string;
	readonly componentId: string | null;
	readonly name: string;
	readonly axis: SceneRevolveAxis;
	readonly seamDegrees: number;
	readonly anchors: readonly RevolveRevisionAnchor[];
	readonly diameter: number;
	readonly dirty: boolean;
	readonly refusal: string | null;
};

export type RevolveApplyOutcome =
	| { readonly kind: 'installed' }
	| { readonly kind: 'refused'; readonly message: string }
	| { readonly kind: 'no-op' }
	| { readonly kind: 'closed' };

export type RevolveRevisionSession = {
	open(entityId: string | null, componentId?: string | null): boolean;
	state(): RevolveRevisionState | null;
	hasWork(): boolean;
	setAxis(axis: SceneRevolveAxis): void;
	setSeamDegrees(degrees: number): void;
	setDiameter(diameterMeters: number): void;
	setAnchor(
		index: number,
		patch: { readonly u?: number; readonly v?: number; readonly smooth?: boolean },
	): void;
	apply(): Promise<RevolveApplyOutcome>;
	discard(): void;
	subscribe(listener: () => void): () => void;
};

export type RevolveRevisionBinding = {
	readonly session: RevolveRevisionSession;
	active(): boolean;
	open(
		entityId: string | null,
		context: StageAdapterContext,
		componentId?: string | null,
	): StageInstrumentContent | null;
	taskClosed(): void;
	pointer(intent: StagePointerIntent, context: StageAdapterContext): boolean;
	candidatePreview(): StageCandidatePreview | null;
	ghost(): StageGhostMesh | null;
	dispose(): void;
};

let publishedSession: RevolveRevisionSession | null = null;
export function publishRevolveRevision(
	session: RevolveRevisionSession | null,
	retiring?: RevolveRevisionSession,
): void {
	if (session === null && retiring !== undefined && publishedSession !== retiring) return;
	publishedSession = session;
}
export function revolveRevisionSession(): RevolveRevisionSession | null {
	return publishedSession;
}

type CapturedRevision = {
	readonly revision: { readonly projectId: string; readonly revisionId: string };
	readonly sceneRevision: string;
};

type Press = {
	readonly evaluationId: string;
	readonly lease: ReturnType<StageAdapterServices['stage']['acquireGesture']>;
	readonly index: number;
	readonly start: { readonly u: number; readonly v: number };
};

class RevolveRevisionSessionController implements RevolveRevisionSession {
	private rootId: string | null = null;
	private componentId: string | null = null;
	private capturedTarget: CapturedRevolveTarget | null = null;
	private capturedRevision: CapturedRevision | null = null;
	private evaluatedBase: SceneFormEntity | null = null;
	private candidate: SceneFormEntity | null = null;
	private draftAxis: SceneRevolveAxis = 'y';
	private draftSeamDegrees = 0;
	private draftAnchors: RevolveRevisionAnchor[] = [];
	private draftScale: [number, number, number] = [1, 1, 1];
	private refusal: string | null = null;
	private dirty = false;
	private proposal: ReturnType<
		StageAdapterServices['stage']['session']['registerProposal']
	> | null = null;
	private press: Press | null = null;
	private readonly listeners = new Set<() => void>();

	constructor(private readonly services: StageAdapterServices) {}

	private notify(): void {
		for (const listener of this.listeners) listener();
		this.services.stage.notifySurfaceChange();
	}

	private releasePress(): void {
		if (this.press?.lease.kind === 'granted' && this.press.lease.lease.active) {
			this.press.lease.lease.release();
		}
		this.press = null;
	}

	private staleReason(): string | null {
		if (this.capturedTarget === null || this.capturedRevision === null || this.rootId === null) {
			return null;
		}
		const snapshot = this.services.stage.snapshot();
		if (
			snapshot.acceptedRevision.projectId !== this.capturedRevision.revision.projectId ||
			snapshot.acceptedRevision.revisionId !== this.capturedRevision.revision.revisionId ||
			snapshot.domain.unitRevisions.scene !== this.capturedRevision.sceneRevision
		) {
			return STALE_SOURCE_MESSAGE;
		}
		const live = resolveRevolveTarget(snapshot, this.rootId, this.componentId);
		if (live === null) return 'The object is no longer in the accepted source.';
		return sameCapturedRevolveSource(this.capturedTarget, live) ? null : STALE_SOURCE_MESSAGE;
	}

	private literalCandidateForm(): SceneFormEntity['form'] | null {
		if (this.capturedTarget === null) return null;
		return {
			generator: {
				kind: 'revolve',
				axis: this.draftAxis,
				seam: degToRad(this.draftSeamDegrees),
				outline: this.draftAnchors.map((a) => ({ ...a })),
			},
			scale: [...this.draftScale],
			nextKey: this.capturedTarget.literalForm.nextKey,
		};
	}

	private replan(): void {
		const stale = this.staleReason();
		if (stale !== null) {
			this.candidate = null;
			this.refusal = stale;
			this.notify();
			return;
		}
		const form = this.literalCandidateForm();
		if (this.capturedTarget === null || this.rootId === null || form === null) {
			this.candidate = null;
			this.refusal = 'The object is no longer in the accepted source.';
			this.notify();
			return;
		}
		const snapshot = this.services.stage.snapshot();
		const result =
			this.componentId !== null && this.capturedTarget.componentSource !== null
				? partRevolveCandidate(
						snapshot,
						this.rootId,
						this.componentId,
						this.capturedTarget.componentSource,
						form,
					)
				: rootRevolveCandidate(sceneContextOf(snapshot), this.capturedTarget.entity, form);
		this.candidate = result.candidate;
		if (result.candidate !== null) this.evaluatedBase = result.candidate;
		this.refusal = result.refusal;
		this.notify();
	}

	close(): void {
		this.releasePress();
		if (this.proposal !== null && this.proposal.active) this.proposal.release();
		this.proposal = null;
		this.rootId = null;
		this.componentId = null;
		this.capturedTarget = null;
		this.capturedRevision = null;
		this.evaluatedBase = null;
		this.candidate = null;
		this.draftAnchors = [];
		this.dirty = false;
		this.refusal = null;
		this.notify();
	}

	open(entityId: string | null, compId: string | null = null): boolean {
		const snapshot = this.services.stage.snapshot();
		const resolved = resolveRevolveTarget(snapshot, entityId, compId);
		if (
			resolved === null ||
			resolved.literalForm.generator.kind !== 'revolve' ||
			entityId === null
		) {
			return false;
		}
		if (this.capturedTarget !== null) this.close();
		this.rootId = entityId;
		this.componentId = compId;
		this.capturedTarget = resolved;
		this.evaluatedBase = resolved.entity;
		this.capturedRevision = {
			revision: {
				projectId: snapshot.acceptedRevision.projectId,
				revisionId: snapshot.acceptedRevision.revisionId,
			},
			sceneRevision: snapshot.domain.unitRevisions.scene,
		};
		this.draftAxis = resolved.literalForm.generator.axis;
		this.draftSeamDegrees = radToDeg(resolved.literalForm.generator.seam);
		this.draftAnchors = resolved.literalForm.generator.outline.map((a) => ({ ...a }));
		this.draftScale = [...resolved.literalForm.scale];
		this.dirty = false;
		this.refusal = null;
		this.candidate = null;
		this.proposal = this.services.stage.session.registerProposal({
			owner: 'scene-revolve-revision',
			reason: 'Apply or discard the revolve revision first.',
		});
		this.replan();
		return true;
	}

	hasWork(): boolean {
		return this.capturedTarget !== null;
	}

	state(): RevolveRevisionState | null {
		if (this.capturedTarget === null || this.rootId === null) return null;
		const displayEntity = this.evaluatedBase ?? this.capturedTarget.entity;
		const maxR = this.draftAnchors.reduce((max, a) => (a.u > max ? a.u : max), 0);
		return {
			entityId: this.rootId,
			componentId: this.componentId,
			name: this.capturedTarget.entity.name,
			axis: this.draftAxis,
			seamDegrees: this.draftSeamDegrees,
			anchors: this.draftAnchors.map((a) => ({ ...a })),
			diameter:
				Math.round(2 * maxR * radialScaleFor(this.draftAxis, displayEntity.form.scale) * 1000) /
				1000,
			dirty: this.dirty,
			refusal: this.refusal,
		};
	}

	setAxis(axis: SceneRevolveAxis): void {
		if (this.capturedTarget === null) return;
		this.draftAxis = axis;
		this.dirty = true;
		this.replan();
	}

	setSeamDegrees(degrees: number): void {
		if (this.capturedTarget === null || !Number.isFinite(degrees)) return;
		this.draftSeamDegrees = Math.max(-360, Math.min(360, degrees));
		this.dirty = true;
		this.replan();
	}

	setDiameter(diameterMeters: number): void {
		if (this.capturedTarget === null || !Number.isFinite(diameterMeters) || diameterMeters <= 0) {
			return;
		}
		const maxR = this.draftAnchors.reduce((max, a) => (a.u > max ? a.u : max), 0);
		if (maxR <= 0) return;
		const factor = diameterMeters / (2 * maxR);
		if (factor < PROFILE_LIMITS.minScale || factor > PROFILE_LIMITS.maxScale) {
			this.refusal = `Diameter places scale outside [${PROFILE_LIMITS.minScale}, ${PROFILE_LIMITS.maxScale}].`;
			this.notify();
			return;
		}
		applyRadialScale(this.draftAxis, this.draftScale, factor);
		this.dirty = true;
		this.replan();
	}

	setAnchor(
		index: number,
		patch: { readonly u?: number; readonly v?: number; readonly smooth?: boolean },
	): void {
		if (this.capturedTarget === null || index < 0 || index >= this.draftAnchors.length) return;
		const current = this.draftAnchors[index]!;
		this.draftAnchors = this.draftAnchors.map((a, i) =>
			i === index
				? {
						key: a.key,
						u: patch.u ?? current.u,
						v: patch.v ?? current.v,
						smooth: patch.smooth ?? current.smooth,
					}
				: a,
		);
		this.dirty = true;
		this.replan();
	}

	async apply(): Promise<RevolveApplyOutcome> {
		if (this.capturedTarget === null || this.rootId === null) return { kind: 'closed' };
		if (!this.dirty) return { kind: 'no-op' };
		const stale = this.staleReason();
		if (stale !== null) {
			this.refusal = stale;
			this.notify();
			return { kind: 'refused', message: stale };
		}
		this.replan();
		if (this.refusal !== null) return { kind: 'refused', message: this.refusal };
		const form = this.literalCandidateForm();
		if (form === null || this.capturedRevision === null) return { kind: 'closed' };
		const result = await applyRevolveCandidate(
			this.services,
			this.capturedRevision,
			this.rootId,
			this.componentId,
			form,
		);
		if (result.ok) {
			this.close();
			return { kind: 'installed' };
		}
		this.refusal = result.message;
		this.notify();
		return { kind: 'refused', message: result.message };
	}

	discard(): void {
		this.close();
	}

	pointer(intent: StagePointerIntent, context: StageAdapterContext): boolean {
		const base = this.evaluatedBase ?? this.capturedTarget?.entity ?? null;
		if (base === null) return false;
		const seamRad = degToRad(this.draftSeamDegrees);
		if (intent.phase === 'down') {
			if (this.press !== null) return false;
			const radius = intent.coarse === true ? HANDLE_PICK_COARSE_RADIUS_PX : HANDLE_PICK_RADIUS_PX;
			const bestIndex = pickRevolveHandle(
				base,
				this.draftAxis,
				seamRad,
				this.draftAnchors,
				context,
				intent.css,
				radius,
			);
			if (bestIndex === null) return false;
			const lease = this.services.stage.acquireGesture({
				owner: 'scene-revolve-revision',
				evaluationId: intent.evaluationId,
				policy: 'cancel-on-reading-change',
			});
			if (lease.kind !== 'granted') {
				this.refusal = `The ${lease.owner} gesture owns the pointer; finish or cancel it first.`;
				this.notify();
				return false;
			}
			const anchor = this.draftAnchors[bestIndex]!;
			this.press = {
				evaluationId: intent.evaluationId,
				lease,
				index: bestIndex,
				start: { u: anchor.u, v: anchor.v },
			};
			this.refusal = null;
			this.notify();
			return true;
		}
		const currentPress = this.press;
		if (currentPress === null) return false;
		if (intent.phase === 'cancel' || intent.evaluationId !== currentPress.evaluationId) {
			this.setAnchor(currentPress.index, {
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
		const next = hitRevolveMeridian(base, this.draftAxis, seamRad, context, intent.css);
		if (next !== null) this.setAnchor(currentPress.index, { u: next.u, v: next.v });
		return true;
	}

	candidatePreview(): StageCandidatePreview | null {
		const base = this.evaluatedBase ?? this.capturedTarget?.entity ?? null;
		return base === null
			? null
			: buildRevolvePreview(
					base,
					this.draftAxis,
					this.draftSeamDegrees,
					this.draftAnchors,
					this.refusal,
				);
	}

	ghost(): StageGhostMesh | null {
		return this.dirty ? revolveGhost(this.candidate) : null;
	}

	dispose(): void {
		this.listeners.clear();
		this.releasePress();
		if (this.proposal !== null && this.proposal.active) this.proposal.release();
		this.proposal = null;
		this.rootId = null;
		this.componentId = null;
		this.capturedTarget = null;
		this.capturedRevision = null;
		this.evaluatedBase = null;
		this.candidate = null;
		this.draftAnchors = [];
		this.dirty = false;
		this.refusal = null;
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
}

export function createRevolveRevisionBinding(
	services: StageAdapterServices,
): RevolveRevisionBinding {
	const controller = new RevolveRevisionSessionController(services);
	let active = false;
	return {
		session: controller,
		active: () => active,
		open(entityId, _context, compId = null) {
			if (active) {
				return {
					summary: 'Edit revolve',
					view: { component: SceneRevolveRevisionInstrument, services },
				};
			}
			active = true;
			if (!controller.open(entityId, compId)) {
				active = false;
				return null;
			}
			return {
				summary: 'Edit revolve',
				view: { component: SceneRevolveRevisionInstrument, services },
			};
		},
		taskClosed() {
			active = false;
			controller.close();
		},
		pointer(intent, context) {
			return active && controller.pointer(intent, context);
		},
		candidatePreview: () => (active ? controller.candidatePreview() : null),
		ghost: () => (active ? controller.ghost() : null),
		dispose() {
			active = false;
			controller.dispose();
		},
	};
}
