/**
 * C1 · Adapter from `solid-wood/v1` + 3D material frame + construction hints
 * to the plain-data `SolidWoodMaterialPlan` consumed by `MaterialStore`.
 */
import {
	MATERIAL_SOLID_WOOD_PROFILE,
	deriveSolidWoodVariation,
	resolveMaterialFrame,
	type BoundInputs,
	type ConstructionFrameHints,
	type MaterialFrameBinding,
	type SolidWoodRecipe,
} from '@portfolio/project-model/materials';
import type {
	SceneEntity,
	SceneSurfaceFinish,
	SceneSurfaceRef,
} from '@portfolio/project-model/scene';
import type { SolidWoodMaterialPlan } from '$lib/render/resources/material-descriptor';

export type SolidWoodRenderContext = {
	readonly materialFrame?: MaterialFrameBinding;
	readonly hints?: ConstructionFrameHints;
	readonly metricScale?: readonly [number, number, number];
	readonly memberKey?: string;
	readonly transformParity?: 1 | -1;
};

export function buildSolidWoodMaterialPlan(input: {
	readonly recipe: SolidWoodRecipe;
	readonly materialFrame?: MaterialFrameBinding;
	readonly hints?: ConstructionFrameHints;
	readonly metricScale?: readonly [number, number, number];
	readonly memberKey?: string;
	readonly transformParity?: 1 | -1;
}): SolidWoodMaterialPlan {
	const frame = resolveMaterialFrame(input.recipe.stockFrame, input.materialFrame, input.hints);
	const seedKey = frame.sharedStockId ?? input.memberKey;
	const variation = deriveSolidWoodVariation(input.recipe, seedKey);
	const scale = input.metricScale ?? [1, 1, 1];
	return {
		profile: MATERIAL_SOLID_WOOD_PROFILE,
		space: frame.space,
		metricScale: [scale[0], scale[1], scale[2]],
		originMeters: frame.originMeters,
		invBasis: frame.invBasis,
		fibreUnit: frame.fibreUnit,
		earlywoodColor: input.recipe.earlywoodColor,
		latewoodColor: input.recipe.latewoodColor,
		ringSpacingMeters: input.recipe.ringSpacingMeters,
		latewoodFraction: input.recipe.latewoodFraction,
		ringWobbleMeters: input.recipe.distortion.ringWobbleMeters,
		wobbleFrequency: input.recipe.distortion.wobbleFrequency,
		fibreStretch: input.recipe.distortion.fibreStretch,
		poreStrength: input.recipe.distortion.poreStrength,
		rayStrength: input.recipe.distortion.rayStrength,
		grainNormalStrength: input.recipe.distortion.grainNormalStrength,
		bevelRadiusMeters: input.recipe.distortion.bevelRadiusMeters,
		roughness: input.recipe.roughness,
		tangentMode: input.recipe.tangentField.mode,
		anisotropyStrength: input.recipe.tangentField.anisotropyStrength,
		phaseOffset: variation.phaseOffset,
		colorShift: variation.colorShift,
		roughnessShift: variation.roughnessShift,
		noiseOffset: variation.noiseOffset,
		transformParity: input.transformParity ?? 1,
	};
}

export function solidWoodPlanForInputs(
	inputs: BoundInputs,
	treatment: 'flat-colour' | 'clay' | undefined,
	context?: SolidWoodRenderContext,
): SolidWoodMaterialPlan | undefined {
	if (treatment !== undefined || inputs.profile !== MATERIAL_SOLID_WOOD_PROFILE) return undefined;
	return buildSolidWoodMaterialPlan({
		recipe: inputs.solidWood,
		materialFrame: context?.materialFrame,
		hints: context?.hints,
		metricScale: context?.metricScale,
		memberKey: context?.memberKey,
		transformParity: context?.transformParity,
	});
}

export function solidWoodContextForEntity(
	entity: Pick<SceneEntity, 'id' | 'kind'> & {
		readonly scale?: number;
		readonly materialFrame?: MaterialFrameBinding;
		readonly form?: { readonly generator: { readonly kind: string; readonly plane?: string } };
	},
	baseScale: readonly [number, number, number] = [1, 1, 1],
): SolidWoodRenderContext {
	let hints: ConstructionFrameHints | undefined;
	if (entity.kind === 'form' && entity.form?.generator.kind === 'extrude') {
		const isPlan = entity.form.generator.plane === 'plan';
		hints = {
			defined: ['extrusion', 'profile-plane'],
			extrusionAxis: isPlan ? [0, 1, 0] : [0, 0, 1],
			referenceAxis: [1, 0, 0],
		};
	}
	const s = entity.scale ?? 1;
	return {
		...(entity.materialFrame === undefined ? {} : { materialFrame: entity.materialFrame }),
		...(hints === undefined ? {} : { hints }),
		metricScale: [baseScale[0] * s, baseScale[1] * s, baseScale[2] * s],
		memberKey: entity.id,
	};
}

export function solidWoodContextForSurface(
	surface: SceneSurfaceRef,
	assignment: Pick<SceneSurfaceFinish, 'materialFrame'>,
): SolidWoodRenderContext {
	const hints: ConstructionFrameHints =
		surface.kind === 'wall-side'
			? {
					defined: ['chainage', 'height'],
					chainageAxis: [1, 0, 0],
					heightAxis: [0, 1, 0],
				}
			: {
					defined: ['profile-plane'],
					referenceAxis: [1, 0, 0],
				};
	return {
		...(assignment.materialFrame === undefined ? {} : { materialFrame: assignment.materialFrame }),
		hints,
		metricScale: [1, 1, 1],
		memberKey: JSON.stringify(surface),
	};
}
