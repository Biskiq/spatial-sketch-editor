/**
 * Save an assembly definition to My Objects.
 *
 * Save is outside authoring history: it reads the **accepted** assembly root and
 * its exact definition, writes the shared codec's canonical payload to the
 * owner's library and adds no history entry, no project revision and no dirty
 * flag. A pending part edit can never be saved.
 *
 * The item captures the authored definition revision only. Every part keeps its
 * catalogue Finish and native source, so there is no private image or transfer
 * closure to copy incompletely.
 */
import { projectApiOrigin } from '$lib/platform/api-origin';
import {
	objectDefinitionLibraryPayloadFromDefinition,
	type ObjectDefinitionLibraryItemSummary,
} from '@portfolio/project-model/library';
import { objectDefinitionOf } from '@portfolio/project-model/scene-planning';

import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import { stageEnvelope, stageScene } from '$lib/authoring/stage/stage-adapter-host';
import {
	ObjectDefinitionLibraryClientError,
	createObjectDefinitionLibraryClient,
	type ObjectDefinitionLibraryClient,
} from './object-definition-client';

export type ObjectDefinitionSaveEligibility =
	| { readonly kind: 'eligible'; readonly name: string; readonly partCount: number }
	| { readonly kind: 'ineligible'; readonly reason: string };

/** Whether this root may be saved, decided from the accepted reading only. */
export function objectDefinitionSaveEligibility(
	services: StageAdapterServices,
	rootId: string,
): ObjectDefinitionSaveEligibility {
	const snapshot = services.stage.snapshot();
	const root = stageScene(snapshot).entities.find((entity) => entity.id === rootId);
	if (root === undefined) {
		return { kind: 'ineligible', reason: 'That object is no longer in the project.' };
	}
	if (root.kind !== 'assembly') {
		return { kind: 'ineligible', reason: 'Only an assembly can be saved as a saved object.' };
	}
	const definition = objectDefinitionOf(stageEnvelope(snapshot), root)?.objectDefinition;
	if (definition === undefined) {
		return { kind: 'ineligible', reason: 'This object’s exact definition is unavailable.' };
	}
	return { kind: 'eligible', name: root.name, partCount: definition.components.length };
}

export type ObjectDefinitionSaveOutcome =
	| { readonly kind: 'saved'; readonly itemId: string; readonly name: string }
	| { readonly kind: 'refused'; readonly message: string };

/** Store one accepted definition, reporting the saved item. Never throws. */
export async function saveObjectDefinitionCopyToMyObjects(
	services: StageAdapterServices,
	rootId: string,
	options: { readonly client?: ObjectDefinitionLibraryClient } = {},
): Promise<ObjectDefinitionSaveOutcome> {
	const eligibility = objectDefinitionSaveEligibility(services, rootId);
	if (eligibility.kind === 'ineligible') {
		return { kind: 'refused', message: eligibility.reason };
	}
	const snapshot = services.stage.snapshot();
	const root = stageScene(snapshot).entities.find((entity) => entity.id === rootId);
	if (root?.kind !== 'assembly') {
		return { kind: 'refused', message: 'That object is no longer in the project.' };
	}
	const definition = objectDefinitionOf(stageEnvelope(snapshot), root)?.objectDefinition;
	if (definition === undefined) {
		return { kind: 'refused', message: 'This object’s exact definition is unavailable.' };
	}
	const client =
		options.client ??
		createObjectDefinitionLibraryClient({ apiOrigin: projectApiOrigin() ?? '' });
	try {
		const summary: ObjectDefinitionLibraryItemSummary = await client.save(
			objectDefinitionLibraryPayloadFromDefinition(definition, root.name),
		);
		return { kind: 'saved', itemId: summary.id, name: summary.name };
	} catch (cause) {
		if (cause instanceof ObjectDefinitionLibraryClientError) {
			return { kind: 'refused', message: cause.message };
		}
		return {
			kind: 'refused',
			message: 'The save could not be confirmed; refresh My Objects before retrying.',
		};
	}
}

/** The Card action's outcome: the same save, in the Card's own vocabulary. */
export async function saveObjectDefinitionToMyObjects(
	services: StageAdapterServices,
	rootId: string,
	options: { readonly client?: ObjectDefinitionLibraryClient } = {},
): Promise<
	| { readonly kind: 'accepted'; readonly message: string }
	| { readonly kind: 'refused'; readonly message: string }
> {
	const result = await saveObjectDefinitionCopyToMyObjects(services, rootId, options);
	return result.kind === 'saved'
		? {
				kind: 'accepted',
				message: `Saved “${result.name}” to My Objects. Find it in Library › My objects, in every project.`,
			}
		: { kind: 'refused', message: result.message };
}
