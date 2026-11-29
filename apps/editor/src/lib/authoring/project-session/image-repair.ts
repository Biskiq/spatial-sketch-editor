/** Save-safe exact-byte relink for one saved project image. */
import type { ProjectApi } from '$lib/platform/project-persistence';
import { repairRefusalFor } from './repair-refusal';

export type ImageRepairOutcome =
	| { readonly ok: true }
	| { readonly ok: false; readonly message: string };

export async function relinkSavedImage(input: {
	readonly api: ProjectApi | null;
	readonly projectId: string;
	readonly activeProject: boolean;
	readonly save: { readonly busy: boolean; readonly pending: boolean } | null;
	readonly savedBaseToken: string | null;
	readonly assetId: string;
	readonly bytes: Uint8Array;
	readonly expectedPin: string;
	readonly signal?: AbortSignal;
}): Promise<ImageRepairOutcome> {
	if (input.api === null) {
		return { ok: false, message: 'Cloud storage is unavailable in this session.' };
	}
	if (!input.activeProject) {
		return { ok: false, message: 'Open a saved Cloud project before relinking saved images.' };
	}
	if (input.save?.busy === true || input.save?.pending === true) {
		return {
			ok: false,
			message: 'Wait for the current Save to finish before relinking saved images.',
		};
	}
	if (input.savedBaseToken === null) {
		return { ok: false, message: 'Save this project to Cloud before relinking saved images.' };
	}
	try {
		await input.api.repairAsset(
			input.projectId,
			input.assetId,
			input.bytes,
			{ expectedPin: input.expectedPin, savedBaseToken: input.savedBaseToken },
			input.signal,
		);
		return { ok: true };
	} catch (error) {
		return { ok: false, message: repairRefusalFor(error) };
	}
}
