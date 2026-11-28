/**
 * T2.D8f — saving a group to My Objects.
 *
 * Save reads the accepted Scene and posts the shared codec's canonical payload.
 * These pin what a creator depends on:
 *
 * - the four named refusals speak the specimen's words, before the click;
 * - a group the template cannot carry refuses in the codec's own sentence;
 * - an eligible group saves its members under the cluster's name;
 * - a Finish-bearing group is reported so the Card can disclose the drop;
 * - Save writes no Scene revision, history entry or lease.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SceneEntity } from '@portfolio/project-model/scene';
import type { GroupTemplate } from '@portfolio/project-model/scene-planning';

import { groupedSceneFixture } from '../../../../../../packages/project-model/tests/__fixtures__/grouped-scene';
import {
	groupSaveEligibilityFromScene,
	saveGroupTemplate,
	type GroupSaveEligibility,
} from '$lib/authoring/adapters/scene/library/group-save';
import type { GroupLibraryClient } from '$lib/authoring/adapters/scene/library/group-client';

type Scene = Parameters<typeof groupSaveEligibilityFromScene>[0]['scene'];
type Layout = Parameters<typeof groupSaveEligibilityFromScene>[0]['layout'];

const fixture = groupedSceneFixture();
const scene = fixture.scene as unknown as Scene;
const layout = fixture.layout as unknown as Layout;

function decide(overrides: {
	scene?: Scene;
	clusterId?: string;
} = {}): GroupSaveEligibility {
	return groupSaveEligibilityFromScene({
		scene: overrides.scene ?? scene,
		layout,
		sourceContentId: 'content-1',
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

function eligible(): Extract<GroupSaveEligibility, { kind: 'eligible' }> {
	const result = decide();
	if (result.kind !== 'eligible') throw new Error(`expected eligible, got ${result.reason}`);
	return result;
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
			formatVersion: 1,
			contentId: `sha256-${'c'.repeat(64)}`,
			createdAt: '2026-11-28T12:00:00.000Z',
		})),
		remove: vi.fn(async () => undefined),
		...overrides,
	} as GroupLibraryClient & { save: ReturnType<typeof vi.fn> };
}

describe('group Save eligibility', () => {
	it('admits a group of two placed primitives', () => {
		const result = eligible();
		expect(result.template.members).toHaveLength(2);
		expect(result.hasFinish).toBe(false);
	});

	it('keeps Artwork in this project', () => {
		const result = decide({ clusterId: fixture.stillLifeClusterId });
		expect(result).toEqual({ kind: 'ineligible', reason: 'Artwork stays in this project' });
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
		const result = decide({ scene: withMember(plane) });
		expect(result).toEqual({ kind: 'ineligible', reason: 'Planes cannot be saved in a group' });
	});

	it('keeps an imported model in this project', () => {
		const result = decide({
			scene: withMember(modelEntity('creator-asset-not-shipped', 'Imported chair')),
		});
		expect(result).toEqual({ kind: 'ineligible', reason: 'Imported models stay in this project' });
	});

	it('says a pinned model with no admitted contact cannot be saved yet', () => {
		// A shipped catalogue model without an admitted definition has no recorded
		// contact, which is a "yet", not a "never".
		const result = decide({ scene: withMember(modelEntity('paris-salon-chair', 'Salon chair')) });
		expect(result).toEqual({ kind: 'ineligible', reason: 'Salon chair cannot be saved yet' });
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
		const result = decide({ scene: withMember(withFinish) });
		expect(result.kind).toBe('eligible');
		if (result.kind === 'eligible') expect(result.hasFinish).toBe(true);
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
		const template = eligible().template;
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
		const outcome = await saveGroupTemplate(eligible().template, { client: mock });
		expect(outcome.kind).toBe('refused');
		if (outcome.kind === 'refused') {
			expect(outcome.message).toContain('could not be confirmed');
		}
	});

	it('stores the same members a placement replays', async () => {
		const mock = client();
		const template: GroupTemplate = eligible().template;
		await saveGroupTemplate(template, { client: mock });
		const payload = mock.save.mock.calls[0]?.[0] as { members: readonly { kind: string }[] };
		expect(payload.members.map((member) => member.kind)).toEqual(
			template.members.map((member) => member.kind),
		);
	});
});
