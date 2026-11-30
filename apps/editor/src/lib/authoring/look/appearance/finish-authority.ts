import { createFinishAuthoring, type FinishAuthoring } from '../finish-authoring.svelte';

type FinishesInput = Parameters<typeof createFinishAuthoring>[0];

/**
 * Appearance's one Finish authority.
 *
 * The retry projection reads the authority's own open issues, so it belongs
 * beside the construction rather than in the feature entry.
 */
export function createAppearanceFinishAuthority(
	input: Omit<FinishesInput, 'retryTextures'>,
): FinishAuthoring {
	let finishes!: FinishAuthoring;
	finishes = createFinishAuthoring({
		...input,
		retryTextures: () => {
			for (const issue of finishes.issues.open) {
				if (issue.assetId !== null) input.retryTexture?.(`/project-assets/${issue.assetId}`);
			}
		},
	});
	return finishes;
}

/**
 * Attach the private library's one transfer to the Finish authority.
 *
 * The library owns the client, signal and verified bytes; the authority owns
 * the draft. Passing it after construction keeps the single ownership order.
 */
export function withDraftPorts<T>(
	deps: T,
	library: {
		readonly applyDraft: (
			input: never,
		) => Promise<
			| { readonly ok: true; readonly finishId: string }
			| { readonly ok: false; readonly message: string }
		>;
		readonly saveDraftCopy: (
			input: never,
		) => Promise<
			| { readonly ok: true; readonly name: string }
			| { readonly ok: false; readonly message: string }
		>;
	},
) {
	return {
		...deps,
		transferItemDraft: (
			input: Parameters<typeof library extends () => infer R ? never : never>[0],
		) => library.applyDraft(input),
		saveItemDraft: (input: never) => library.saveDraftCopy(input),
	};
}
