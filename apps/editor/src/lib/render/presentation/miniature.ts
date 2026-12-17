/**
 * X2 · miniature presentation helpers shared by materials, G1 lights and the
 * lens route. These are presentation-derived descriptions only: no geometry,
 * authored material source, light entity or Camera value is mutated.
 */
import type { ScenePresentation, ScenePresentationMiniature } from '@portfolio/project-model/units';
import type { SolidWoodMaterialPlan } from '$lib/render/resources/material-descriptor';

export function miniatureOf(
	presentation: ScenePresentation | null | undefined,
): ScenePresentationMiniature | null {
	return presentation?.kind === 'miniature' ? presentation : null;
}

/** Dimensionless look-scale, or null when the record is not a miniature. */
export function miniatureLookScale(
	presentation: ScenePresentation | null | undefined,
): number | null {
	const miniature = miniatureOf(presentation);
	if (miniature === null) return null;
	const k = miniature.lookScale;
	return typeof k === 'number' && Number.isFinite(k) && k > 0 ? k : null;
}

/** Tagged artistic area-source angular multiplier; absence is physical size 1. */
export function artisticAreaAngularScale(
	presentation: ScenePresentation | null | undefined,
): number {
	const miniature = miniatureOf(presentation);
	if (miniature === null || miniature.sourceAngularScale === undefined) return 1;
	const scale = miniature.sourceAngularScale.scale;
	return typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1;
}

/**
 * C1 presentation variant: the authored plan stays untouched; this derived plan
 * scales the metric stock coordinate so fibre, ring and pore features read at
 * the miniature look-scale's larger perceived size, softens the C1 relief, and
 * widens the C1 metric bevel within a bounded share of the shape. At k = 1
 * (architectural scale) the authored plan is returned unchanged.
 */
export function miniatureSolidWoodPlan(
	plan: SolidWoodMaterialPlan,
	lookScale: number,
): SolidWoodMaterialPlan {
	if (!Number.isFinite(lookScale) || lookScale <= 0 || lookScale >= 1) return plan;
	let bevelRadiusMeters = plan.bevelRadiusMeters;
	if (plan.bevelShape !== undefined) {
		const half =
			plan.bevelShape.kind === 'box'
				? Math.min(...plan.bevelShape.halfExtents.map((value) => Math.abs(value)))
				: Math.min(
						Math.abs(plan.bevelShape.radiusMeters),
						Math.abs(plan.bevelShape.halfHeightMeters),
					);
		const limit = Math.max(0, half * 0.4);
		const base = Math.max(plan.bevelRadiusMeters, 0.0015);
		bevelRadiusMeters = limit > 0 ? Math.min(limit, base / lookScale) : plan.bevelRadiusMeters;
	}
	return {
		...plan,
		presentationDetailScale: lookScale,
		grainNormalStrength: plan.grainNormalStrength * (0.35 + 0.65 * lookScale),
		bevelRadiusMeters,
	};
}
