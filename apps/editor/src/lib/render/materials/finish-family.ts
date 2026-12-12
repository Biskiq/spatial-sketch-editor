/**
 * The optical family's contribution to one resolved standard descriptor.
 *
 * Coverage and emission are family facts, not generic standard inputs, so they
 * are decided here from the bound inputs and the active Treatment. Keeping them
 * in one module means the cutout's `alphaTest` and the Glow's emissive pair can
 * never be spelled differently by two call sites.
 */
import {
	MATERIAL_CUTOUT_PROFILE,
	MATERIAL_GLOW_PROFILE,
	type BoundInputs,
} from '@portfolio/project-model/materials';
import type {
	StandardFinishPlan,
	MaterialDescriptor,
	CraftSurfaceMaterialPlan,
	SolidWoodMaterialPlan,
	StandardMaterialDescriptor,
} from '../resources/material-descriptor';
import type { MaterialId } from '$lib/types/materials';
import type { SceneFinishViewSource, SceneModelLook } from '../resources/scene-render-item';
import type { MaterialIssue } from '@portfolio/project-model/materials';
import { srgbHexToLinear } from './finish-glow';

/**
 * Which retained representation owns a resolved Finish.
 *
 * A native primitive, Form or Layout surface keeps one transformed UV0 chart
 * across colour, depth and shadow, so the cutout family admits it. An imported
 * model's own or remapped material keeps the opaque route.
 */
export type SceneFinishRepresentation = 'native' | 'imported';

/**
 * The one draft-time repair look: the effective untreated constants, no plan,
 * no textures and the single ordered issue that says why. It is the same shape
 * for a missing definition, an unknown catalogue base and an unbound instance.
 */
export function repairLook(input: {
	readonly catalogue: MaterialId | null;
	readonly fallback: {
		readonly color: string;
		readonly roughness: number;
		readonly metalness: number;
	};
	readonly issues: readonly MaterialIssue[];
}): {
	readonly catalogue: MaterialId | null;
	readonly material: StandardMaterialDescriptor;
	readonly textures: null;
	readonly inputs: null;
	readonly issues: MaterialIssue[];
} {
	const material: MaterialDescriptor = {
		kind: 'standard',
		color: input.fallback.color,
		roughness: input.fallback.roughness,
		metalness: input.fallback.metalness,
		toneMapped: true,
	};
	return {
		catalogue: input.catalogue,
		material,
		textures: null,
		inputs: null,
		issues: [...input.issues],
	};
}

/**
 * The Scene model look of one resolved Finish.
 *
 * A model remap keeps the model's own UV0 chart, so the Finish's metric tile has
 * no basis here; the sampled plan, the normal strength and the linked linear
 * emission are the only fields that travel. `null` keeps the asset's own
 * materials, exactly as an unassigned model did before P7.
 */
export function modelLook(input: {
	readonly effective: {
		readonly material: StandardMaterialDescriptor;
		readonly textures: {
			readonly variantSeed: string;
			readonly slotUris: Record<string, string>;
			readonly views?: readonly SceneFinishViewSource[];
		} | null;
	} | null;
	readonly materialInstanceId: string | undefined;
}): SceneModelLook | null {
	const effective = input.effective;
	if (effective === null) return null;
	const material = effective.material;
	return {
		color: typeof material.color === 'string' ? material.color : '#ffffff',
		roughness: material.roughness,
		metalness: material.metalness,
		variantSeed: effective.textures?.variantSeed ?? 'v-legacy',
		slotUris: effective.textures?.slotUris ?? {},
		...(material.normalScale === undefined ? {} : { normalScale: material.normalScale }),
		...(material.finish === undefined ? {} : { finish: material.finish }),
		...(material.solidWood === undefined ? {} : { solidWood: material.solidWood }),
		...(effective.textures?.views === undefined ? {} : { views: effective.textures.views }),
		...(input.materialInstanceId === undefined
			? {}
			: { finishKey: `project:${input.materialInstanceId}` }),
	};
}

/** Whether a cutout's carrier alpha must survive a Flat/Clay Treatment. */
export function carrierSurvivesTreatment(
	inputs: BoundInputs,
	treatment: 'flat-colour' | 'clay' | undefined,
): boolean {
	return inputs.profile === MATERIAL_CUTOUT_PROFILE && treatment !== undefined;
}

/** The complete standard descriptor for one resolved look. */
export function standardDescriptor(input: {
	readonly inputs: BoundInputs;
	readonly treatment: 'flat-colour' | 'clay' | undefined;
	readonly color: string;
	readonly roughness: number;
	readonly metalness: number;
	readonly normalScale: readonly [number, number] | null;
	readonly finish: StandardFinishPlan | undefined;
	readonly solidWood?: SolidWoodMaterialPlan;
	readonly craftSurface?: CraftSurfaceMaterialPlan;
	/** The stable owner of this surface's emission uniform. */
	readonly glowKey?: string;
}): StandardMaterialDescriptor {
	const cutout = input.inputs.profile === MATERIAL_CUTOUT_PROFILE ? input.inputs : null;
	const glow = input.inputs.profile === MATERIAL_GLOW_PROFILE ? input.inputs : null;
	return {
		kind: 'standard',
		color: input.color,
		roughness: input.roughness,
		metalness: input.metalness,
		toneMapped: true,
		...(input.normalScale === null || input.treatment !== undefined
			? {}
			: { normalScale: input.normalScale }),
		...(input.finish === undefined ? {} : { finish: input.finish }),
		...(input.solidWood === undefined ? {} : { solidWood: input.solidWood }),
		...(input.craftSurface === undefined ? {} : { craftSurface: input.craftSurface }),
		// Coverage is the carrier's alpha, so it is only admitted when the plan
		// that samples the carrier actually bound. A failed acquisition keeps the
		// opaque solid-colour repair and the visible issue instead.
		...(cutout !== null && input.finish !== undefined ? { alphaTest: cutout.alphaCutoff } : {}),
		// Natural uses the declared emission, converted once to linear light. Clay
		// and Flat clear the decorative emission at evaluation while the authored
		// source stays untouched. The owner is identity; the value is a uniform.
		...(glow !== null && input.treatment === undefined
			? {
					emissiveLinear: srgbHexToLinear(glow.emissionColor).map(
						(channel) => channel * glow.emissionStrength,
					) as unknown as readonly [number, number, number],
					...(input.glowKey === undefined ? {} : { glowKey: input.glowKey }),
				}
			: {}),
	};
}
