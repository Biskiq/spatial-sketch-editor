// @vitest-environment node
/**
 * T2.D8f — one placement source armed at a time.
 *
 * The group-copy binding claims the pointer before the Place session, so an arm
 * left behind by another surface wins the next floor click. The browser pass
 * found it live: arm a saved group, choose the Box shape, click the floor, and
 * the group was inserted. These pin the replacement at the one place every
 * primitive choice passes through.
 */
import { describe, expect, it, vi } from 'vitest';
import {
	canonicalGroupLibraryPayload,
	groupLibraryTemplate,
	type GroupLibraryPayload,
} from '@portfolio/project-model/library';

import {
	armGroupCopy,
	peekArmedGroupCopy,
} from '$lib/authoring/adapters/scene/group-copy-arm';
import { choosePrimitive } from '$lib/authoring/adapters/scene/import/definitions';

const PROJECT_ID = 'project-arm';
const OTHER_PROJECT_ID = 'project-other-arm';

function payload(name = 'Saved arrangement'): GroupLibraryPayload {
	return canonicalGroupLibraryPayload({
		formatVersion: 1,
		kind: 'group',
		name,
		members: [
			{
				kind: 'primitive',
				primitive: 'box',
				name: 'Box',
				dimensions: { width: 1, height: 1, depth: 1 },
				materialId: 'plaster-warm',
				castShadow: true,
				receiveShadow: true,
				position: [-0.5, 0, 0],
				rotation: [0, 0, 0],
				scale: 1,
			},
			{
				kind: 'primitive',
				primitive: 'box',
				name: 'Box',
				dimensions: { width: 1, height: 1, depth: 1 },
				materialId: 'plaster-warm',
				castShadow: true,
				receiveShadow: true,
				position: [0.5, 0, 0],
				rotation: [0, 0, 0],
				scale: 1,
			},
		],
	});
}

function armSavedGroup(projectId: string, name = 'Saved arrangement'): void {
	const saved = payload(name);
	armGroupCopy(projectId, {
		template: groupLibraryTemplate(saved),
		name: saved.name,
		origin: 'support',
	});
}

describe('choosing a primitive replaces an armed saved group', () => {
	it('clears this project’s group arm and keeps the primitive choice', () => {
		armSavedGroup(PROJECT_ID);
		expect(peekArmedGroupCopy(PROJECT_ID)).not.toBeNull();

		const session = { setPlacePrimitive: vi.fn() };
		choosePrimitive(PROJECT_ID, session, 'sphere');

		expect(session.setPlacePrimitive).toHaveBeenCalledWith('sphere');
		expect(peekArmedGroupCopy(PROJECT_ID)).toBeNull();
	});

	it('leaves another project’s arm alone', () => {
		armSavedGroup(PROJECT_ID);
		armSavedGroup(OTHER_PROJECT_ID, 'Other arrangement');

		choosePrimitive(PROJECT_ID, null, 'box');

		expect(peekArmedGroupCopy(PROJECT_ID)).toBeNull();
		expect(peekArmedGroupCopy(OTHER_PROJECT_ID)?.name).toBe('Other arrangement');
	});
});
