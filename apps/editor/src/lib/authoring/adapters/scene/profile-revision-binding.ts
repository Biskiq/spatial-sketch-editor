import { Euler, Vector3 } from 'three';
import type { SceneFormEntity, Vec3 } from '@portfolio/project-model/scene';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import { readAppPreferences } from '$lib/platform/app-preferences';
import { readingIntentClockSeconds, stageScene } from '$lib/authoring/stage/stage-adapter-host';
import type {
	StageAdapterContext,
	StageAdapterServices,
	StageCandidatePreview,
	StageGhostMesh,
	StageInstrumentContent,
	StagePointerIntent,
} from '$lib/authoring/stage/stage-adapter-host';
import { assemblyPartOf } from './assembly-commands';
import { createProfileRevisionSession, type ProfileRevisionSession } from './profile-revision';
import SceneProfileRevisionInstrument from './SceneProfileRevisionInstrument.svelte';

function entityRotation(entity: SceneFormEntity) {
	return new Euler(...entity.rotation);
}

/** The world-space bounds of one evaluated form, or `null` if it cannot evaluate. */
function worldBoundsOf(entity: SceneFormEntity): { readonly min: Vec3; readonly max: Vec3 } | null {
	const mesh = evaluateFormMesh(entity.form);
	if (mesh === null) return null;
	const rotation = entityRotation(entity);
	const min: Vec3 = [Infinity, Infinity, Infinity];
	const max: Vec3 = [-Infinity, -Infinity, -Infinity];
	for (const x of [mesh.bounds.min[0], mesh.bounds.max[0]]) {
		for (const y of [mesh.bounds.min[1], mesh.bounds.max[1]]) {
			for (const z of [mesh.bounds.min[2], mesh.bounds.max[2]]) {
				const point = new Vector3(x, y, z)
					.applyEuler(rotation)
					.add(new Vector3(entity.position[0], entity.position[1], entity.position[2]));
				for (let axis = 0; axis < 3; axis += 1) {
					min[axis] = Math.min(min[axis]!, point.getComponent(axis));
					max[axis] = Math.max(max[axis]!, point.getComponent(axis));
				}
			}
		}
	}
	return { min, max };
}

/**
 * The profile task's surface half: camera entry, task ownership and dispatch.
 *
 * The adapter stays composition and dispatch; this binding owns the one piece
 * of session state that is not the planner draft — whether the outline task is
 * the open surface — so no other task and no placement hook can claim its press.
 */
export type ProfileRevisionBinding = {
	readonly session: ProfileRevisionSession;
	/** Whether the outline task currently owns the Stage surface. */
	active(): boolean;
	/** Capture the form, request the plane's reading and return the Card. */
	open(
		entityId: string | null,
		context: StageAdapterContext,
		componentId?: string | null,
	): StageInstrumentContent | null;
	pointer(intent: StagePointerIntent, context: StageAdapterContext): boolean;
	candidatePreview(): readonly StageCandidatePreview[];
	ghost(): StageGhostMesh | null;
	/** Esc, replacement or an installed write: the draft is gone. */
	taskClosed(): void;
	dispose(): void;
};

export function createProfileRevisionBinding(
	services: StageAdapterServices,
): ProfileRevisionBinding {
	const session = createProfileRevisionSession(services);
	let active = false;

	/**
	 * Put the Camera on the generator's plane. A plan profile is the one
	 * orthographic reading; an elevation profile uses Camera's `face` intent
	 * (there is no elevation reading) to look along the plane's own normal.
	 */
	function showProfilePlane(
		entityId: string,
		context: StageAdapterContext,
		componentId: string | null,
	): void {
		const entity =
			componentId === null
				? stageScene(context.snapshot).entities.find((entry) => entry.id === entityId)
				: assemblyPartOf(context.snapshot, entityId, componentId)?.form;
		if (entity?.kind !== 'form' || entity.form.generator.kind !== 'extrude') return;
		const preference = readAppPreferences().reducedMotion;
		const reduced =
			preference ??
			(typeof globalThis.matchMedia === 'function'
				? globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
				: false);
		const clockSeconds = readingIntentClockSeconds(reduced, performance.now() / 1000);
		if (
			entity.form.generator.plane === 'plan' &&
			entity.rotation[0] === 0 &&
			entity.rotation[2] === 0
		) {
			context.requestIntent({ kind: 'set-reading', reading: 'plan' }, clockSeconds);
			return;
		}
		const bounds = worldBoundsOf(entity);
		if (bounds === null) return;
		const forward = (
			entity.form.generator.plane === 'plan' ? new Vector3(0, -1, 0) : new Vector3(0, 0, -1)
		)
			.applyEuler(entityRotation(entity))
			.normalize();
		context.requestIntent(
			{
				kind: 'face',
				bounds,
				look: [forward.x, forward.y, forward.z] as Vec3,
				rect: context.evaluation.rect,
			},
			clockSeconds,
		);
	}

	return {
		session,
		active: () => active,
		open(entityId, context, componentId = null) {
			if (active) {
				// The host reads this contribution again on every surface change, and the
				// session notifies one from inside the read. Re-capturing here would
				// release the proposal, discard typed anchors and — after an install,
				// when the session has already closed — register a second proposal and
				// notify again from inside the same read. The task owns this Card until
				// it closes, so keep answering with it; the session itself may be empty.
				return {
					summary: 'Edit outline',
					view: { component: SceneProfileRevisionInstrument, services },
				};
			}
			active = true;
			if (!session.open(entityId, componentId)) {
				active = false;
				return null;
			}
			if (entityId !== null) showProfilePlane(entityId, context, componentId);
			return {
				summary: 'Edit outline',
				view: { component: SceneProfileRevisionInstrument, services },
			};
		},
		pointer(intent, context) {
			return active && session.pointer(intent, context);
		},
		candidatePreview() {
			if (!active) return [];
			const outline = session.candidatePreview();
			return outline === null ? [] : [outline];
		},
		ghost() {
			return active ? session.ghost() : null;
		},
		taskClosed() {
			active = false;
			session.discard();
		},
		dispose() {
			active = false;
			session.dispose();
		},
	};
}
