import { describe, expect, test } from 'vitest';
import { isPbrRecipe } from '../src/materials/types';
import {
	MATERIAL_LIBRARY_MAX_CANONICAL_BYTES,
	MATERIAL_LIBRARY_NAME_MAX_LENGTH,
	canonicalMaterialLibraryBytes,
	composeFinishLibraryRecipe,
	finishLibraryDraftFromScene,
	flattenFinishForLibrary,
	materialLibraryContentId,
	materialLibraryImageBindings,
	materialLibraryRecipeHash,
	materialLibraryRecipeImages,
	materialLibraryRecipeSubset,
	opticalEditFromRecipe,
	readMaterialLibraryBytes,
	readMaterialLibraryPayload,
	type MaterialLibraryPayload
} from '@portfolio/project-model/library';
import {
	materialImageIndex,
	readRecipe,
	shippedImageIndex,
	type Recipe
} from '@portfolio/project-model/materials';

const baseRecipe = {
	profile: 'pbr-metallic-roughness/v1' as const,
	color: '#c8a078',
	roughness: 0.55,
	metalness: 0.1,
	occlusionStrength: 0.9,
	normalScale: 1,
	mapping: {
		kind: 'uv' as const,
		set: 0 as const,
		repeat: [1, 1] as const,
		rotation: 0,
		offset: [0, 0] as const
	},
	maps: {}
};

const basePayload: MaterialLibraryPayload = {
	formatVersion: 1,
	kind: 'material',
	name: 'Oak',
	recipe: baseRecipe
};

const hashA = `sha256-${'a'.repeat(64)}`;
const hashB = `sha256-${'b'.repeat(64)}`;
const hashC = `sha256-${'c'.repeat(64)}`;
const hashD = `sha256-${'d'.repeat(64)}`;
const hashE = `sha256-${'e'.repeat(64)}`;
const hashF = `sha256-${'f'.repeat(64)}`;

describe('material library payload & identity', () => {
	test('same recipe under two names yields different contentId and identical recipeHash', async () => {
		const oak = { ...basePayload, name: 'Oak' };
		const walnut = { ...basePayload, name: 'Walnut' };
		const [oakId, walnutId, oakRecipe, walnutRecipe] = await Promise.all([
			materialLibraryContentId(oak),
			materialLibraryContentId(walnut),
			materialLibraryRecipeHash(oak),
			materialLibraryRecipeHash(walnut)
		]);
		expect(oakId).not.toBe(walnutId);
		expect(oakRecipe).toBe(walnutRecipe);
	});

	test('readMaterialLibraryPayload trims name and refuses unknown keys, wrong formatVersion, and bad names', () => {
		const trimmed = readMaterialLibraryPayload({ ...basePayload, name: '  Oak  ' });
		expect(trimmed.success).toBe(true);
		if (trimmed.success) expect(trimmed.payload.name).toBe('Oak');

		const unknownKey = readMaterialLibraryPayload({ ...basePayload, extra: true });
		expect(unknownKey.success).toBe(false);
		if (!unknownKey.success) {
			expect(unknownKey.issues.some((issue) => issue.code === 'unknown_property')).toBe(true);
		}

		const badVersion = readMaterialLibraryPayload({ ...basePayload, formatVersion: 2 });
		expect(badVersion.success).toBe(false);
		if (!badVersion.success) {
			expect(badVersion.issues[0]!.code).toBe('unsupported_format_version');
		}

		for (const badName of ['', '   \t  ', 'x'.repeat(MATERIAL_LIBRARY_NAME_MAX_LENGTH + 1)]) {
			const result = readMaterialLibraryPayload({ ...basePayload, name: badName });
			expect(result.success).toBe(false);
		}
	});

	test('readMaterialLibraryBytes verifies canonical JSON bytes, contentId, and 256 KiB cap', async () => {
		const bytes = canonicalMaterialLibraryBytes(basePayload);
		const contentId = await materialLibraryContentId(basePayload);
		const ok = await readMaterialLibraryBytes(bytes, { contentId });
		expect(ok.success).toBe(true);
		if (ok.success) {
			expect(ok.contentId).toBe(contentId);
			expect(ok.payload.name).toBe('Oak');
		}

		const mismatch = await readMaterialLibraryBytes(bytes, { contentId: hashA });
		expect(mismatch.success).toBe(false);
		if (!mismatch.success) expect(mismatch.issues[0]!.code).toBe('content_id_mismatch');

		const nonCanonical = new TextEncoder().encode(
			JSON.stringify({ name: 'Oak', kind: 'material', formatVersion: 1, recipe: baseRecipe })
		);
		const nonCanonicalRead = await readMaterialLibraryBytes(nonCanonical);
		expect(nonCanonicalRead.success).toBe(false);
		if (!nonCanonicalRead.success) {
			expect(nonCanonicalRead.issues[0]!.code).toBe('non_canonical_payload');
		}

		const oversized = new Uint8Array(MATERIAL_LIBRARY_MAX_CANONICAL_BYTES + 1);
		const oversizedRead = await readMaterialLibraryBytes(oversized);
		expect(oversizedRead.success).toBe(false);
		if (!oversizedRead.success) {
			expect(oversizedRead.issues[0]!.code).toBe('payload_too_large');
		}
	});
});

describe('materialLibraryImageBindings', () => {
	test('sorts bindings by digest ascending and refuses missing, unused, conflicting duplicates, and >5 images', () => {
		const recipeWithTwoMaps = {
			...baseRecipe,
			maps: {
				color: { image: hashB },
				roughness: { image: hashA, component: 'g' as const, invert: false }
			}
		};
		const sorted = materialLibraryImageBindings(recipeWithTwoMaps, [
			{ hash: hashB, source: { textureId: 'tex-b' } },
			{ hash: hashA, source: { textureId: 'tex-a' } }
		]);
		expect('images' in sorted).toBe(true);
		if ('images' in sorted) {
			expect(sorted.images.map((img) => img.hash)).toEqual([hashA, hashB]);
		}

		const missing = materialLibraryImageBindings(recipeWithTwoMaps, [
			{ hash: hashA, source: { textureId: 'tex-a' } }
		]);
		expect('issues' in missing).toBe(true);
		if ('issues' in missing) {
			expect(missing.issues.some((issue) => issue.code === 'missing_image')).toBe(true);
		}

		const unused = materialLibraryImageBindings(baseRecipe, [
			{ hash: hashA, source: { textureId: 'tex-a' } }
		]);
		expect('issues' in unused).toBe(true);
		if ('issues' in unused) {
			expect(unused.issues.some((issue) => issue.code === 'unused_image')).toBe(true);
		}

		const conflicting = materialLibraryImageBindings(recipeWithTwoMaps, [
			{ hash: hashA, source: { textureId: 'tex-a' } },
			{ hash: hashA, source: { textureId: 'tex-other' } },
			{ hash: hashB, source: { textureId: 'tex-b' } }
		]);
		expect('issues' in conflicting).toBe(true);
		if ('issues' in conflicting) {
			expect(conflicting.issues.some((issue) => issue.code === 'duplicate_image')).toBe(true);
		}

		const sixImagesRecipe = {
			...baseRecipe,
			maps: {
				color: { image: hashA },
				normal: { image: hashB, convention: '+Y' as const },
				roughness: { image: hashC, component: 'g' as const, invert: false },
				metalness: { image: hashD, component: 'b' as const, invert: false },
				occlusion: { image: hashE, component: 'r' as const, invert: false }
			}
		};
		// 5 distinct images is the max allowed; adding a 6th (or testing >5) is refused.
		expect('images' in materialLibraryImageBindings(sixImagesRecipe, [
			{ hash: hashA, source: { textureId: 't1' } },
			{ hash: hashB, source: { textureId: 't2' } },
			{ hash: hashC, source: { textureId: 't3' } },
			{ hash: hashD, source: { textureId: 't4' } },
			{ hash: hashE, source: { textureId: 't5' } }
		])).toBe(true);

		const sixUnused = materialLibraryImageBindings(sixImagesRecipe, [
			{ hash: hashA, source: { textureId: 't1' } },
			{ hash: hashB, source: { textureId: 't2' } },
			{ hash: hashC, source: { textureId: 't3' } },
			{ hash: hashD, source: { textureId: 't4' } },
			{ hash: hashE, source: { textureId: 't5' } },
			{ hash: hashF, source: { textureId: 't6' } }
		]);
		expect('issues' in sixUnused).toBe(true);
	});
});

describe('flattenFinishForLibrary & finishLibraryDraftFromScene', () => {
	test('refuses missing pin, missing palette slot, invalid override, and empty or >120-char Finish name', async () => {
		const missingPin = await flattenFinishForLibrary({
			name: 'Missing Pin',
			base: {
				material: {
					...baseRecipe,
					maps: { color: { image: hashA } }
				}
			},
			imageIndex: materialImageIndex([])
		});
		expect(missingPin.ok).toBe(false);

		const missingSlot = await flattenFinishForLibrary({
			name: 'Missing Slot',
			base: { catalogue: 'plaster-warm' },
			overrides: { color: { slot: 'nonexistent-slot' } },
			palette: [],
			imageIndex: shippedImageIndex()
		});
		expect(missingSlot.ok).toBe(false);
		if (!missingSlot.ok) {
			expect(missingSlot.issues.some((issue) => issue.code === 'missing-palette-slot')).toBe(true);
		}

		const invalidOverride = await flattenFinishForLibrary({
			name: 'Bad Roughness',
			base: { catalogue: 'plaster-warm' },
			overrides: { roughness: 99 },
			imageIndex: shippedImageIndex()
		});
		expect(invalidOverride.ok).toBe(false);

		const emptyName = await finishLibraryDraftFromScene({
			finish: {
				id: 'f-empty',
				name: '   ',
				base: { catalogue: 'plaster-warm' }
			},
			definition: null,
			definitionImages: [],
			textureImages: []
		});
		expect(emptyName.ok).toBe(false);
		if (!emptyName.ok) {
			expect(emptyName.issues.some((issue) => issue.code === 'empty_name')).toBe(true);
		}

		const longName = await finishLibraryDraftFromScene({
			finish: {
				id: 'f-long',
				name: 'a'.repeat(MATERIAL_LIBRARY_NAME_MAX_LENGTH + 1),
				base: { catalogue: 'plaster-warm' }
			},
			definition: null,
			definitionImages: [],
			textureImages: []
		});
		expect(longName.ok).toBe(false);
		if (!longName.ok) {
			expect(longName.issues.some((issue) => issue.code === 'name_too_long')).toBe(true);
		}
	});
});

describe('T2 P3 — composeFinishLibraryRecipe & materialLibraryRecipeSubset', () => {
	test('composes a saved item base with an edit into a strict subset recipe', async () => {
		const stored = await readMaterialLibraryPayload({
			formatVersion: 1,
			kind: 'material',
			name: 'Three maps',
			recipe: {
				...baseRecipe,
				maps: {
					color: { image: hashA },
					normal: { image: hashB, convention: '-Y' },
					roughness: { image: hashC, component: 'g', invert: false }
				}
			}
		});
		expect(stored.success).toBe(true);
		if (!stored.success) return;

		const index = materialImageIndex([
			{ hash: hashA, source: { textureId: 't-a' } },
			{ hash: hashB, source: { textureId: 't-b' } },
			{ hash: hashC, source: { textureId: 't-c' } }
		]);
		const composed = composeFinishLibraryRecipe({
			name: 'Three maps, smooth',
			base: { material: stored.payload.recipe },
			overrides: { roughness: 0.08 },
			imageIndex: index
		});
		expect(composed.ok).toBe(true);
		if (!composed.ok || !isPbrRecipe(composed.recipe)) return;
		expect(composed.recipe.roughness).toBe(0.08);
		expect(composed.recipe.maps.normal?.image).toBe(hashB);
		expect([...materialLibraryRecipeImages(composed.recipe)].sort()).toEqual([hashA, hashB, hashC]);
		expect(materialLibraryRecipeSubset(composed.recipe, stored.payload.recipe)).toEqual({
			ok: true
		});

		// No images at all is also a subset: the effective closure is empty.
		const untextured = composeFinishLibraryRecipe({
			name: 'Painted only',
			base: { material: baseRecipe },
			imageIndex: materialImageIndex([])
		});
		expect(untextured.ok).toBe(true);
		if (!untextured.ok) return;
		expect(materialLibraryRecipeImages(untextured.recipe)).toEqual([]);
		expect(materialLibraryRecipeSubset(untextured.recipe, stored.payload.recipe)).toEqual({
			ok: true
		});
	});

	test('refuses a recipe that binds an image the saved item does not carry', async () => {
		const stored = await readMaterialLibraryPayload({
			formatVersion: 1,
			kind: 'material',
			name: 'One map',
			recipe: { ...baseRecipe, maps: { color: { image: hashA } } }
		});
		expect(stored.success).toBe(true);
		if (!stored.success) return;

		const foreign = await readMaterialLibraryPayload({
			formatVersion: 1,
			kind: 'material',
			name: 'Foreign',
			recipe: { ...baseRecipe, maps: { color: { image: hashD } } }
		});
		expect(foreign.success).toBe(true);
		if (!foreign.success) return;

		const subset = materialLibraryRecipeSubset(foreign.payload.recipe, stored.payload.recipe);
		expect(subset.ok).toBe(false);
		if (subset.ok) return;
		expect(subset.issues.map((issue) => issue.code)).toContain('image_outside_item');

		// A missing verified pin still refuses composition rather than inventing bytes.
		const missing = composeFinishLibraryRecipe({
			name: 'Missing pin',
			base: { material: { ...baseRecipe, maps: { color: { image: hashD } } } },
			imageIndex: materialImageIndex([])
		});
		expect(missing.ok).toBe(false);
	});

	test('a composed saved-item edit is a distinct canonical identity from its source', async () => {
		const source = await readMaterialLibraryPayload({
			formatVersion: 1,
			kind: 'material',
			name: 'Canon',
			recipe: { ...baseRecipe, maps: { color: { image: hashA } } }
		});
		expect(source.success).toBe(true);
		if (!source.success) return;
		const edited = composeFinishLibraryRecipe({
			name: 'Canon, edited',
			base: { material: source.payload.recipe },
			overrides: { metalness: 0.9 },
			imageIndex: materialImageIndex([{ hash: hashA, source: { textureId: 't-a' } }])
		});
		expect(edited.ok).toBe(true);
		if (!edited.ok || !isPbrRecipe(edited.recipe)) return;
		expect(edited.recipe.maps.color?.image).toBe(hashA);
		const [sourceId, editedId] = await Promise.all([
			materialLibraryContentId(source.payload),
			materialLibraryContentId(edited.payload)
		]);
		expect(editedId).not.toBe(sourceId);
	});
});

describe('T2 P7 — the saved-item optical draft', () => {
	const imageIndex = materialImageIndex([{ hash: hashA, source: { textureId: 't-a' } }]);

	test('an untouched opaque item composes the exact recipe it was saved with', async () => {
		const stored = await readMaterialLibraryPayload({
			formatVersion: 1,
			kind: 'material',
			name: 'Opaque',
			recipe: { ...baseRecipe, maps: { color: { image: hashA } } }
		});
		expect(stored.success).toBe(true);
		if (!stored.success) return;
		const composed = composeFinishLibraryRecipe({
			name: stored.payload.name,
			base: { material: stored.payload.recipe },
			imageIndex
		});
		expect(composed.ok).toBe(true);
		if (!composed.ok) return;
		expect(composed.recipe).toEqual(stored.payload.recipe);
		expect(await materialLibraryRecipeHash(composed.payload)).toBe(
			await materialLibraryRecipeHash(stored.payload)
		);
	});

	test('saving an existing cutout or Glow Finish keeps its family fields', async () => {
		const cutout = composeFinishLibraryRecipe({
			name: 'Existing cutout',
			base: { material: { ...baseRecipe, profile: 'pbr-cutout/v1', alphaCutoff: 0.42 } as Recipe },
			imageIndex: materialImageIndex([])
		});
		expect(cutout.ok).toBe(true);
		if (!cutout.ok || cutout.recipe.profile !== 'pbr-cutout/v1') return;
		expect(cutout.recipe.alphaCutoff).toBe(0.42);
		const glow = composeFinishLibraryRecipe({
			name: 'Existing glow',
			base: {
				material: {
					...baseRecipe,
					profile: 'pbr-glow/v1',
					emissionColor: '#ffd6a5',
					emissionStrength: 0.75
				} as Recipe
			},
			imageIndex: materialImageIndex([])
		});
		expect(glow.ok).toBe(true);
		if (!glow.ok || glow.recipe.profile !== 'pbr-glow/v1') return;
		expect(glow.recipe.emissionColor).toBe('#ffd6a5');
		expect(glow.recipe.emissionStrength).toBe(0.75);
	});

	test('admits the qualified thin pane only inside its closed grammar', async () => {
		const read = await readMaterialLibraryPayload({
			formatVersion: 1,
			kind: 'material',
			name: 'Pane',
			recipe: { profile: 'pbr-thin-pane/v1', color: '#ffffff', roughness: 0.1 }
		});
		expect(read.success).toBe(true);
		if (!read.success) return;
		expect(read.payload.recipe).toEqual({
			profile: 'pbr-thin-pane/v1',
			color: '#ffffff',
			roughness: 0.1
		});
	});

	test('refuses a pane roughness or key outside the conditional grammar', async () => {
		const rough = await readMaterialLibraryPayload({
			formatVersion: 1,
			kind: 'material',
			name: 'Rough pane',
			recipe: { profile: 'pbr-thin-pane/v1', color: '#ffffff', roughness: 0.35 }
		});
		expect(rough.success).toBe(false);
		// The recipe reader is the grammar authority: a pane carries no metalness,
		// maps or mapping, so an extra signal is a structural refusal.
		const mapped = readRecipe({
			profile: 'pbr-thin-pane/v1',
			color: '#ffffff',
			roughness: 0.1,
			metalness: 0
		});
		expect(mapped.success).toBe(false);
	});

	test('a cutout optical edit writes the required cutoff and keeps every other signal', async () => {
		const stored = await readMaterialLibraryPayload({
			formatVersion: 1,
			kind: 'material',
			name: 'Leaves',
			recipe: {
				...baseRecipe,
				maps: {
					color: { image: hashA },
					normal: { image: hashB, convention: '-Y' }
				}
			}
		});
		expect(stored.success).toBe(true);
		if (!stored.success) return;
		const composed = composeFinishLibraryRecipe({
			name: 'Leaves, cutout',
			base: { material: stored.payload.recipe },
			optical: {
				profile: 'pbr-cutout/v1',
				alphaCutoff: 0.35,
				emissionColor: '#ffffff',
				emissionStrength: 0
			},
			imageIndex: materialImageIndex([
				{ hash: hashA, source: { textureId: 't-a' } },
				{ hash: hashB, source: { textureId: 't-b' } }
			])
		});
		expect(composed.ok).toBe(true);
		if (!composed.ok) return;
		if (composed.recipe.profile !== 'pbr-cutout/v1') throw new Error('expected cutout');
		expect(composed.recipe.alphaCutoff).toBe(0.35);
		expect(composed.recipe.color).toBe(baseRecipe.color);
		expect(composed.recipe.roughness).toBe(baseRecipe.roughness);
		expect(composed.recipe.metalness).toBe(baseRecipe.metalness);
		expect(composed.recipe.maps.color?.image).toBe(hashA);
		expect(composed.recipe.maps.normal?.image).toBe(hashB);
		expect([...materialLibraryRecipeImages(composed.recipe)].sort()).toEqual([hashA, hashB]);
		const sourceHash = await materialLibraryRecipeHash(stored.payload);
		const editedHash = await materialLibraryRecipeHash(composed.payload);
		expect(editedHash).not.toBe(sourceHash);
	});

	test('a Glow optical edit writes the canonical colour and normalized strength', async () => {
		const stored = await readMaterialLibraryPayload({
			formatVersion: 1,
			kind: 'material',
			name: 'Opal',
			recipe: baseRecipe
		});
		expect(stored.success).toBe(true);
		if (!stored.success) return;
		const composed = composeFinishLibraryRecipe({
			name: 'Opal glow',
			base: { material: stored.payload.recipe },
			optical: {
				profile: 'pbr-glow/v1',
				alphaCutoff: 0.5,
				emissionColor: '#ffd6a5',
				emissionStrength: 0.6
			},
			imageIndex: materialImageIndex([])
		});
		expect(composed.ok).toBe(true);
		if (!composed.ok) return;
		if (composed.recipe.profile !== 'pbr-glow/v1') throw new Error('expected glow');
		expect(composed.recipe.emissionColor).toBe('#ffd6a5');
		expect(composed.recipe.emissionStrength).toBe(0.6);
		expect('alphaCutoff' in composed.recipe).toBe(false);
	});

	test('switching a cutout item back to opaque removes the family field', async () => {
		const stored = await readMaterialLibraryPayload({
			formatVersion: 1,
			kind: 'material',
			name: 'Cut leaves',
			recipe: { ...baseRecipe, profile: 'pbr-cutout/v1', alphaCutoff: 0.4 }
		});
		expect(stored.success).toBe(true);
		if (!stored.success) return;
		const composed = composeFinishLibraryRecipe({
			name: 'Cut leaves',
			base: { material: stored.payload.recipe },
			optical: {
				profile: 'pbr-metallic-roughness/v1',
				alphaCutoff: 0.4,
				emissionColor: '#ffffff',
				emissionStrength: 0
			},
			imageIndex: materialImageIndex([])
		});
		expect(composed.ok).toBe(true);
		if (!composed.ok) return;
		expect(composed.recipe.profile).toBe('pbr-metallic-roughness/v1');
		expect('alphaCutoff' in composed.recipe).toBe(false);
	});

	test('refuses an out-of-range cutoff through the owning reader', () => {
		const composed = composeFinishLibraryRecipe({
			name: 'Bad cutoff',
			base: { material: baseRecipe },
			optical: {
				profile: 'pbr-cutout/v1',
				alphaCutoff: 0,
				emissionColor: '#ffffff',
				emissionStrength: 0
			},
			imageIndex: materialImageIndex([])
		});
		expect(composed.ok).toBe(false);
		if (composed.ok) return;
		expect(composed.issues.some((problem) => problem.code === 'out-of-range')).toBe(true);
	});

	test('initializes from the item recipe, with the approved defaults for a new family', () => {
		expect(opticalEditFromRecipe(baseRecipe)).toEqual({
			profile: 'pbr-metallic-roughness/v1',
			alphaCutoff: 0.5,
			emissionColor: '#ffffff',
			emissionStrength: 0
		});
		expect(
			opticalEditFromRecipe({
				...baseRecipe,
				profile: 'pbr-cutout/v1',
				alphaCutoff: 0.42
			} as Recipe)
		).toMatchObject({ profile: 'pbr-cutout/v1', alphaCutoff: 0.42 });
		expect(
			opticalEditFromRecipe({
				...baseRecipe,
				profile: 'pbr-glow/v1',
				emissionColor: '#ffd6a5',
				emissionStrength: 0.25
			} as Recipe)
		).toMatchObject({
			profile: 'pbr-glow/v1',
			emissionColor: '#ffd6a5',
			emissionStrength: 0.25
		});
	});
});
