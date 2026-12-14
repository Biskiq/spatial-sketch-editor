/**
 * T2 P7 — linked Glow evaluation.
 *
 * A qualified fixture receiver follows the Point emitter it names, with or
 * without an assigned Finish: a shipped fixture keeps its GLB materials and
 * still lights its exact emitting primitive. The link is authored ownership,
 * never proximity: this module reads only the entity's own `fixtureGlow`
 * referent and the shared light evaluation, so an emitter that moves, dims or
 * is replaced changes exactly the receivers that name it.
 *
 * The emitted value is computed in **linear light**:
 *
 *   linear = srgbToLinear(emitter.color) × 0.35 × √(min(4, I / π))
 *
 * `I` is the authored candela the shared Point descriptor carries. A zero
 * intensity produces zero; no extra light, bloom, texture slot or shadow bypass
 * exists, and the Point remains the only source of incident light.
 */
import {
	isAdmittedFixtureGlowReceiver,
	type RuntimeScene,
	type SceneModelEntity,
} from '@portfolio/project-model/scene';
import { isQualifiedFixtureModel } from '../fixture-rigs';
import { resolveSceneLight } from '../scene-light-description';
import { linkedGlowEmission } from './glow-emission';

export {
	LINKED_GLOW_INTENSITY_CEILING,
	LINKED_GLOW_SCALE,
	linkedGlowEmission,
	srgbHexToLinear,
} from './glow-emission';

/** One model's linked emission and the uniform owner that carries it. */
export type LinkedGlow = {
	/** Stable owner identity; an emission edit never changes it. */
	readonly identity: string;
	readonly linear: readonly [number, number, number];
};

/**
 * Resolve one model's linked emission against the shared light evaluation.
 *
 * Returns `null` when there is no link, when the receiver is not an exact
 * admitted fixture at its pinned asset id, or when the referent no longer
 * resolves to a Point. The model's own Finish is irrelevant: a shipped fixture
 * keeps its GLB materials, and the link still lights the exact emitting
 * primitive. A refused resolution contributes no emission; it never guesses a
 * neighbouring light.
 *
 * A Flat/Clay Treatment keeps the link's identity but clears its value, exactly
 * as it clears every decorative emission.
 */
export function linkedGlowFor(scene: RuntimeScene, entity: SceneModelEntity): LinkedGlow | null {
	if (entity.fixtureGlow === undefined) return null;
	if (!isAdmittedFixtureGlowReceiver(entity.assetId)) return null;
	if (!isQualifiedFixtureModel(entity)) return null;
	const emitter = scene.entities.find((candidate) => {
		if (candidate.id !== entity.fixtureGlow!.emitterId || candidate.kind !== 'light') return false;
		return candidate.light === 'point';
	});
	if (emitter === undefined || emitter.kind !== 'light' || emitter.light !== 'point') return null;
	const light = resolveSceneLight(emitter);
	const linear =
		scene.environment?.treatment === undefined
			? linkedGlowEmission(light.color, light.intensity)
			: ([0, 0, 0] as const);
	return { identity: `fixture:${entity.fixtureGlow.emitterId}`, linear };
}
