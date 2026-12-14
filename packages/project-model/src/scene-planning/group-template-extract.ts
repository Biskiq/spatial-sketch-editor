/**
 * T2 D8b/P7 — read-only group extraction.
 *
 * The accepted cluster's frame: the X/Z rigid pivot, the support beneath its
 * lowest point, and every member posed relative to that origin. A linked Glow is
 * converted here from the captured entity id to the emitter's member index, so
 * the template that leaves this module carries no project id. Nothing is
 * mutated, minted or written.
 */
import type { LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { sceneFormContactMinY } from '../form';
import type { SceneEntity, Vec3 } from '../scene';
import type { CameraFreeSceneDocument as SceneDocument } from '../units/types';
import {
	analyticalContactMinY,
	entityScale,
	floorTransformSupport,
	readContactMinY,
} from './operations/support';
import type { SceneOperationRefusal } from './operations/types';
import { refusal } from './operations/refusals';
import { rigidPivot } from '../scene-rigid';
import { resolveSceneSupportAtOrBelow } from './support';
import type { NormalizedPlacementDefinition } from './types';
import {
	admittedModelContact,
	canonicalGroupTemplate,
	GROUP_TEMPLATE_MAX_MEMBERS,
	GROUP_TEMPLATE_MIN_MEMBERS,
	GROUP_TEMPLATE_NAME_MAX_LENGTH,
	templateMemberOf,
	type GroupTemplate,
	type GroupTemplateMember,
} from './group-template';

export type GroupTemplateExtraction =
	| {
			readonly kind: 'template';
			readonly template: GroupTemplate;
			/** The frame origin each member's stored position is relative to. */
			readonly origin: Vec3;
			/** The admitted contact used per member; `null` for a light. */
			readonly contacts: readonly (number | null)[];
	  }
	| SceneOperationRefusal;

/**
 * Extract one accepted cluster as a template frame. Read-only: nothing is
 * mutated, minted or written. The origin X/Z is the rigid pivot; the origin Y is
 * the highest support at or below the group's lowest point, resolved there.
 */
export function groupTemplateFromCluster(input: {
	readonly scene: SceneDocument;
	readonly layout: LayoutDocumentFields;
	readonly sourceContentId: string;
	readonly clusterId: string;
	readonly definitions?: readonly NormalizedPlacementDefinition[];
}): GroupTemplateExtraction {
	const cluster = (input.scene.clusters ?? []).find(
		(candidate) => candidate.id === input.clusterId,
	);
	if (cluster === undefined) {
		return refusal(
			'missing-target',
			`No Scene cluster "${input.clusterId}" exists in the accepted source.`,
			[input.clusterId],
		);
	}
	const name = cluster.name.trim();
	if (name.length === 0 || name.length > GROUP_TEMPLATE_NAME_MAX_LENGTH) {
		return refusal(
			'invalid-template',
			`Group "${cluster.name}" has a name outside the template limit.`,
			[input.clusterId],
		);
	}
	if (cluster.memberIds.length < GROUP_TEMPLATE_MIN_MEMBERS) {
		return refusal(
			'invalid-template',
			`Group "${cluster.name}" has fewer than ${GROUP_TEMPLATE_MIN_MEMBERS} members.`,
			[input.clusterId],
		);
	}
	if (cluster.memberIds.length > GROUP_TEMPLATE_MAX_MEMBERS) {
		return refusal(
			'invalid-template',
			`Group "${cluster.name}" has more than ${GROUP_TEMPLATE_MAX_MEMBERS} members.`,
			[input.clusterId, 'group-too-large'],
		);
	}
	const definitions = new Map(
		(input.definitions ?? []).map((definition) => [definition.definitionKey, definition]),
	);
	const members: GroupTemplateMember[] = [];
	const contacts: (number | null)[] = [];
	const positions: Vec3[] = [];
	let lowest = Infinity;
	for (const memberId of cluster.memberIds) {
		const entity = input.scene.entities.find((candidate) => candidate.id === memberId);
		if (entity === undefined) {
			return refusal(
				'missing-target',
				`Group "${cluster.name}" names Scene entity "${memberId}", which does not exist.`,
				[input.clusterId, memberId],
			);
		}
		const contact = memberContact(entity, definitions);
		if (contact.kind === 'rejected') return contact;
		const member = templateMemberOf(entity);
		if (member === null) {
			return refusal(
				'ineligible-member',
				entity.kind === 'light'
					? `"${entity.name}" cannot be saved in a group: shaped fixtures stay in their project.`
					: `"${entity.name}" cannot be saved in a group: Artwork stays in its project.`,
				[memberId],
			);
		}
		// A linked Glow travels as the referent's member index. Saving a group
		// therefore requires the emitter to be one of its own members; a link that
		// points outside the group is refused rather than silently dropped.
		let travelling = member;
		if (entity.kind === 'model' && entity.fixtureGlow !== undefined) {
			const emitterIndex = cluster.memberIds.indexOf(entity.fixtureGlow.emitterId);
			if (emitterIndex < 0) {
				return refusal(
					'fixture_glow_cross_group',
					`"${entity.name}" links Glow emitter "${entity.fixtureGlow.emitterId}", which is not in this group.`,
					[memberId, entity.fixtureGlow.emitterId],
				);
			}
			travelling = {
				...member,
				fixtureGlowEmitterMemberIndex: emitterIndex,
			} as GroupTemplateMember;
		}
		// A form already carries its per-axis size in its source, and the contact
		// read below includes it, so only a whole-entity scale multiplies it.
		const base =
			contact.value === null
				? entity.position[1]
				: entity.position[1] + entityScale(entity) * contact.value;
		lowest = Math.min(lowest, base);
		members.push(travelling);
		contacts.push(contact.value);
		positions.push(entity.position);
	}
	if (!Number.isFinite(lowest)) {
		return refusal('invalid-value', 'A group needs finite member positions.', [cluster.id]);
	}
	const pivot = rigidPivot(positions);
	if (pivot === null) {
		return refusal('invalid-value', 'A group needs finite member positions.', [cluster.id]);
	}
	const support = resolveSceneSupportAtOrBelow({
		layout: input.layout,
		sourceContentId: input.sourceContentId,
		point: [pivot.x, pivot.z],
		ceiling: lowest,
	});
	if (support.kind === 'refused') {
		return refusal(
			support.code,
			`Group "${cluster.name}" has no support beneath it: ${support.message}`,
			support.candidates.map((candidate) => candidate.orderKey),
		);
	}
	const origin: Vec3 = [pivot.x, support.support.elevation, pivot.z];
	const framed = members.map((member): GroupTemplateMember => {
		const local: Vec3 = [
			member.position[0] - origin[0],
			member.position[1] - origin[1],
			member.position[2] - origin[2],
		];
		return templateMemberOf({ ...member, position: local } as GroupTemplateMember) ?? member;
	});
	return {
		kind: 'template',
		template: canonicalGroupTemplate({ name, members: framed }),
		origin,
		contacts,
	};
}

function memberContact(
	entity: SceneEntity,
	definitions: ReadonlyMap<string, NormalizedPlacementDefinition>,
): { readonly kind: 'contact'; readonly value: number | null } | SceneOperationRefusal {
	if (entity.kind === 'light') return { kind: 'contact', value: null };
	if (entity.kind === 'artwork') {
		return refusal(
			'ineligible-member',
			`"${entity.name}" cannot be saved in a group: Artwork stays in its project.`,
			[entity.id],
		);
	}
	const support = floorTransformSupport(entity);
	if (!support.supported) {
		return refusal(
			'ineligible-member',
			`"${entity.name}" cannot be saved in a group: ${support.message}`,
			[entity.id],
		);
	}
	if (entity.kind === 'model') {
		const admitted = admittedModelContact({
			assetId: entity.assetId,
			name: entity.name,
			definitions,
		});
		if (admitted.kind === 'rejected') {
			return refusal(
				'ineligible-member',
				`"${entity.name}" cannot be saved yet: ${admitted.message}`,
				[entity.id, ...admitted.diagnostics.map((diagnostic) => diagnostic.message)],
			);
		}
		return { kind: 'contact', value: admitted.value };
	}
	if (entity.kind === 'assembly') {
		return refusal('ineligible-member', 'Assembly library reuse is unavailable for this object.', [
			entity.id,
		]);
	}
	const analytical =
		entity.kind === 'form' ? sceneFormContactMinY(entity.form) : analyticalContactMinY(entity);
	if (analytical === null) {
		return refusal(
			'ineligible-member',
			`"${entity.name}" has no honest floor contact and cannot be saved in a group.`,
			[entity.id],
		);
	}
	const read = readContactMinY(entity, analytical);
	if (read.kind === 'rejected') {
		return refusal(
			'ineligible-member',
			`"${entity.name}" cannot be saved in a group: ${read.message}`,
			[entity.id],
		);
	}
	return { kind: 'contact', value: read.value };
}
