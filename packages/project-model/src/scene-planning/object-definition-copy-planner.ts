import type { DomainPlanner, PlannerRequest } from '../f4/types';
import {
	objectDefinitionLibraryDefinition,
	readObjectDefinitionLibraryPayload,
	type ObjectDefinitionLibraryPayload,
} from '../library/object-definition-library';
import {
	allObjectDefinitionMemberIds,
	evaluateObjectDefinition,
	objectDefinitionBounds,
	remapObjectDefinition,
	type ObjectIdRemap,
	type SceneAssemblyEntity,
} from '../object-definition';
import { ShapeReader } from '../strict-shape';
import { replaceUnitData } from '../units/envelope';
import { capturedId, capturedIds, reference, refuse } from '../units/planning/shared';
import { prepared } from '../units/planning/experience/update';
import { UNIT_SOURCE_KIND, UNIT_SOURCE_VERSION } from '../units/source';
import type { ProjectEnvelope } from '../units/types';
import { readObjectDefinition } from '../units/validate/object-definition';
import { readPoint, readSupportChoice } from './intent-payload/readers';
import { resolveSupport } from './operations/support';
import { CONTACT_TOLERANCE_METERS } from './operations/types';
import { writeDefinition } from './object-definition-planner';

export const PLACE_OBJECT_DEFINITION_COPY = 'place-object-definition-copy';

const COPY_PAYLOAD_KEYS = [
	'kind',
	'item',
	'name',
	'worldXZ',
	'yaw',
	'contactMinY',
	'supportChoice',
	'componentRemap',
	'parameterRemap',
	'bindingRemap',
	'repeatRemap',
] as const;

/** Read one library item through the shared codec, keeping its typed issue. */
function readLibraryItem(
	reader: ShapeReader,
	input: unknown,
	path: string,
): ObjectDefinitionLibraryPayload | null {
	const parsed = readObjectDefinitionLibraryPayload(input);
	if (parsed.success) return parsed.payload;
	for (const issue of parsed.issues) {
		reader.problem(`${path}${issue.path.slice(1)}`, issue.code, issue.message);
	}
	return null;
}

function readIdRemap(
	reader: ShapeReader,
	input: unknown,
	path: string,
): readonly ObjectIdRemap[] | null {
	if (!Array.isArray(input)) {
		reader.problem(path, 'invalid-remap', 'Capture one explicit remap entry per item.');
		return null;
	}
	const pairs: ObjectIdRemap[] = [];
	for (const [index, entry] of input.entries()) {
		const entryPath = `${path}[${index}]`;
		const record = reader.object(entry, entryPath, ['from', 'to']);
		if (record === null) return null;
		const from = reader.opaqueId(record.from, `${entryPath}.from`);
		const to = reader.opaqueId(record.to, `${entryPath}.to`);
		if (from === null || to === null) return null;
		pairs.push({ from, to });
	}
	return pairs;
}

/**
 * `place-object-definition-copy` — one detached assembly from a My Objects item.
 *
 * The library item is the source: its ordered parts, local poses and native-form
 * bodies are written under an explicitly captured remap, and the new root,
 * definition and exact lock are installed in one accepted result. Every part
 * identity changes; names, array order and equal geometry never choose a
 * mapping. Repeated inserts therefore never share a mutable definition, and
 * deleting the library item cannot reach a copy.
 *
 * The captured contact is re-derived from the item's own evaluated bodies and a
 * disagreement refuses. Support comes from the accepted Layout, exactly as
 * `place-form-copy` resolves it, and the root keeps the upright pose family:
 * yaw and a support-owned Y only.
 */
function planCopy(request: PlannerRequest<ProjectEnvelope>) {
	const source = request.snapshot.domain.source;
	const scene = source.units.scene.data;
	if (request.intent.targets.length !== 0) {
		return refuse('invalid-target', 'A saved object copy addresses no existing subject.');
	}
	const reader = new ShapeReader();
	const payload = reader.object(request.intent.payload, '$.payload', COPY_PAYLOAD_KEYS);
	if (payload === null) {
		return refuse('invalid-payload', 'Choose a saved object to insert.', reader.issues);
	}
	if (reader.tag(payload.kind, '$.payload.kind', ['place-object-definition-copy']) === null) {
		return refuse('invalid-payload', 'Choose a saved object to insert.', reader.issues);
	}
	const item = readLibraryItem(reader, payload.item, '$.payload.item');
	const name = reader.string(payload.name, '$.payload.name');
	const worldXZ = readPoint(reader, payload.worldXZ, '$.payload.worldXZ');
	const yaw = reader.number(payload.yaw, '$.payload.yaw');
	const contactMinY = reader.number(payload.contactMinY, '$.payload.contactMinY');
	const choice = readSupportChoice(reader, payload.supportChoice, '$.payload.supportChoice', {
		allowFreePlacement: true,
	});
	const remap = readIdRemap(reader, payload.componentRemap, '$.payload.componentRemap');
	const parameterRemap =
		payload.parameterRemap === undefined
			? []
			: readIdRemap(reader, payload.parameterRemap, '$.payload.parameterRemap');
	const bindingRemap =
		payload.bindingRemap === undefined
			? []
			: readIdRemap(reader, payload.bindingRemap, '$.payload.bindingRemap');
	const repeatRemap =
		payload.repeatRemap === undefined
			? []
			: readIdRemap(reader, payload.repeatRemap, '$.payload.repeatRemap');
	if (
		item === null ||
		name === null ||
		worldXZ === null ||
		yaw === null ||
		contactMinY === null ||
		choice === undefined ||
		remap === null ||
		parameterRemap === null ||
		bindingRemap === null ||
		repeatRemap === null
	) {
		return refuse('invalid-payload', 'Check the saved object and its destination.', reader.issues);
	}
	if (reader.issues.length > 0) {
		return refuse('invalid-payload', 'Check the saved object and its destination.', reader.issues);
	}

	const entityId = capturedId(request.intent, 'scene-entity');
	const definitionId = capturedId(request.intent, 'object-definition');
	const revision = capturedId(request.intent, 'object-definition-revision');
	if (
		entityId === null ||
		definitionId === null ||
		revision === null ||
		capturedIds(request.intent, 'scene-entity').length !== 1 ||
		capturedIds(request.intent, 'object-definition').length !== 1 ||
		capturedIds(request.intent, 'object-definition-revision').length !== 1 ||
		capturedIds(request.intent, 'object-component').length !== 0
	) {
		return refuse(
			'invalid-allocation',
			'Capture exactly one root, definition and definition revision.',
		);
	}
	if (scene.entities.some((entity) => entity.id === entityId)) {
		return refuse('duplicate-entity-id', `Object id "${entityId}" is already in use.`);
	}
	if (source.units.resources.data.resources.some((entry) => entry.id === definitionId)) {
		return refuse('duplicate-definition-id', `Definition id "${definitionId}" is already in use.`);
	}
	if (source.units.resources.data.resources.some((entry) => entry.contentRevision === revision)) {
		return refuse('duplicate-revision', 'Capture a fresh definition revision.');
	}

	const definition = objectDefinitionLibraryDefinition(item);
	const remapped = remapObjectDefinition(definition, {
		components: remap,
		parameters: parameterRemap,
		bindings: bindingRemap,
		repeats: repeatRemap,
	});
	if (remapped.kind === 'refused') return refuse(remapped.code, remapped.message);
	const usedComponentIds = new Set<string>();
	for (const resource of source.units.resources.data.resources) {
		if (resource.objectDefinition === undefined) continue;
		for (const id of allObjectDefinitionMemberIds(resource.objectDefinition)) {
			usedComponentIds.add(id);
		}
	}
	for (const id of allObjectDefinitionMemberIds(remapped.definition)) {
		if (usedComponentIds.has(id)) {
			return refuse(
				'duplicate-component-id',
				`Part id "${id}" is already in use; capture fresh part identities.`,
			);
		}
	}

	const evaluated = evaluateObjectDefinition(remapped.definition);
	if (evaluated.kind === 'invalid') {
		return refuse(evaluated.code, evaluated.message);
	}
	const bounds = objectDefinitionBounds(remapped.definition);
	if (Math.abs(contactMinY - bounds.min[1]) > CONTACT_TOLERANCE_METERS) {
		return refuse(
			'contact-mismatch',
			`The captured contact ${contactMinY} disagrees with the saved object's evaluated contact ${bounds.min[1]}.`,
		);
	}
	const support = resolveSupport(
		{
			layout: source.units.layout.data,
			scene,
			sourceContentId: request.snapshot.sourceContentId,
		},
		[worldXZ[0], worldXZ[1]],
		null,
		choice.choice,
	);
	if (support.kind !== 'resolved') {
		return refuse(support.code, support.message, support.diagnostics);
	}

	const root: SceneAssemblyEntity = {
		kind: 'assembly',
		id: entityId,
		name,
		position: [worldXZ[0], support.support.elevation - bounds.min[1], worldXZ[1]],
		rotation: [0, yaw, 0],
		definitionId,
		definitionRevision: revision,
	};
	const validated = readObjectDefinition(reader, remapped.definition, '$.definition');
	if (validated === null || reader.issues.length > 0) {
		return refuse('invalid-definition', 'Check the saved object definition.', reader.issues);
	}
	const candidate = writeDefinition(
		replaceUnitData(source, 'scene', { ...scene, entities: [...scene.entities, root] }),
		definitionId,
		revision,
		validated,
	);
	const sceneRevision = source.units.scene.header.contentRevision;
	const rootRef = reference('scene', 'entity', entityId, [], sceneRevision);
	return prepared(
		request,
		candidate,
		[
			{
				kind: 'scene.object-definition.place-copy',
				subjectIds: [entityId],
				fields: ['entities'],
			},
			{
				kind: 'resource.object-definition.created',
				subjectIds: [definitionId],
				fields: ['objectDefinition', 'lock'],
			},
		],
		[
			{ relation: 'created', before: null, after: rootRef },
			...evaluated.activeComponents.map((component) => ({
				relation: 'created' as const,
				before: null,
				after: { ...rootRef, componentId: component.id },
			})),
		],
	);
}

export function createObjectDefinitionCopyPlanner(): DomainPlanner<ProjectEnvelope> {
	return {
		id: 'scene.object-definition-copy',
		kind: PLACE_OBJECT_DEFINITION_COPY,
		admission: { domain: 'scene', compound: false, units: false, resources: true },
		sourceKinds: [UNIT_SOURCE_KIND],
		sourceVersions: [UNIT_SOURCE_VERSION],
		prepare: planCopy,
	};
}
