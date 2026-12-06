import type { DomainPlanner, PlannerRequest } from '../f4/types';
import {
	MAX_OBJECT_COMPONENTS,
	OBJECT_DEFINITION_CAPABILITY,
	OBJECT_DEFINITION_KIND,
	objectDefinitionBounds,
	objectDefinitionOf,
	type ObjectComponent,
	type ObjectDefinition,
	type SceneAssemblyEntity,
} from '../object-definition';
import type { SceneEntity } from '../scene';
import { ShapeReader } from '../strict-shape';
import { replaceUnitData } from '../units/envelope';
import { capturedId, compareLockEntries, reference, refuse } from '../units/planning/shared';
import { prepared } from '../units/planning/experience/update';
import { UNIT_SOURCE_KIND, UNIT_SOURCE_VERSION } from '../units/source';
import type { ProjectEnvelope, TypedResource } from '../units/types';
import { readObjectComponent, readObjectDefinition } from '../units/validate/object-definition';
import { planDuplicateOne } from './operations/lifecycle';
import { sameSceneValues } from './record-scope';

export const EDIT_OBJECT_DEFINITION = 'edit-object-definition';

export function writeDefinition(
	source: ProjectEnvelope,
	id: string,
	revision: string,
	objectDefinition: ObjectDefinition,
) {
	const resource: TypedResource = {
		kind: OBJECT_DEFINITION_KIND,
		id,
		contentRevision: revision,
		pin: null,
		unresolved: null,
		objectDefinition,
	};
	const data = source.units.resources.data;
	const resources = data.resources.filter(
		(entry) => !(entry.kind === OBJECT_DEFINITION_KIND && entry.id === id),
	);
	const entries = source.dependencyLock.entries.filter(
		(entry) => !(entry.domain === 'resource:object-definition' && entry.subjectId === id),
	);
	return {
		...replaceUnitData(source, 'resources', { ...data, resources: [...resources, resource] }),
		dependencyLock: {
			...source.dependencyLock,
			entries: [
				...entries,
				{
					domain: 'resource:object-definition' as const,
					subjectKind: 'resource',
					subjectId: id,
					instancePath: [],
					contentRevision: revision,
					requiredCapabilities: [OBJECT_DEFINITION_CAPABILITY],
					pin: null,
				},
			].sort(compareLockEntries),
		},
	};
}

export function pruneObjectDefinitions(source: ProjectEnvelope): ProjectEnvelope {
	const used = new Set(
		source.units.scene.data.entities.flatMap((entity) =>
			entity.kind === 'assembly' ? [entity.definitionId] : [],
		),
	);
	const data = source.units.resources.data;
	const resources = data.resources.filter(
		(entry) => entry.kind !== OBJECT_DEFINITION_KIND || used.has(entry.id),
	);
	if (resources.length === data.resources.length) return source;
	return {
		...replaceUnitData(source, 'resources', { ...data, resources }),
		dependencyLock: {
			...source.dependencyLock,
			entries: source.dependencyLock.entries.filter(
				(entry) => entry.domain !== 'resource:object-definition' || used.has(entry.subjectId),
			),
		},
	};
}

function promoteDefinition(
	source: ProjectEnvelope,
	root: SceneEntity | undefined,
	componentId: string | null,
	revision: string,
	take: (kind: string) => string | null,
) {
	if (
		root?.kind !== 'form' ||
		componentId !== null ||
		root.rotation[0] !== 0 ||
		root.rotation[2] !== 0 ||
		root.materialInstanceId !== undefined ||
		root.scale !== undefined
	) {
		return refuse('unsupported-object', 'Choose an upright native form with a catalogue Finish.');
	}
	if (source.units.scene.data.clusters?.some((cluster) => cluster.memberIds.includes(root.id))) {
		return refuse('already-grouped', 'Ungroup this form before making it an assembly.');
	}
	const definitionId = take('object-definition');
	const id = take('object-component');
	if (
		!definitionId ||
		!id ||
		source.units.resources.data.resources.some((entry) => entry.id === definitionId)
	) {
		return refuse('invalid-allocation', 'Capture a fresh definition and part ID.');
	}
	const { position, rotation, name, form, materialId, castShadow, receiveShadow } = root;
	const assembly: SceneAssemblyEntity = {
		kind: 'assembly',
		id: root.id,
		name,
		position,
		rotation,
		definitionId,
		definitionRevision: revision,
	};
	const component: ObjectComponent = {
		id,
		name,
		position: [0, 0, 0],
		rotation: [0, 0, 0],
		leaf: { kind: 'form', form, materialId, castShadow, receiveShadow },
	};
	return { kind: 'promoted' as const, root: assembly, component };
}

function duplicateDefinition(
	request: PlannerRequest<ProjectEnvelope>,
	root: SceneAssemblyEntity,
	previous: ObjectDefinition,
	revision: string,
	take: (kind: string) => string | null,
) {
	const source = request.snapshot.domain.source;
	const scene = source.units.scene.data;

	const id = take('scene-entity');
	const definitionId = take('object-definition');
	if (
		!id ||
		!definitionId ||
		source.units.resources.data.resources.some((entry) => entry.id === definitionId)
	) {
		return refuse('invalid-allocation', 'Capture a fresh object and definition ID.');
	}
	const result = planDuplicateOne({
		context: {
			scene,
			layout: source.units.layout.data,
			sourceContentId: request.snapshot.sourceContentId,
		},
		entityId: root.id,
		newEntityId: id,
		contactMinY: objectDefinitionBounds(previous).min[1],
	});
	if (result.kind === 'rejected') return refuse(result.code, result.message);
	const placed = result.scene.entities.find((entry) => entry.id === id);
	if (placed?.kind !== 'assembly')
		return refuse('missing-object', 'The duplicate could not be placed.');
	const components = previous.components.map((entry) => ({
		...entry,
		id: take('object-component') ?? '',
	}));
	if (
		components.some((entry) => !entry.id || previous.components.some((old) => old.id === entry.id))
	) {
		return refuse('invalid-allocation', 'Capture fresh IDs for all copied parts.');
	}
	return {
		kind: 'copied' as const,
		root: { ...placed, definitionId, definitionRevision: revision },
		definition: { components },
	};
}

function plan(request: PlannerRequest<ProjectEnvelope>) {
	const source = request.snapshot.domain.source;
	const scene = source.units.scene.data;
	const target = request.intent.targets[0];
	const sceneRevision = source.units.scene.header.contentRevision;
	if (
		request.intent.targets.length !== 1 ||
		target?.domain !== 'scene' ||
		target.subject.kind !== 'entity' ||
		target.location.kind !== 'project-root' ||
		target.instancePath.length ||
		target.capabilityId !== null ||
		target.revision.kind !== 'exact' ||
		target.revision.contentRevision !== sceneRevision
	)
		return refuse('invalid-target', 'Choose a current Scene object or part.');
	const root = scene.entities.find((entity) => entity.id === target.subject.id);
	const reader = new ShapeReader();
	const operation = reader.object(request.intent.payload, '$.payload', ['action', 'component']);
	if (operation === null)
		return refuse('invalid-payload', 'Choose an object editing operation.', reader.issues);
	const action = reader.tag(operation.action, '$.payload.action', [
		'promote',
		'add',
		'revise',
		'duplicate-part',
		'remove',
		'duplicate-object',
	]);
	if (action === null || reader.issues.length)
		return refuse('invalid-payload', 'Choose a supported object editing operation.', reader.issues);
	if ('component' in operation && action !== 'add' && action !== 'revise') {
		return refuse('invalid-payload', 'This operation takes no part source.');
	}

	const captured = [...request.intent.allocatedIds];
	function take(kind: string): string | null {
		const allocation = captured.shift();
		return allocation?.kind === kind ? allocation.id : null;
	}
	const revision = take('object-definition-revision');
	if (
		revision === null ||
		source.units.resources.data.resources.some((entry) => entry.contentRevision === revision)
	) {
		return refuse('invalid-allocation', 'Capture a fresh definition revision.');
	}

	let next: SceneAssemblyEntity;
	let definition: ObjectDefinition;
	let changedPart: string | null = null;
	if (action === 'promote') {
		const result = promoteDefinition(source, root, target.componentId, revision, take);
		if (result.kind === 'rejected') return result;
		next = result.root;
		definition = { components: [result.component] };
		changedPart = result.component.id;
	} else {
		if (root?.kind !== 'assembly') return refuse('missing-object', 'Choose an assembly.');
		const previous = objectDefinitionOf(source, root)?.objectDefinition;
		if (previous === undefined)
			return refuse('missing-definition', 'The exact object definition is unavailable.');
		const component = previous.components.find((entry) => entry.id === target.componentId);
		next = { ...root, definitionRevision: revision };
		if (action === 'duplicate-object') {
			if (target.componentId !== null) return refuse('invalid-target', 'Choose the entire object.');
			const result = duplicateDefinition(request, root, previous, revision, take);
			if (result.kind === 'rejected') return result;
			next = result.root;
			definition = result.definition;
		} else {
			if (
				scene.entities.some(
					(entity) =>
						entity.kind === 'assembly' &&
						entity.id !== root.id &&
						entity.definitionId === root.definitionId,
				)
			) {
				return refuse('shared-definition', 'This definition is used by more than one object.');
			}
			if (action === 'add' ? target.componentId !== null : component === undefined) {
				return refuse(
					'missing-component',
					action === 'add' ? 'Choose the assembly to add a part.' : 'Choose a current part.',
				);
			}
			let components = [...previous.components];
			if (action === 'remove') {
				if (components.length === 1)
					return refuse(
						'last-component',
						'The object needs one part. Use Delete object to remove it.',
					);
				components = components.filter((entry) => entry.id !== component!.id);
				changedPart = component!.id;
			} else {
				const id = action === 'revise' ? component!.id : take('object-component');
				if (!id || (action !== 'revise' && components.some((entry) => entry.id === id))) {
					return refuse('invalid-allocation', 'Capture a fresh part ID.');
				}
				if (action !== 'revise' && components.length >= MAX_OBJECT_COMPONENTS) {
					return refuse('component-count', 'An object can contain up to 128 parts.');
				}
				const input =
					action === 'duplicate-part'
						? { ...component!, id, name: `${component!.name} copy` }
						: operation.component;
				const updated = readObjectComponent(reader, input, '$.payload.component');
				if (updated?.id !== id || reader.issues.length)
					return refuse('invalid-component', 'Check the part source and pose.', reader.issues);
				if (action === 'revise' && captured.length === 0 && sameSceneValues(component, updated))
					return refuse('no_op', 'The part source and pose are unchanged.');
				if (action === 'revise')
					components = components.map((entry) => (entry.id === id ? updated : entry));
				else components.push(updated);
				changedPart = id;
			}
			definition = { components };
		}
	}
	if (captured.length !== 0)
		return refuse('invalid-allocation', 'Unexpected object identity allocations.');
	const validated = readObjectDefinition(reader, definition, '$.definition');
	if (validated === null || reader.issues.length)
		return refuse('invalid-definition', 'Check the object definition.', reader.issues);

	const entities: SceneEntity[] =
		action === 'duplicate-object'
			? [...scene.entities, next]
			: scene.entities.map((entry) => (entry.id === next.id ? next : entry));
	const candidate = writeDefinition(
		replaceUnitData(source, 'scene', { ...scene, entities }),
		next.definitionId,
		revision,
		validated,
	);
	const rootRef = reference('scene', 'entity', next.id, [], sceneRevision);
	const partRef = changedPart === null ? null : { ...rootRef, componentId: changedPart };
	return prepared(
		request,
		candidate,
		[
			{ kind: `scene.object-definition.${action}`, subjectIds: [next.id], fields: ['entities'] },
			{
				kind: 'resource.object-definition.revised',
				subjectIds: [next.definitionId],
				fields: ['objectDefinition', 'lock'],
			},
		],
		[
			{
				relation: action === 'duplicate-object' ? 'created' : 'preserved',
				before: action === 'duplicate-object' ? null : rootRef,
				after: rootRef,
			},
			...(partRef === null
				? []
				: [
						{
							relation:
								action === 'remove'
									? ('retired' as const)
									: action === 'revise'
										? ('preserved' as const)
										: ('created' as const),
							before: action === 'remove' || action === 'revise' ? partRef : null,
							after: action === 'remove' ? null : partRef,
						},
					]),
		],
	);
}

export function createObjectDefinitionPlanner(): DomainPlanner<ProjectEnvelope> {
	return {
		id: 'scene.object-definition',
		kind: EDIT_OBJECT_DEFINITION,
		admission: { domain: 'scene', compound: false, units: false, resources: true },
		sourceKinds: [UNIT_SOURCE_KIND],
		sourceVersions: [UNIT_SOURCE_VERSION],
		prepare: plan,
	};
}
