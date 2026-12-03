/**
 * The Library's Customise… draft.
 *
 * A draft is local view state: beginning it, editing any field and closing it
 * never touch the authoring host, so the project cannot change until Apply or
 * the first Paint stroke.
 *
 * Every edited-draft Apply and first draft Paint goes through one assign with
 * `derive: { edits, identity: 'reuse' }` on the named targets only: a curated
 * base with no overrides takes the curated path, an identical project Finish
 * (via the shared `findIdenticalFinish`) is reused with zero allocation, and
 * otherwise exactly one Finish is created. No existing Finish definition or
 * unrelated shared user is ever changed.
 */
import {
	applyFinishPatch,
	baseRecipeOf,
	findIdenticalFinish,
	finishSheenReading,
	isPristineInstance,
	type FinishPatchEdit,
	type FinishSheenReading,
	type SceneFinishRef,
	type SheenStepId,
} from '@portfolio/project-model/scene-planning';
import { pruneOverrides, type Recipe } from '@portfolio/project-model/materials';
import {
	opticalEditChanged,
	opticalEditFromRecipe,
	type LibraryOpticalEdit,
} from '@portfolio/project-model/library';
import type { SceneMaterialInstance } from '@portfolio/project-model/scene';
import type { MaterialLibraryImageDependency } from '@portfolio/project-model/library';
import type { LibraryFinishEntry } from './library-catalogue';

export const SHEEN_STEP_ORDER: readonly SheenStepId[] = ['matte', 'satin', 'gloss'];

export type LibraryDraftEntry = Omit<
	Pick<
		LibraryFinishEntry,
		'key' | 'ref' | 'name' | 'materialLabel' | 'source' | 'reading' | 'userKeys'
	>,
	'ref' | 'source'
> & {
	readonly ref: Exclude<SceneFinishRef, 'model-own'>;
	readonly source: 'curated' | 'project';
};

/** A browse entry that can open a draft; saved items have no Scene ref yet. */
export function draftEntryOf(entry: LibraryFinishEntry | undefined): LibraryDraftEntry | null {
	if (entry === undefined || entry.ref === null || entry.source === 'mine') return null;
	return {
		key: entry.key,
		ref: entry.ref,
		name: entry.name,
		materialLabel: entry.materialLabel,
		source: entry.source,
		reading: entry.reading,
		userKeys: entry.userKeys,
	};
}

/**
 * One verified image a saved item's draft may read.
 *
 * The reader is the isolated draft scope's only source: it re-fetches and
 * re-verifies the exact admitted bytes, so a released or tampered item is a
 * refusal rather than pixels.
 */
export type LibraryDraftImageSource = {
	readonly hash: string;
	readonly mime: string;
	readonly length: number;
	read(readonlySignal?: AbortSignal): Promise<Uint8Array>;
};

/**
 * A private item opened for Customise…: the immutable saved recipe and its
 * verified dependency closure. Nothing here is in the project yet.
 */
export type LibraryItemDraft = {
	readonly itemId: string;
	readonly contentId: string;
	readonly originalName: string;
	readonly originalRecipe: Recipe;
	readonly recipeHash: string;
	readonly images: readonly MaterialLibraryImageDependency[];
	readonly sources: ReadonlyMap<string, LibraryDraftImageSource>;
};

export type LibraryDraft = {
	readonly finishKey: string;
	/** Null for a saved item: it has no Scene ref until Apply creates one. */
	readonly ref: Exclude<SceneFinishRef, 'model-own'> | null;
	readonly name: string;
	readonly baseLabel: string;
	readonly source: 'curated' | 'project' | 'mine';
	readonly step: SheenStepId;
	readonly reading: FinishSheenReading;
	/** Full typed patch list accumulated in the Material editor. */
	readonly edits: readonly FinishPatchEdit[];
	readonly users: readonly string[];
	/** Present only for a saved item's draft. */
	readonly item?: LibraryItemDraft;
	/**
	 * The saved item's family and normalized optical fields. Recipe-level values
	 * (not sparse overrides), so the one composition writes them before the
	 * canonical recipe hash is recomputed. Absent for a project Finish draft: its
	 * recipe identity is owned by the project, not by this editor.
	 */
	readonly optical?: LibraryOpticalEdit;
};

export type DerivedAssignPrediction =
	| {
			readonly ok: true;
			/** Resolved Finish key (`curated:<id>` or `project:<id>`), or `null` when a new Finish will be created. */
			readonly existingKey: string | null;
			/** True when the assign command needs one allocated `scene-finish` id. */
			readonly allocates: boolean;
			/** The resulting synthetic instance for preview/inspection. */
			readonly instance: SceneMaterialInstance;
	  }
	| { readonly ok: false; readonly code: string; readonly message: string };

function defaultStep(reading: FinishSheenReading): SheenStepId {
	if (reading.current !== null) return reading.current;
	if (reading.original !== null) return reading.original;
	return (
		SHEEN_STEP_ORDER.find((id) => reading.steps.some((step) => step.id === id && !step.disabled)) ??
		'satin'
	);
}

/** Open a draft. This is view state: no host call, no write. */
export function beginLibraryDraft(
	entry: LibraryDraftEntry,
	step: SheenStepId = defaultStep(entry.reading),
): LibraryDraft {
	return {
		finishKey: entry.key,
		ref: entry.ref,
		name: entry.name,
		baseLabel: entry.materialLabel,
		source: entry.source,
		step,
		reading: entry.reading,
		edits: [],
		users: [...entry.userKeys],
	};
}

/**
 * Open a saved item's draft.
 *
 * It is view state like any other draft: opening it, editing a field, moving the
 * target or cancelling writes nothing to the project or the library.
 */
export function beginItemLibraryDraft(item: LibraryItemDraft): LibraryDraft {
	const reading = finishSheenReading(
		{ base: { material: item.recipeHash } },
		new Map([[item.recipeHash, item.originalRecipe]]),
	);
	return {
		finishKey: `mine:${item.itemId}`,
		ref: null,
		name: item.originalName,
		baseLabel: 'Saved Finish',
		source: 'mine',
		step: defaultStep(reading),
		reading,
		edits: [],
		users: [],
		item,
		// The item's own family and values initialize the draft; the approved
		// defaults are ready for a family the creator selects later.
		optical: opticalEditFromRecipe(item.originalRecipe),
	};
}

/**
 * Predict what a `derive: { edits, identity: 'reuse' }` assign will resolve to,
 * using the exact `findIdenticalFinish` helper shared with the planner.
 */
export function predictDerivedAssign(input: {
	readonly materials: readonly SceneMaterialInstance[];
	readonly sourceInstance: SceneMaterialInstance;
	readonly edits: readonly FinishPatchEdit[];
	readonly recipes: ReadonlyMap<string, Recipe>;
	readonly includesModel: boolean;
}): DerivedAssignPrediction {
	const { materials, sourceInstance, edits, recipes, includesModel } = input;
	let derived = sourceInstance;
	if (edits.length > 0) {
		const patched = applyFinishPatch(sourceInstance, edits, baseRecipeOf(sourceInstance, recipes));
		if (!patched.ok) {
			if (patched.problem.code !== 'no-change') {
				return { ok: false, code: patched.problem.code, message: patched.problem.message };
			}
		} else {
			derived = patched.instance;
		}
	}
	const pruned = pruneOverrides(derived.overrides);
	if ('catalogue' in derived.base && pruned === undefined) {
		const catId = derived.base.catalogue;
		const hasPristine = materials.some(
			(instance) =>
				isPristineInstance(instance) &&
				'catalogue' in instance.base &&
				instance.base.catalogue === catId,
		);
		return {
			ok: true,
			existingKey: `curated:${catId}`,
			allocates: includesModel && !hasPristine,
			instance: { ...derived, overrides: undefined },
		};
	}
	const identical = findIdenticalFinish(materials, derived.base, pruned);
	if (identical !== null) {
		return {
			ok: true,
			existingKey: `project:${identical.id}`,
			allocates: false,
			instance: identical,
		};
	}
	return {
		ok: true,
		existingKey: null,
		allocates: true,
		instance:
			pruned === undefined
				? { ...derived, overrides: undefined }
				: { ...derived, overrides: pruned },
	};
}

/** Whether the draft has any edits relative to its source. */
export function libraryDraftChanged(draft: LibraryDraft): boolean {
	if (draft.edits.length > 0) return true;
	if (draft.item === undefined) return false;
	if (draft.name !== draft.item.originalName) return true;
	return (
		draft.optical !== undefined && opticalEditChanged(draft.optical, draft.item.originalRecipe)
	);
}

/** A user-facing label for one step. */
export function librarySheenStepLabel(draft: LibraryDraft, id: SheenStepId): string {
	return draft.reading.steps.find((step) => step.id === id)?.label ?? id;
}
