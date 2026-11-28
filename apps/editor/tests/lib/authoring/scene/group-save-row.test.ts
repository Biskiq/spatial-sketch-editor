// @vitest-environment jsdom
/**
 * T2.D8f — the group Card's Save row.
 *
 * The row offers Save in its own place above the foot, states the first reason
 * when the group cannot be saved, and discloses the Finish drop before a
 * Finish-bearing group writes. These pin the two behaviours the gate depends on:
 *
 * - an ineligible group disables Save and shows the reason in the specimen's
 *   words, and an eligible one enables it;
 * - the decision is re-asked whenever the accepted revision changes, so a group
 *   whose members changed never keeps a stale verdict.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount } from 'svelte';

import type { CameraFreeSceneDocument } from '@portfolio/project-model/units';
import type { StageReadSnapshot } from '$lib/authoring/stage/accepted-read';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';

import { groupedSceneFixture } from '../../../../../../packages/project-model/tests/__fixtures__/grouped-scene';
import { bootProject } from '../../../kit';
import GroupSaveRow from '$lib/authoring/adapters/scene/library/GroupSaveRow.svelte';

const PROJECT_ID = 'project:save-row';
const fixture = groupedSceneFixture();

let cleanup: (() => void) | undefined;

afterEach(() => {
	cleanup?.();
	cleanup = undefined;
	document.body.replaceChildren();
});

/**
 * The fixture scene with one Artwork added to the order group.
 *
 * A new artwork, never the still-life one: an entity belongs to one cluster, and
 * reusing it would be a membership the codec rightly refuses.
 */
function withArtworkMember(): CameraFreeSceneDocument {
	const scene = fixture.scene as unknown as CameraFreeSceneDocument;
	const template = scene.entities.find((entity) => entity.kind === 'artwork');
	if (template === undefined || template.kind !== 'artwork') throw new Error('fixture drift');
	const artwork = { ...template, id: 'order-artwork', name: 'Order artwork' };
	return {
		...scene,
		entities: [...scene.entities, artwork],
		clusters: (scene.clusters ?? []).map((cluster) =>
			cluster.id === fixture.orderClusterId
				? { ...cluster, memberIds: [...cluster.memberIds, artwork.id] }
				: cluster,
		),
	};
}

function servicesOf(snapshot: () => StageReadSnapshot): StageAdapterServices & {
	fireAdaptersChanged: () => void;
} {
	const listeners = new Set<() => void>();
	return {
		stage: {
			snapshot,
			onAdaptersChanged(listener: () => void) {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		},
		fireAdaptersChanged() {
			for (const listener of listeners) listener();
		},
	} as unknown as StageAdapterServices & { fireAdaptersChanged: () => void };
}

async function mountRow(
	services: ReturnType<typeof servicesOf>,
): Promise<HTMLElement> {
	const target = document.createElement('div');
	document.body.append(target);
	const component = mount(GroupSaveRow, {
		target,
		props: { services, clusterId: fixture.orderClusterId },
	});
	cleanup = () => {
		void unmount(component);
	};
	await tick();
	return target;
}

function saveButton(target: HTMLElement): HTMLButtonElement {
	return target.querySelector<HTMLButtonElement>('[data-group-save-button]')!;
}

describe('group Card Save row', () => {
	it('offers Save for an eligible group', async () => {
		const { snapshot } = await bootProject({
			id: PROJECT_ID,
			scene: fixture.scene as unknown as CameraFreeSceneDocument,
			layout: fixture.layout,
		});
		const target = await mountRow(servicesOf(() => snapshot));
		expect(saveButton(target).disabled).toBe(false);
		expect(saveButton(target).textContent).toContain('Save to My Objects');
		expect(target.querySelector('[data-group-save-reason]')).toBeNull();
	});

	it('disables Save and states the first reason in the approved words', async () => {
		const { snapshot } = await bootProject({
			id: PROJECT_ID,
			scene: withArtworkMember(),
			layout: fixture.layout,
		});
		const target = await mountRow(servicesOf(() => snapshot));
		expect(saveButton(target).disabled).toBe(true);
		expect(target.querySelector('[data-group-save-reason]')?.textContent).toBe(
			'Artwork stays in this project',
		);
	});

	it('re-asks when the accepted revision changes', async () => {
		const blocked = await bootProject({
			id: PROJECT_ID,
			scene: withArtworkMember(),
			layout: fixture.layout,
			revisionId: 'revision-with-artwork',
		});
		const eligible = await bootProject({
			id: PROJECT_ID,
			scene: fixture.scene as unknown as CameraFreeSceneDocument,
			layout: fixture.layout,
			revisionId: 'revision-without-artwork',
		});
		let current = blocked.snapshot;
		const services = servicesOf(() => current);
		const target = await mountRow(services);
		expect(saveButton(target).disabled).toBe(true);

		// The group changed under the same Card: the row must not keep the old verdict.
		current = eligible.snapshot;
		services.fireAdaptersChanged();
		await tick();

		expect(saveButton(target).disabled).toBe(false);
		expect(target.querySelector('[data-group-save-reason]')).toBeNull();
	});

	it('re-asks in the other direction too', async () => {
		const eligible = await bootProject({
			id: PROJECT_ID,
			scene: fixture.scene as unknown as CameraFreeSceneDocument,
			layout: fixture.layout,
			revisionId: 'revision-eligible',
		});
		const blocked = await bootProject({
			id: PROJECT_ID,
			scene: withArtworkMember(),
			layout: fixture.layout,
			revisionId: 'revision-blocked',
		});
		let current = eligible.snapshot;
		const services = servicesOf(() => current);
		const target = await mountRow(services);
		expect(saveButton(target).disabled).toBe(false);

		current = blocked.snapshot;
		services.fireAdaptersChanged();
		await tick();

		expect(saveButton(target).disabled).toBe(true);
		expect(target.querySelector('[data-group-save-reason]')?.textContent).toBe(
			'Artwork stays in this project',
		);
	});
});
