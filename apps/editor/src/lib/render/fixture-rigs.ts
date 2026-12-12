/**
 * T2 P6 — the exact fixture-and-emitter association, resolved from a Scene.
 *
 * A shipped fixture is one catalogue model plus one ordinary Point light at the
 * recorded emitter anchor. No persisted link exists in P6 (P7 adds the optional
 * Glow referent), and runtime Scenes are flat — editor clusters never reach them.
 * The association is therefore resolved from the two facts the fixture was
 * admitted with:
 *
 * - the model entity's asset id names a qualified pinned inventory
 *   (`fixture-model-parts.ts`, tied to the exact production SHA), and
 * - the Point's world position equals the model's placement of the recorded
 *   emitter anchor.
 *
 * That is exact by construction: the group-copy operation writes both members
 * through the same placement, so no name, member order, proximity guess or
 * traversal order can create or break the link. A light that is merely near the
 * anchor is not associated.
 *
 * The association decides two bounded facts only:
 *
 * - the emitter may use the qualified 0.02 m shadow near plane;
 * - while that emitter's Shadow is On, the qualified model's shade and housing
 *   cast (its glass and bulb do not), preserving the shipped Off pixels.
 *
 * The module is framework-free: no Three object is built or read.
 */
import {
	isSceneLightEntity,
	isSceneModelEntity,
	type RuntimeScene,
	type SceneEntity,
	type SceneLightEntity,
	type SceneModelEntity,
} from '@portfolio/project-model/scene';
import { fixtureModelParts } from '$lib/content/fixture-model-parts';
import { curatedFixtureVerification } from '$lib/content/fixture-verifications';
import { localShadowProjection } from '$lib/light/projection';

/**
 * The association witness. Authored poses round-trip through decimal JSON, so
 * both members agree to floating-point noise rather than bit for bit; 1 µm is
 * far below any authored mount or emitter distance and far above that noise.
 */
export const FIXTURE_EMITTER_TOLERANCE_METERS = 1e-6;

export type FixtureRigAssociations = {
	/** Emitters of an exact admitted fixture rig: the 0.02 m near plane applies. */
	readonly emitters: ReadonlySet<string>;
	/** Qualified fixture models whose rig emitter has Shadow On: their shade casts. */
	readonly casters: ReadonlySet<string>;
};

export const EMPTY_FIXTURE_RIGS: FixtureRigAssociations = Object.freeze({
	emitters: new Set<string>(),
	casters: new Set<string>(),
});

type Vec3 = readonly [number, number, number];

/**
 * Three's `Euler` order `XYZ` applied to a vector: `Rx · Ry · Rz · v`.
 * Spelled out so a frame-free module needs no Three import.
 */
function rotateXyz(rotation: Vec3, value: Vec3): Vec3 {
	const [x, y, z] = rotation;
	const cx = Math.cos(x);
	const sx = Math.sin(x);
	const cy = Math.cos(y);
	const sy = Math.sin(y);
	const cz = Math.cos(z);
	const sz = Math.sin(z);
	const m00 = cy * cz;
	const m01 = -cy * sz;
	const m02 = sy;
	const m10 = cx * sz + sx * sy * cz;
	const m11 = cx * cz - sx * sy * sz;
	const m12 = -sx * cy;
	const m20 = sx * sz - cx * sy * cz;
	const m21 = sx * cz + cx * sy * sz;
	const m22 = cx * cy;
	return [
		m00 * value[0] + m01 * value[1] + m02 * value[2],
		m10 * value[0] + m11 * value[1] + m12 * value[2],
		m20 * value[0] + m21 * value[1] + m22 * value[2],
	];
}

/** The world position of a fixture model's recorded emitter anchor. */
export function fixtureEmitterWorldPosition(entity: SceneModelEntity, anchor: Vec3): Vec3 {
	const scale = entity.scale ?? 1;
	const offset = rotateXyz(entity.rotation, [
		anchor[0] * scale,
		anchor[1] * scale,
		anchor[2] * scale,
	]);
	return [
		entity.position[0] + offset[0],
		entity.position[1] + offset[1],
		entity.position[2] + offset[2],
	];
}

function isEmitter(light: SceneLightEntity, position: Vec3): boolean {
	if (light.light !== 'point') return false;
	return (
		Math.abs(light.position[0] - position[0]) <= FIXTURE_EMITTER_TOLERANCE_METERS &&
		Math.abs(light.position[1] - position[1]) <= FIXTURE_EMITTER_TOLERANCE_METERS &&
		Math.abs(light.position[2] - position[2]) <= FIXTURE_EMITTER_TOLERANCE_METERS
	);
}

/**
 * Resolve every exact fixture rig in `scene`.
 *
 * A model without a qualified pinned inventory, or without an admitted anchor,
 * participates in nothing. A light associated with more than one fixture model is
 * still the emitter of each of them; the rule is per rig, not a winner-takes-all.
 */
export function fixtureRigAssociations(scene: RuntimeScene): FixtureRigAssociations {
	const models: { entity: SceneModelEntity; anchor: Vec3 }[] = [];
	for (const entity of scene.entities) {
		if (!isSceneModelEntity(entity)) continue;
		if (fixtureModelParts(entity.assetId) === undefined) continue;
		const anchor = curatedFixtureVerification(entity.assetId)?.emitterAnchor;
		if (anchor === undefined) continue;
		models.push({ entity, anchor: [anchor[0], anchor[1], anchor[2]] });
	}
	if (models.length === 0) return EMPTY_FIXTURE_RIGS;

	const emitters = new Set<string>();
	const casters = new Set<string>();
	for (const entity of scene.entities) {
		if (!isSceneLightEntity(entity)) continue;
		for (const model of models) {
			if (!isEmitter(entity, fixtureEmitterWorldPosition(model.entity, model.anchor))) continue;
			emitters.add(entity.id);
			// The shade may cast only for an emitter whose own shadow is actually
			// drawn: a requested-but-refused projection must not put the body into
			// another light's map while its own direct light is preserved.
			if (
				entity.castShadow &&
				entity.light !== 'area' &&
				localShadowProjection({ kind: 'point', distance: entity.range ?? 0 }).kind === 'projected'
			) {
				casters.add(model.entity.id);
			}
		}
	}
	if (emitters.size === 0) return EMPTY_FIXTURE_RIGS;
	return { emitters, casters };
}

/** Whether one model entity is a qualified fixture body (regardless of its emitter). */
export function isQualifiedFixtureModel(entity: SceneEntity): entity is SceneModelEntity {
	return (
		isSceneModelEntity(entity) &&
		fixtureModelParts(entity.assetId) !== undefined &&
		curatedFixtureVerification(entity.assetId)?.emitterAnchor !== undefined
	);
}
