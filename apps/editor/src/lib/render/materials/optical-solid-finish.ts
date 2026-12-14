/**
 * The optical-solid projection of one Scene Finish (T2 G3).
 *
 * A solid is a medium boundary, not a PBR surface: its own adapter hands the
 * store one optical-solid descriptor with no maps, metalness or emission, so
 * no opaque path reads it as a tinted plastic. Native Forms and imported
 * bodies both reach the store; V1 admits or refuses the actual evaluated
 * geometry (closed, consistently oriented two-manifold shells), so an
 * unclosed import is refused there with its reason, never here by name.
 */
import {
	isOpticalSolidRecipe,
	opticalSolidSwatchColor,
	type MaterialIssue,
	type Recipe,
} from '@portfolio/project-model/materials';
import type { StandardMaterialDescriptor } from '$lib/render/resources/material-descriptor';
import type { MaterialId } from '$lib/types/materials';
import type { SceneFinishRepresentation } from './finish-family';
import { thinPaneFinish, type ThinPaneFinishLook } from './thin-pane-finish';

export type OpticalSolidFinishLook = {
	readonly catalogue: MaterialId | null;
	readonly material: StandardMaterialDescriptor;
	readonly textures: null;
	readonly inputs: null;
	readonly issues: readonly MaterialIssue[];
};

export function opticalSolidFinish(recipe: Recipe): OpticalSolidFinishLook | null {
	if (!isOpticalSolidRecipe(recipe)) return null;
	return {
		catalogue: null,
		material: {
			kind: 'standard',
			color: opticalSolidSwatchColor(recipe),
			roughness: recipe.roughness,
			metalness: 0,
			toneMapped: true,
			opticalSolid: recipe,
		},
		textures: null,
		inputs: null,
		issues: [],
	};
}

/** The dedicated-grammar finishes (G2 pane, G3 optical solid), or null for a PBR recipe. */
export function dedicatedFinish(
	recipe: Recipe,
	representation: SceneFinishRepresentation,
): ThinPaneFinishLook | OpticalSolidFinishLook | null {
	return thinPaneFinish(recipe, representation) ?? opticalSolidFinish(recipe);
}
