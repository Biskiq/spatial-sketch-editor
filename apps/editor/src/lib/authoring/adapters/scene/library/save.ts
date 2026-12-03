/**
 * Save to My Objects.
 *
 * Save is outside authoring history: it takes one **accepted** form entity,
 * writes the shared codec's canonical payload to the owner's library and adds no
 * history entry, no project revision and no dirty flag. The adapter passes the
 * entity from its accepted binding, so a pending preview can never be saved.
 *
 * The chunk is only downloaded by the Card action, keeping the library client and
 * codec out of Stage first load.
 */
import { projectApiOrigin } from '$lib/platform/api-origin';
import { formLibraryPayloadFromEntity } from '@portfolio/project-model/library';
import type { SceneFormEntity } from '@portfolio/project-model/scene';

import type { StageCardActionOutcome } from '$lib/authoring/stage/stage-adapter-host';
import { FormLibraryClientError, createFormLibraryClient, type FormLibraryClient } from './client';

/**
 * The same save, reporting the saved item so a journey can name it (Place copy in
 * World). Never throws: a refusal is words, and a lost response never claims nothing
 * was stored.
 */
export async function saveFormCopyToMyObjects(
	entity: SceneFormEntity,
	options: { readonly client?: FormLibraryClient } = {},
): Promise<
	| { readonly kind: 'saved'; readonly itemId: string; readonly name: string }
	| { readonly kind: 'refused'; readonly message: string }
> {
	const client = options.client ?? createFormLibraryClient({ apiOrigin: projectApiOrigin() ?? '' });
	try {
		const summary = await client.save(formLibraryPayloadFromEntity(entity));
		return { kind: 'saved', itemId: summary.id, name: summary.name };
	} catch (cause) {
		if (cause instanceof FormLibraryClientError) return { kind: 'refused', message: cause.message };
		return {
			kind: 'refused',
			message: 'The save could not be confirmed; refresh My Objects before retrying.',
		};
	}
}

export async function saveFormToMyObjects(
	entity: SceneFormEntity,
	options: { readonly client?: FormLibraryClient } = {},
): Promise<StageCardActionOutcome> {
	const client = options.client ?? createFormLibraryClient({ apiOrigin: projectApiOrigin() ?? '' });
	try {
		const summary = await client.save(formLibraryPayloadFromEntity(entity));
		return {
			kind: 'accepted',
			message: `Saved “${summary.name}” to My Objects. Find it in Library › My objects, in every project.`,
		};
	} catch (cause) {
		if (cause instanceof FormLibraryClientError) {
			// The server's refusal already names Remove for a full library; do not
			// repeat the instruction in a second sentence.
			return { kind: 'refused', message: cause.message };
		}
		// A lost response cannot tell whether the server stored the item before the
		// failure, so never claim nothing was saved.
		return {
			kind: 'refused',
			message: 'The save could not be confirmed; refresh My Objects before retrying.',
		};
	}
}
