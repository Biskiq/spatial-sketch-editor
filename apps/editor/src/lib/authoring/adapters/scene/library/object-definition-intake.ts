/**
 * One saved assembly handed in by a journey (Open editable copy).
 *
 * The item is looked up in the owner's list, read through the verified client
 * and inserted through the one `place-object-definition-copy` planner. The copy
 * is ordinary Scene source: a refusal writes nothing and the saved item stays in
 * My Objects to try again. This module is lazily imported by the Place
 * instrument, so a World that never opens a saved object pays none of it.
 */
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import { projectApiOrigin } from '$lib/platform/api-origin';

/** Insert one item at the datum and answer the words to show. Never throws. */
export async function openObjectDefinitionCopyIntake(
	services: StageAdapterServices,
	itemId: string,
	isCurrent: () => boolean = () => true,
): Promise<string> {
	try {
		const [{ createObjectDefinitionLibraryClient }, { insertObjectDefinitionCopy }] =
			await Promise.all([import('./object-definition-client'), import('../assembly-commands')]);
		const client = createObjectDefinitionLibraryClient({ apiOrigin: projectApiOrigin() ?? '' });
		const listed = (await client.list()).find((item) => item.id === itemId);
		if (listed === undefined) return 'That saved object is no longer in My Objects.';
		const { payload } = await client.read(listed);
		// The read is a network await: the creator may have switched projects while
		// it was in flight. Never insert into the successor.
		if (!isCurrent()) {
			return 'The Stage changed before the saved object could be inserted. Choose it again from My Objects.';
		}
		const outcome = await insertObjectDefinitionCopy(services, payload, { isCurrent });
		return outcome.kind === 'refused'
			? (outcome.message ?? 'The saved object was refused.')
			: `Opened an editable copy of “${payload.name}” at the datum.`;
	} catch (cause) {
		return describeCopyIntakeFailure(cause);
	}
}

/** The one wording for a failed read or insert, shared with the form path. */
export function describeCopyIntakeFailure(
	cause: unknown,
	fallback = 'The saved object could not be opened. Check your connection and try again from My Objects.',
): string {
	return cause instanceof Error && cause.message !== ''
		? `The saved object could not be opened: ${cause.message}`
		: fallback;
}
