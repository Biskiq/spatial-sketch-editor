/**
 * Pure helpers and candidate builders for the Object Studio profile task.
 *
 * The session owns the live draft and one gesture; this module owns the
 * coordinate conversions, loop state transitions and preview candidates that
 * are independent of that live state.
 */
import { Euler, Quaternion, Vector3 } from 'three';
import type { WorkingPlane } from '@portfolio/camera-core/viewport';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import { PROFILE_LIMITS } from '@portfolio/geometry-core';
import type { SceneFormEntity, Vec3 } from '@portfolio/project-model/scene';
import {
	planFormHoleRevision,
	planSetFormProfile,
	type SceneOperationContext,
} from '@portfolio/project-model/scene-planning';
import type {
	StageAdapterContext,
	StageAdapterServices,
	StageCandidatePreview,
	StageGhostMesh,
} from '$lib/authoring/stage/stage-adapter-host';
import { assemblyPartOf, changeAssemblyPart } from './assembly-commands';

/** Source-coordinate precision for a dragged anchor: the codec's 1 mm control. */
const PROFILE_QUANTUM_METERS = 0.001;

export type ProfileRevisionAnchor = {
	readonly key: number;
	readonly u: number;
	readonly v: number;
	readonly smooth: boolean;
};

/** The selected loop of a profile revision: the outer outline or one hole. */
export type ProfileRevisionLoop =
	| { readonly kind: 'outer' }
	| { readonly kind: 'hole'; readonly key: number };

/** One authored hole loop and its keyed straight anchors. */
export type ProfileRevisionHole = {
	readonly key: number;
	readonly anchors: readonly ProfileRevisionAnchor[];
};

export type ProfileDraftPoint = { readonly u: number; readonly v: number };

export type ProfileRevisionState = {
	readonly entityId: string;
	readonly name: string;
	readonly plane: 'plan' | 'elevation';
	/** The extrusion fact's physical name and unit-bearing value. */
	readonly extentLabel: 'Height' | 'Depth';
	/** The outer outline, always in its captured keyed order. */
	readonly anchors: readonly ProfileRevisionAnchor[];
	/** Every hole loop, in source order. */
	readonly holes: readonly ProfileRevisionHole[];
	/** The loop whose anchors the Card exposes and the pointer edits. */
	readonly activeLoop: ProfileRevisionLoop;
	/** True while `Draw hole` is collecting its straight closed loop. */
	readonly drawingHole: boolean;
	/** The in-progress hole points, in source-plane U/V, before Finish allocates. */
	readonly draftPoints: readonly ProfileDraftPoint[];
	/** The authored source extent, before the form's own scale. */
	readonly extent: number;
	/** The physical extrusion dimension: `extent × form.scale[axis]`. */
	readonly physicalExtent: number;
	readonly dirty: boolean;
	readonly refusal: string | null;
};

export type ProfileRevisionApplyOutcome =
	| { readonly kind: 'installed' }
	| { readonly kind: 'refused'; readonly message: string }
	| { readonly kind: 'no-op' }
	| { readonly kind: 'closed' };

function quantize(value: number): number {
	if (!Number.isFinite(value)) return value;
	const rounded = Math.round(value / PROFILE_QUANTUM_METERS) * PROFILE_QUANTUM_METERS;
	return Object.is(rounded, -0) ? 0 : rounded;
}

function entityRotation(entity: SceneFormEntity): Euler {
	return new Euler(entity.rotation[0], entity.rotation[1], entity.rotation[2]);
}

function localToWorld(entity: SceneFormEntity, local: Vec3): Vec3 {
	return new Vector3(local[0], local[1], local[2])
		.applyEuler(entityRotation(entity))
		.add(new Vector3(entity.position[0], entity.position[1], entity.position[2]))
		.toArray() as Vec3;
}

function worldToLocal(entity: SceneFormEntity, world: Vec3): Vec3 {
	const inverse = new Quaternion().setFromEuler(entityRotation(entity)).invert();
	return new Vector3(
		world[0] - entity.position[0],
		world[1] - entity.position[1],
		world[2] - entity.position[2],
	)
		.applyQuaternion(inverse)
		.toArray() as Vec3;
}

function extrudeOf(entity: SceneFormEntity) {
	if (entity.form.generator.kind !== 'extrude') {
		throw new Error(`Expected extruded form for "${entity.id}".`);
	}
	return entity.form.generator;
}

/** The generator's own plane in world space; Camera intersects it, never invents it. */
function generatorPlane(entity: SceneFormEntity): WorkingPlane {
	const extrude = extrudeOf(entity);
	const origin = localToWorld(entity, [0, 0, 0]);
	const localNormal: Vec3 = extrude.plane === 'plan' ? [0, 1, 0] : [0, 0, 1];
	const tip = localToWorld(entity, localNormal);
	const length = Math.hypot(tip[0] - origin[0], tip[1] - origin[1], tip[2] - origin[2]);
	const normal: Vec3 =
		length > 1e-9
			? [
					(tip[0] - origin[0]) / length,
					(tip[1] - origin[1]) / length,
					(tip[2] - origin[2]) / length,
				]
			: localNormal;
	return {
		originMeters: origin,
		normal,
		yawRadians: entity.rotation[1] + (extrude.plane === 'plan' ? 0 : Math.PI / 2),
		datumMeters: null,
		supportedLocalExtent: null,
	};
}

/**
 * One source point's world position. The stored scale is part of the
 * generator's coordinate conversion: `extrudeProfile` builds the body at
 * `u × scale.x` and `v × scale.z` (plan) or `v × scale.y` (elevation).
 */
function sourceWorld(entity: SceneFormEntity, u: number, v: number): Vec3 {
	const [scaleX, scaleY, scaleZ] = entity.form.scale;
	return extrudeOf(entity).plane === 'plan'
		? localToWorld(entity, [u * scaleX, 0, v * scaleZ])
		: localToWorld(entity, [u * scaleX, v * scaleY, 0]);
}

function anchorWorld(entity: SceneFormEntity, anchor: ProfileRevisionAnchor): Vec3 {
	return sourceWorld(entity, anchor.u, anchor.v);
}

/** The extent axis: a plan form extrudes along local Y, an elevation form along Z. */
export function extentAxis(entity: SceneFormEntity): 1 | 2 {
	return extrudeOf(entity).plane === 'plan' ? 1 : 2;
}

/** Intersect the pointer ray with the generator's own plane in source U/V. */
export function sourcePoint(
	entity: SceneFormEntity,
	adapterContext: StageAdapterContext,
	css: readonly [number, number],
): ProfileDraftPoint | null {
	const ray = adapterContext.ray([
		css[0] + adapterContext.evaluation.rect.left,
		css[1] + adapterContext.evaluation.rect.top,
	]);
	if (ray === null) return null;
	const hit = adapterContext.intersect(ray, generatorPlane(entity));
	if (hit.kind !== 'intersected') return null;
	const [scaleX, scaleY, scaleZ] = entity.form.scale;
	const plan = extrudeOf(entity).plane === 'plan';
	const scaleV = plan ? scaleZ : scaleY;
	if (!(scaleX > 0) || !(scaleV > 0)) return null;
	const local = worldToLocal(entity, hit.worldPoint as Vec3);
	const u = quantize(local[0] / scaleX);
	const v = quantize((plan ? local[2] : local[1]) / scaleV);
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

export function sameAnchor(left: ProfileRevisionAnchor, right: ProfileRevisionAnchor): boolean {
	return (
		left.key === right.key &&
		left.u === right.u &&
		left.v === right.v &&
		left.smooth === right.smooth
	);
}

export function sameHole(left: ProfileRevisionHole, right: ProfileRevisionHole): boolean {
	return (
		left.key === right.key &&
		left.anchors.length === right.anchors.length &&
		left.anchors.every((anchor, index) => sameAnchor(anchor, right.anchors[index]!))
	);
}

export function cloneHolesFromSource(entity: SceneFormEntity): ProfileRevisionHole[] {
	return extrudeOf(entity).holes.map((hole) => ({
		key: hole.key,
		anchors: hole.outline.map((anchor) => ({
			key: anchor.key,
			u: anchor.u,
			v: anchor.v,
			smooth: false,
		})),
	}));
}

export function holesForPayload(
	holes: readonly ProfileRevisionHole[],
): { readonly key: number; readonly outline: ProfileRevisionAnchor[] }[] {
	return holes.map((hole) => ({
		key: hole.key,
		outline: hole.anchors.map((anchor) => ({ ...anchor })),
	}));
}

export function holeByKey(
	holes: readonly ProfileRevisionHole[],
	key: number,
): ProfileRevisionHole | null {
	return holes.find((hole) => hole.key === key) ?? null;
}

export function loopAnchors(
	anchors: readonly ProfileRevisionAnchor[],
	holes: readonly ProfileRevisionHole[],
	loop: ProfileRevisionLoop,
): readonly ProfileRevisionAnchor[] {
	return loop.kind === 'outer' ? anchors : (holeByKey(holes, loop.key)?.anchors ?? []);
}

export function updateOuterAnchor(
	anchors: readonly ProfileRevisionAnchor[],
	index: number,
	patch: { readonly u?: number; readonly v?: number; readonly smooth?: boolean },
): ProfileRevisionAnchor[] {
	return anchors.map((anchor, at) =>
		at !== index
			? anchor
			: {
					...anchor,
					...(patch.u === undefined ? {} : { u: patch.u }),
					...(patch.v === undefined ? {} : { v: patch.v }),
					...(patch.smooth === undefined ? {} : { smooth: patch.smooth }),
				},
	);
}

export function updateHoleAnchor(
	holes: readonly ProfileRevisionHole[],
	key: number,
	index: number,
	patch: { readonly u?: number; readonly v?: number; readonly smooth?: boolean },
): ProfileRevisionHole[] {
	return holes.map((hole) =>
		hole.key !== key
			? hole
			: {
					...hole,
					anchors: hole.anchors.map((anchor, at) =>
						at !== index
							? anchor
							: {
									...anchor,
									...(patch.u === undefined ? {} : { u: patch.u }),
									...(patch.v === undefined ? {} : { v: patch.v }),
									...(patch.smooth === undefined ? {} : { smooth: patch.smooth }),
								},
					),
				},
	);
}

export function holesDirty(
	baseHoles: readonly {
		readonly key: number;
		readonly outline: readonly ProfileRevisionAnchor[];
	}[],
	holes: readonly ProfileRevisionHole[],
): boolean {
	return (
		holes.length !== baseHoles.length ||
		holes.some((hole, index) => {
			const other = baseHoles[index]!;
			return !sameHole(hole, { key: other.key, anchors: other.outline });
		})
	);
}

export function nearestProfileAnchor(input: {
	readonly entity: SceneFormEntity;
	readonly anchors: readonly ProfileRevisionAnchor[];
	readonly holes: readonly ProfileRevisionHole[];
	readonly context: StageAdapterContext;
	readonly css: readonly [number, number];
}): {
	readonly loop: ProfileRevisionLoop;
	readonly index: number;
	readonly distance: number;
} | null {
	const projected: {
		loop: ProfileRevisionLoop;
		index: number;
		distance: number;
	}[] = [];
	const rect = input.context.evaluation.rect;
	const loops: {
		loop: ProfileRevisionLoop;
		anchors: readonly ProfileRevisionAnchor[];
	}[] = [
		{ loop: { kind: 'outer' }, anchors: input.anchors },
		...input.holes.map((hole) => ({
			loop: { kind: 'hole', key: hole.key } as const,
			anchors: hole.anchors,
		})),
	];
	for (const { loop, anchors } of loops) {
		for (const [index, anchor] of anchors.entries()) {
			const css = input.context.project(anchorWorld(input.entity, anchor));
			if (css === null) continue;
			projected.push({
				loop,
				index,
				distance: Math.hypot(css[0] - rect.left - input.css[0], css[1] - rect.top - input.css[1]),
			});
		}
	}
	return projected.sort((left, right) => left.distance - right.distance)[0] ?? null;
}

export function profilePreview(input: {
	readonly entity: SceneFormEntity;
	readonly anchors: readonly ProfileRevisionAnchor[];
	readonly holes: readonly ProfileRevisionHole[];
	readonly draftPoints: readonly ProfileDraftPoint[];
	readonly refused: boolean;
}): StageCandidatePreview {
	const segments: [Vec3, Vec3][] = [];
	const labels: { world: Vec3; text: string }[] = [];
	const addLoop = (
		loopAnchors: readonly ProfileRevisionAnchor[],
		label: (index: number) => string,
	): void => {
		for (let index = 0; index < loopAnchors.length; index += 1) {
			segments.push([
				anchorWorld(input.entity, loopAnchors[index]!),
				anchorWorld(input.entity, loopAnchors[(index + 1) % loopAnchors.length]!),
			]);
			labels.push({ world: anchorWorld(input.entity, loopAnchors[index]!), text: label(index) });
		}
	};
	addLoop(input.anchors, (index) => `A${index + 1}`);
	input.holes.forEach((hole, holeIndex) => {
		addLoop(hole.anchors, (index) => `H${holeIndex + 1}.${index + 1}`);
	});
	for (let index = 0; index < input.draftPoints.length; index += 1) {
		const point = input.draftPoints[index]!;
		labels.push({
			world: sourceWorld(input.entity, point.u, point.v),
			text: `D${index + 1}`,
		});
		if (index + 1 < input.draftPoints.length) {
			const next = input.draftPoints[index + 1]!;
			segments.push([
				sourceWorld(input.entity, point.u, point.v),
				sourceWorld(input.entity, next.u, next.v),
			]);
		}
	}
	if (input.draftPoints.length >= PROFILE_LIMITS.minAnchors) {
		const first = input.draftPoints[0]!;
		const last = input.draftPoints.at(-1)!;
		segments.push([
			sourceWorld(input.entity, last.u, last.v),
			sourceWorld(input.entity, first.u, first.v),
		]);
	}
	return {
		id: 'scene-profile-revision-anchors',
		role: input.refused ? 'refused' : 'subject',
		polygons: [],
		segments,
		labels,
	};
}

export function profileState(
	base: SceneFormEntity | null,
	anchors: readonly ProfileRevisionAnchor[],
	holes: readonly ProfileRevisionHole[],
	extent: number,
	activeLoop: ProfileRevisionLoop,
	drawingHole: boolean,
	draftPoints: readonly ProfileDraftPoint[],
	dirty: boolean,
	refusal: string | null,
): ProfileRevisionState | null {
	if (base === null) return null;
	const axis = extentAxis(base);
	return {
		entityId: base.id,
		name: base.name,
		plane: extrudeOf(base).plane,
		extentLabel: axis === 1 ? 'Height' : 'Depth',
		anchors,
		holes,
		activeLoop,
		drawingHole,
		draftPoints,
		extent,
		physicalExtent: extent * base.form.scale[axis],
		dirty,
		refusal,
	};
}

/**
 * Whether the captured form is still the accepted one this draft was opened
 * against. The task holds a revision identity from entry, not the latest
 * snapshot: another install, a re-admitted source or an external change must
 * refuse the draft rather than apply it to a newer body.
 */
export function sameCapturedSource(left: SceneFormEntity, right: SceneFormEntity): boolean {
	if (
		left.form.generator.kind !== 'extrude' ||
		right.form.generator.kind !== 'extrude' ||
		left.id !== right.id ||
		left.position.some((value, axis) => value !== right.position[axis]) ||
		left.rotation.some((value, axis) => value !== right.rotation[axis]) ||
		left.form.generator.plane !== right.form.generator.plane ||
		left.form.generator.extent !== right.form.generator.extent ||
		left.form.nextKey !== right.form.nextKey ||
		left.form.scale.some((value, axis) => value !== right.form.scale[axis])
	) {
		return false;
	}
	const leftOutline = left.form.generator.outline;
	const rightOutline = right.form.generator.outline;
	if (
		leftOutline.length !== rightOutline.length ||
		!leftOutline.every((anchor, index) => sameAnchor(anchor, rightOutline[index]!))
	) {
		return false;
	}
	const leftHoles = left.form.generator.holes;
	const rightHoles = right.form.generator.holes;
	return (
		leftHoles.length === rightHoles.length &&
		leftHoles.every((hole, index) => {
			const other = rightHoles[index]!;
			return (
				hole.key === other.key &&
				hole.outline.length === other.outline.length &&
				hole.outline.every((anchor, anchorIndex) => sameAnchor(anchor, other.outline[anchorIndex]!))
			);
		})
	);
}

/** One candidate body plus its refusal, shared by the root and part paths. */
export type ProfileCandidateResult = {
	readonly candidate: SceneFormEntity | null;
	readonly refusal: string | null;
};

export function rootProfileCandidate(
	context: SceneOperationContext,
	entity: SceneFormEntity,
	anchors: readonly ProfileRevisionAnchor[],
	holes: readonly ProfileRevisionHole[],
	extent: number,
): ProfileCandidateResult {
	const result = planSetFormProfile({
		context,
		entityId: entity.id,
		outline: anchors,
		holes: holesForPayload(holes),
		extent,
	});
	if (result.kind === 'candidate') {
		const next = result.scene.entities.find((entry) => entry.id === entity.id);
		return { candidate: next?.kind === 'form' ? next : null, refusal: null };
	}
	return { candidate: null, refusal: result.code === 'no_op' ? null : result.message };
}

/**
 * One assembly part's candidate. The part path applies the **same** hole
 * identity rule as the root planner (`planFormHoleRevision`): fresh loops take
 * keys from the captured `nextKey`, existing loops keep their keys and order,
 * and the accepted form's allocator advances above every admitted key. Without
 * that shared rule a component could author a hole once, keep `nextKey`, and
 * collide the next loop with the first one.
 */
export function partProfileCandidate(
	entity: SceneFormEntity,
	anchors: readonly ProfileRevisionAnchor[],
	holes: readonly ProfileRevisionHole[],
	extent: number,
): ProfileCandidateResult {
	// The same outer identity rule the root planner applies: a profile revision
	// moves existing anchors only, so every captured key stays in its ring order.
	const existingOutline = entity.form.generator.outline;
	if (
		anchors.length !== existingOutline.length ||
		anchors.some((anchor, index) => anchor.key !== existingOutline[index]!.key)
	) {
		return {
			candidate: null,
			refusal:
				'A profile revision keeps every existing outline key in its existing ring order; keys are never added, removed or reordered.',
		};
	}
	const extrude = extrudeOf(entity);
	const revision = planFormHoleRevision({
		existing: extrude.holes,
		incoming: holesForPayload(holes),
		outlineKeys: new Set(anchors.map((anchor) => anchor.key)),
		nextKey: entity.form.nextKey,
	});
	if ('message' in revision) return { candidate: null, refusal: revision.message };
	const form: SceneFormEntity['form'] = {
		...entity.form,
		generator: {
			kind: 'extrude',
			plane: extrude.plane,
			outline: anchors.map((anchor) => ({ ...anchor })),
			holes: revision.holes,
			extent,
		},
		nextKey: revision.nextKey,
	};
	return evaluateFormMesh(form) === null
		? { candidate: null, refusal: 'Check the outline and extent. The revised part must evaluate.' }
		: { candidate: { ...entity, form }, refusal: null };
}

export function profileGhost(candidate: SceneFormEntity | null): StageGhostMesh | null {
	return candidate === null
		? null
		: {
				id: 'scene-profile-revision-body',
				center: candidate.position,
				yaw: candidate.rotation[1],
				rotation: candidate.rotation,
				shape: { kind: 'form', form: candidate.form },
			};
}

export async function installPartProfile(
	services: StageAdapterServices,
	address: { rootId: string; componentId: string },
	candidate: SceneFormEntity | null,
	refusal: string | null,
): Promise<ProfileRevisionApplyOutcome> {
	if (candidate === null) return { kind: 'refused', message: refusal ?? 'The outline is invalid.' };
	const snapshot = services.stage.snapshot();
	const { rootId, componentId } = address;
	const source = assemblyPartOf(snapshot, rootId, componentId)?.source ?? null;
	if (source === null) return { kind: 'refused', message: 'The part is unavailable.' };
	const outcome = await changeAssemblyPart(services, snapshot, rootId, componentId, 'revise', {
		...source,
		leaf: {
			...source.leaf,
			form: {
				...source.leaf.form,
				generator: candidate.form.generator,
				nextKey: candidate.form.nextKey,
			},
		},
	});
	return outcome.kind === 'refused'
		? outcome
		: { kind: outcome.kind === 'installed' ? 'installed' : 'no-op' };
}
