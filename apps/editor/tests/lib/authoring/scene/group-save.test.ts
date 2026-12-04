/**
 * T2.D8f — saving a group to My Objects.
 *
 * Save reads the accepted Scene and posts the shared codec's canonical payload.
 * These pin what a creator depends on:
 *
 * - the four named refusals speak the specimen's words, before the click;
 * - a catalogue model is admitted by its own record, so a chair group saves;
 * - a pinned model with no admitted contact cannot be saved yet;
 * - a Finish-bearing group is reported so the Card can disclose the drop;
 * - Save writes no Scene revision, history entry or lease.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SceneEntity } from '@portfolio/project-model/scene';
import { groupTemplateFromCluster, type GroupTemplate } from '@portfolio/project-model/scene-planning';

import { groupedSceneFixture } from '../../../../../../packages/project-model/tests/__fixtures__/grouped-scene';
import { pendingVerificationDefinitionKeys } from '$lib/authoring/scene/object-definition-policy';
import {
	groupSaveEligibilityFromScene,
	saveGroupTemplate,
	type GroupSaveEligibility,
} from '$lib/authoring/adapters/scene/library/group-save';
import type { GroupLibraryClient } from '$lib/authoring/adapters/scene/library/group-client';

type Scene = Parameters<typeof groupSaveEligibilityFromScene>[0]['scene'];

const fixture = groupedSceneFixture();
const scene = fixture.scene as unknown as Scene;

function decide(overrides: { scene?: Scene; clusterId?: string } = {}): GroupSaveEligibility {
	return groupSaveEligibilityFromScene({
		scene: overrides.scene ?? scene,
		clusterId: overrides.clusterId ?? fixture.orderClusterId,
	});
}

/** The fixture scene with one extra entity appended to the order group. */
function withMember(entity: SceneEntity): Scene {
	const source = fixture.scene as unknown as Scene;
	return {
		...source,
		entities: [...source.entities, entity],
		clusters: (source.clusters ?? []).map((cluster) =>
			cluster.id === fixture.orderClusterId
				? { ...cluster, memberIds: [...cluster.memberIds, entity.id] }
				: cluster,
		),
	};
}

function modelEntity(assetId: string, name: string): SceneEntity {
	return {
		kind: 'model',
		id: 'order-model',
		name,
		assetId,
		fallback: 'chair',
		position: [0, 0, 0],
		rotation: [0, 0, 0],
		scale: 1,
	};
}

/** The order group's template, extracted exactly as Save extracts it. */
function orderTemplate(): GroupTemplate {
	const extracted = groupTemplateFromCluster({
		scene,
		layout: fixture.layout as never,
		sourceContentId: 'content-1',
		clusterId: fixture.orderClusterId,
	});
	if (extracted.kind !== 'template') throw new Error(`fixture drift: ${extracted.message}`);
	return extracted.template;
}

function client(overrides: Partial<GroupLibraryClient> = {}): GroupLibraryClient & {
	save: ReturnType<typeof vi.fn>;
} {
	return {
		list: vi.fn(async () => []),
		read: vi.fn(async () => {
			throw new Error('save must not read');
		}),
		save: vi.fn(async (payload: { name: string }) => ({
			id: '33333333-3333-4333-8333-333333333333',
			name: payload.name,
			kind: 'group' as const,
			formatVersion: 2,
			contentId: `sha256-${'c'.repeat(64)}`,
			createdAt: '2026-11-28T12:00:00.000Z',
		})),
		remove: vi.fn(async () => undefined),
		...overrides,
	} as GroupLibraryClient & { save: ReturnType<typeof vi.fn> };
}

describe('group Save eligibility', () => {
	it('admits a group of two placed primitives', () => {
		expect(decide()).toEqual({ kind: 'eligible', hasFinish: false });
	});

	it('keeps Artwork in this project', () => {
		expect(decide({ clusterId: fixture.stillLifeClusterId })).toEqual({
			kind: 'ineligible',
			reason: 'Artwork stays in this project',
		});
	});

	it('refuses a plane member in the approved words', () => {
		const plane: SceneEntity = {
			kind: 'primitive',
			primitive: 'plane',
			id: 'order-plane',
			name: 'Floor plane',
			dimensions: { width: 2, height: 2 },
			materialId: 'plaster-warm',
			castShadow: false,
			receiveShadow: true,
			position: [0, 0, 0],
			rotation: [0, 0, 0],
			scale: 1,
		};
		expect(decide({ scene: withMember(plane) })).toEqual({
			kind: 'ineligible',
			reason: 'Planes cannot be saved in a group',
		});
	});

	it('keeps an imported model in this project', () => {
		expect(decide({ scene: withMember(modelEntity('creator-asset-not-shipped', 'Imported chair')) })).toEqual(
			{ kind: 'ineligible', reason: 'Imported models stay in this project' },
		);
	});

	it('admits the shipped salon chair by its own catalogue record', () => {
		expect(decide({ scene: withMember(modelEntity('paris-salon-chair', 'Salon chair')) })).toEqual({
			kind: 'eligible',
			hasFinish: false,
		});
	});

	it('admits a qualified ceiling fixture as a group member', () => {
		// D8c.2 records a fixture's contact for `place-group-copy` only: a pendant
		// group saves, and the fixture is still never a standalone floor model.
		expect(
			decide({
				scene: withMember(modelEntity('fixture-hanging-industrial', 'Hanging Industrial Lamp')),
			}),
		).toEqual({ kind: 'eligible', hasFinish: false });
	});

	it('says a pinned model with no admitted contact cannot be saved yet', () => {
		// A catalogue model held back for unverified contact is still pinned, but
		// its record cannot admit a definition, which is a "yet", not a "never".
		const heldBack = pendingVerificationDefinitionKeys()[0];
		if (heldBack === undefined) return;
		const assetId = heldBack.replace(/^model:/, '');
		expect(decide({ scene: withMember(modelEntity(assetId, 'Unverified chair')) })).toEqual({
			kind: 'ineligible',
			reason: 'Unverified chair cannot be saved yet',
		});
	});

	it('reports a Finish-bearing member so the Card can disclose the drop', () => {
		const form = (fixture.scene as unknown as Scene).entities.find(
			(entity) => entity.kind === 'form',
		);
		if (form === undefined || form.kind !== 'form') throw new Error('fixture drift');
		const withFinish = {
			...form,
			id: 'order-form',
			name: 'Finished plinth',
			materialInstanceId: 'finish-1',
		} as SceneEntity;
		expect(decide({ scene: withMember(withFinish) })).toEqual({ kind: 'eligible', hasFinish: true });
	});

	it('refuses a group that is no longer accepted', () => {
		expect(decide({ clusterId: 'cluster-gone' })).toEqual({
			kind: 'ineligible',
			reason: 'That group is no longer in the project.',
		});
	});
});

describe('group Save', () => {
	it('posts the accepted template under the cluster name and writes nothing else', async () => {
		const mock = client();
		const template = orderTemplate();
		const outcome = await saveGroupTemplate(template, { client: mock });

		expect(mock.save).toHaveBeenCalledTimes(1);
		const payload = mock.save.mock.calls[0]?.[0] as {
			kind: string;
			name: string;
			members: readonly unknown[];
		};
		expect(payload.kind).toBe('group');
		expect(payload.name).toBe(template.name);
		expect(payload.members).toHaveLength(2);
		expect(outcome).toEqual({
			kind: 'saved',
			itemId: '33333333-3333-4333-8333-333333333333',
			name: template.name,
		});
	});

	it('reports a lost response as words rather than throwing', async () => {
		const mock = client({
			save: vi.fn(async () => {
				throw new Error('socket closed');
			}),
		});
		const outcome = await saveGroupTemplate(orderTemplate(), { client: mock });
		expect(outcome.kind).toBe('refused');
		if (outcome.kind === 'refused') {
			expect(outcome.message).toContain('could not be confirmed');
		}
	});

	it('stores the same members a placement replays', async () => {
		const mock = client();
		const template = orderTemplate();
		await saveGroupTemplate(template, { client: mock });
		const payload = mock.save.mock.calls[0]?.[0] as { members: readonly { kind: string }[] };
		expect(payload.members.map((member) => member.kind)).toEqual(
			template.members.map((member) => member.kind),
		);
	});
});
