/**
 * Pure helpers and candidate builders for Object Studio's revolve revision.
 */
import { Euler, Quaternion, Vector3 } from 'three';
import type { WorkingPlane } from '@portfolio/camera-core/viewport';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import type { SceneFormEntity, SceneRevolveAxis, Vec3 } from '@portfolio/project-model/scene';
import { planSetFormRevolve } from '@portfolio/project-model/scene-planning';
import {
	stageEnvelope,
	stageScene,
	type StageAdapterContext,
	type StageAdapterServices,
	type StageCandidatePreview,
} from '$lib/authoring/stage/stage-adapter-host';
import { assemblyPartOf, changeAssemblyPart } from './assembly-commands';
import { sceneEntityReference } from './placement';

export const REVOLVE_QUANTUM_METERS = 0.001;

export type RevolveRevisionAnchor = {
	readonly key: number;
	readonly u: number;
	readonly v: number;
	readonly smooth: boolean;
};

export function quantizeRevolve(value: number): number {
	if (!Number.isFinite(value)) return value;
	const rounded = Math.round(value / REVOLVE_QUANTUM_METERS) * REVOLVE_QUANTUM_METERS;
	return Object.is(rounded, -0) ? 0 : rounded;
}

export function degToRad(deg: number): number {
	return (deg * Math.PI) / 180;
}

export function radToDeg(rad: number): number {
	return Math.round(((rad * 180) / Math.PI) * 1000) / 1000;
}

export function radialScaleFor(
	axis: SceneRevolveAxis,
	scale: readonly [number, number, number],
): number {
	return axis === 'y'
		? (scale[0] + scale[2]) * 0.5
		: axis === 'x'
			? (scale[1] + scale[2]) * 0.5
			: (scale[0] + scale[1]) * 0.5;
}

export function applyRadialScale(
	axis: SceneRevolveAxis,
	scale: [number, number, number],
	factor: number,
): void {
	if (axis === 'y') {
		scale[0] = factor;
		scale[2] = factor;
	} else if (axis === 'x') {
		scale[1] = factor;
		scale[2] = factor;
	} else {
		scale[0] = factor;
		scale[1] = factor;
	}
}

export function meridianPointToWorld(
	entity: SceneFormEntity,
	axis: SceneRevolveAxis,
	seamRad: number,
	u: number,
	v: number,
): Vec3 {
	const [sx, sy, sz] = entity.form.scale;
	const c = Math.cos(seamRad);
	const s = Math.sin(seamRad);
	let local: Vector3;
	if (axis === 'y') local = new Vector3(u * c * sx, v * sy, -u * s * sz);
	else if (axis === 'x') local = new Vector3(v * sx, u * c * sy, u * s * sz);
	else local = new Vector3(u * c * sx, u * s * sy, v * sz);
	return local
		.applyEuler(new Euler(...entity.rotation))
		.add(new Vector3(...entity.position))
		.toArray() as Vec3;
}

export function worldToMeridianPoint(
	entity: SceneFormEntity,
	axis: SceneRevolveAxis,
	seamRad: number,
	world: Vec3,
): { readonly u: number; readonly v: number } {
	const inv = new Quaternion().setFromEuler(new Euler(...entity.rotation)).invert();
	const local = new Vector3(
		world[0] - entity.position[0],
		world[1] - entity.position[1],
		world[2] - entity.position[2],
	).applyQuaternion(inv);
	const [sx, sy, sz] = entity.form.scale;
	const c = Math.cos(seamRad);
	const s = Math.sin(seamRad);
	if (axis === 'y') {
		const radial = (local.x / sx) * c - (local.z / sz) * s;
		return { u: Math.max(0, quantizeRevolve(radial)), v: quantizeRevolve(local.y / sy) };
	}
	if (axis === 'x') {
		const radial = (local.y / sy) * c + (local.z / sz) * s;
		return { u: Math.max(0, quantizeRevolve(radial)), v: quantizeRevolve(local.x / sx) };
	}
	const radial = (local.x / sx) * c + (local.y / sy) * s;
	return { u: Math.max(0, quantizeRevolve(radial)), v: quantizeRevolve(local.z / sz) };
}

export function meridianWorkingPlane(
	entity: SceneFormEntity,
	axis: SceneRevolveAxis,
	seamRad: number,
): WorkingPlane {
	const c = Math.cos(seamRad);
	const s = Math.sin(seamRad);
	const localNormal =
		axis === 'y'
			? new Vector3(s, 0, c)
			: axis === 'x'
				? new Vector3(0, -s, c)
				: new Vector3(-s, c, 0);
	const normal = localNormal.applyEuler(new Euler(...entity.rotation)).normalize();
	return {
		originMeters: [entity.position[0], entity.position[1], entity.position[2]],
		normal: [normal.x, normal.y, normal.z],
		yawRadians: entity.rotation[1] + seamRad,
		datumMeters: null,
		supportedLocalExtent: null,
	};
}

export function validateRevolveDraft(
	services: StageAdapterServices,
	base: SceneFormEntity,
	componentId: string | null,
	form: SceneFormEntity['form'],
): string | null {
	if (componentId !== null) {
		return evaluateFormMesh(form) === null ? 'The revolved meridian cannot evaluate.' : null;
	}
	if (form.generator.kind !== 'revolve') return null;
	const snapshot = services.stage.snapshot();
	const result = planSetFormRevolve({
		context: {
			layout: stageEnvelope(snapshot).units.layout.data,
			scene: stageScene(snapshot),
			sourceContentId: snapshot.domain.unitRevisions.scene,
		},
		entityId: base.id,
		axis: form.generator.axis,
		seam: form.generator.seam,
		outline: form.generator.outline,
		scale: form.scale,
	});
	return result.kind === 'candidate' || (result.kind === 'rejected' && result.code === 'no_op')
		? null
		: result.message;
}

export function resolveRevolveTarget(
	services: StageAdapterServices,
	entityId: string | null,
	compId: string | null,
): SceneFormEntity | null {
	if (entityId === null) return null;
	const snapshot = services.stage.snapshot();
	if (compId !== null) {
		const part = assemblyPartOf(snapshot, entityId, compId);
		if (part === null || part.kind !== 'literal') return null;
		return {
			kind: 'form',
			id: entityId,
			name: part.part.name,
			position: [...part.part.position],
			rotation: [...part.part.rotation],
			form: part.part.leaf.form,
			materialId: part.part.leaf.materialId,
			castShadow: part.part.leaf.castShadow,
			receiveShadow: part.part.leaf.receiveShadow,
		};
	}
	const entity = stageScene(snapshot).entities.find((e) => e.id === entityId);
	return entity?.kind === 'form' ? entity : null;
}

export function pickRevolveHandle(
	base: SceneFormEntity,
	axis: SceneRevolveAxis,
	seamRad: number,
	anchors: readonly RevolveRevisionAnchor[],
	context: StageAdapterContext,
	css: readonly [number, number],
	maxPx: number,
): number | null {
	let bestIndex: number | null = null;
	let bestDistance = maxPx;
	for (let i = 0; i < anchors.length; i += 1) {
		const a = anchors[i]!;
		const pt = context.project(meridianPointToWorld(base, axis, seamRad, a.u, a.v));
		if (pt === null) continue;
		const dist = Math.hypot(pt[0] - css[0], pt[1] - css[1]);
		if (dist <= bestDistance) {
			bestDistance = dist;
			bestIndex = i;
		}
	}
	return bestIndex;
}

export function hitRevolveMeridian(
	base: SceneFormEntity,
	axis: SceneRevolveAxis,
	seamRad: number,
	context: StageAdapterContext,
	css: readonly [number, number],
): { readonly u: number; readonly v: number } | null {
	const ray = context.ray([
		css[0] + context.evaluation.rect.left,
		css[1] + context.evaluation.rect.top,
	]);
	if (ray === null) return null;
	const hit = context.intersect(ray, meridianWorkingPlane(base, axis, seamRad));
	if (hit.kind !== 'intersected') return null;
	return worldToMeridianPoint(base, axis, seamRad, hit.worldPoint as Vec3);
}

export function buildRevolvePreview(
	base: SceneFormEntity,
	axis: SceneRevolveAxis,
	seamDegrees: number,
	anchors: readonly RevolveRevisionAnchor[],
	refusal: string | null,
): StageCandidatePreview {
	const seamRad = degToRad(seamDegrees);
	const segments: [Vec3, Vec3][] = [];
	const labels: { world: Vec3; text: string }[] = [];
	for (let i = 0; i < anchors.length; i += 1) {
		const curr = anchors[i]!;
		const next = anchors[(i + 1) % anchors.length]!;
		const p0 = meridianPointToWorld(base, axis, seamRad, curr.u, curr.v);
		const p1 = meridianPointToWorld(base, axis, seamRad, next.u, next.v);
		segments.push([p0, p1]);
		labels.push({ world: p0, text: `#${curr.key}` });
	}
	return {
		id: 'scene-revolve-revision',
		role: refusal === null ? 'subject' : 'refused',
		polygons: [],
		segments,
		labels,
	};
}

export async function applyRevolveCandidate(
	services: StageAdapterServices,
	base: SceneFormEntity,
	componentId: string | null,
	form: SceneFormEntity['form'],
	draftAxis: SceneRevolveAxis,
	draftSeamDegrees: number,
	draftAnchors: readonly RevolveRevisionAnchor[],
	draftScale: readonly [number, number, number],
): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
	const snapshot = services.stage.snapshot();
	if (componentId !== null) {
		const source = assemblyPartOf(snapshot, base.id, componentId)?.source ?? null;
		if (source === null) return { ok: false, message: 'The part is unavailable.' };
		const outcome = await changeAssemblyPart(services, snapshot, base.id, componentId, 'revise', {
			...source,
			leaf: { ...source.leaf, form },
		});
		if (outcome.kind === 'installed') return { ok: true };
		return {
			ok: false,
			message: outcome.kind === 'refused' ? outcome.message : 'The revolved part was not updated.',
		};
	}
	const outcome = await services.authoring.accept({
		version: 1,
		kind: 'set-form-revolve',
		operationId: globalThis.crypto.randomUUID(),
		expectedRevision: snapshot.acceptedRevision,
		targets: [sceneEntityReference(base.id, snapshot.domain.unitRevisions.scene)],
		payload: {
			entityId: base.id,
			axis: draftAxis,
			seam: degToRad(draftSeamDegrees),
			outline: draftAnchors.map((a) => ({ ...a })),
			scale: [...draftScale],
		},
		capturedInputs: [],
		allocatedIds: [],
	});
	if (outcome.kind === 'installed') return { ok: true };
	return {
		ok: false,
		message: outcome.kind === 'refused' ? outcome.message : 'The revolved form was not updated.',
	};
}
