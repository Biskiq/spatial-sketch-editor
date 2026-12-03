/**
 * One Scene model's Glow emission, resolved once per description.
 *
 * A linked receiver is evaluated against its emitter here, independently of the
 * model's own Finish: a shipped fixture keeps its GLB materials and still lights
 * its exact emitting primitive. An authored Glow is the same uniform with the
 * Finish as its owner. The value is carried beside the style, never inside it.
 */
import type { RuntimeScene, SceneEntity } from '@portfolio/project-model/scene';
import { linkedGlowFor } from './materials/finish-glow';
import type { SceneModelGlow } from './resources/scene-render-item';

export function glowForSceneModel(
	scene: RuntimeScene,
	entity: Extract<SceneEntity, { kind: 'model' }>,
	effective: {
		readonly material: {
			readonly emissiveLinear?: readonly [number, number, number];
			readonly glowKey?: string;
		};
	} | null,
): SceneModelGlow | undefined {
	const linked = linkedGlowFor(scene, entity);
	if (linked !== null) {
		return { identity: linked.identity, receiver: 'fixture', linear: linked.linear };
	}
	const authored = effective?.material.emissiveLinear;
	const identity = effective?.material.glowKey;
	if (authored === undefined || identity === undefined) return undefined;
	return { identity, receiver: 'model', linear: authored };
}
