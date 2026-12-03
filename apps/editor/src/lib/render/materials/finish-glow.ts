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

/** The approved conversion factor and intensity ceiling. */
export const LINKED_GLOW_SCALE = 0.35;
export const LINKED_GLOW_INTENSITY_CEILING = 4;

function channel(value: number): number {
	const c = value / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/**
 * Convert one canonical `#rrggbb` colour to linear-light RGB.
 *
 * This is the standard IEC 61966-2-1 transfer, the same one Three's colour
 * management applies to a hex colour; it is spelled here so the linked value is
 * computed once, in linear light, without a renderer-side round trip.
 */
export function srgbHexToLinear(hex: string): readonly [number, number, number] {
	const match = /^#([0-9a-f]{6})$/i.exec(hex);
	if (match === null) throw new Error(`linked Glow colour "${hex}" is not #rrggbb`);
	const packed = Number.parseInt(match[1]!, 16);
	return [channel((packed >> 16) & 0xff), channel((packed >> 8) & 0xff), channel(packed & 0xff)];
}

/** The approved emitted linear RGB for one emitter colour and candela. */
export function linkedGlowEmission(
	color: string,
	intensityCandela: number,
): readonly [number, number, number] {
	if (!Number.isFinite(intensityCandela) || intensityCandela <= 0) return [0, 0, 0];
	const [r, g, b] = srgbHexToLinear(color);
	const factor =
		LINKED_GLOW_SCALE *
		Math.sqrt(Math.min(LINKED_GLOW_INTENSITY_CEILING, intensityCandela / Math.PI));
	return [r * factor, g * factor, b * factor];
}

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
	if (emitter === undefined || emitter.kind !== 'light') return null;
	const light = resolveSceneLight(emitter);
	const linear =
		scene.environment?.treatment === undefined
			? linkedGlowEmission(light.color, light.intensity)
			: ([0, 0, 0] as const);
	return { identity: `fixture:${entity.fixtureGlow.emitterId}`, linear };
}
