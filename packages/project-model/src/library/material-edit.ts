/**
 * One Customise… edit of a saved material item and its verified dependencies.
 *
 * An edit is a complete payload (name and effective recipe) proved against the
 * source item's own image closure. The canonical content id covers the edited
 * name and recipe, so a retry with the same edit is the same operation and a
 * different edit is a different one. The manifest names digests, MIME and
 * lengths, never a storage key.
 */
import { recipeImageDigests } from '../materials/definition';
import { readRecipe } from '../materials/read';
import type { Hash, Recipe } from '../materials/types';
import {
	MATERIAL_LIBRARY_NAME_MAX_LENGTH,
	MATERIAL_LIBRARY_PAYLOAD_FORMAT_VERSION,
	type MaterialLibraryIssue,
	type MaterialLibraryPayload,
	isRecord,
	issue,
	materialLibraryContentId,
	materialLibraryImageBindings,
	materialLibraryRecipeHash,
	readMaterialLibraryPayload,
} from './material-library';

export type MaterialLibraryImageDependency = {
	readonly hash: Hash;
	readonly mime: string;
	readonly byteSize: number;
	readonly source:
		| { readonly kind: 'private' }
		| { readonly kind: 'shipped'; readonly uri: string };
};

/**
 * A proposed edit of one saved item's portable content.
 *
 * `recipe` is a complete v1 recipe, not a patch: an edit that changes one role
 * still names every role and mapping it keeps. `undefined` means "unchanged".
 */
export type MaterialLibraryEdit = {
	readonly name?: string;
	readonly recipe?: unknown;
};

/** A normalized edited payload with its exact image digest closure. */
export type MaterialLibraryEditedPayload = {
	readonly payload: MaterialLibraryPayload;
	readonly contentId: Hash;
	readonly recipeHash: Hash;
	/** Distinct digests the edited recipe binds, ascending; may be empty. */
	readonly images: readonly Hash[];
};

/** The distinct image digests a recipe binds, digest-ascending. */
export function materialLibraryRecipeImages(recipe: Recipe): readonly Hash[] {
	return [...recipeImageDigests(recipe).keys()].sort();
}

export function materialLibraryRecipeSubset(
	edited: Recipe,
	source: Recipe,
):
	| { readonly ok: true }
	| { readonly ok: false; readonly issues: readonly MaterialLibraryIssue[] } {
	const allowed = recipeImageDigests(source);
	const issues: MaterialLibraryIssue[] = [];
	for (const hash of materialLibraryRecipeImages(edited)) {
		if (!allowed.has(hash)) {
			issues.push(
				issue(
					'$.recipe.maps',
					'image_outside_item',
					`The edited recipe binds ${hash}, which this saved material does not carry`,
				),
			);
		}
	}
	return issues.length === 0 ? { ok: true } : { ok: false, issues };
}

/**
 * Normalize one proposed edit of a saved item against its stored payload.
 *
 * The name keeps the ordinary library bound; the recipe goes through the one
 * strict reader and is then proved to be inside the stored image closure. The
 * canonical content id covers the edited name and recipe, so a retry with the
 * same edit is the same operation and a different edit is a different one.
 */
export async function readEditedMaterialLibraryPayload(
	edit: MaterialLibraryEdit,
	source: MaterialLibraryPayload,
): Promise<
	| { readonly ok: true; readonly edited: MaterialLibraryEditedPayload }
	| { readonly ok: false; readonly issues: readonly MaterialLibraryIssue[] }
> {
	const issues: MaterialLibraryIssue[] = [];
	let name = source.name;
	if (edit.name !== undefined) {
		if (typeof edit.name !== 'string') {
			issues.push(issue('$.name', 'invalid_type', 'A material name is text'));
		} else {
			const trimmed = edit.name.trim();
			if (trimmed.length === 0) {
				issues.push(issue('$.name', 'empty_name', 'A library item needs a name'));
			} else if (trimmed.length > MATERIAL_LIBRARY_NAME_MAX_LENGTH) {
				issues.push(
					issue(
						'$.name',
						'name_too_long',
						`A library item name is at most ${MATERIAL_LIBRARY_NAME_MAX_LENGTH} characters`,
					),
				);
			} else {
				name = trimmed;
			}
		}
	}
	let recipe = source.recipe;
	if (edit.recipe !== undefined) {
		const read = readRecipe(edit.recipe);
		if (!read.success) {
			for (const problem of read.issues) {
				issues.push(
					issue(
						problem.path === '$' ? '$.recipe' : `$.recipe${problem.path.slice(1)}`,
						problem.code,
						problem.action ?? 'The edited recipe is not admissible',
					),
				);
			}
		} else {
			recipe = read.recipe;
		}
	}
	if (issues.length > 0) return { ok: false, issues };
	const subset = materialLibraryRecipeSubset(recipe, source.recipe);
	if (!subset.ok) return { ok: false, issues: subset.issues };
	const payloadRead = readMaterialLibraryPayload({
		formatVersion: MATERIAL_LIBRARY_PAYLOAD_FORMAT_VERSION,
		kind: 'material',
		name,
		recipe,
	});
	if (!payloadRead.success) return { ok: false, issues: payloadRead.issues };
	return {
		ok: true,
		edited: {
			payload: payloadRead.payload,
			contentId: await materialLibraryContentId(payloadRead.payload),
			recipeHash: await materialLibraryRecipeHash(payloadRead.payload),
			images: materialLibraryRecipeImages(recipe),
		},
	};
}

/**
 * Read one owner-only image manifest strictly.
 *
 * Rows must be hash-ascending, unique and exactly cover the named recipe's
 * closure: an extra, missing or reordered row means the manifest cannot be the
 * item's own dependency list. A shipped row needs its frozen URI; a private row
 * never carries one.
 */
export function readMaterialLibraryImageManifest(
	input: unknown,
):
	| { readonly ok: true; readonly images: readonly MaterialLibraryImageDependency[] }
	| { readonly ok: false; readonly issues: readonly MaterialLibraryIssue[] } {
	if (!isRecord(input) || !Array.isArray(input.images)) {
		return {
			ok: false,
			issues: [issue('$', 'invalid_manifest', 'Expected an image dependency manifest')],
		};
	}
	const issues: MaterialLibraryIssue[] = [];
	const images: MaterialLibraryImageDependency[] = [];
	let previous: string | null = null;
	for (const [index, value] of input.images.entries()) {
		const path = `$.images[${index}]`;
		if (!isRecord(value)) {
			issues.push(issue(path, 'invalid_manifest', 'Expected a dependency row'));
			continue;
		}
		const { hash, mime, byteSize, source } = value;
		if (typeof hash !== 'string' || !/^sha256-[0-9a-f]{64}$/.test(hash)) {
			issues.push(issue(`${path}.hash`, 'invalid_hash', 'Use a lowercase sha256 digest'));
			continue;
		}
		if (previous !== null && hash <= previous) {
			issues.push(
				issue(`${path}.hash`, 'unordered_manifest', 'Dependencies must be unique and ascending'),
			);
		}
		previous = hash;
		if (typeof mime !== 'string' || !/^image\/(png|jpeg|webp)$/.test(mime)) {
			issues.push(issue(`${path}.mime`, 'invalid_mime', 'Use an admitted image MIME'));
		}
		if (typeof byteSize !== 'number' || !Number.isSafeInteger(byteSize) || byteSize < 1) {
			issues.push(issue(`${path}.byteSize`, 'invalid_size', 'Use a positive byte length'));
		}
		if (!isRecord(source)) {
			issues.push(issue(`${path}.source`, 'invalid_manifest', 'Expected a dependency source'));
			continue;
		}
		if (source.kind === 'private') {
			if (Object.keys(source).length !== 1) {
				issues.push(issue(`${path}.source`, 'invalid_manifest', 'A private row names no URI'));
			}
			images.push({
				hash,
				mime: mime as string,
				byteSize: byteSize as number,
				source: { kind: 'private' },
			});
			continue;
		}
		if (source.kind === 'shipped') {
			if (
				typeof source.uri !== 'string' ||
				!source.uri.startsWith('/textures/') ||
				/\s/.test(source.uri)
			) {
				issues.push(issue(`${path}.source.uri`, 'invalid_manifest', 'Use a frozen shipped URI'));
				continue;
			}
			images.push({
				hash,
				mime: mime as string,
				byteSize: byteSize as number,
				source: { kind: 'shipped', uri: source.uri },
			});
			continue;
		}
		issues.push(issue(`${path}.source.kind`, 'invalid_manifest', 'Unknown dependency source'));
	}
	if (issues.length > 0) return { ok: false, issues };
	return { ok: true, images };
}

/**
 * Whether an edited recipe's image closure is a subset of the authorized
 * item's stored closure. Zero images is a valid subset: an edit may drop every
 * map, and the transfer then copies nothing.
 */
