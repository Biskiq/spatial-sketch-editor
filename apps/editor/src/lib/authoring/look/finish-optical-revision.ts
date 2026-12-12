/**
 * One assigned Finish optical revision, composed for the shared Finish patch.
 *
 * A family is recipe grammar, so the revision is a new immutable material
 * definition: the Finish's own base recipe with the edited family fields. The
 * Finish keeps its identity, overrides, palette links and assignment-local
 * alignment; `scene-finish-patch` moves its base to that definition for the
 * users the Card's reach selected (in place, all, or a Just this fork). A known
 * RGB-only Cutout carrier is refused before anything is proved or written.
 */
import {
	finishLibraryDraftFromScene,
	opticalEditChanged,
	type LibraryOpticalEdit,
} from '@portfolio/project-model/library';
import { isProceduralRecipe, MATERIAL_CUTOUT_PROFILE } from '@portfolio/project-model/materials';
import { baseRecipeOf } from '@portfolio/project-model/scene-planning';
import { stageEnvelope, type StageAdapterServices } from '../stage/stage-adapter-host';
import type { Inspected } from './finish-card-contract';

/** The base a revision patch moves its Finish to. */
export type FinishRevisedBase = {
	readonly material: {
		readonly recipeHash: string;
		readonly recipe: unknown;
		readonly images: readonly unknown[];
	};
};

export type FinishOpticalRevision =
	| { readonly kind: 'composed'; readonly base: FinishRevisedBase }
	| { readonly kind: 'refused'; readonly message: string }
	| { readonly kind: 'unchanged' };

export async function composeFinishOpticalRevision(input: {
	readonly services: StageAdapterServices;
	readonly found: Inspected;
	readonly next: LibraryOpticalEdit;
	readonly carrierChannelsOf?: (textureId: string) => 1 | 2 | 3 | 4 | null;
}): Promise<FinishOpticalRevision> {
	const { services, found, next, carrierChannelsOf } = input;
	const baseRecipe = baseRecipeOf(found.instance, found.recipes);
	if (baseRecipe === undefined) {
		return { kind: 'refused', message: 'This Finish has no material recipe to revise.' };
	}
	if (!opticalEditChanged(next, baseRecipe)) return { kind: 'unchanged' };
	const envelope = stageEnvelope(services.stage.snapshot());
	const resources = envelope.units.resources.data.resources;
	const baseMaterial = 'material' in found.instance.base ? found.instance.base.material : null;
	const definition =
		baseMaterial === null
			? undefined
			: resources.find((resource) => resource.kind === 'material' && resource.id === baseMaterial);
	const textureImages: { hash: string; source: { textureId: string } }[] = [];
	for (const resource of resources) {
		if (resource.kind !== 'texture' || resource.pin === null) continue;
		textureImages.push({ hash: resource.pin.hash, source: { textureId: resource.id } });
	}
	// Only the base is revised: the overrides stay sparse on the Finish, so a
	// palette-linked colour, a bound map or a mapping keeps its own authority.
	const { overrides: _kept, ...baseOnly } = found.instance;
	const composed = await finishLibraryDraftFromScene({
		finish: baseOnly,
		definition: definition?.material?.recipe ?? null,
		definitionImages: definition?.material?.images ?? [],
		textureImages,
		optical: next,
	});
	if (!composed.ok) {
		return {
			kind: 'refused',
			message: composed.issues[0]?.message ?? 'That optical change cannot be composed.',
		};
	}
	const recipe = composed.draft.payload.recipe;
	// A Cutout's coverage is its carrier's alpha. Refuse a carrier this route has
	// *verified* as RGB-only before any recipe revision is accepted; an
	// unverified image is not guessed to be RGB-only here. The carrier is the
	// effective colour map: a sparse override replaces the base's binding.
	if (next.profile === MATERIAL_CUTOUT_PROFILE && !isProceduralRecipe(recipe)) {
		const override = found.instance.overrides?.maps?.color;
		const baseHash = recipe.maps.color?.image;
		const textureId =
			override === null
				? undefined
				: override !== undefined
					? 'textureId' in override.image
						? override.image.textureId
						: undefined
					: baseHash === undefined
						? undefined
						: textureImages.find((image) => image.hash === baseHash)?.source.textureId;
		const channels = textureId === undefined ? null : (carrierChannelsOf?.(textureId) ?? null);
		if (channels !== null && channels < 4) {
			return {
				kind: 'refused',
				message: 'Bind an RGBA base-colour image: a cutout needs its alpha carrier.',
			};
		}
	}
	const prepared = await services.materialProofs.prepareFinishRegistration(recipe);
	if (!prepared.ok) {
		return {
			kind: 'refused',
			message: prepared.issues[0]?.action ?? 'That optical recipe is not admissible here.',
		};
	}
	if (prepared.hash !== composed.draft.recipeHash) {
		return {
			kind: 'refused',
			message: 'The revised recipe does not match its composed identity. Try again.',
		};
	}
	return {
		kind: 'composed',
		base: {
			material: {
				recipeHash: composed.draft.recipeHash,
				recipe,
				images: composed.draft.images,
			},
		},
	};
}
