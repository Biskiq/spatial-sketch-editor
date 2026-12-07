import {
	MAX_OBJECT_COMPONENTS,
	OBJECT_DEFINITION_KIND,
	OBJECT_DEFINITION_CAPABILITY,
	evaluateObjectDefinition,
	normalizeObjectDefinition,
	type ObjectDefinition,
	type ObjectComponent,
} from '../../object-definition';
import type { ShapeReader } from '../../strict-shape';
import type { DependencyLock, ProjectUnits } from '../types';
import {
	readObjectBindings,
	readObjectLeaf,
	readObjectParameters,
	readObjectRepeats,
} from './object-definition-parametric';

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
	const leaf = readObjectLeaf(reader, data.leaf, `${path}.leaf`);
	if (!id || !name?.trim() || !position || !rotation || !leaf) {
		if (!name?.trim()) reader.problem(`${path}.name`, 'invalid-name', 'Name the part');
		return null;
	}
	return {
		id,
		name,
		position,
		rotation,
		leaf,
	};
}

export function readObjectDefinition(
	reader: ShapeReader,
	input: unknown,
	path: string,
): ObjectDefinition | null {
	const data = reader.object(input, path, ['components', 'parameters', 'bindings', 'repeats']);
	if (data === null) return null;
	const source = data.components;
	if (!Array.isArray(source) || source.length > MAX_OBJECT_COMPONENTS) {
		reader.problem(
			`${path}.components`,
			'component-count',
			'An object must have 0–128 literal parts',
		);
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
	const parameters =
		data.parameters === undefined
			? []
			: readObjectParameters(reader, data.parameters, `${path}.parameters`);
	if (parameters === null) return null;
	const repeats =
		data.repeats === undefined
			? []
			: readObjectRepeats(reader, data.repeats, `${path}.repeats`, ids);
	if (repeats === null) return null;
	const repeatIds = new Set(repeats.map((repeat) => repeat.id));
	const bindings =
		data.bindings === undefined
			? []
			: readObjectBindings(reader, data.bindings, `${path}.bindings`, parameters, ids, repeatIds);
	if (bindings === null) return null;

	const definition = normalizeObjectDefinition({ components, parameters, bindings, repeats });
	const evaluated = evaluateObjectDefinition(definition);
	if (evaluated.kind === 'invalid') {
		reader.problem(
			evaluated.path === '$' ? path : `${path}${evaluated.path.slice(1)}`,
			evaluated.code,
			evaluated.message,
		);
		return null;
	}
	return definition;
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
