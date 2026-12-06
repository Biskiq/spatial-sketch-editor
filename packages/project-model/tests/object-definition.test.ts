import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import { describe, expect, it } from 'vitest';
import type { AcceptedSnapshot, AuthoringIntent } from '@portfolio/project-model/f4';
import { createUnitPlannerRegistry } from '@portfolio/project-model/f4/unit-acceptance';
import { resolveReference } from '@portfolio/project-model/references';
import {
	createObjectDefinitionCopyPlanner,
	createObjectDefinitionPlanner,
	createScenePlanners,
	EDIT_OBJECT_DEFINITION,
	objectDefinitionOf,
	objectDefinitionBounds,
	PLACE_OBJECT_DEFINITION_COPY,
	planGroupDuplicate,
	planGroupTransform,
	type ObjectComponent,
} from '@portfolio/project-model/scene-planning';
import type { SceneDocument, SceneFormEntity } from '@portfolio/project-model/scene';
import { objectDefinitionLibraryPayloadFromDefinition } from '@portfolio/project-model/library';
import {
	CAMERA_UNIT_FORMAT_VERSION,
	EXPERIENCE_UNIT_FORMAT_VERSION,
	RESOURCE_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	createProjectEnvelope,
	createUnitAcceptanceAdapter,
	createUnitAcceptancePreparation,
	prepareUnitRuntime,
	serializeProjectEnvelope,
	validateProjectEnvelope,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import { createUnitReadContext } from '../src/references/unit-resolution';
import { UNIT_SOURCE_KIND, UNIT_SOURCE_VERSION } from '../src/units/source';
import { reference } from '../src/units/planning/shared';

const initial: SceneFormEntity = {
	kind: 'form',
	id: 'table',
	name: 'Table',
	position: [1, 0, 2],
	rotation: [0, 0.3, 0],
	materialId: 'wood-walnut',
	castShadow: true,
	receiveShadow: true,
	form: {
		generator: {
			kind: 'extrude',
			plane: 'plan',
			extent: 0.05,
			holes: [],
			outline: [
				{ key: 1, u: -0.6, v: -0.4, smooth: false },
				{ key: 2, u: 0.6, v: -0.4, smooth: false },
				{ key: 3, u: 0.6, v: 0.4, smooth: false },
				{ key: 4, u: -0.6, v: 0.4, smooth: false },
			],
		},
		scale: [1, 1, 1],
		nextKey: 5,
	},
};

async function setup({
	layout = createEmptyWallFirstLayoutDocument(),
	entities = [initial],
	clusters,
	projectId = 'table-project',
}: Partial<Pick<SceneDocument, 'entities' | 'clusters'>> & {
	layout?: ReturnType<typeof createEmptyWallFirstLayoutDocument>;
	projectId?: string;
} = {}) {
	const source = await createProjectEnvelope({
		id: projectId,
		name: 'Assembly witness',
		acceptedRevision: { projectId, revisionId: 'opening' },
		dependencyLock: { formatVersion: 1, entries: [] },
		layout: { unitId: 'layout', data: layout },
		scene: {
			unitId: 'scene',
			data: {
				formatVersion: SCENE_UNIT_FORMAT_VERSION,
				textures: [],
				materials: [],
				entities,
				...(clusters === undefined ? {} : { clusters }),
			},
		},
		camera: {
			unitId: 'camera',
			data: { formatVersion: CAMERA_UNIT_FORMAT_VERSION, views: [], connections: [] },
		},
		experience: {
			unitId: 'experience',
			data: { formatVersion: EXPERIENCE_UNIT_FORMAT_VERSION, experiences: [] },
		},
		resources: {
			unitId: 'resources',
			data: { formatVersion: RESOURCE_UNIT_FORMAT_VERSION, resources: [] },
		},
	});
	const acceptance = createUnitAcceptanceAdapter({ compound: true, resourceStaging: true });
	const registry = createUnitPlannerRegistry<ProjectEnvelope>({ resourceStaging: true });
	for (const planner of [
		...createScenePlanners(),
		createObjectDefinitionPlanner(),
		createObjectDefinitionCopyPlanner(),
	]) {
		expect(registry.register(planner)).toMatchObject({ kind: 'registered' });
	}
	const preparation = createUnitAcceptancePreparation({ registry });
	let sequence = 0;
	let current = source;
	let sourceContentId = 'opening-content';
	async function apply(
		payload: AuthoringIntent['payload'],
		ids: AuthoringIntent['allocatedIds'] = [],
		componentId: string | null = null,
		kind = EDIT_OBJECT_DEFINITION,
		targets: AuthoringIntent['targets'] | null = null,
		targetEntityId = initial.id,
	) {
		sequence += 1;
		const acceptedRevision = { projectId: source.id, revisionId: `rev-${sequence}` };
		const snapshot: AcceptedSnapshot<ProjectEnvelope> = {
			acceptedRevision,
			sourceContentId,
			sourceKind: UNIT_SOURCE_KIND,
			sourceVersion: UNIT_SOURCE_VERSION,
			domain: { identity: { acceptedRevision, sourceContentId }, source: current },
		};
		const target = reference(
			'scene',
			'entity',
			targetEntityId,
			[],
			current.units.scene.header.contentRevision,
		);
		const prepared = preparation.prepare(snapshot, {
			version: 1,
			kind,
			operationId: `operation-${sequence}`,
			expectedRevision: acceptedRevision,
			targets: targets ?? [{ ...target, componentId }],
			payload,
			capturedInputs: [],
			allocatedIds:
				kind === EDIT_OBJECT_DEFINITION
					? [{ kind: 'object-definition-revision', id: `definition-rev-${sequence}` }, ...ids]
					: ids,
		});
		if (prepared.kind !== 'prepared') return prepared;
		const admitted = await acceptance.admit(prepared.candidate.source, []);
		expect(admitted, JSON.stringify(admitted)).toMatchObject({ kind: 'admitted' });
		if (admitted.kind !== 'admitted') throw new Error('Candidate admission failed');
		current = admitted.source;
		sourceContentId = admitted.sourceContentId;
		return admitted;
	}
	return { source, apply, current: () => current };
}

function definition(source: ProjectEnvelope) {
	const root = source.units.scene.data.entities.find((entity) => entity.id === initial.id);
	if (root?.kind !== 'assembly') throw new Error('Expected assembly root');
	const definition = objectDefinitionOf(source, root)?.objectDefinition;
	if (definition === undefined) throw new Error('Expected exact object definition');
	return { root, definition };
}

function id(kind: string, id: string) {
	return { kind, id };
}

const promotion = [id('object-definition', 'table-definition'), id('object-component', 'top')];

function part(id: string, name: string, x: number, z: number): ObjectComponent {
	return {
		id,
		name,
		position: [x, -0.72, z],
		rotation: [0, 0, 0],
		leaf: {
			kind: 'form',
			form: { ...initial.form, scale: [0.05, 14.4, 0.075] },
			materialId: initial.materialId,
			castShadow: true,
			receiveShadow: true,
		},
	};
}

describe('local object definitions', () => {
	it('requires Ungroup before promoting a group member and preserves the accepted source', async () => {
		const other = { ...initial, id: 'bench', name: 'Bench' };
		const host = await setup({
			entities: [initial, other],
			clusters: [{ id: 'furniture', name: 'Furniture', memberIds: [initial.id, other.id] }],
		});
		const before = host.current();
		expect(await host.apply({ action: 'promote' }, promotion)).toMatchObject({
			kind: 'refused',
			code: 'planner-rejected',
			reason: 'already-grouped',
			message: 'Ungroup this form before making it an assembly.',
		});
		expect(host.current()).toBe(before);
	});

	it('refuses legacy group motion and copying for an assembly with captured contact', async () => {
		const host = await setup();
		await host.apply({ action: 'promote' }, promotion);
		const source = host.current();
		const { root, definition: table } = definition(source);
		const neighbor = { ...initial, id: 'neighbor' };
		const clusterId = 'mixed-group';
		const context = {
			layout: source.units.layout.data,
			scene: {
				...source.units.scene.data,
				entities: [root, neighbor],
				clusters: [{ id: clusterId, name: 'Mixed group', memberIds: [root.id, neighbor.id] }],
			},
			sourceContentId: source.units.scene.header.contentRevision,
		};
		const contacts = [
			{ entityId: root.id, contactMinY: objectDefinitionBounds(table).min[1] },
			{ entityId: neighbor.id, contactMinY: 0 },
		];
		const expected = { kind: 'rejected', code: 'unsupported-transform' };
		expect(
			planGroupTransform({ context, clusterId, contacts, motion: { kind: 'turn', yaw: 0.3 } }),
		).toMatchObject(expected);
		expect(
			planGroupDuplicate({
				context,
				clusterId,
				contacts,
				newClusterId: 'copied-group',
				copies: [root, neighbor].map(({ id }) => ({ sourceEntityId: id, entityId: `${id}-copy` })),
				wallMounted: true,
			}),
		).toMatchObject(expected);
	});

	it.each([
		{ pivotY: 3.5, offsetY: -3.5, supportY: 0 },
		{ pivotY: 1, offsetY: 2, supportY: 3 },
	])(
		'duplicates on the $supportY m level using contact with pivot at $pivotY m',
		async ({ pivotY, offsetY, supportY }) => {
			const layout = createEmptyWallFirstLayoutDocument();
			layout.levels.push({ id: 'gallery', name: 'Gallery', elevation: 3 });
			for (const level of layout.levels) {
				layout.regions.push({
					id: `slab-${level.id}`,
					levelId: level.id,
					name: `${level.name} slab`,
					role: 'floor',
					footprint: {
						kind: 'polygon',
						points: [
							[0.5, 0.5],
							[5, 0.5],
							[5, 4],
							[0.5, 4],
						],
					},
					elevation: 0,
					thickness: 0.2,
					form: { kind: 'flat' },
					intendedGaps: [],
				});
			}
			const host = await setup({ layout, entities: [{ ...initial, position: [1, pivotY, 2] }] });
			expect(await host.apply({ action: 'promote' }, promotion)).toMatchObject({
				kind: 'admitted',
			});
			const part = {
				...definition(host.current()).definition.components[0]!,
				position: [0, offsetY, 0] as [number, number, number],
			};
			expect(await host.apply({ action: 'revise', component: part }, [], part.id)).toMatchObject({
				kind: 'admitted',
			});
			const original = definition(host.current());
			expect(pivotY + objectDefinitionBounds(original.definition).min[1]).toBeCloseTo(supportY);
			expect(
				await host.apply({ action: 'duplicate-object' }, [
					id('scene-entity', 'copy'),
					id('object-definition', 'copy-definition'),
					id('object-component', 'copy-top'),
				]),
			).toMatchObject({ kind: 'admitted' });
			const source = host.current();
			const copy = source.units.scene.data.entities.find((entity) => entity.id === 'copy');
			expect(copy).toMatchObject({ kind: 'assembly', position: [1.5, pivotY, 2.5] });
			if (copy?.kind !== 'assembly') throw new Error('Expected a detached assembly copy');
			const detached = objectDefinitionOf(source, copy)?.objectDefinition;
			expect(detached?.components).toEqual([{ ...part, id: 'copy-top' }]);
			expect(copy.position[1] + objectDefinitionBounds(detached!).min[1]).toBeCloseTo(supportY);
			expect(definition(source)).toEqual(original);
		},
	);

	it('promotes in place and round-trips a table with independently revised parts and exact closure', async () => {
		const host = await setup();
		expect(await host.apply({ action: 'promote' }, promotion)).toMatchObject({ kind: 'admitted' });
		const first = definition(host.current());
		expect(first.root).toMatchObject({
			id: initial.id,
			position: initial.position,
			rotation: initial.rotation,
		});
		expect(first.definition.components[0]).toMatchObject({
			id: 'top',
			position: [0, 0, 0],
			rotation: [0, 0, 0],
			leaf: { form: initial.form },
		});
		expect(await host.apply({ action: 'remove' }, [], 'top')).toMatchObject({
			kind: 'refused',
			message: expect.stringContaining('Delete object'),
		});
		const components = [
			part('apron', 'Apron', 0, 0),
			part('front-left', 'Front left', -0.5, 0.3),
			part('front-right', 'Front right', 0.5, 0.3),
			part('back-left', 'Back left', -0.5, -0.3),
			part('back-right', 'Back right', 0.5, -0.3),
		];
		for (const component of components) {
			expect(
				await host.apply({ action: 'add', component }, [id('object-component', component.id)]),
			).toMatchObject({ kind: 'admitted' });
		}
		const table = host.current();
		const leg = { ...components[1]!, rotation: [0.15, 0.3, -0.1] };
		expect(await host.apply({ action: 'revise', component: leg }, [], leg.id)).toMatchObject({
			kind: 'admitted',
		});
		const top = first.definition.components[0]!;
		const editedTop = {
			...top,
			leaf: {
				...top.leaf,
				form: { ...top.leaf.form, generator: { ...top.leaf.form.generator, extent: 0.08 } },
			},
		};
		expect(await host.apply({ action: 'revise', component: editedTop }, [], top.id)).toMatchObject({
			kind: 'admitted',
		});
		expect(definition(host.current()).root.position).toEqual(initial.position);
		const frame = {
			entityId: initial.id,
			frame: { origin: [0, 0, 0], yaw: 0 },
			frameReference: { version: 1, kind: 'project-world' },
		};
		const worldXZ = [initial.position[0], initial.position[2]];
		expect(
			await host.apply({ ...frame, worldXZ, contactMinY: 0 }, [], null, 'place-on-floor'),
		).toMatchObject({ kind: 'admitted' });
		const grounded = definition(host.current());
		expect(
			grounded.root.position[1] + objectDefinitionBounds(grounded.definition).min[1],
		).toBeCloseTo(0);
		expect(
			await host.apply({ ...frame, worldXZ: [3, 4], contactMinY: 0 }, [], null, 'move-horizontal'),
		).toMatchObject({ kind: 'admitted' });
		expect(await host.apply({ ...frame, yaw: 0.9 }, [], null, 'set-yaw')).toMatchObject({
			kind: 'admitted',
		});
		const edited = host.current();
		expect(definition(edited).root.rotation[1]).toBeCloseTo(0.9);
		expect(definition(edited).root.position).toEqual([3, grounded.root.position[1], 4]);
		expect(definition(edited).definition.components).toEqual([
			editedTop,
			components[0],
			leg,
			...components.slice(2),
		]);
		expect(objectDefinitionBounds(definition(edited).definition).min[1]).toBeLessThan(-0.72);
		for (const domain of ['layout', 'camera', 'experience'] as const)
			expect(edited.units[domain]).toEqual(host.source.units[domain]);
		expect(edited.name).toBe(host.source.name);
		expect(edited.units.resources.data.resources).toHaveLength(1);
		expect(edited.dependencyLock.entries).toHaveLength(1);
		expect(definition(table).definition.components).toEqual([top, ...components]);
		const reopened = JSON.parse(serializeProjectEnvelope(edited));
		expect(prepareUnitRuntime(reopened)).toMatchObject({
			kind: 'ready',
			runtimeScene: { objectDefinitions: new Map([[initial.id, definition(edited).definition]]) },
		});
		for (const [domain, previous] of [
			['scene', SCENE_UNIT_FORMAT_VERSION - 1],
			['resources', RESOURCE_UNIT_FORMAT_VERSION - 1],
		] as const) {
			const older = structuredClone(reopened);
			older.units[domain].header.formatVersion = previous;
			older.units[domain].data.formatVersion = previous;
			const result = validateProjectEnvelope(older);
			expect(result).toMatchObject({
				success: false,
				issues: expect.arrayContaining([
					expect.objectContaining({ code: 'unsupported_format_version' }),
				]),
			});
		}
		reopened.dependencyLock.entries = [];
		expect(validateProjectEnvelope(reopened)).toMatchObject({
			success: false,
			issues: [{ code: 'invalid-definition-lock' }],
		});
	});

	it('retires parts by identity, detaches duplicates and prunes only unused locks', async () => {
		const host = await setup();
		await host.apply({ action: 'promote' }, promotion);
		const old = part('original-leg', 'Leg', 0, 0);
		await host.apply({ action: 'add', component: old }, [id('object-component', old.id)]);
		expect(await host.apply({ action: 'remove' }, [], old.id)).toMatchObject({ kind: 'admitted' });
		const replacement = { ...old, id: 'replacement-leg' };
		await host.apply({ action: 'add', component: replacement }, [
			id('object-component', replacement.id),
		]);
		const current = host.current();
		const ctx = createUnitReadContext({
			envelope: current,
			acceptedRevision: current.acceptedRevision,
			sourceContentId: 'table-edit',
			sessionEpoch: 'test',
		});
		const target = reference(
			'scene',
			'entity',
			initial.id,
			[],
			current.units.scene.header.contentRevision,
		);
		expect(resolveReference({ ...target, componentId: old.id }, ctx)).toMatchObject({
			kind: 'failed',
			code: 'missing',
		});
		expect(resolveReference({ ...target, componentId: replacement.id }, ctx)).toMatchObject({
			kind: 'resolved',
		});
		expect(
			await host.apply({ action: 'duplicate-object' }, [
				id('scene-entity', 'copy'),
				id('object-definition', 'copy-definition'),
				id('object-component', 'copy-top'),
				id('object-component', 'copy-leg'),
			]),
		).toMatchObject({ kind: 'admitted' });
		expect(host.current().units.resources.data.resources).toHaveLength(2);
		expect(await host.apply({ entityId: initial.id }, [], null, 'delete-one')).toMatchObject({
			kind: 'admitted',
		});
		expect(host.current().units.resources.data.resources.map((entry) => entry.id)).toEqual([
			'copy-definition',
		]);
		expect(host.current().dependencyLock.entries.map((entry) => entry.subjectId)).toEqual([
			'copy-definition',
		]);
	});

describe('saved object definition copies', () => {
	function item(host: Awaited<ReturnType<typeof setup>>) {
		const { definition: saved } = definition(host.current());
		return objectDefinitionLibraryPayloadFromDefinition(saved, 'Saved table');
	}

	function remap(host: Awaited<ReturnType<typeof setup>>, prefix: string) {
		return definition(host.current()).definition.components.map((component, index) => ({
			from: component.id,
			to: `${prefix}-${index}`,
		}));
	}

	function copyPayload(
		host: Awaited<ReturnType<typeof setup>>,
		prefix: string,
		overrides: Record<string, unknown> = {},
		saved = item(host),
	) {
		const { definition: definitionNow } = definition(host.current());
		return {
			kind: PLACE_OBJECT_DEFINITION_COPY,
			item: saved,
			name: 'Table copy',
			worldXZ: [0, 0],
			yaw: 0,
			contactMinY: objectDefinitionBounds(definitionNow).min[1],
			componentRemap: remap(host, prefix),
			...overrides,
		};
	}

	function copyIds(prefix: string) {
		return [
			id('scene-entity', prefix),
			id('object-definition', `${prefix}-definition`),
			id('object-definition-revision', `${prefix}-revision`),
		];
	}

	it('installs a detached root, definition and exact lock in one result', async () => {
		const host = await setup();
		await host.apply({ action: 'promote' }, promotion);
		const before = definition(host.current()).definition;
		expect(
			await host.apply(copyPayload(host, 'copy-a'), copyIds('copy-a'), null, PLACE_OBJECT_DEFINITION_COPY, []),
		).toMatchObject({ kind: 'admitted' });
		const current = host.current();
		const roots = current.units.scene.data.entities.filter((entity) => entity.kind === 'assembly');
		expect(roots).toHaveLength(2);
		const copy = roots.find((root) => root.id === 'copy-a');
		expect(copy).toMatchObject({
			kind: 'assembly',
			name: 'Table copy',
			position: [0, 0, 0],
			rotation: [0, 0, 0],
			definitionId: 'copy-a-definition',
			definitionRevision: 'copy-a-revision',
		});
		const definitions = current.units.resources.data.resources.filter(
			(resource) => resource.kind === 'object-definition',
		);
		expect(definitions).toHaveLength(2);
		const copied = definitions.find((resource) => resource.id === 'copy-a-definition');
		expect(copied?.contentRevision).toBe('copy-a-revision');
		expect(copied?.objectDefinition?.components.map((component) => component.id)).toEqual(
			before.components.map((_, index) => `copy-a-${index}`),
		);
		// Same source body, independently identified: names and poses survive.
		expect(copied?.objectDefinition?.components.map(({ name, position, rotation }) => ({ name, position, rotation }))).toEqual(
			before.components.map(({ name, position, rotation }) => ({ name, position, rotation })),
		);
		expect(current.dependencyLock.entries).toHaveLength(2);
		expect(current.dependencyLock.entries.map((entry) => entry.subjectId).sort()).toEqual([
			'copy-a-definition',
			'table-definition',
		]);
	});

	it('re-identifies every part on each insert, so two copies share no mutable definition', async () => {
		const host = await setup();
		await host.apply({ action: 'promote' }, promotion);
		await host.apply(copyPayload(host, 'a'), copyIds('a'), null, PLACE_OBJECT_DEFINITION_COPY, []);
		await host.apply(copyPayload(host, 'b'), copyIds('b'), null, PLACE_OBJECT_DEFINITION_COPY, []);
		const definitions = host
			.current()
			.units.resources.data.resources.filter((resource) => resource.kind === 'object-definition');
		expect(definitions.map((resource) => resource.id)).toEqual([
			'table-definition',
			'a-definition',
			'b-definition',
		]);
		const ids = definitions.flatMap(
			(resource) => resource.objectDefinition?.components.map((component) => component.id) ?? [],
		);
		expect(new Set(ids).size).toBe(ids.length);
		expect(host.current().dependencyLock.entries).toHaveLength(3);

		// Revising one copy is a new revision of that definition only; the other
		// copy's source bytes and lock revision stay untouched.
		const bBefore = structuredClone(
			definitions.find((resource) => resource.id === 'b-definition')?.objectDefinition,
		);
		const aPart = definition(host.current()).definition.components[0]!;
		const revised = {
			...aPart,
			id: 'a-0',
			name: 'Revised top',
		};
		expect(
			await host.apply({ action: 'revise', component: revised }, [], revised.id, EDIT_OBJECT_DEFINITION, null, 'a'),
		).toMatchObject({ kind: 'admitted' });
		const after = host
			.current()
			.units.resources.data.resources.filter((resource) => resource.kind === 'object-definition');
		expect(
			after.find((resource) => resource.id === 'a-definition')?.objectDefinition?.components[0]
				?.name,
		).toBe('Revised top');
		expect(after.find((resource) => resource.id === 'b-definition')?.objectDefinition).toEqual(
			bBefore,
		);
		expect(after.find((resource) => resource.id === 'b-definition')?.contentRevision).toBe(
			'b-revision',
		);
	});

	it('refuses a captured contact that no longer matches, writing nothing', async () => {
		const host = await setup();
		await host.apply({ action: 'promote' }, promotion);
		const before = host.current();
		expect(
			await host.apply(
				copyPayload(host, 'copy', { contactMinY: 0.5 }),
				copyIds('copy'),
				null,
				PLACE_OBJECT_DEFINITION_COPY,
				[],
			),
		).toMatchObject({ kind: 'refused', code: 'planner-rejected', reason: 'contact-mismatch' });
		expect(host.current()).toBe(before);
	});

	it('makes two independent copies in two projects from one saved payload', async () => {
		const first = await setup({ projectId: 'first-project' });
		const second = await setup({ projectId: 'second-project' });
		await first.apply({ action: 'promote' }, promotion);
		await second.apply({ action: 'promote' }, promotion);
		const saved = item(first);
		expect(item(second)).toEqual(saved);
		expect(first.current().acceptedRevision.projectId).toBe('first-project');
		expect(second.current().acceptedRevision.projectId).toBe('second-project');
		expect(
			await first.apply(
				copyPayload(first, 'first', {}, saved),
				copyIds('first'),
				null,
				PLACE_OBJECT_DEFINITION_COPY,
				[],
			),
		).toMatchObject({ kind: 'admitted' });
		expect(
			await second.apply(
				copyPayload(second, 'second', {}, saved),
				copyIds('second'),
				null,
				PLACE_OBJECT_DEFINITION_COPY,
				[],
			),
		).toMatchObject({ kind: 'admitted' });
		const idsOf = (host: Awaited<ReturnType<typeof setup>>, prefix: string) =>
			host
				.current()
				.units.resources.data.resources.find((resource) => resource.id === `${prefix}-definition`)
				?.objectDefinition?.components.map((component) => component.id);
		expect(idsOf(first, 'first')).toEqual(['first-0']);
		expect(idsOf(second, 'second')).toEqual(['second-0']);
		// Each project keeps its own exact lock and one definition revision.
		expect(first.current().dependencyLock.entries.map((entry) => entry.subjectId).sort()).toEqual([
			'first-definition',
			'table-definition',
		]);
		expect(second.current().dependencyLock.entries.map((entry) => entry.subjectId).sort()).toEqual([
			'second-definition',
			'table-definition',
		]);
		// The same saved bytes are two independent project resources: neither
		// project shares the other's definition id, revision or lock.
		const firstDefinition = first
			.current()
			.units.resources.data.resources.find((resource) => resource.id === 'first-definition');
		const secondDefinition = second
			.current()
			.units.resources.data.resources.find((resource) => resource.id === 'second-definition');
		expect(firstDefinition?.contentRevision).toBe('first-revision');
		expect(secondDefinition?.contentRevision).toBe('second-revision');
		const expectedFirst = {
			components: saved.components.map((component, index) => ({
				...component,
				id: `first-${index}`,
			})),
		};
		const expectedSecond = {
			components: saved.components.map((component, index) => ({
				...component,
				id: `second-${index}`,
			})),
		};
		expect(firstDefinition?.objectDefinition).toEqual(expectedFirst);
		expect(secondDefinition?.objectDefinition).toEqual(expectedSecond);

		// Revising the first project's copy persists there only; the second stays
		// byte-for-byte what its own acceptance installed.
		const secondBefore = structuredClone(secondDefinition?.objectDefinition);
		const revisedPart = { ...saved.components[0]!, id: 'first-0', name: 'Revised elsewhere' };
		expect(
			await first.apply(
				{ action: 'revise', component: revisedPart },
				[],
				revisedPart.id,
				EDIT_OBJECT_DEFINITION,
				null,
				'first',
			),
		).toMatchObject({ kind: 'admitted' });
		expect(
			second
				.current()
				.units.resources.data.resources.find(
					(resource) => resource.id === 'second-definition',
				)?.objectDefinition,
		).toEqual(secondBefore);
	});

	it('refuses an incomplete remap and a reused part identity', async () => {
		const host = await setup();
		await host.apply({ action: 'promote' }, promotion);
		const before = host.current();
		expect(
			await host.apply(
				copyPayload(host, 'copy', { componentRemap: remap(host, 'copy').slice(0, -1) }),
				copyIds('copy'),
				null,
				PLACE_OBJECT_DEFINITION_COPY,
				[],
			),
		).toMatchObject({ kind: 'refused', reason: 'invalid-remap' });
		expect(host.current()).toBe(before);
		const reused = remap(host, 'copy');
		reused[0]!.to = reused[0]!.from;
		expect(
			await host.apply(
				copyPayload(host, 'copy', { componentRemap: reused }),
				copyIds('copy'),
				null,
				PLACE_OBJECT_DEFINITION_COPY,
				[],
			),
		).toMatchObject({ kind: 'refused' });
		expect(host.current()).toBe(before);
	});

	it('addresses no existing subject and requires one captured root, definition and revision', async () => {
		const host = await setup();
		await host.apply({ action: 'promote' }, promotion);
		expect(
			await host.apply(
				copyPayload(host, 'copy'),
				copyIds('copy'),
				null,
				PLACE_OBJECT_DEFINITION_COPY,
				[
					reference(
						'scene',
						'entity',
						initial.id,
						[],
						host.current().units.scene.header.contentRevision,
					),
				],
			),
		).toMatchObject({ kind: 'refused', reason: 'invalid-target' });
		expect(
			await host.apply(
				copyPayload(host, 'copy'),
				copyIds('copy').slice(0, 2),
				null,
				PLACE_OBJECT_DEFINITION_COPY,
				[],
			),
		).toMatchObject({ kind: 'refused', reason: 'invalid-allocation' });
	});
});
});
