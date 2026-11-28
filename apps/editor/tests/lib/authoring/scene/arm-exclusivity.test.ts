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
	groupCopyArmGeneration,
	peekArmedGroupCopy,
	peekArmedGroupCopyId,
} from '$lib/authoring/adapters/scene/group-copy-arm';
import { choosePrimitive } from '$lib/authoring/adapters/scene/import/definitions';
import {
	catalogueArmStillCurrent,
	retireCompetingArms,
} from '$lib/authoring/adapters/scene/placement-source';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';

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

/** A Stage with no evaluated reading: the stored arms are still retired. */
const stage = {
	stage: { evaluation: () => null, snapshot: () => ({}) },
} as unknown as StageAdapterServices;

describe('a catalogue read is superseded by a newer saved-group read', () => {
	it('refuses to arm while that group read is still pending', () => {
		// The catalogue request captures the generation it starts under.
		const generation = groupCopyArmGeneration(PROJECT_ID);
		// The creator picks a saved group: the choice retires the other arms at the
		// click, and its own read has not landed, so nothing is armed yet. Asking
		// whether a group is armed would answer "no" and let the model take the
		// pointer back.
		retireCompetingArms(stage, PROJECT_ID);
		expect(peekArmedGroupCopy(PROJECT_ID)).toBeNull();
		expect(catalogueArmStillCurrent(PROJECT_ID, generation)).toBe(false);
	});

	it('arms when nothing was chosen while the read was loading', () => {
		const generation = groupCopyArmGeneration(OTHER_PROJECT_ID);
		expect(catalogueArmStillCurrent(OTHER_PROJECT_ID, generation)).toBe(true);
	});
});

describe('an arm is an identity, and a choice is a generation', () => {
	it('gives every arm its own identity and a clear none', () => {
		const saved = payload();
		const copy = {
			template: groupLibraryTemplate(saved),
			name: saved.name,
			origin: 'support' as const,
		};
		const first = armGroupCopy(PROJECT_ID, copy);
		const second = armGroupCopy(PROJECT_ID, copy);

		expect(first).not.toBeNull();
		expect(second).not.toBeNull();
		expect(second).not.toBe(first);
		expect(peekArmedGroupCopyId(PROJECT_ID)).toBe(second);
		expect(armGroupCopy(PROJECT_ID, null)).toBeNull();
		expect(peekArmedGroupCopy(PROJECT_ID)).toBeNull();
	});

	it('advances the generation when a competing source is chosen', () => {
		armSavedGroup(PROJECT_ID);
		const armed = groupCopyArmGeneration(PROJECT_ID);

		choosePrimitive(PROJECT_ID, { setPlacePrimitive: vi.fn() }, 'box');

		expect(groupCopyArmGeneration(PROJECT_ID)).toBeGreaterThan(armed);
	});
});
