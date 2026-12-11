/**
 * C1 · Adapter from `solid-wood/v1` + 3D material frame + construction hints
 * to the plain-data `SolidWoodMaterialPlan` consumed by `MaterialStore`.
 */
import {
	MATERIAL_SOLID_WOOD_PROFILE,
	deriveSolidWoodVariation,
	resolveMaterialFrame,
	resolveSolidWoodSeedKey,
	type BoundInputs,
	type ConstructionFrameHints,
	type MaterialFrameBinding,
	type MaterialIssue,
	type SolidWoodBevelShape,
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
	readonly coordinateMode?: 'euclidean' | 'wall-development';
	readonly chainageSign?: 1 | -1;
	readonly bevelShape?: SolidWoodBevelShape;
};

export function buildSolidWoodMaterialPlan(input: {
	readonly recipe: SolidWoodRecipe;
	readonly materialFrame?: MaterialFrameBinding;
	readonly hints?: ConstructionFrameHints;
	readonly metricScale?: readonly [number, number, number];
	readonly memberKey?: string;
	readonly transformParity?: 1 | -1;
	readonly coordinateMode?: 'euclidean' | 'wall-development';
	readonly chainageSign?: 1 | -1;
	readonly bevelShape?: SolidWoodBevelShape;
}): SolidWoodMaterialPlan {
	const frame = resolveMaterialFrame(input.recipe.stockFrame, input.materialFrame, input.hints);
	const seedKey = resolveSolidWoodSeedKey(frame, input.memberKey);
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
		orientationStatus: frame.status,
		...(frame.reason === undefined ? {} : { orientationReason: frame.reason }),
		...(input.coordinateMode === undefined ? {} : { coordinateMode: input.coordinateMode }),
		...(input.chainageSign === undefined ? {} : { chainageSign: input.chainageSign }),
		...(input.bevelShape === undefined ? {} : { bevelShape: input.bevelShape }),
	};
}

export function solidWoodBindingTarget(
	facts: import('@portfolio/project-model/materials').TargetFacts,
	alignment: import('@portfolio/project-model/materials').MetricAlignment | undefined,
	context: SolidWoodRenderContext | undefined,
): import('@portfolio/project-model/materials').BindingTarget {
	return {
		subject: facts.subject,
		facts,
		alignment,
		...(context?.materialFrame === undefined ? {} : { materialFrame: context.materialFrame }),
	};
}

export function solidWoodPlanForInputs(
	inputs: BoundInputs,
	treatment: 'flat-colour' | 'clay' | undefined,
	context?: SolidWoodRenderContext,
	issues?: MaterialIssue[],
): SolidWoodMaterialPlan | undefined {
	if (treatment !== undefined || inputs.profile !== MATERIAL_SOLID_WOOD_PROFILE) return undefined;
	const plan = buildSolidWoodMaterialPlan({
		recipe: inputs.solidWood,
		materialFrame: context?.materialFrame,
		hints: context?.hints,
		metricScale: context?.metricScale,
		memberKey: context?.memberKey,
		transformParity: context?.transformParity,
		coordinateMode: context?.coordinateMode,
		chainageSign: context?.chainageSign,
		bevelShape: context?.bevelShape,
	});
	if (issues !== undefined && plan.orientationStatus === 'undefined-orientation') {
		issues.push({
			code: 'undefined-construction-axis',
			path: '$.materialFrame.axis',
			action: plan.orientationReason ?? 'This surface does not define the requested construction axis.',
		});
	} else if (issues !== undefined && plan.orientationStatus === 'ambiguous-roll') {
		issues.push({
			code: 'ambiguous-construction-roll',
			path: '$.materialFrame.rollRadians',
			action: plan.orientationReason ?? 'Provide rollRadians or a transverse construction reference.',
		});
	}
	return plan;
}

export function solidWoodContextForEntity(
	entity: Pick<SceneEntity, 'id' | 'kind'> & {
		readonly primitive?: string;
		readonly scale?: number;
		readonly materialFrame?: MaterialFrameBinding;
	},
	baseScale: readonly [number, number, number] = [1, 1, 1],
): SolidWoodRenderContext {
	const s = entity.scale ?? 1;
	const sx = baseScale[0] * s;
	const sy = baseScale[1] * s;
	const sz = baseScale[2] * s;
	let bevelShape: SolidWoodBevelShape | undefined;
	if (entity.kind === 'primitive') {
		if (entity.primitive === 'box') {
			bevelShape = { kind: 'box', halfExtents: [0.5 * Math.abs(sx), 0.5 * Math.abs(sy), 0.5 * Math.abs(sz)] };
		} else if (entity.primitive === 'cylinder') {
			bevelShape = {
				kind: 'cylinder',
				radiusMeters: 0.5 * Math.max(Math.abs(sx), Math.abs(sz)),
				halfHeightMeters: 0.5 * Math.abs(sy),
			};
		}
	}
	return {
		...(entity.materialFrame === undefined ? {} : { materialFrame: entity.materialFrame }),
		hints: { defined: [] },
		metricScale: [sx, sy, sz],
		memberKey: entity.id,
		transformParity: sx * sy * sz < 0 ? -1 : 1,
		...(bevelShape === undefined ? {} : { bevelShape }),
	};
}

export function solidWoodContextForSurface(
	surface: SceneSurfaceRef,
	assignment: Pick<SceneSurfaceFinish, 'materialFrame'>,
): SolidWoodRenderContext {
	return {
		...(assignment.materialFrame === undefined ? {} : { materialFrame: assignment.materialFrame }),
		hints: { defined: [] },
		metricScale: [1, 1, 1],
		memberKey: JSON.stringify(surface),
	};
}
