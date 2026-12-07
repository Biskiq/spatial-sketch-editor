import { describe, expect, it } from 'vitest';
import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
import type { SceneEntity, SceneFormEntity } from '@portfolio/project-model/scene';
import {
	OBJECT_DEFINITION_CAPABILITY,
	evaluateSceneForm,
	type ObjectComponent,
	type SceneAssemblyEntity,
} from '@portfolio/project-model/scene-planning';
import {
	RESOURCE_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	serializeProjectEnvelope,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';

import { createAdapter } from '$lib/authoring/adapters/scene.adapter';
import { revolveRevisionSession } from '$lib/authoring/adapters/scene/revolve-revision';
import { SCENE_REVOLVE_REVISION_TASK } from '$lib/authoring/adapters/scene/scene-task-ids';
import { addAssemblyPart, assemblyPartOf } from '$lib/authoring/adapters/scene/assembly-commands';
import { sceneEntityReference } from '$lib/authoring/adapters/scene/placement';
import {
	createStageAdapterServices,
	mountStageAdapter,
	type StageAdapterServices,
} from '$lib/authoring/stage/stage-adapter-host';
import { createStageAcceptanceHost } from '$lib/authoring/stage/host-acceptance';
import { createStageFacade, type StageFacade } from '$lib/authoring/stage/stage-facade';
import { createStageSession } from '$lib/authoring/stage/stage-session';
import { admitSource } from '$lib/authoring/stage/source-admission';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

const FORM_ID = 'socle-root';
const ASSEMBLY_ID = 'plinth-assembly';
const PART_ID = 'part-socle';
const DEFINITION_ID = 'def-plinth';
const DEFINITION_REVISION = 'sha256-def-plinth';

function socleFormSource(): SceneFormEntity['form'] {
	return {
		generator: {
			kind: 'revolve',
			axis: 'y',
			seam: 0,
			outline: [
				{ key: 1, u: 0, v: 0, smooth: false },
				{ key: 2, u: 0.24, v: 0, smooth: false },
				{ key: 3, u: 0.24, v: 0.06, smooth: false },
				{ key: 4, u: 0.17, v: 0.11, smooth: true },
				{ key: 5, u: 0.21, v: 0.18, smooth: true },
				{ key: 6, u: 0.15, v: 0.24, smooth: false },
				{ key: 7, u: 0, v: 0.24, smooth: false },
			],
		},
		scale: [1, 1, 1],
		nextKey: 8,
	};
}

async function makeRoomProject(
	entities: SceneEntity[],
	resources: ProjectEnvelope['units']['resources']['data']['resources'] = [],
	lockEntries: ProjectEnvelope['dependencyLock']['entries'] = [],
): Promise<ProjectEnvelope> {
	const baseline = createEmptyWallFirstLayoutDocument();
	const planned = planWallChain({
		baseline,
		points: [
			[0, 0],
			[7, 0],
			[7, 6],
			[0, 6],
		],
		close: true,
		capture: freshCapture(),
		levelId: baseline.levels[0]!.id,
	});
	if (planned.kind !== 'success') throw new Error('the room fixture was refused');
	return createUnitProject({
		id: 'proj-revolve',
		name: 'Revolve test',
		layout: planned.document,
		scene: {
			formatVersion: SCENE_UNIT_FORMAT_VERSION,
			textures: [],
			materials: [],
			entities,
		},
		resources: { formatVersion: RESOURCE_UNIT_FORMAT_VERSION, resources },
		dependencyLock: { formatVersion: 1, entries: lockEntries },
	});
}

async function mountWithProject(source: ProjectEnvelope): Promise<{
	facade: StageFacade;
	host: ReturnType<typeof createStageAcceptanceHost>;
	services: StageAdapterServices;
}> {
	const admitted = await admitSource(source, {
		sessionEpoch: 'session-revolve-revision',
		acceptedRevision: { projectId: source.id, revisionId: 'revision-boot' },
	});
	if (admitted.kind !== 'admitted') {
		throw new Error(`the revolve fixture was not admitted: ${JSON.stringify(admitted)}`);
	}
	const stageSession = createStageSession({ sessionEpoch: admitted.snapshot.sessionEpoch });
	stageSession.replace(admitted.snapshot);
	const facade = createStageFacade({ snapshot: admitted.snapshot, session: stageSession });
	facade.camera.evaluate({ left: 0, top: 0, width: 1200, height: 800, devicePixelRatio: 1 }, 1);
	facade.acquireInspection('exclusive');
	const host = createStageAcceptanceHost({
		facade,
		sessionEpoch: admitted.snapshot.sessionEpoch,
		baseline: {
			revision: admitted.snapshot.acceptedRevision,
			source,
			canonicalJson: admitted.snapshot.canonicalJson,
			sourceContentId: admitted.snapshot.sourceContentId,
		},
	});
	if (mountStageAdapter(facade, host, createAdapter).kind !== 'registered') {
		throw new Error('the Scene adapter did not mount');
	}
	await new Promise((resolve) => setTimeout(resolve, 0));
	return { facade, host, services: createStageAdapterServices(facade, host) };
}

describe('studio.revolve Stage authoring journey', () => {
	it('revises diameter and meridian on a revolved root form, refuses negative radius, and supports Undo/Redo', async () => {
		const socle: SceneFormEntity = {
			kind: 'form',
			id: FORM_ID,
			name: 'Study socle',
			position: [3, 0, 3],
			rotation: [0, 0, 0],
			form: socleFormSource(),
			materialId: 'wood-walnut',
			castShadow: true,
			receiveShadow: true,
		};
		const { facade, host } = await mountWithProject(await makeRoomProject([socle]));
		const rev = facade.snapshot().domain.unitRevisions.scene;
		facade.setSelection({
			ordered: [{ reference: sceneEntityReference(FORM_ID, rev) }],
			primary: sceneEntityReference(FORM_ID, rev),
		});
		facade.camera.evaluate({ left: 0, top: 0, width: 1200, height: 800, devicePixelRatio: 1 }, 10);
		await new Promise((resolve) => setTimeout(resolve, 5));

		const opened = facade.openContributedTask(SCENE_REVOLVE_REVISION_TASK, 'scene');
		if (opened.kind !== 'opened') throw new Error(`Revolve task refused: ${JSON.stringify(opened)}`);
		expect(opened.kind).toBe('opened');
		const session = revolveRevisionSession();
		expect(session).not.toBeNull();
		expect(session?.state()?.diameter).toBeCloseTo(0.48, 4);

		// Negative radius is refused before Apply.
		session?.setAnchor(0, { u: -0.05 });
		expect(session?.state()?.refusal).toContain('revolve-negative-radius');
		const refused = await session?.apply();
		expect(refused?.kind).toBe('refused');

		// Restore valid radius and revise diameter to 0.72 m.
		session?.setAnchor(0, { u: 0 });
		session?.setDiameter(0.72);
		expect(session?.state()?.refusal).toBeNull();
		const applied = await session?.apply();
		expect(applied?.kind).toBe('installed');

		const after = facade.snapshot().domain.scene.entities[0] as SceneFormEntity;
		expect(evaluateSceneForm(after.form).bounds.max[0]).toBeCloseTo(0.36, 4);

		// Undo restores original 0.48 m diameter (0.24 m radius).
		await host.undo();
		const undone = facade.snapshot().domain.scene.entities[0] as SceneFormEntity;
		expect(evaluateSceneForm(undone.form).bounds.max[0]).toBeCloseTo(0.24, 4);

		await host.redo();
		const redone = facade.snapshot().domain.scene.entities[0] as SceneFormEntity;
		expect(evaluateSceneForm(redone.form).bounds.max[0]).toBeCloseTo(0.36, 4);
	});

	it('adds and revises a revolved part inside a reusable assembly definition', async () => {
		const part: ObjectComponent = {
			id: PART_ID,
			name: 'Socle',
			position: [0, 0, 0],
			rotation: [0, 0, 0],
			leaf: {
				kind: 'form',
				form: socleFormSource(),
				materialId: 'wood-walnut',
				castShadow: true,
				receiveShadow: true,
			},
		};
		const assembly: SceneAssemblyEntity = {
			kind: 'assembly',
			id: ASSEMBLY_ID,
			name: 'Display plinth',
			position: [3, 0, 3],
			rotation: [0, 0, 0],
			definitionId: DEFINITION_ID,
			definitionRevision: DEFINITION_REVISION,
		};
		const project = await makeRoomProject(
			[assembly],
			[
				{
					kind: 'object-definition',
					id: DEFINITION_ID,
					contentRevision: DEFINITION_REVISION,
					pin: null,
					unresolved: null,
					objectDefinition: { components: [part] },
				},
			],
			[
				{
					domain: 'resource:object-definition',
					subjectKind: 'resource',
					subjectId: DEFINITION_ID,
					instancePath: [],
					contentRevision: DEFINITION_REVISION,
					requiredCapabilities: [OBJECT_DEFINITION_CAPABILITY],
					pin: null,
				},
			],
		);
		const { facade, services } = await mountWithProject(project);
		const rev = facade.snapshot().domain.unitRevisions.scene;
		const partRef = {
			...sceneEntityReference(ASSEMBLY_ID, rev),
			componentId: PART_ID,
		};
		facade.setSelection({
			ordered: [{ reference: partRef }],
			primary: partRef,
		});
		facade.camera.evaluate({ left: 0, top: 0, width: 1200, height: 800, devicePixelRatio: 1 }, 10);
		await new Promise((resolve) => setTimeout(resolve, 5));

		const opened = facade.openContributedTask(SCENE_REVOLVE_REVISION_TASK, 'scene');
		if (opened.kind !== 'opened') throw new Error(`Revolve task refused: ${JSON.stringify(opened)}`);
		expect(opened.kind).toBe('opened');
		const session = revolveRevisionSession();
		session?.setAnchor(1, { u: 0.3 });
		const applied = await session?.apply();
		expect(applied?.kind).toBe('installed');

		const updatedPart = assemblyPartOf(facade.snapshot(), ASSEMBLY_ID, PART_ID);
		expect(updatedPart?.kind).toBe('literal');
		if (updatedPart?.kind === 'literal') {
			expect(updatedPart.part.leaf.form.generator.outline[1]?.u).toBe(0.3);
		}

		// Also add a second turned part to the assembly.
		const added = await addAssemblyPart(services, ASSEMBLY_ID, 'revolve');
		expect(added.kind).toBe('installed');
	});
});
