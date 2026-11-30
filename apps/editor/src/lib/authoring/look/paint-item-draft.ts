/**
 * First-stroke Paint for a saved item's draft.
 *
 * Paint arms the draft; the first valid stroke release runs the very same
 * transfer Apply uses, addressed to the stroke's qualified reach instead of the
 * captured target. The transfer registers and assigns the returned Finish in
 * one undo, so the stroke commits once and the authority re-arms the stable
 * returned key for the next stroke.
 */
import type { Recipe } from '@portfolio/project-model/materials';
import type { PaintableSurface } from './finish-authoring-contract';
import type { FinishEntityView } from './finish-authoring-contract';
import type { PaintItemDraftPick } from './paint-pick';
import { ITEM_DRAFT_MODEL_REFUSAL } from './item-draft-policy';

export type ItemDraftPaintResult =
	| { readonly kind: 'accepted'; readonly finishId: string }
	| { readonly kind: 'refused' };

type ReachInput = {
	readonly pick: PaintItemDraftPick;
	readonly entityIds: readonly string[];
	readonly surfaces: readonly PaintableSurface[];
	readonly viewFor: (entityId: string) => FinishEntityView | null;
	readonly paintabilityNotice: (entityId: string | null) => string;
	readonly transfer: (value: {
		readonly itemId: string;
		readonly contentId: string;
		readonly recipeHash: string;
		readonly name: string;
		readonly recipe: Recipe;
		readonly targets: {
			readonly entityIds: readonly string[];
			readonly surfaces: readonly PaintableSurface[];
		};
		readonly stale?: () => boolean;
	}) => Promise<
		| { readonly ok: true; readonly finishId: string }
		| { readonly ok: false; readonly message: string }
	>;
	readonly busy: () => boolean;
	readonly setBusy: (value: boolean) => void;
	readonly noteUsed: (key: string) => void;
	readonly notice: (message: string) => void;
	/** The stable returned key becomes the next stroke's pick. */
	readonly rearm: (key: string) => void;
	readonly clearDraft: () => void;
	/** The draft was closed or replaced while the first stroke was transferring. */
	readonly stale?: () => boolean;
};

export function createItemDraftReach(deps: Omit<ReachInput, 'pick' | 'entityIds' | 'surfaces'>) {
	return (
		pick: PaintItemDraftPick,
		entityIds: readonly string[],
		surfaces: readonly PaintableSurface[],
		stale?: () => boolean,
	) =>
		runItemDraftReach({
			...deps,
			pick,
			entityIds,
			surfaces,
			...(stale === undefined ? {} : { stale }),
		});
}

async function runItemDraftReach(input: ReachInput): Promise<ItemDraftPaintResult> {
	if (input.busy()) return { kind: 'refused' };
	let entityIds: readonly string[] = [];
	if (input.entityIds.length > 0) {
		const views = input.entityIds
			.map((id) => input.viewFor(id))
			.filter((view): view is FinishEntityView => view !== null);
		if (views.some((view) => view.kind === 'model')) {
			input.notice(ITEM_DRAFT_MODEL_REFUSAL);
			return { kind: 'refused' };
		}
		if (views.length === 0) {
			input.notice(input.paintabilityNotice(input.entityIds[0] ?? null));
			return { kind: 'refused' };
		}
		entityIds = views.map((view) => view.entityId);
	}
	if (entityIds.length === 0 && input.surfaces.length === 0) return { kind: 'refused' };
	input.setBusy(true);
	try {
		const transferred = await input.transfer({
			itemId: input.pick.itemId,
			contentId: input.pick.contentId,
			recipeHash: input.pick.recipeHash,
			name: input.pick.name,
			recipe: input.pick.recipe,
			targets: { entityIds, surfaces: input.surfaces },
			...(input.stale === undefined ? {} : { stale: input.stale }),
		});
		if (input.stale?.()) {
			input.notice('The draft changed before the transfer finished.');
			return { kind: 'refused' };
		}
		if (!transferred.ok) {
			input.notice(transferred.message);
			return { kind: 'refused' };
		}
		input.noteUsed(`project:${transferred.finishId}`);
		input.rearm(`project:${transferred.finishId}`);
		input.clearDraft();
		return { kind: 'accepted', finishId: transferred.finishId };
	} finally {
		input.setBusy(false);
	}
}
