/**
 * Compose and flatten the effective portable recipe of an accepted Finish.
 *
 * One Save-side composition serves preview and Save: a palette follower becomes
 * its current literal, Treatment is never involved, and every effective binding
 * keeps its own mapping when it differs from the set mapping. A missing pin, an
 * unresolved base or an image with no verified local source refuses rather than
 * producing a recipe a destination cannot reproduce.
 */
import { recipeImageDigests, type MaterialResourceImage } from '../materials/definition';
import { dedupeMaterialIssues } from '../materials/issues';
import { readRecipe } from '../materials/read';
import {
	type ImageIndex,
	type ResolveBase,
	materialImageIndex,
	mergeImageIndexes,
	resolveFinish,
	shippedImageIndex,
} from '../materials/resolve';
import type {
	Finish,
	FinishOverrides,
	Hash,
	LocalImage,
	MapRole,
	Mapping,
	PaletteSlot,
	Recipe,
	ResolvedMaps,
} from '../materials/types';
import { MATERIAL_MAP_ROLES } from '../materials/types';
import { canonicalUnitJson } from '../units/canonical';
import {
	MATERIAL_LIBRARY_PAYLOAD_FORMAT_VERSION,
	type MaterialLibraryImageBinding,
	type MaterialLibraryIssue,
	type MaterialLibraryPayload,
	issue,
	materialLibraryContentId,
	materialLibraryImageBindings,
	materialLibraryRecipeHash,
	readMaterialLibraryPayload,
} from './material-library';

/* -------------------------------------------------------------------------- */
/* Flattening an accepted Finish */
/* -------------------------------------------------------------------------- */

export type FinishLibraryCapture = {
	readonly name: string;
	readonly base: ResolveBase;
	readonly overrides?: FinishOverrides;
	readonly palette?: readonly PaletteSlot[];
	readonly imageIndex: ImageIndex;
};

export type FinishLibraryDraft = {
	readonly payload: MaterialLibraryPayload;
	readonly contentId: Hash;
	readonly recipeHash: Hash;
	readonly images: readonly MaterialLibraryImageBinding[];
	/** Palette slots whose current literal was captured by this Save. */
	readonly capturedFollowers: readonly string[];
};

export type FinishLibraryDraftResult =
	| { readonly ok: true; readonly draft: FinishLibraryDraft }
	| { readonly ok: false; readonly issues: readonly MaterialLibraryIssue[] };

function mappingsEqual(left: Mapping, right: Mapping): boolean {
	return canonicalUnitJson(left) === canonicalUnitJson(right);
}

function bindingFor(
	role: MapRole,
	resolved: ResolvedMaps[MapRole],
	setMapping: Mapping,
	images: Map<Hash, MaterialLibraryImageBinding>,
): Recipe['maps'][MapRole] {
	if (resolved === undefined || resolved.image === null) return undefined;
	const image = resolved.image;
	if (!images.has(image.hash)) {
		images.set(image.hash, { hash: image.hash, source: image.source });
	}
	const mapping =
		resolved.mapping === undefined || mappingsEqual(resolved.mapping, setMapping)
			? {}
			: { mapping: resolved.mapping };
	switch (role) {
		case 'color':
			return { image: image.hash, ...mapping };
		case 'normal':
			return {
				image: image.hash,
				convention: (resolved as import('../materials/types').ResolvedNormal).convention,
				...mapping,
			};
		default: {
			const scalar = resolved as import('../materials/types').ResolvedScalar;
			return {
				image: image.hash,
				component: scalar.component,
				invert: scalar.invert,
				...mapping,
			};
		}
	}
}

export type FinishRecipeComposition =
	| {
			readonly ok: true;
			readonly recipe: Recipe;
			readonly images: readonly MaterialLibraryImageBinding[];
			readonly payload: MaterialLibraryPayload;
			readonly capturedFollowers: readonly string[];
	  }
	| { readonly ok: false; readonly issues: readonly MaterialLibraryIssue[] };

/**
 * Compose the effective portable recipe of one Finish, synchronously.
 *
 * This is the one Save-side composition: a palette follower becomes its current
 * literal, Treatment is never involved, and every effective binding keeps its
 * own mapping when it differs from the set mapping. A missing pin, an unresolved
 * base or an image with no verified local source refuses rather than producing a
 * recipe a destination cannot reproduce.
 *
 * The identity hashes are separate so a preview can compose the same recipe
 * without waiting for one, and a Save uses it as its only producer.
 */
export function composeFinishLibraryRecipe(capture: FinishLibraryCapture): FinishRecipeComposition {
	const issues: MaterialLibraryIssue[] = [];
	const resolution = resolveFinish(
		capture.base,
		capture.overrides,
		capture.palette,
		capture.imageIndex,
	);
	if (resolution.inputs === null || resolution.issues.length > 0) {
		return {
			ok: false,
			issues: dedupeMaterialIssues(resolution.issues).map((problem) =>
				issue(
					problem.path,
					problem.code,
					problem.action ?? 'The Finish cannot be resolved for saving.',
				),
			),
		};
	}
	const inputs = resolution.inputs;
	const images = new Map<Hash, MaterialLibraryImageBinding>();
	const maps: Record<string, unknown> = {};
	for (const role of MATERIAL_MAP_ROLES) {
		const binding = bindingFor(role, inputs.maps[role], inputs.mapping, images);
		if (binding !== undefined) maps[role] = binding;
	}
	const recipeInput = {
		profile: inputs.profile,
		color: inputs.color,
		roughness: inputs.roughness,
		metalness: inputs.metalness,
		occlusionStrength: inputs.occlusionStrength,
		normalScale: inputs.normalScale,
		mapping: inputs.mapping,
		maps,
	};
	const read = readRecipe(recipeInput);
	if (!read.success) {
		return {
			ok: false,
			issues: read.issues.map((problem) =>
				issue(
					problem.path,
					problem.code,
					problem.action ?? 'The flattened recipe is not admissible.',
				),
			),
		};
	}
	const required = recipeImageDigests(read.recipe);
	for (const hash of required.keys()) {
		if (!images.has(hash)) {
			issues.push(
				issue('$.recipe.maps', 'missing_pin', `The recipe binds ${hash} with no verified image`),
			);
		}
	}
	if (issues.length > 0) return { ok: false, issues };

	const payloadRead = readMaterialLibraryPayload({
		formatVersion: MATERIAL_LIBRARY_PAYLOAD_FORMAT_VERSION,
		kind: 'material',
		name: capture.name,
		recipe: read.recipe,
	});
	if (!payloadRead.success) {
		return { ok: false, issues: payloadRead.issues };
	}
	const capturedFollowers: string[] = [];
	const overrideColor = capture.overrides?.color;
	if (overrideColor !== undefined && typeof overrideColor !== 'string') {
		capturedFollowers.push(overrideColor.slot);
	}
	const bindings = materialLibraryImageBindings(read.recipe, [...images.values()]);
	if ('issues' in bindings) return { ok: false, issues: bindings.issues };
	return {
		ok: true,
		recipe: payloadRead.payload.recipe,
		images: bindings.images,
		payload: payloadRead.payload,
		capturedFollowers,
	};
}

/**
 * Flatten one accepted Finish into a portable recipe and its exact image pins.
 * The composition itself is `composeFinishLibraryRecipe`.
 */
export async function flattenFinishForLibrary(
	capture: FinishLibraryCapture,
): Promise<FinishLibraryDraftResult> {
	const composed = composeFinishLibraryRecipe(capture);
	if (!composed.ok) return composed;
	return {
		ok: true,
		draft: {
			payload: composed.payload,
			contentId: await materialLibraryContentId(composed.payload),
			recipeHash: await materialLibraryRecipeHash(composed.payload),
			images: composed.images,
			capturedFollowers: composed.capturedFollowers,
		},
	};
}

/**
 * Read one scene Finish from an envelope-like source and flatten it.
 *
 * This composes the runtime material index, the shipped manifest and the Scene's
 * verified texture pins exactly the way delivery and the Scene look adapter do.
 * The caller supplies the definition recipe because the pure resolver never
 * imports the resource unit.
 */
export function finishLibraryDraftFromScene(input: {
	readonly finish: Finish;
	readonly definition: Recipe | null;
	readonly definitionImages: readonly MaterialResourceImage[];
	readonly textureImages: readonly MaterialLibraryImageBinding[];
	readonly palette?: readonly PaletteSlot[];
}): Promise<FinishLibraryDraftResult> {
	if ('material' in input.finish.base && input.definition === null) {
		return Promise.resolve({
			ok: false,
			issues: [
				issue(
					'$.base.material',
					'missing-definition',
					'The Finish names a material definition this project no longer carries.',
				),
			],
		});
	}
	const base: ResolveBase =
		'catalogue' in input.finish.base
			? { catalogue: input.finish.base.catalogue }
			: { material: input.definition! };
	const imageIndex = mergeImageIndexes(
		shippedImageIndex(),
		materialImageIndex(input.definitionImages),
		materialImageIndex(input.textureImages),
	);
	return flattenFinishForLibrary({
		name: input.finish.name,
		base,
		...(input.finish.overrides === undefined ? {} : { overrides: input.finish.overrides }),
		...(input.palette === undefined ? {} : { palette: input.palette }),
		imageIndex,
	});
}
