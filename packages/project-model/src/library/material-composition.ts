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
import {
	MATERIAL_CUTOUT_PROFILE,
	MATERIAL_GLOW_PROFILE,
	materialFamily,
} from '../materials/family';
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
	MapRole,
	Mapping,
	PaletteSlot,
	PbrSurfaceRecipe,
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
	/**
	 * The portable draft's optical edit: the profile and its normalized family
	 * fields. Absent keeps the resolved recipe's own profile and keys, so an
	 * untouched opaque item composes the exact bytes it was saved with.
	 */
	readonly optical?: LibraryOpticalEdit;
};

/**
 * One optical edit of a saved item.
 *
 * A family's fields are recipe-level grammar, not sparse overrides, so the
 * portable draft carries them beside the override edits and the one composition
 * writes them into the recipe before `readRecipe` proves the result. Every
 * field is normalized: an unselected family's values are kept only so moving
 * between families does not lose what the creator typed.
 */
export type LibraryOpticalEdit = {
	/** The admitted profile discriminator the draft currently selects. */
	readonly profile: string;
	/** Finite, in (0, 1]; used only by `pbr-cutout/v1`. */
	readonly alphaCutoff: number;
	/** Canonical sRGB `#rrggbb`; used only by `pbr-glow/v1`. */
	readonly emissionColor: string;
	/** Finite, in [0, 1]; used only by `pbr-glow/v1`. */
	readonly emissionStrength: number;
};

/** The approved draft initial values, per the P7 plan. */
export const LIBRARY_OPTICAL_DEFAULTS = {
	alphaCutoff: 0.5,
	emissionColor: '#ffffff',
	emissionStrength: 0,
} as const;

/**
 * The optical edit an item's own recipe initializes.
 *
 * Opening a saved item must show its current family and values: a cutout starts
 * at its authored cutoff, a Glow at its authored colour and strength, and an
 * opaque item starts with the approved defaults ready if a creator selects a
 * new family.
 */
export function opticalEditFromRecipe(recipe: Recipe): LibraryOpticalEdit {
	return {
		profile: recipe.profile,
		alphaCutoff:
			recipe.profile === MATERIAL_CUTOUT_PROFILE
				? recipe.alphaCutoff
				: LIBRARY_OPTICAL_DEFAULTS.alphaCutoff,
		emissionColor:
			recipe.profile === MATERIAL_GLOW_PROFILE
				? recipe.emissionColor
				: LIBRARY_OPTICAL_DEFAULTS.emissionColor,
		emissionStrength:
			recipe.profile === MATERIAL_GLOW_PROFILE
				? recipe.emissionStrength
				: LIBRARY_OPTICAL_DEFAULTS.emissionStrength,
	};
}

/** Whether an optical edit differs from the item's own recipe family values. */
export function opticalEditChanged(edit: LibraryOpticalEdit, recipe: Recipe): boolean {
	const original = opticalEditFromRecipe(recipe);
	return (
		edit.profile !== original.profile ||
		(edit.profile === MATERIAL_CUTOUT_PROFILE && edit.alphaCutoff !== original.alphaCutoff) ||
		(edit.profile === MATERIAL_GLOW_PROFILE &&
			(edit.emissionColor.toLowerCase() !== original.emissionColor.toLowerCase() ||
				edit.emissionStrength !== original.emissionStrength))
	);
}

/** The family fields one profile writes, from the edit or the resolved inputs. */
function opticalFields(input: {
	readonly optical: LibraryOpticalEdit | undefined;
	readonly inputs: import('../materials/types').BoundInputs;
}): Record<string, unknown> {
	const profile = input.optical?.profile ?? input.inputs.profile;
	const family = materialFamily(profile);
	if (family === 'cutout') {
		return {
			alphaCutoff:
				input.optical?.alphaCutoff ??
				(input.inputs.profile === MATERIAL_CUTOUT_PROFILE
					? input.inputs.alphaCutoff
					: LIBRARY_OPTICAL_DEFAULTS.alphaCutoff),
		};
	}
	if (family === 'glow') {
		return {
			emissionColor:
				input.optical?.emissionColor ??
				(input.inputs.profile === MATERIAL_GLOW_PROFILE
					? input.inputs.emissionColor
					: LIBRARY_OPTICAL_DEFAULTS.emissionColor),
			emissionStrength:
				input.optical?.emissionStrength ??
				(input.inputs.profile === MATERIAL_GLOW_PROFILE
					? input.inputs.emissionStrength
					: LIBRARY_OPTICAL_DEFAULTS.emissionStrength),
		};
	}
	// An unadmitted profile writes no family field; `readRecipe` refuses it with
	// the one typed problem rather than this helper guessing a grammar.
	return {};
}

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
): PbrSurfaceRecipe['maps'][MapRole] {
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
	if (inputs.profile === 'solid-wood/v1' || inputs.profile === 'craft-surface/v1') {
		// A procedural family captures its effective (override-applied) source.
		const payloadRead = readMaterialLibraryPayload({
			formatVersion: MATERIAL_LIBRARY_PAYLOAD_FORMAT_VERSION,
			kind: 'material',
			name: capture.name,
			recipe: inputs.profile === 'solid-wood/v1' ? inputs.solidWood : inputs.craftSurface,
		});
		if (!payloadRead.success) {
			return { ok: false, issues: payloadRead.issues };
		}
		const capturedFollowers: string[] = [];
		const overrideColor = capture.overrides?.color;
		if (overrideColor !== undefined && typeof overrideColor !== 'string') {
			capturedFollowers.push(overrideColor.slot);
		}
		return {
			ok: true,
			recipe: payloadRead.payload.recipe,
			images: [],
			payload: payloadRead.payload,
			capturedFollowers,
		};
	}
	const images = new Map<Hash, MaterialLibraryImageBinding>();
	const maps: Record<string, unknown> = {};
	for (const role of MATERIAL_MAP_ROLES) {
		const binding = bindingFor(role, inputs.maps[role], inputs.mapping, images);
		if (binding !== undefined) maps[role] = binding;
	}
	const profile = capture.optical?.profile ?? inputs.profile;
	const recipeInput = {
		profile,
		color: inputs.color,
		roughness: inputs.roughness,
		metalness: inputs.metalness,
		occlusionStrength: inputs.occlusionStrength,
		normalScale: inputs.normalScale,
		mapping: inputs.mapping,
		maps,
		...opticalFields({ optical: capture.optical, inputs }),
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
	/**
	 * A recipe-level optical edit for an assigned Finish. It is composed by the
	 * same path as Save, so the resulting digest proves exactly the bytes the
	 * caller may register.
	 */
	readonly optical?: LibraryOpticalEdit;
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
		...(input.optical === undefined ? {} : { optical: input.optical }),
		imageIndex,
	});
}
