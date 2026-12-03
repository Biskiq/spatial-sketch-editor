/**
 * One assigned Finish optical revision: compose the next recipe from the
 * verified material authority, refuse a known-RGB Cutout carrier, and register
 * one immutable Finish for the users the Card's reach selected.
 */
import {
	finishLibraryDraftFromScene,
	opticalEditChanged,
	type LibraryOpticalEdit,
} from '@portfolio/project-model/library';
import { MATERIAL_CUTOUT_PROFILE } from '@portfolio/project-model/materials';
import type { SceneSurfaceRef } from '@portfolio/project-model/scene';
import { baseRecipeOf } from '@portfolio/project-model/scene-planning';
import { stageEnvelope, type StageAdapterServices } from '../stage/stage-adapter-host';
import { layoutSurfaceTarget } from './colour-coat-port';
import { entityReference } from './finish-authoring-contract';
import type { Inspected } from './finish-card-contract';

export type FinishOpticalRevision =
	| { readonly kind: 'installed'; readonly finishId: string }
	| { readonly kind: 'refused'; readonly message: string }
	| { readonly kind: 'unchanged' };

export async function reviseFinishOptical(input: {
	readonly services: StageAdapterServices;
	readonly found: Inspected;
	readonly reached: readonly string[];
	readonly next: LibraryOpticalEdit;
	readonly carrierChannelsOf?: (textureId: string) => 1 | 2 | 3 | 4 | null;
}): Promise<FinishOpticalRevision> {
	const { services, found, reached: reachedUsers, next, carrierChannelsOf } = input;
	const baseRecipe = baseRecipeOf(found.instance, found.recipes);
	if (baseRecipe === undefined) {
		return { kind: 'refused', message: 'This Finish has no material recipe to revise.' };
	}
	if (!opticalEditChanged(next, baseRecipe)) return { kind: 'unchanged' };
	const shot = services.stage.snapshot();
	const envelope = stageEnvelope(shot);
	const resources = envelope.units.resources.data.resources;
	const baseMaterial = 'material' in found.instance.base ? found.instance.base.material : null;
	const definition =
		baseMaterial === null
			? undefined
			: resources.find((resource) => resource.kind === 'material' && resource.id === baseMaterial);
	const textureImages = [];
	for (const resource of resources) {
		if (resource.kind !== 'texture' || resource.pin === null) continue;
		textureImages.push({
			hash: resource.pin.hash,
			source: { textureId: resource.id },
		});
	}
	const composed = await finishLibraryDraftFromScene({
		finish: found.instance,
		definition: definition?.material?.recipe ?? null,
		definitionImages: definition?.material?.images ?? [],
		textureImages,
		...(envelope.units.scene.data.palette === undefined
			? {}
			: { palette: envelope.units.scene.data.palette }),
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
	// unverified image is not guessed to be RGB-only here.
	if (next.profile === MATERIAL_CUTOUT_PROFILE) {
		const colorHash = recipe.maps.color?.image;
		const colorBinding =
			colorHash === undefined
				? undefined
				: composed.draft.images.find((image) => image.hash === colorHash);
		const channels =
			colorBinding !== undefined && 'textureId' in colorBinding.source
				? (carrierChannelsOf?.(colorBinding.source.textureId) ?? null)
				: null;
		if (channels !== null && channels < 4) {
			return {
				kind: 'refused',
				message: 'Bind an RGBA base-colour image: a cutout needs its alpha carrier.',
			};
		}
	}
	const reached = new Set(reachedUsers);
	const entityIds: string[] = [];
	const surfaces: SceneSurfaceRef[] = [];
	for (const user of found.users) {
		if (!reached.has(user.key)) continue;
		if (user.kind === 'entity') entityIds.push(user.entityId);
		else if (user.lifecycle === 'present') surfaces.push(user.surface);
	}
	const targets = [
		...entityIds.map((id) => entityReference(services, id)),
		...surfaces.map((surface) => layoutSurfaceTarget(shot, surface)),
	];
	if (targets.some((entry) => entry === null) || targets.length === 0) {
		return { kind: 'refused', message: 'The reached Finish users changed. Try again.' };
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
	const finishId = `finish:${crypto.randomUUID()}`;
	const outcome = await services.authoring.accept({
		version: 1,
		kind: 'scene-finish-register',
		operationId: crypto.randomUUID(),
		expectedRevision: shot.acceptedRevision,
		targets: targets as never,
		payload: {
			name: found.instance.name,
			recipeHash: composed.draft.recipeHash,
			recipe,
			images: composed.draft.images,
			entityIds,
			...(surfaces.length === 0 ? {} : { surfaces }),
			targetFacts: [],
		} as never,
		capturedInputs: [],
		allocatedIds: [{ kind: 'scene-finish', id: finishId }],
	});
	if (outcome.kind === 'installed') return { kind: 'installed', finishId };
	if (outcome.kind === 'refused') {
		return {
			kind: 'refused',
			message: outcome.message ?? 'That optical change could not be made.',
		};
	}
	return { kind: 'unchanged' };
}
