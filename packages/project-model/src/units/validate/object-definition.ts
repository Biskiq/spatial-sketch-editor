import {
	MAX_OBJECT_COMPONENTS,
	OBJECT_DEFINITION_KIND,
	OBJECT_DEFINITION_CAPABILITY,
	type ObjectDefinition,
	type ObjectComponent,
} from '../../object-definition';
import { parseFormSource } from '../../scene-codec/parse-entities/forms';
import type { SceneDocumentIssue } from '../../scene-codec/types';
import { withSceneValidationOptions } from '../../scene-validation';
import type { ShapeReader } from '../../strict-shape';
import type { DependencyLock, ProjectUnits } from '../types';

export function readObjectComponent(
	reader: ShapeReader,
	input: unknown,
	path: string,
): ObjectComponent | null {
	const data = reader.object(input, path, ['id', 'name', 'position', 'rotation', 'leaf']);
	if (data === null) return null;
	const id = reader.opaqueId(data.id, `${path}.id`);
	const name = reader.string(data.name, `${path}.name`);
	const position = reader.vector3(data.position, `${path}.position`);
	const rotation = reader.vector3(data.rotation, `${path}.rotation`);
	const leafPath = `${path}.leaf`;
	const leaf = reader.object(data.leaf, leafPath, [
		'kind',
		'form',
		'materialId',
		'castShadow',
		'receiveShadow',
	]);
	if (leaf === null || reader.tag(leaf.kind, `${leafPath}.kind`, ['form']) === null) return null;
	const material = reader.opaqueId(leaf.materialId, `${leafPath}.materialId`);
	const catalogue = withSceneValidationOptions();
	const materialId =
		material !== null && catalogue.isKnownMaterialId(material)
			? (material as ObjectComponent['leaf']['materialId'])
			: null;
	if (materialId === null)
		reader.problem(`${leafPath}.materialId`, 'unknown-material', 'Choose a catalogue Finish');
	const castShadow = reader.boolean(leaf.castShadow, `${leafPath}.castShadow`);
	const receiveShadow = reader.boolean(leaf.receiveShadow, `${leafPath}.receiveShadow`);
	const issues: SceneDocumentIssue[] = [];
	const form = parseFormSource(leaf.form, `${leafPath}.form`, issues);
	for (const issue of issues) reader.problem(issue.path, issue.code, issue.message);
	if (
		!id ||
		!name?.trim() ||
		!position ||
		!rotation ||
		!form ||
		!materialId ||
		castShadow === null ||
		receiveShadow === null
	) {
		if (!name?.trim()) reader.problem(`${path}.name`, 'invalid-name', 'Name the part');
		return null;
	}
	return {
		id,
		name,
		position,
		rotation,
		leaf: { kind: 'form', form, materialId, castShadow, receiveShadow },
	};
}

export function readObjectDefinition(
	reader: ShapeReader,
	input: unknown,
	path: string,
): ObjectDefinition | null {
	const data = reader.object(input, path, ['components']);
	if (data === null) return null;
	const source = data.components;
	if (!Array.isArray(source) || source.length < 1 || source.length > MAX_OBJECT_COMPONENTS) {
		reader.problem(`${path}.components`, 'component-count', 'An object must have 1–128 parts');
		return null;
	}
	const components: ObjectComponent[] = [];
	const ids = new Set<string>();
	for (const [index, value] of source.entries()) {
		const component = readObjectComponent(reader, value, `${path}.components[${index}]`);
		if (component === null) return null;
		if (ids.has(component.id)) {
			reader.problem(
				`${path}.components[${index}].id`,
				'duplicate-identity',
				'Part IDs must be unique within the definition',
			);
			return null;
		}
		ids.add(component.id);
		components.push(component);
	}
	return { components };
}

export function validateObjectDefinitionUses(
	reader: ShapeReader,
	units: ProjectUnits,
	lock: DependencyLock,
) {
	const roots = units.scene.data.entities.filter((entity) => entity.kind === 'assembly');
	const definitions = units.resources.data.resources.filter(
		(resource) => resource.kind === OBJECT_DEFINITION_KIND,
	);
	const pins = lock.entries.filter((entry) => entry.domain === 'resource:object-definition');
	const byId = new Map(definitions.map((resource) => [resource.id, resource]));
	for (const root of roots) {
		if (byId.get(root.definitionId)?.contentRevision !== root.definitionRevision) {
			reader.problem(
				'$.units.scene.data.entities',
				'definition-revision-mismatch',
				`Object "${root.name}" requires its exact definition revision`,
			);
		}
	}
	const used = new Set(roots.map((root) => root.definitionId));
	for (const definition of definitions) {
		const exact = pins.filter((entry) => entry.subjectId === definition.id);
		const pin = exact[0];
		if (
			!used.has(definition.id) ||
			exact.length !== 1 ||
			pin?.contentRevision !== definition.contentRevision ||
			pin.subjectKind !== 'resource' ||
			pin.instancePath.length !== 0 ||
			pin.pin !== null ||
			pin.requiredCapabilities.length !== 1 ||
			pin.requiredCapabilities[0]?.id !== OBJECT_DEFINITION_CAPABILITY.id ||
			pin.requiredCapabilities[0]?.version !== OBJECT_DEFINITION_CAPABILITY.version
		) {
			reader.problem(
				'$.dependencyLock.entries',
				'invalid-definition-lock',
				`Definition "${definition.id}" must be used and have one exact local lock`,
			);
		}
	}
	for (const pin of pins) {
		if (!byId.has(pin.subjectId))
			reader.problem(
				'$.dependencyLock.entries',
				'missing-definition',
				`Missing definition "${pin.subjectId}"`,
			);
	}
}
