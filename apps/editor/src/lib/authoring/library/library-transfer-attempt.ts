/**
 * One attempt identity for a saved item's transfer.
 *
 * A lost response must be retried with the same operation id so the server can
 * replay its receipt instead of registering a second Finish. The id is kept for
 * the same item, edit and reach until the transfer reports an outcome; a
 * different attempt gets a fresh id. It never stores bytes or project data.
 */
import type { Recipe } from '@portfolio/project-model/materials';
import type { DraftTargets } from '../materials/material-set';

export type ItemDraftInput = {
	readonly itemId: string;
	readonly contentId: string;
	readonly recipeHash: string;
	readonly name: string;
	readonly recipe: Recipe;
};

export function createTransferAttempt() {
	let pending: { readonly key: string; readonly id: string } | null = null;
	return {
		id(input: ItemDraftInput, targets: DraftTargets): string {
			const key = JSON.stringify([
				input.itemId,
				input.contentId,
				input.recipeHash,
				input.name,
				input.recipe,
				targets,
			]);
			const id = pending?.key === key ? pending.id : crypto.randomUUID();
			pending = { key, id };
			return id;
		},
		settle(): void {
			pending = null;
		},
	};
}
