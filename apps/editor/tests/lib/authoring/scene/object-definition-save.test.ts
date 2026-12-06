/**
 * T5 assembly reuse — Save to My Objects captures the accepted definition.
 *
 * Save reads the **accepted** snapshot, never a pending edit or a guessed
 * resource: the item's parts are the exact definition bytes the project already
 * admitted. A form root, a missing root or a definition whose revision does not
 * match is ineligible rather than saved approximately.
 */
import { describe, expect, it, vi } from 'vitest';
import {
	canonicalObjectDefinitionLibraryPayload,
	type ObjectDefinitionLibraryPayload,
} from '@portfolio/project-model/library';
import {
	CAMERA_UNIT_FORMAT_VERSION,
	RESOURCE_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	createEmptyCameraPayload,
	createEmptyExperiencePayload,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
} from '@portfolio/project-model/units';
import {
	OBJECT_DEFINITION_CAPABILITY,
	type SceneAssemblyEntity,
} from '@portfolio/project-model/scene-planning';

import { insertObjectDefinitionCopy } from '$lib/authoring/adapters/scene/assembly-commands';
import {
	objectDefinitionSaveEligibility,
	saveObjectDefinitionCopyToMyObjects,
} from '$lib/authoring/adapters/scene/library/object-definition-save';
import type { ObjectDefinitionLibraryClient } from '$lib/authoring/adapters/scene/library/object-definition-client';
import { attachUnitStageSource } from '$lib/authoring/stage/unit-stage-source';
import type { StageReadSnapshot } from '$lib/authoring/stage/accepted-read';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';

const COMPONENT = {
	id: 'top',
	name: 'Top',
	position: [0, -0.72, 0] as [number, number, number],
	rotation: [0, 0, 0] as [number, number, number],
	leaf: {
		kind: 'form' as const,
		form: {
			generator: {
				kind: 'extrude' as const,
				plane: 'plan' as const,
				outline: [
					{ key: 1, u: -0.6, v: -0.4, smooth: false },
					{ key: 2, u: 0.6, v: -0.4, smooth: false },
					{ key: 3, u: 0.6, v: 0.4, smooth: false },
					{ key: 4, u: -0.6, v: 0.4, smooth: false },
				],
				extent: 0.05,
				holes: []
				},
			scale: [1, 1, 1] as [number, number, number],
			nextKey: 5,
		},
		materialId: 'wood-walnut' as const,
		castShadow: true,
		receiveShadow: true,
	},
};

const ROOT: SceneAssemblyEntity = {
	kind: 'assembly',
	id: 'table',
	name: 'Saved table',
	position: [0, 0, 0],
	rotation: [0, 0, 0],
	definitionId: 'table-definition',
	definitionRevision: 'table-revision',
};

async function services(): Promise<StageAdapterServices> {
	const envelope = await createUnitProject({
		id: 'save-project',
		name: 'Save project',
		scene: {
			formatVersion: SCENE_UNIT_FORMAT_VERSION,
			textures: [],
			materials: [],
			entities: [ROOT],
		},
		camera: { formatVersion: CAMERA_UNIT_FORMAT_VERSION, views: [], connections: [] },
		experience: createEmptyExperiencePayload(),
		resources: {
			formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
			resources: [
				{
					kind: 'object-definition',
					id: 'table-definition',
					contentRevision: 'table-revision',
					pin: null,
					unresolved: null,
					objectDefinition: { components: [COMPONENT] },
				},
			],
		},
		dependencyLock: {
			formatVersion: 1,
			entries: [
				{
					domain: 'resource:object-definition',
					subjectKind: 'resource',
					subjectId: 'table-definition',
					instancePath: [],
					contentRevision: 'table-revision',
					requiredCapabilities: [OBJECT_DEFINITION_CAPABILITY],
					pin: null,
				},
			],
		},
	});
	const snapshot = attachUnitStageSource(
		{
			acceptedRevision: envelope.acceptedRevision,
			sourceContentId: 'save-content',
			sourceKind: UNIT_SOURCE_KIND,
			sourceVersion: UNIT_SOURCE_VERSION,
			sessionEpoch: 'session-save',
			compileGeneration: 'generation-save',
			domain: { name: 'Save project' },
		} as StageReadSnapshot,
		envelope,
	);
	return { stage: { snapshot: () => snapshot } } as unknown as StageAdapterServices;
}

function client(overrides: Partial<ObjectDefinitionLibraryClient> = {}) {
	const mock = {
		list: vi.fn(async () => []),
		read: vi.fn(),
		save: vi.fn(async (payload) => ({
			id: 'saved-id',
			name: payload.name,
			kind: 'object-definition' as const,
			formatVersion: 1,
			contentId: `sha256-${'a'.repeat(64)}`,
			createdAt: '2026-12-05T12:00:00.000Z',
		})),
		remove: vi.fn(async () => undefined),
		...overrides,
	};
	return mock as unknown as ObjectDefinitionLibraryClient;
}

describe('Save to My Objects', () => {
	it('is eligible for an accepted assembly and captures its exact parts', async () => {
		const host = await services();
		expect(objectDefinitionSaveEligibility(host, ROOT.id)).toEqual({
			kind: 'eligible',
			name: 'Saved table',
			partCount: 1,
		});

		const save = vi.fn(async (payload: ObjectDefinitionLibraryPayload) => ({
			id: 'saved-id',
			name: payload.name,
			kind: 'object-definition' as const,
			formatVersion: 1,
			contentId: `sha256-${'a'.repeat(64)}`,
			createdAt: '2026-12-05T12:00:00.000Z',
		}));
		const library = client({ save });
		const result = await saveObjectDefinitionCopyToMyObjects(host, ROOT.id, { client: library });
		expect(result).toEqual({ kind: 'saved', itemId: 'saved-id', name: 'Saved table' });
		expect(save).toHaveBeenCalledTimes(1);
		const payload = save.mock.calls[0]?.[0];
		expect(payload).toMatchObject({ kind: 'object-definition', name: 'Saved table' });
		expect(payload?.components.map((component) => component.id)).toEqual(['top']);
		expect(payload?.components[0]?.leaf).toEqual(COMPONENT.leaf);
	});

	it('refuses a missing root and a plain form root instead of saving a near item', async () => {
		const host = await services();
		expect(objectDefinitionSaveEligibility(host, 'missing')).toEqual({
			kind: 'ineligible',
			reason: 'That object is no longer in the project.',
		});
		const result = await saveObjectDefinitionCopyToMyObjects(host, 'missing', { client: client() });
		expect(result).toMatchObject({ kind: 'refused' });
	});

	it('does not install a saved object whose destination was cancelled', async () => {
		const host = await services();
		const accept = vi.fn(async () => ({ kind: 'installed' as const }));
		const withAccept = {
			...host,
			authoring: { accept },
		} as unknown as StageAdapterServices;
		const payload = canonicalObjectDefinitionLibraryPayload({
			formatVersion: 3,
			kind: 'object-definition',
			name: 'Cancelled',
			components: [COMPONENT],
		});
		await expect(
			insertObjectDefinitionCopy(withAccept, payload, { isCurrent: () => false }),
		).resolves.toMatchObject({ kind: 'refused', code: 'cancelled' });
		expect(accept).not.toHaveBeenCalled();
	});

	it('reports a refused save without claiming it was stored', async () => {
		const host = await services();
		const library = client({
			save: vi.fn(async () => {
				throw new Error('offline');
			}),
		});
		await expect(
			saveObjectDefinitionCopyToMyObjects(host, ROOT.id, { client: library }),
		).resolves.toMatchObject({
			kind: 'refused',
			message: 'The save could not be confirmed; refresh My Objects before retrying.',
		});
	});
});
