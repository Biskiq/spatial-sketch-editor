/**
 * The saved item's Customise… actions.
 *
 * The private library owns the item, its verified bytes, the client and the
 * cancellation signal; this module owns only what Apply, Save as new and Paint
 * do with the draft: compose its effective recipe, call the one transfer or the
 * one copy, and hand the resulting key back. It never writes project state
 * itself, so the authority keeps one draft and one refusal channel.
 */
import type { LibraryOpticalEdit, MaterialLibraryPayload } from '@portfolio/project-model/library';
import {
	canonicalRecipeJson,
	type PaletteSlot,
	type Recipe,
} from '@portfolio/project-model/materials';
import type { SceneMaterialInstance } from '@portfolio/project-model/scene';
import { composeSavedItemRecipe } from '../adapters/scene/library/material';
import {
	beginItemLibraryDraft,
	type LibraryDraft,
	type LibraryDraftImageSource,
	type LibraryItemDraft,
} from '../library/library-draft';
import type { LibraryTarget } from '../library/library-target';
import type { LibraryDraftPick } from './finish-authoring-contract';
import type { PaintArmedDraft } from './paint-pick';
import type { FinishTileSource } from '$lib/render/materials/finish-tiles.svelte';

export type ComposedItemDraft =
	| { readonly ok: true; readonly recipe: Recipe; readonly payload: MaterialLibraryPayload }
	| { readonly ok: false; readonly message: string };

export type ItemDraftView = {
	readonly name: string;
	readonly recipe: Recipe;
	readonly recipeHash: string;
	readonly sources: ReadonlyMap<string, LibraryDraftImageSource>;
};

export type ItemDraftInstance =
	| { readonly ok: true; readonly changed: boolean; readonly instance: SceneMaterialInstance }
	| { readonly ok: false; readonly reason: string }
	| null;

export type ItemDraftSupport = {
	/** The composed recipe of the item plus its local edits, or a reason. */
	composed(): ComposedItemDraft;
	/** The render-only draft subject for the Material editor's sample tile. */
	view(): ItemDraftView | null;
	/**
	 * Select a family or change its normalized fields. View state only: the draft
	 * preview and the eventual Save/Apply composition read it, and nothing is
	 * written until a deliberate action.
	 */
	setOptical(next: LibraryOpticalEdit): boolean;
	/** Save as new: one independent private item, no project change. */
	save(tileSource?: FinishTileSource | null): Promise<boolean>;
	/** Apply through the one transfer, then the ordinary F4 register. */
	apply(target: LibraryTarget): Promise<boolean>;
	/** Arm the draft for Paint: the first valid stroke runs the same transfer. */
	paint(): boolean;
	/** Start the editable preview on the qualified selection. */
	open(item: LibraryItemDraft): boolean;
};

type ItemDraftTransferIdentity = {
	readonly itemId: string;
	readonly contentId: string;
	readonly recipeHash: string;
	readonly name: string;
	readonly recipeJson: string;
};

/** Freeze everything the transfer is about to write, not just the item id. */
function captureTransferIdentity(
	draft: LibraryDraft,
	item: LibraryItemDraft,
	recipe: Recipe,
): ItemDraftTransferIdentity {
	return {
		itemId: item.itemId,
		contentId: item.contentId,
		recipeHash: item.recipeHash,
		name: draft.name,
		recipeJson: canonicalRecipeJson(recipe),
	};
}

/** A transfer may accept only the exact draft it captured. */
function transferIdentityChanged(
	draft: LibraryDraft | null,
	captured: ItemDraftTransferIdentity,
	current: ComposedItemDraft,
): boolean {
	const item = draft?.item;
	return (
		draft === null ||
		item === undefined ||
		item.itemId !== captured.itemId ||
		item.contentId !== captured.contentId ||
		item.recipeHash !== captured.recipeHash ||
		draft.name !== captured.name ||
		!current.ok ||
		canonicalRecipeJson(current.recipe) !== captured.recipeJson
	);
}

export function createItemDraftSupport(input: {
	readonly draft: () => LibraryDraft | null;
	readonly instance: () => ItemDraftInstance;
	readonly scenePalette: () => readonly PaletteSlot[] | undefined;
	readonly transfer: (value: {
		readonly itemId: string;
		readonly contentId: string;
		readonly recipeHash: string;
		readonly name: string;
		readonly recipe: Recipe;
		readonly target: LibraryTarget;
		targets?: never;
		readonly stale?: () => boolean;
	}) => Promise<
		| { readonly ok: true; readonly finishId: string }
		| { readonly ok: false; readonly message: string }
	>;
	readonly saveCopy: (value: {
		readonly itemId: string;
		readonly contentId: string;
		readonly payload: MaterialLibraryPayload;
		readonly tileSource: FinishTileSource | null;
	}) => Promise<
		{ readonly ok: true; readonly name: string } | { readonly ok: false; readonly message: string }
	>;
	readonly busy: () => boolean;
	readonly setBusy: (value: boolean) => void;
	readonly notice: (message: string) => void;
	readonly noteUsed: (key: string) => void;
	readonly refuse: (message: string | null) => void;
	readonly arm: (pick: PaintArmedDraft) => void;
	readonly cancel: () => void;
	readonly servicesReady: () => boolean;
	readonly target: () => LibraryTarget | null;
	readonly setDraft: (draft: LibraryDraft) => void;
	readonly setPick: (pick: LibraryDraftPick | null) => void;
}): ItemDraftSupport {
	function composed(): ComposedItemDraft {
		const draft = input.draft();
		const item = draft?.item;
		if (draft === null || item === undefined) {
			return { ok: false, message: 'No saved item is open.' };
		}
		const view = input.instance();
		if (view === null || !view.ok) {
			return {
				ok: false,
				message: view?.ok === false ? view.reason : 'The draft cannot be resolved.',
			};
		}
		const composedValue = composeSavedItemRecipe({
			name: draft.name,
			recipe: item.originalRecipe,
			...(view.instance.overrides === undefined ? {} : { overrides: view.instance.overrides }),
			...(input.scenePalette() === undefined ? {} : { palette: input.scenePalette() }),
			...(draft.optical === undefined ? {} : { optical: draft.optical }),
			images: item.images,
		});
		if (!composedValue.ok) {
			return {
				ok: false,
				message: composedValue.issues[0]?.message ?? 'That change cannot be saved.',
			};
		}
		return { ok: true, recipe: composedValue.recipe, payload: composedValue.payload };
	}

	function view(): ItemDraftView | null {
		const draft = input.draft();
		const item = draft?.item;
		if (draft === null || item === undefined) return null;
		const composedValue = composed();
		if (!composedValue.ok) return null;
		return {
			name: draft.name,
			recipe: composedValue.recipe,
			// A definition key only: edits and the item identity make a new picture.
			recipeHash: `draft-item:${item.contentId}:${JSON.stringify([draft.edits, draft.optical])}`,
			sources: item.sources,
		};
	}

	function setOptical(next: LibraryOpticalEdit): boolean {
		const draft = input.draft();
		if (draft === null || draft.item === undefined) return false;
		input.setDraft({ ...draft, optical: next });
		input.refuse(null);
		return true;
	}

	async function save(tileSource: FinishTileSource | null = null): Promise<boolean> {
		const draft = input.draft();
		const item = draft?.item;
		if (draft === null || item === undefined || input.busy()) return false;
		const composedValue = composed();
		if (!composedValue.ok) {
			input.refuse(composedValue.message);
			return false;
		}
		input.setBusy(true);
		try {
			const saved = await input.saveCopy({
				itemId: item.itemId,
				contentId: item.contentId,
				payload: composedValue.payload,
				tileSource,
			});
			if (!saved.ok) {
				input.refuse(saved.message);
				return false;
			}
			input.notice(`Saved “${saved.name}” to My library · no project change`);
			return true;
		} finally {
			input.setBusy(false);
		}
	}

	async function apply(target: LibraryTarget): Promise<boolean> {
		const draft = input.draft();
		const item = draft?.item;
		if (draft === null || item === undefined) return false;
		const composedValue = composed();
		if (!composedValue.ok) {
			input.refuse(composedValue.message);
			return false;
		}
		const identity = captureTransferIdentity(draft, item, composedValue.recipe);
		input.setBusy(true);
		try {
			const transferred = await input.transfer({
				itemId: item.itemId,
				contentId: item.contentId,
				recipeHash: item.recipeHash,
				name: draft.name,
				recipe: composedValue.recipe,
				target,
				stale: () => transferIdentityChanged(input.draft(), identity, composed()),
			});
			if (!transferred.ok) {
				input.refuse(transferred.message);
				return false;
			}
			input.noteUsed(`project:${transferred.finishId}`);
			input.notice(`Applied ${draft.name} to ${target.label} · one undo`);
			input.cancel();
			return true;
		} finally {
			input.setBusy(false);
		}
	}

	function paint(): boolean {
		const draft = input.draft();
		const item = draft?.item;
		if (draft === null || item === undefined) return false;
		const composedValue = composed();
		if (!composedValue.ok) {
			input.notice(composedValue.message);
			return false;
		}
		input.arm({
			kind: 'item-draft',
			itemId: item.itemId,
			contentId: item.contentId,
			recipeHash: item.recipeHash,
			name: draft.name,
			recipe: composedValue.recipe,
		});
		input.notice(`Paint · ${draft.name}`);
		input.cancel();
		return true;
	}

	function open(item: LibraryItemDraft): boolean {
		if (!input.servicesReady()) {
			input.notice('The Stage is still opening.');
			return false;
		}
		input.setDraft(beginItemLibraryDraft(item));
		const target = input.target();
		input.setPick(
			target === null
				? null
				: target.kind === 'entity'
					? { kind: 'entity', entityId: target.entityId }
					: { kind: 'surface', surface: target.surface },
		);
		input.refuse(null);
		return true;
	}

	return { composed, view, save, apply, paint, open, setOptical };
}

/** The draft's synthetic item instance: base recipe plus its own overrides. */
export function itemDraftInstance(draft: LibraryDraft): SceneMaterialInstance | null {
	const item = draft.item;
	if (item === undefined) return null;
	return { id: 'library-item-draft', name: draft.name, base: { material: item.recipeHash } };
}

/** The draft's recipe map: an item draft's base recipe plus every project recipe. */
export function draftRecipes(
	draft: LibraryDraft,
	project: ReadonlyMap<string, Recipe> | undefined,
): ReadonlyMap<string, Recipe> {
	const recipes = new Map<string, Recipe>(project ?? ([] as [string, Recipe][]));
	if (draft.item !== undefined) recipes.set(draft.item.recipeHash, draft.item.originalRecipe);
	return recipes;
}
