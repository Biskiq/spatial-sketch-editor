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
 * than a button that refuses after the click. The decision is synchronous and
 * cheap: the four named refusals and the size limits. The extraction itself is
 * the authority and runs at Save time, because a catalogue model's definition
 * (its admitted contact) is resolved asynchronously from the same catalogue the
 * planner reads.
 *
 * A project Finish is never a refusal: the template drops it under the §4.2
 * Finish rule and the Card discloses that the copy uses each object's base
 * material.
 */
import { projectApiOrigin } from '$lib/platform/api-origin';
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
	type NormalizedPlacementDefinition,
} from '@portfolio/project-model/scene-planning';
import type { CameraFreeSceneDocument } from '@portfolio/project-model/units';

import {
	admittedPlacementDefinitions,
	catalogueModelContactMinY,
	modelDefinitionKey,
} from '$lib/authoring/scene/object-definition-policy';
import { curatedFixtureContactMinY } from '$lib/authoring/scene/fixture-definitions';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import { stageLayout, stageScene } from '$lib/authoring/stage/stage-adapter-host';
import { creatorDefinitions } from '../import/definitions';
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
			/** At least one member carries a project Finish the copy will drop. */
			readonly hasFinish: boolean;
	  }
	| { readonly kind: 'ineligible'; readonly reason: string };

type SceneEntity = CameraFreeSceneDocument['entities'][number];

/**
 * The approved reason a member keeps the whole group out, or `null`.
 *
 * The four named cases are the specimen's words. A model the shipped registry
 * does not pin is an import; a pinned model is admitted by its catalogue record,
 * so the catalogue's own contact decides whether it can be saved *yet*.
 */
function memberRefusal(entity: SceneEntity): string | null {
	if (entity.kind === 'artwork') return 'Artwork stays in this project';
	if (entity.kind === 'primitive' && entity.primitive === 'plane') {
		return 'Planes cannot be saved in a group';
	}
	if (entity.kind !== 'model') return null;
	const pinned = admittedModelContact({
		assetId: entity.assetId,
		name: entity.name,
		definitions: new Map(),
	});
	if (pinned.kind === 'rejected' && pinned.code === 'unknown_asset') {
		return 'Imported models stay in this project';
	}
	// A catalogue model whose contact is missing or unverified would refuse the
	// extraction, so the Card says so instead of offering a Save that cannot land.
	// A qualified fixture records its contact for `place-group-copy` only, so it
	// saves as a member without ever being offered as a standalone floor model.
	if (
		catalogueModelContactMinY(entity.assetId) === null &&
		curatedFixtureContactMinY(entity.assetId) === null
	) {
		return `${entity.name} cannot be saved yet`;
	}
	return null;
}

function clusterOf(scene: CameraFreeSceneDocument, clusterId: string) {
	return (scene.clusters ?? []).find((candidate) => candidate.id === clusterId) ?? null;
}

/**
 * Whether this group may be saved, in the specimen's words.
 *
 * Synchronous on purpose: the Card asks this on every accepted revision change.
 * The extraction runs at Save time with the catalogue definitions it needs.
 */
export function groupSaveEligibilityFromScene(input: {
	readonly scene: CameraFreeSceneDocument;
	readonly clusterId: string;
}): GroupSaveEligibility {
	const { scene, clusterId } = input;
	const cluster = clusterOf(scene, clusterId);
	if (cluster === null) {
		return { kind: 'ineligible', reason: 'That group is no longer in the project.' };
	}
	if (cluster.memberIds.length > GROUP_TEMPLATE_MAX_MEMBERS) {
		return { kind: 'ineligible', reason: 'Groups of more than 64 items cannot be saved.' };
	}
	if (cluster.memberIds.length < GROUP_TEMPLATE_MIN_MEMBERS) {
		return { kind: 'ineligible', reason: 'A group needs at least two items to be saved.' };
	}
	let hasFinish = false;
	for (const memberId of cluster.memberIds) {
		const member = scene.entities.find((entity) => entity.id === memberId);
		if (member === undefined) {
			return { kind: 'ineligible', reason: 'A member of this group is no longer in the project.' };
		}
		const reason = memberRefusal(member);
		if (reason !== null) return { kind: 'ineligible', reason };
		if ('materialInstanceId' in member && member.materialInstanceId !== undefined) {
			hasFinish = true;
		}
	}
	return { kind: 'eligible', hasFinish };
}

/** The same decision over the accepted Stage snapshot. */
export function groupSaveEligibility(
	services: StageAdapterServices,
	clusterId: string,
): GroupSaveEligibility {
	return groupSaveEligibilityFromScene({
		scene: stageScene(services.stage.snapshot()),
		clusterId,
	});
}

/**
 * The definitions the extraction needs for this group's model members.
 *
 * A catalogue model's definition is the same one `place-object` admits: its
 * verified contact and footprint, resolved from the catalogue the planner reads.
 * A creator model is refused by eligibility before this point.
 */
async function groupMemberDefinitions(
	scene: CameraFreeSceneDocument,
	clusterId: string,
): Promise<readonly NormalizedPlacementDefinition[]> {
	const cluster = clusterOf(scene, clusterId);
	if (cluster === null) return [];
	const assetIds = new Set<string>();
	for (const memberId of cluster.memberIds) {
		const member = scene.entities.find((entity) => entity.id === memberId);
		if (member?.kind === 'model') assetIds.add(member.assetId);
	}
	// The same admission the adapter primes its planners with, so a definition a
	// placement would accept is a definition Save can extract — and a fixture
	// D8c.2 admits is saveable and insertable through one list, not a second copy
	// of its contact metadata.
	const admitted = new Map(
		(await admittedPlacementDefinitions()).map((definition) => [
			definition.definitionKey,
			definition,
		]),
	);
	const resolved = [...assetIds].flatMap((assetId) => {
		const definition = admitted.get(modelDefinitionKey(assetId));
		return definition === undefined ? [] : [definition];
	});
	return [...resolved, ...creatorDefinitions()];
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
		options.client ?? createGroupLibraryClient({ apiOrigin: projectApiOrigin() ?? '' });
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

/**
 * Save one group of the accepted Scene.
 *
 * Eligibility speaks first; then the extraction — with this group's catalogue
 * definitions — is the authority on what a copy would contain. A refusal from
 * either is words, never a partial write.
 */
export async function saveGroupCopyToMyObjects(
	services: StageAdapterServices,
	clusterId: string,
	options: { readonly client?: GroupLibraryClient } = {},
): Promise<GroupSaveOutcome> {
	const snapshot = services.stage.snapshot();
	const scene = stageScene(snapshot);
	const eligibility = groupSaveEligibilityFromScene({ scene, clusterId });
	if (eligibility.kind === 'ineligible') {
		return { kind: 'refused', message: eligibility.reason };
	}
	const extracted = groupTemplateFromCluster({
		scene,
		layout: stageLayout(snapshot),
		sourceContentId: snapshot.sourceContentId,
		clusterId,
		definitions: await groupMemberDefinitions(scene, clusterId),
	});
	if (extracted.kind !== 'template') {
		return { kind: 'refused', message: extracted.message };
	}
	return saveGroupTemplate(extracted.template, options);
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
				message: `Saved “${result.name}” to My Objects. Find it in Library › My objects, in every project.`,
			}
		: { kind: 'refused', message: result.message };
}
