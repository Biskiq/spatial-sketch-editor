/**
 * C2 · Adapter from `craft-surface/v1` + 3D material frame + construction hints
 * to the plain-data `CraftSurfaceMaterialPlan` consumed by `MaterialStore`.
 *
 * Timber delegates its whole wood field (colour, roughness, grain normal, frame
 * and fibre tangent) to the C1 plan builder; the other substrates resolve their
 * own authored stock frame through the same C1 frame resolver, so binding,
 * construction hints and refusals mean exactly what they mean for solid wood.
 */
import {
	MATERIAL_CRAFT_SURFACE_PROFILE,
	clothGapColor,
	resolveMaterialFrame,
	type BoundInputs,
	type CraftSurfaceRecipe,
	type MaterialIssue,
} from '@portfolio/project-model/materials';
import type { ScenePresentation } from '@portfolio/project-model/units';
import { miniatureLookScale, miniatureSolidWoodPlan } from '$lib/render/presentation/miniature';
import type {
	CraftFramePlan,
	CraftSurfaceMaterialPlan,
	SolidWoodMaterialPlan,
} from '$lib/render/resources/material-descriptor';
import {
	buildSolidWoodMaterialPlan,
	resolveSolidWoodContext,
	solidWoodPlanForInputs,
	type SolidWoodContextSource,
	type SolidWoodRenderContext,
} from './solid-wood-plan';

/** The CPU reference's timber IOR (`CRAFT_TIMBER_IOR`): a finished wood surface. */
const TIMBER_IOR = 1.5;
/** The cloth fibre IOR (`CRAFT_CLOTH_IOR`). */
const CLOTH_IOR = 1.5;

function framePlan(
	recipe: CraftSurfaceRecipe,
	context: SolidWoodRenderContext | undefined,
): CraftFramePlan {
	const frame = resolveMaterialFrame(recipe.frame!, context?.materialFrame, context?.hints);
	const scale = context?.metricScale ?? [1, 1, 1];
	return {
		space: frame.space,
		metricScale: [scale[0], scale[1], scale[2]],
		originMeters: frame.originMeters,
		invBasis: frame.invBasis,
		fibreUnit: frame.fibreUnit,
		tangentMode: recipe.tangent === 'circumferential' ? 'circumferential' : 'wood-fibre',
		bevelRadiusMeters: 0,
		transformParity: context?.transformParity ?? 1,
		orientationStatus: frame.status,
		...(frame.reason === undefined ? {} : { orientationReason: frame.reason }),
		...(context?.coordinateMode === undefined ? {} : { coordinateMode: context.coordinateMode }),
		...(context?.chainageSign === undefined ? {} : { chainageSign: context.chainageSign }),
	};
}

export function buildCraftSurfaceMaterialPlan(
	recipe: CraftSurfaceRecipe,
	context?: SolidWoodRenderContext,
): CraftSurfaceMaterialPlan {
	const common = {
		profile: MATERIAL_CRAFT_SURFACE_PROFILE,
		anisotropy: recipe.anisotropy,
		...(recipe.wettable ? { wettable: recipe.wettable } : {}),
		...(recipe.coat === undefined ? {} : { coat: recipe.coat }),
		...(recipe.sheen === undefined ? {} : { sheen: recipe.sheen }),
	} as const;
	const substrate = recipe.substrate;
	if (substrate.kind === 'timber') {
		const solidWood = buildSolidWoodMaterialPlan({ recipe: substrate.wood, ...context });
		return {
			...common,
			substrate: 'timber',
			solidWood,
			color: substrate.wood.earlywoodColor,
			ior: TIMBER_IOR,
			roughness: substrate.wood.roughness[0],
		};
	}
	const frame = framePlan(recipe, context);
	const roughness = recipe.roughness ?? 0.5;
	switch (substrate.kind) {
		case 'ceramic':
			return {
				...common,
				substrate: 'ceramic',
				frame,
				color: substrate.color,
				ior: substrate.ior,
				roughness,
			};
		case 'metal':
			return { ...common, substrate: 'metal', frame, color: substrate.f0, ior: 1.5, roughness };
		case 'cloth':
			return {
				...common,
				substrate: 'cloth',
				frame,
				color: substrate.warpColor,
				ior: CLOTH_IOR,
				roughness,
				cloth: {
					weftColor: substrate.weftColor,
					gapColor: clothGapColor(substrate),
					pitchMeters: substrate.pitchMeters,
					coverage: substrate.coverage,
				},
			};
	}
}

function orientationOf(plan: CraftSurfaceMaterialPlan) {
	const owner = plan.solidWood ?? plan.frame!;
	return { status: owner.orientationStatus, reason: owner.orientationReason };
}

/**
 * The craft plan for one bound Finish, or `undefined` under a Treatment, for
 * another family, or when the target cannot carry the requested construction
 * axis (the representative uniform look stands, with the typed issue).
 */
export function craftSurfacePlanForInputs(
	inputs: BoundInputs,
	treatment: 'flat-colour' | 'clay' | undefined,
	source?: SolidWoodContextSource,
	issues?: MaterialIssue[],
): CraftSurfaceMaterialPlan | undefined {
	if (treatment !== undefined || inputs.profile !== MATERIAL_CRAFT_SURFACE_PROFILE)
		return undefined;
	const context = resolveSolidWoodContext(source);
	if (context?.refusal !== undefined) {
		issues?.push(context.refusal);
		return undefined;
	}
	const plan = buildCraftSurfaceMaterialPlan(inputs.craftSurface, context);
	const { status, reason } = orientationOf(plan);
	if (status === 'undefined-orientation') {
		issues?.push({
			code: 'undefined-construction-axis',
			path: '$.materialFrame.axis',
			action: reason ?? 'This surface does not define the requested construction axis.',
		});
		return undefined;
	}
	if (status === 'ambiguous-roll') {
		issues?.push({
			code: 'ambiguous-construction-roll',
			path: '$.materialFrame.rollRadians',
			action: reason ?? 'Provide rollRadians or a transverse construction reference.',
		});
	}
	return plan;
}

/** The procedural plan of `inputs` as a descriptor fragment: at most one of wood or craft. */
export function proceduralPlansForInputs(
	inputs: BoundInputs,
	treatment: 'flat-colour' | 'clay' | undefined,
	source?: SolidWoodContextSource,
	issues?: MaterialIssue[],
	presentation?: ScenePresentation,
): { solidWood?: SolidWoodMaterialPlan; craftSurface?: CraftSurfaceMaterialPlan } {
	const scale = treatment === undefined ? miniatureLookScale(presentation) : null;
	const solidWood = solidWoodPlanForInputs(inputs, treatment, source, issues);
	if (solidWood !== undefined) {
		return {
			solidWood: scale !== null && scale < 1 ? miniatureSolidWoodPlan(solidWood, scale) : solidWood,
		};
	}
	const craftSurface = craftSurfacePlanForInputs(inputs, treatment, source, issues);
	if (craftSurface === undefined) return {};
	if (scale === null || scale >= 1 || craftSurface.solidWood === undefined) return { craftSurface };
	return {
		craftSurface: {
			...craftSurface,
			solidWood: miniatureSolidWoodPlan(craftSurface.solidWood, scale),
		},
	};
}
