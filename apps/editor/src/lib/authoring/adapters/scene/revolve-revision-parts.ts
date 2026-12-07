/**
 * Pure helpers and candidate builders for Object Studio's revolve revision.
 */
import { Euler, Quaternion, Vector3 } from 'three';
import type { WorkingPlane } from '@portfolio/camera-core/viewport';
import { PROFILE_LIMITS } from '@portfolio/geometry-core';
import type {
	SceneFormAnchor,
	SceneFormEntity,
	SceneRevolveAxis,
	Vec3,
} from '@portfolio/project-model/scene';
import {
	componentForm,
	evaluateObjectDefinition,
	planRevolveMeridianRevision,
	planSetFormRevolve,
	type ObjectComponent,
	type SceneOperationContext,
} from '@portfolio/project-model/scene-planning';
import {
	stageEnvelope,
	stageScene,
	type StageAdapterContext,
	type StageAdapterServices,
	type StageCandidatePreview,
	type StageGhostMesh,
	type StageReadSnapshot,
} from '$lib/authoring/stage/stage-adapter-host';
import { assemblyOf, assemblyPartOf, changeAssemblyPart } from './assembly-commands';
import { sceneEntityReference } from './placement';

export const REVOLVE_QUANTUM_METERS = 0.001;

export type RevolveRevisionAnchor = {
	readonly key: number;
	readonly u: number;
	readonly v: number;
	readonly smooth: boolean;
};

export type CapturedRevolveTarget = {
	readonly entity: SceneFormEntity;
	readonly literalForm: SceneFormEntity['form'];
	readonly componentSource: ObjectComponent | null;
};

export type RevolveCandidateResult = {
	readonly candidate: SceneFormEntity | null;
	readonly refusal: string | null;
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
): { readonly u: number; readonly v: number } | null {
	const inv = new Quaternion().setFromEuler(new Euler(...entity.rotation)).invert();
	const local = new Vector3(
		world[0] - entity.position[0],
		world[1] - entity.position[1],
		world[2] - entity.position[2],
	).applyQuaternion(inv);
	const [sx, sy, sz] = entity.form.scale;
	const c = Math.cos(seamRad);
	const s = Math.sin(seamRad);
	let rawU: number;
	let rawV: number;
	if (axis === 'y') {
		rawU = (local.x / sx) * c - (local.z / sz) * s;
		rawV = local.y / sy;
	} else if (axis === 'x') {
		rawU = (local.y / sy) * c + (local.z / sz) * s;
		rawV = local.x / sx;
	} else {
		rawU = (local.x / sx) * c + (local.y / sy) * s;
		rawV = local.z / sz;
	}
	const u = Math.max(0, quantizeRevolve(rawU));
	const v = quantizeRevolve(rawV);
	if (
		!Number.isFinite(u) ||
		!Number.isFinite(v) ||
		Math.abs(u) > PROFILE_LIMITS.maxCoordinateMeters ||
		Math.abs(v) > PROFILE_LIMITS.maxCoordinateMeters
	) {
		return null;
	}
	return { u, v };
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

export function resolveRevolveTarget(
	snapshot: StageReadSnapshot,
	entityId: string | null,
	compId: string | null,
): CapturedRevolveTarget | null {
	if (entityId === null) return null;
	if (compId !== null) {
		const part = assemblyPartOf(snapshot, entityId, compId);
		if (
			part === null ||
			part.kind !== 'literal' ||
			part.source === null ||
			part.source.leaf.form.generator.kind !== 'revolve' ||
			part.form.form.generator.kind !== 'revolve'
		) {
			return null;
		}
		return {
			entity: part.form,
			literalForm: part.source.leaf.form,
			componentSource: part.source,
		};
	}
	const entity = stageScene(snapshot).entities.find((e) => e.id === entityId);
	if (entity?.kind !== 'form' || entity.form.generator.kind !== 'revolve') return null;
	return { entity, literalForm: entity.form, componentSource: null };
}

function sameAnchor(left: SceneFormAnchor, right: SceneFormAnchor): boolean {
	return (
		left.key === right.key &&
		left.u === right.u &&
		left.v === right.v &&
		left.smooth === right.smooth
	);
}

export function sameCapturedRevolveSource(
	left: CapturedRevolveTarget,
	right: CapturedRevolveTarget,
): boolean {
	if (
		left.entity.id !== right.entity.id ||
		left.entity.position.some((v, i) => v !== right.entity.position[i]) ||
		left.entity.rotation.some((v, i) => v !== right.entity.rotation[i]) ||
		left.literalForm.generator.kind !== 'revolve' ||
		right.literalForm.generator.kind !== 'revolve' ||
		left.literalForm.generator.axis !== right.literalForm.generator.axis ||
		left.literalForm.generator.seam !== right.literalForm.generator.seam ||
		left.literalForm.nextKey !== right.literalForm.nextKey ||
		left.literalForm.scale.some((v, i) => v !== right.literalForm.scale[i])
	) {
		return false;
	}
	const leftOutline = left.literalForm.generator.outline;
	const rightOutline = right.literalForm.generator.outline;
	return (
		leftOutline.length === rightOutline.length &&
		leftOutline.every((a, i) => sameAnchor(a, rightOutline[i]!))
	);
}

export function rootRevolveCandidate(
	context: SceneOperationContext,
	base: SceneFormEntity,
	literalForm: SceneFormEntity['form'],
): RevolveCandidateResult {
	if (literalForm.generator.kind !== 'revolve') return { candidate: null, refusal: null };
	const result = planSetFormRevolve({
		context,
		entityId: base.id,
		axis: literalForm.generator.axis,
		seam: literalForm.generator.seam,
		outline: literalForm.generator.outline,
		scale: literalForm.scale,
	});
	if (result.kind === 'candidate') {
		const next = result.scene.entities.find((entry) => entry.id === base.id);
		return { candidate: next?.kind === 'form' ? next : null, refusal: null };
	}
	return { candidate: null, refusal: result.code === 'no_op' ? null : result.message };
}

export function partRevolveCandidate(
	snapshot: StageReadSnapshot,
	rootId: string,
	componentId: string,
	literalSource: ObjectComponent,
	candidateLiteralForm: SceneFormEntity['form'],
): RevolveCandidateResult {
	const assembly = assemblyOf(snapshot, rootId);
	if (assembly === null || literalSource.leaf.form.generator.kind !== 'revolve') {
		return { candidate: null, refusal: 'The assembly part is unavailable.' };
	}
	if (candidateLiteralForm.generator.kind !== 'revolve') {
		return { candidate: null, refusal: 'Expected a revolved meridian.' };
	}
	const meridianCheck = planRevolveMeridianRevision({
		existing: literalSource.leaf.form.generator.outline,
		incoming: candidateLiteralForm.generator.outline,
		nextKey: literalSource.leaf.form.nextKey,
	});
	if ('message' in meridianCheck) return { candidate: null, refusal: meridianCheck.message };

	for (const binding of assembly.definition.bindings ?? []) {
		if (binding.target.scope !== 'component' || binding.target.componentId !== componentId)
			continue;
		const port = binding.target.port;
		if (
			(port === 'size-x' && candidateLiteralForm.scale[0] !== literalSource.leaf.form.scale[0]) ||
			(port === 'size-y' && candidateLiteralForm.scale[1] !== literalSource.leaf.form.scale[1]) ||
			(port === 'size-z' && candidateLiteralForm.scale[2] !== literalSource.leaf.form.scale[2])
		) {
			return {
				candidate: null,
				refusal: `Port "${port}" is driven by a parameter binding. Edit the parameter or make the port independent.`,
			};
		}
	}

	const nextForm: SceneFormEntity['form'] = {
		generator: {
			kind: 'revolve',
			axis: candidateLiteralForm.generator.axis,
			seam: candidateLiteralForm.generator.seam,
			outline: meridianCheck.outline,
		},
		scale: [...candidateLiteralForm.scale],
		nextKey: meridianCheck.nextKey,
	};
	const nextComponent: ObjectComponent = {
		...literalSource,
		leaf: { ...literalSource.leaf, form: nextForm },
	};
	const evaluated = evaluateObjectDefinition({
		...assembly.definition,
		components: assembly.definition.components.map((entry) =>
			entry.id === componentId ? nextComponent : entry,
		),
	});
	if (evaluated.kind !== 'evaluated') {
		return { candidate: null, refusal: evaluated.message };
	}
	const part = evaluated.parts.find((entry) => entry.id === componentId);
	if (part === undefined) {
		return { candidate: null, refusal: 'The revised assembly part could not be evaluated.' };
	}
	return { candidate: componentForm(assembly.root, part.component), refusal: null };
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
	const rect = context.evaluation.rect;
	let bestIndex: number | null = null;
	let bestDistance = maxPx;
	for (let i = 0; i < anchors.length; i += 1) {
		const a = anchors[i]!;
		const pt = context.project(meridianPointToWorld(base, axis, seamRad, a.u, a.v));
		if (pt === null) continue;
		const dist = Math.hypot(pt[0] - rect.left - css[0], pt[1] - rect.top - css[1]);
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

export function revolveGhost(candidate: SceneFormEntity | null): StageGhostMesh | null {
	return candidate === null
		? null
		: {
				id: 'scene-revolve-revision-body',
				center: [...candidate.position],
				rotation: [...candidate.rotation],
				yaw: candidate.rotation[1],
				shape: { kind: 'form', form: candidate.form },
			};
}

export async function applyRevolveCandidate(
	services: StageAdapterServices,
	captured: {
		readonly revision: { readonly projectId: string; readonly revisionId: string };
		readonly sceneRevision: string;
	},
	rootId: string,
	componentId: string | null,
	literalForm: SceneFormEntity['form'],
): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
	const snapshot = services.stage.snapshot();
	if (componentId !== null) {
		const source = assemblyPartOf(snapshot, rootId, componentId)?.source ?? null;
		if (source === null) return { ok: false, message: 'The part is unavailable.' };
		const outcome = await changeAssemblyPart(services, snapshot, rootId, componentId, 'revise', {
			...source,
			leaf: { ...source.leaf, form: literalForm },
		});
		if (outcome.kind === 'installed') return { ok: true };
		return {
			ok: false,
			message: outcome.kind === 'refused' ? outcome.message : 'The revolved part was not updated.',
		};
	}
	if (literalForm.generator.kind !== 'revolve') {
		return { ok: false, message: 'Expected a revolved meridian.' };
	}
	const outcome = await services.authoring.accept({
		version: 1,
		kind: 'set-form-revolve',
		operationId: globalThis.crypto.randomUUID(),
		expectedRevision: { ...captured.revision },
		targets: [sceneEntityReference(rootId, captured.sceneRevision)],
		payload: {
			entityId: rootId,
			axis: literalForm.generator.axis,
			seam: literalForm.generator.seam,
			outline: literalForm.generator.outline.map((a) => ({ ...a })),
			scale: [...literalForm.scale],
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

export function sceneContextOf(snapshot: StageReadSnapshot): SceneOperationContext {
	return {
		layout: stageEnvelope(snapshot).units.layout.data,
		scene: stageScene(snapshot),
		sourceContentId: snapshot.domain.unitRevisions.scene,
	};
}
