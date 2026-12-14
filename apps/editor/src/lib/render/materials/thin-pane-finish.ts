/**
 * The qualified thin-pane projection of one Scene Finish.
 *
 * A pane is an optical interface, not a PBR surface. Its own adapter hands the
 * store one pane descriptor: no maps, no metalness and no standard construction,
 * so no opaque path can read it as glass with a transmission scalar. A
 * representation that cannot carry the app's evaluated planar sheet keeps its
 * opaque repair and says why.
 *
 * The branch is separate from `sceneFinishFor` because it returns a complete look
 * before any Finish resolution runs: the pane recipe is literal colour and
 * roughness only.
 */
import {
	MATERIAL_THIN_PANE_PROFILE,
	type MaterialIssue,
	type Recipe,
} from '@portfolio/project-model/materials';
import type { StandardMaterialDescriptor } from '$lib/render/resources/material-descriptor';
import type { MaterialId } from '$lib/types/materials';
import { repairLook, type SceneFinishRepresentation } from './finish-family';

/**
 * The look a thin-pane recipe resolves to, or null for every other profile. The
 * shape is the `SceneFinishLook` contract without importing it back into the
 * module that owns it.
 */
export type ThinPaneFinishLook = {
	readonly catalogue: MaterialId | null;
	readonly material: StandardMaterialDescriptor;
	readonly textures: null;
	readonly inputs: null;
	readonly issues: readonly MaterialIssue[];
};

export function thinPaneFinish(
	recipe: Recipe,
	representation: SceneFinishRepresentation,
): ThinPaneFinishLook | null {
	if (recipe.profile !== MATERIAL_THIN_PANE_PROFILE) return null;
	if (representation !== 'native') {
		return repairLook({
			catalogue: null,
			fallback: { color: recipe.color, roughness: recipe.roughness, metalness: 0 },
			issues: [
				{
					code: 'unsupported-representation',
					path: '$.base.material.profile',
					action: 'Assign the pane to a native Form or Layout surface on a single planar face.',
				},
			],
		});
	}
	return {
		catalogue: null,
		material: {
			kind: 'standard',
			color: recipe.color,
			roughness: recipe.roughness,
			metalness: 0,
			toneMapped: true,
			thinPane: { colour: recipe.color, roughness: recipe.roughness },
		},
		textures: null,
		inputs: null,
		issues: [],
	};
}
