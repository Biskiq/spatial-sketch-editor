/**
 * T2 P7 — the saved item's optical draft reaches every composition.
 *
 * The Customise draft is view state, but its family and normalized fields are
 * recipe grammar. These witnesses pin that the one composition Save as new and
 * Apply/Insert use reads the draft's optical edit, that the render-only view
 * does too, and that an untouched opaque item keeps its exact recipe.
 */
import { describe, expect, it } from 'vitest';
import type { Recipe } from '@portfolio/project-model/materials';
import {
	beginItemLibraryDraft,
	type LibraryDraft,
	type LibraryItemDraft,
} from '$lib/authoring/library/library-draft';
import {
	createItemDraftSupport,
	itemDraftInstance,
} from '$lib/authoring/look/finish-library-item';

const recipe: Recipe = {
	profile: 'pbr-metallic-roughness/v1',
	color: '#c8a078',
	roughness: 0.55,
	metalness: 0.1,
	occlusionStrength: 0.9,
	normalScale: 1,
	mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] },
	maps: { color: { image: `sha256-${'a'.repeat(64)}` } },
};

const item: LibraryItemDraft = {
	itemId: '11111111-1111-4111-8111-111111111111',
	contentId: `sha256-${'b'.repeat(64)}`,
	originalName: 'Lobby oak',
	originalRecipe: recipe,
	recipeHash: `sha256-${'c'.repeat(64)}`,
	images: [{ hash: `sha256-${'a'.repeat(64)}`, mime: 'image/png', byteSize: 10, source: { kind: 'private' } }],
	sources: new Map(),
};

function support(initial: LibraryDraft = beginItemLibraryDraft(item)) {
	let draft = initial;
	const api = createItemDraftSupport({
		draft: () => draft,
		instance: () => ({
			ok: true,
			changed: true,
			instance: itemDraftInstance(draft)!,
		}),
		scenePalette: () => undefined,
		transfer: async () => ({ ok: true, finishId: 'finish-new' }),
		saveCopy: async () => ({ ok: true, name: 'Saved' }),
		busy: () => false,
		setBusy: () => {},
		notice: () => {},
		noteUsed: () => {},
		refuse: () => {},
		arm: () => {},
		cancel: () => {},
		servicesReady: () => true,
		target: () => null,
		setDraft: (next) => {
			draft = next;
		},
		setPick: () => {},
	});
	return {
		draft: () => draft,
		composed: api.composed,
		setOptical: api.setOptical,
		view: api.view,
	};
}

describe('T2 P7 — saved item optical draft', () => {
	it('an untouched opaque item still composes exactly the saved recipe', () => {
		const api = support();
		const composed = api.composed();
		expect(composed.ok).toBe(true);
		if (!composed.ok) return;
		expect(composed.recipe).toEqual(recipe);
	});

	it('a Cutout selection reaches the composed recipe and the render view', () => {
		const api = support();
		expect(
			api.setOptical({
				profile: 'pbr-cutout/v1',
				alphaCutoff: 0.3,
				emissionColor: '#ffffff',
				emissionStrength: 0,
			}),
		).toBe(true);
		expect(api.draft().optical?.profile).toBe('pbr-cutout/v1');
		const composed = api.composed();
		expect(composed.ok).toBe(true);
		if (!composed.ok) return;
		if (composed.recipe.profile !== 'pbr-cutout/v1') throw new Error('expected cutout');
		expect(composed.recipe.alphaCutoff).toBe(0.3);
		expect(composed.recipe.maps.color?.image).toBe(recipe.maps.color?.image);
		expect(composed.payload.recipe).toEqual(composed.recipe);
		const view = api.view();
		expect(view?.recipe.profile).toBe('pbr-cutout/v1');
		// The view is the preview's only input, and it never touches the project.
		expect(api.draft().item?.originalRecipe).toBe(recipe);
	});

	it('a Glow selection writes the canonical colour and strength', () => {
		const api = support();
		api.setOptical({
			profile: 'pbr-glow/v1',
			alphaCutoff: 0.5,
			emissionColor: '#ffd6a5',
			emissionStrength: 0.4,
		});
		const composed = api.composed();
		expect(composed.ok).toBe(true);
		if (!composed.ok) return;
		if (composed.recipe.profile !== 'pbr-glow/v1') throw new Error('expected glow');
		expect(composed.recipe.emissionColor).toBe('#ffd6a5');
		expect(composed.recipe.emissionStrength).toBe(0.4);
	});

	it('an out-of-range cutoff is refused by the one composition', () => {
		const api = support();
		api.setOptical({
			profile: 'pbr-cutout/v1',
			alphaCutoff: 1.5,
			emissionColor: '#ffffff',
			emissionStrength: 0,
		});
		const composed = api.composed();
		expect(composed.ok).toBe(false);
	});
});
