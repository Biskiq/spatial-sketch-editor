/** The Finish editor's optical controls, read from the accepted recipe. */
import { opticalEditFromRecipe } from '@portfolio/project-model/library';
import type { Recipe } from '@portfolio/project-model/materials';
import type { SceneMaterialInstance } from '@portfolio/project-model/scene';
import { baseRecipeOf } from '@portfolio/project-model/scene-planning';
import type { LibraryOpticalControls } from '../library/library-material-editor-contract';

export function finishOpticalControls(
	instance: SceneMaterialInstance,
	recipes: ReadonlyMap<string, Recipe>,
	entityKind: 'primitive' | 'form' | 'model' | null,
): LibraryOpticalControls | null {
	const recipe = baseRecipeOf(instance, recipes);
	if (recipe === undefined) return null;
	return {
		...opticalEditFromRecipe(recipe),
		cutoutUnavailable:
			entityKind === 'model'
				? 'Cutout needs a native surface; this imported model keeps the opaque route.'
				: null,
	};
}
