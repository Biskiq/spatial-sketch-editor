/**
 * Save a group to My Objects, and the eligibility that gates it.
 *
 * Save is outside authoring history: it reads the **accepted** Scene and Layout,
 * extracts the one D8b template with the same `groupTemplateFromCluster` the
 * placement planner replays, and posts the shared codec's canonical payload. It
 * writes no revision, no history entry and no dirty flag, and it never mutates
 * the Scene.
 *
 * Eligibility is decided before the button is offered, in the approved words of
 * the D8s specimen (§9.4), because a disabled Save with its reason reads sooner
 * than a button that refuses after the click. A project Finish is never a
 * refusal: the template drops it under the §4.2 Finish rule and the Card
 * discloses that the copy uses each object's base material.
 */
import { env } from '$env/dynamic/public';
import {
	groupLibraryPayloadFromTemplate,
	type GroupLibraryItemSummary,
} from '@portfolio/project-model/library';
import {
	admittedModelContact,
	GROUP_TEMPLATE_MAX_MEMBERS,
	GROUP_TEMPLATE_MIN_MEMBERS,
	groupTemplateFromCluster,
	type GroupTemplate,
} from '@portfolio/project-model/scene-planning';

import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import { stageLayout, stageScene } from '$lib/authoring/stage/stage-adapter-host';
import {
	GroupLibraryClientError,
	createGroupLibraryClient,
	type GroupLibraryClient,
} from './group-client';

/** The disclosure a Finish-bearing group shows before it saves. */
export const GROUP_FINISH_DISCLOSURE =
	'Finishes stay in this project; the copy uses each object’s base material.';

export type GroupSaveEligibility =
	| {
			readonly kind: 'eligible';
			readonly template: GroupTemplate;
			/** At least one member carries a project Finish the copy will drop. */
			readonly hasFinish: boolean;
	  }
	| { readonly kind: 'ineligible'; readonly reason: string };

/**
 * The approved reason a member keeps the whole group out, or `null`.
 *
 * The four named cases are the specimen's words. Anything the template codec
 * refuses for another reason (a non-upright body, no support beneath the group)
 * falls back to the codec's own message so the creator still reads a sentence
 * about this group rather than a generic refusal.
 */
function memberRefusal(entity: ReturnType<typeof stageScene>['entities'][number]): string | null {
	if (entity.kind === 'artwork') return 'Artwork stays in this project';
	if (entity.kind === 'primitive' && entity.primitive === 'plane') {
		return 'Planes cannot be saved in a group';
	}
	if (entity.kind !== 'model') return null;
	// The D8a admission already answers both questions the specimen words split:
	// an asset the shipped registry does not pin is an imported model, and a
	// pinned model without an admitted definition (its recorded contact) cannot
	// be saved yet. An empty definition set is enough because a pinned catalogue
	// model is admitted by the registry, not by this project's resources.
	const admitted = admittedModelContact({
		assetId: entity.assetId,
		name: entity.name,
		definitions: new Map(),
	});
	if (admitted.kind !== 'rejected') return null;
	return admitted.code === 'unknown_asset'
		? 'Imported models stay in this project'
		: `${entity.name} cannot be saved yet`;
}

/**
 * Whether this group may be saved, and the template it would store.
 *
 * The extraction is the authority: a member the template cannot carry refuses
 * the group even when the named cases above do not explain it, and its message
 * is shown as-is.
 */
export function groupSaveEligibility(
	services: StageAdapterServices,
	clusterId: string,
): GroupSaveEligibility {
	const snapshot = services.stage.snapshot();
	return groupSaveEligibilityFromScene({
		scene: stageScene(snapshot),
		layout: stageLayout(snapshot),
		sourceContentId: snapshot.sourceContentId,
		clusterId,
	});
}

/** The same decision over an explicit accepted Scene and Layout. */
export function groupSaveEligibilityFromScene(input: {
	readonly scene: ReturnType<typeof stageScene>;
	readonly layout: ReturnType<typeof stageLayout>;
	readonly sourceContentId: string;
	readonly clusterId: string;
}): GroupSaveEligibility {
	const { scene, clusterId } = input;
	const cluster = (scene.clusters ?? []).find((candidate) => candidate.id === clusterId);
	if (cluster === undefined) {
		return { kind: 'ineligible', reason: 'That group is no longer in the project.' };
	}
	if (cluster.memberIds.length > GROUP_TEMPLATE_MAX_MEMBERS) {
		return { kind: 'ineligible', reason: 'Groups of more than 64 items cannot be saved.' };
	}
	if (cluster.memberIds.length < GROUP_TEMPLATE_MIN_MEMBERS) {
		return { kind: 'ineligible', reason: 'A group needs at least two items to be saved.' };
	}
	for (const memberId of cluster.memberIds) {
		const member = scene.entities.find((entity) => entity.id === memberId);
		if (member === undefined) {
			return { kind: 'ineligible', reason: 'A member of this group is no longer in the project.' };
		}
		const reason = memberRefusal(member);
		if (reason !== null) return { kind: 'ineligible', reason };
	}
	const extracted = groupTemplateFromCluster({
		scene,
		layout: input.layout,
		sourceContentId: input.sourceContentId,
		clusterId,
	});
	if (extracted.kind !== 'template') {
		return { kind: 'ineligible', reason: extracted.message };
	}
	const hasFinish = cluster.memberIds.some((memberId) => {
		const member = scene.entities.find((entity) => entity.id === memberId);
		return (
			member !== undefined &&
			'materialInstanceId' in member &&
			member.materialInstanceId !== undefined
		);
	});
	return { kind: 'eligible', template: extracted.template, hasFinish };
}

export type GroupSaveOutcome =
	| { readonly kind: 'saved'; readonly itemId: string; readonly name: string }
	| { readonly kind: 'refused'; readonly message: string };

/**
 * Store one accepted template, reporting the saved item.
 *
 * Never throws: a refusal is words, and a lost response never claims nothing was
 * stored. Nothing here writes the Scene, opens a lease or touches history — the
 * only call is the Library POST.
 */
export async function saveGroupTemplate(
	template: GroupTemplate,
	options: { readonly client?: GroupLibraryClient } = {},
): Promise<GroupSaveOutcome> {
	const client =
		options.client ?? createGroupLibraryClient({ apiOrigin: env.PUBLIC_API_ORIGIN ?? '' });
	try {
		const summary: GroupLibraryItemSummary = await client.save(
			groupLibraryPayloadFromTemplate(template),
		);
		return { kind: 'saved', itemId: summary.id, name: summary.name };
	} catch (cause) {
		if (cause instanceof GroupLibraryClientError) {
			return { kind: 'refused', message: cause.message };
		}
		return {
			kind: 'refused',
			message: 'The save could not be confirmed; refresh My Objects before retrying.',
		};
	}
}

/** Save one group of the accepted Scene, refusing in words when it cannot be. */
export async function saveGroupCopyToMyObjects(
	services: StageAdapterServices,
	clusterId: string,
	options: { readonly client?: GroupLibraryClient } = {},
): Promise<GroupSaveOutcome> {
	const eligibility = groupSaveEligibility(services, clusterId);
	if (eligibility.kind === 'ineligible') {
		return { kind: 'refused', message: eligibility.reason };
	}
	return saveGroupTemplate(eligibility.template, options);
}

/** The Card action's outcome: the same save, in the Card's own vocabulary. */
export async function saveGroupToMyObjects(
	services: StageAdapterServices,
	clusterId: string,
	options: { readonly client?: GroupLibraryClient } = {},
): Promise<{ readonly kind: string; readonly message?: string }> {
	const result = await saveGroupCopyToMyObjects(services, clusterId, options);
	return result.kind === 'saved'
		? {
				kind: 'accepted',
				message: `Saved “${result.name}” to My Objects. It is available in every project.`,
			}
		: { kind: 'refused', message: result.message };
}
