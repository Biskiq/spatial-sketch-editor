/**
 * Object Studio revolve revision: pending generator candidate for a full-turn
 * native solid (root form or assembly part).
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
	pickRevolveHandle,
	radialScaleFor,
	radToDeg,
	resolveRevolveTarget,
	validateRevolveDraft,
	type RevolveRevisionAnchor,
} from './revolve-revision-parts';
import SceneRevolveRevisionInstrument from './SceneRevolveRevisionInstrument.svelte';

export type { RevolveRevisionAnchor } from './revolve-revision-parts';

const HANDLE_PICK_RADIUS_PX = 14;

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

type RevolveDraftController = {
	readonly session: RevolveRevisionSession;
	candidateForm(): SceneFormEntity['form'] | null;
	preview(): StageCandidatePreview | null;
	ghost(): StageGhostMesh | null;
	clear(): void;
	pointerContext(): {
		readonly base: SceneFormEntity;
		readonly axis: SceneRevolveAxis;
		readonly seamRad: number;
		readonly anchors: readonly RevolveRevisionAnchor[];
	} | null;
};

function createRevolveDraftController(services: StageAdapterServices): RevolveDraftController {
	let base: SceneFormEntity | null = null;
	let componentId: string | null = null;
	let draftAxis: SceneRevolveAxis = 'y';
	let draftSeamDegrees = 0;
	let draftAnchors: RevolveRevisionAnchor[] = [];
	let draftScale: [number, number, number] = [1, 1, 1];
	let refusal: string | null = null;
	let dirty = false;
	const listeners = new Set<() => void>();

	const notify = () => {
		for (const listener of listeners) listener();
		services.stage.notifySurfaceChange();
	};
	const maxMeridianRadius = () => draftAnchors.reduce((max, a) => (a.u > max ? a.u : max), 0);
	const candidateForm = (): SceneFormEntity['form'] | null =>
		base === null
			? null
			: {
					generator: {
						kind: 'revolve',
						axis: draftAxis,
						seam: degToRad(draftSeamDegrees),
						outline: draftAnchors.map((a) => ({ ...a })),
					},
					scale: [...draftScale],
					nextKey: base.form.nextKey,
				};
	const revalidate = () => {
		const form = candidateForm();
		refusal =
			base === null || form === null
				? null
				: validateRevolveDraft(services, base, componentId, form);
	};
	const loadFromEntity = (entity: SceneFormEntity, compId: string | null): boolean => {
		if (entity.form.generator.kind !== 'revolve') return false;
		base = entity;
		componentId = compId;
		draftAxis = entity.form.generator.axis;
		draftSeamDegrees = radToDeg(entity.form.generator.seam);
		draftAnchors = entity.form.generator.outline.map((a) => ({ ...a }));
		draftScale = [...entity.form.scale];
		dirty = false;
		refusal = null;
		return true;
	};

	const session: RevolveRevisionSession = {
		open(entityId, compId = null) {
			const entity = resolveRevolveTarget(services, entityId, compId);
			return entity === null ? false : loadFromEntity(entity, compId);
		},
		state: () =>
			base === null
				? null
				: {
						entityId: base.id,
						componentId,
						name: base.name,
						axis: draftAxis,
						seamDegrees: draftSeamDegrees,
						anchors: draftAnchors.map((a) => ({ ...a })),
						diameter:
							Math.round(2 * maxMeridianRadius() * radialScaleFor(draftAxis, draftScale) * 1000) /
							1000,
						dirty,
						refusal,
					},
		setAxis(axis) {
			if (base === null) return;
			draftAxis = axis;
			dirty = true;
			revalidate();
			notify();
		},
		setSeamDegrees(degrees) {
			if (base === null || !Number.isFinite(degrees)) return;
			draftSeamDegrees = Math.max(-360, Math.min(360, degrees));
			dirty = true;
			revalidate();
			notify();
		},
		setDiameter(diameterMeters) {
			if (base === null || !Number.isFinite(diameterMeters) || diameterMeters <= 0) return;
			const maxR = maxMeridianRadius();
			if (maxR <= 0) return;
			const factor = diameterMeters / (2 * maxR);
			if (factor < PROFILE_LIMITS.minScale || factor > PROFILE_LIMITS.maxScale) {
				refusal = `Diameter places scale outside [${PROFILE_LIMITS.minScale}, ${PROFILE_LIMITS.maxScale}].`;
				notify();
				return;
			}
			applyRadialScale(draftAxis, draftScale, factor);
			dirty = true;
			revalidate();
			notify();
		},
		setAnchor(index, patch) {
			if (base === null || index < 0 || index >= draftAnchors.length) return;
			const current = draftAnchors[index]!;
			draftAnchors = draftAnchors.map((a, i) =>
				i === index
					? {
							key: a.key,
							u: patch.u ?? current.u,
							v: patch.v ?? current.v,
							smooth: patch.smooth ?? current.smooth,
						}
					: a,
			);
			dirty = true;
			revalidate();
			notify();
		},
		async apply() {
			if (base === null) return { kind: 'closed' };
			revalidate();
			if (refusal !== null) return { kind: 'refused', message: refusal };
			if (!dirty) return { kind: 'no-op' };
			const form = candidateForm();
			if (form === null) return { kind: 'closed' };
			const result = await applyRevolveCandidate(
				services,
				base,
				componentId,
				form,
				draftAxis,
				draftSeamDegrees,
				draftAnchors,
				draftScale,
			);
			if (result.ok) {
				dirty = false;
				notify();
				return { kind: 'installed' };
			}
			refusal = result.message;
			notify();
			return { kind: 'refused', message: result.message };
		},
		discard() {
			if (base === null) return;
			loadFromEntity(base, componentId);
			notify();
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};

	return {
		session,
		candidateForm,
		preview: () =>
			base === null
				? null
				: buildRevolvePreview(base, draftAxis, draftSeamDegrees, draftAnchors, refusal),
		ghost() {
			if (base === null || !dirty) return null;
			const form = candidateForm();
			return form === null
				? null
				: {
						id: 'scene-revolve-revision-body',
						center: [...base.position],
						rotation: [...base.rotation],
						yaw: base.rotation[1],
						shape: { kind: 'form', form },
					};
		},
		clear() {
			base = null;
			componentId = null;
			dirty = false;
			refusal = null;
			listeners.clear();
		},
		pointerContext: () =>
			base === null
				? null
				: {
						base,
						axis: draftAxis,
						seamRad: degToRad(draftSeamDegrees),
						anchors: draftAnchors,
					},
	};
}

export function createRevolveRevisionBinding(
	services: StageAdapterServices,
): RevolveRevisionBinding {
	const draft = createRevolveDraftController(services);
	let isOpen = false;
	let dragIndex: number | null = null;
	let dragLease: ReturnType<StageAdapterServices['stage']['acquireGesture']> | null = null;

	const releaseDrag = () => {
		if (dragLease?.kind === 'granted' && dragLease.lease.active) dragLease.lease.release();
		dragLease = null;
		dragIndex = null;
	};

	return {
		session: draft.session,
		active: () => isOpen,
		open(entityId, _context, compId = null) {
			if (!draft.session.open(entityId, compId)) return null;
			isOpen = true;
			return {
				summary: 'Edit revolve',
				view: { component: SceneRevolveRevisionInstrument, services },
			};
		},
		taskClosed() {
			releaseDrag();
			isOpen = false;
			draft.clear();
		},
		pointer(intent, context) {
			const pc = isOpen ? draft.pointerContext() : null;
			if (pc === null) return false;
			if (intent.phase === 'down') {
				const bestIndex = pickRevolveHandle(
					pc.base,
					pc.axis,
					pc.seamRad,
					pc.anchors,
					context,
					intent.css,
					HANDLE_PICK_RADIUS_PX,
				);
				if (bestIndex === null) return false;
				dragLease = services.stage.acquireGesture({
					owner: 'revolve-meridian-drag',
					evaluationId: intent.evaluationId,
					policy: 'cancel-on-reading-change',
				});
				if (dragLease.kind !== 'granted') {
					dragLease = null;
					return false;
				}
				dragIndex = bestIndex;
				return true;
			}
			if (intent.phase === 'move' && dragIndex !== null) {
				const next = hitRevolveMeridian(pc.base, pc.axis, pc.seamRad, context, intent.css);
				if (next !== null) draft.session.setAnchor(dragIndex, { u: next.u, v: next.v });
				return true;
			}
			if ((intent.phase === 'up' || intent.phase === 'cancel') && dragIndex !== null) {
				releaseDrag();
				return true;
			}
			return false;
		},
		candidatePreview: () => (isOpen ? draft.preview() : null),
		ghost: () => (isOpen ? draft.ghost() : null),
		dispose() {
			releaseDrag();
			draft.clear();
			isOpen = false;
		},
	};
}
