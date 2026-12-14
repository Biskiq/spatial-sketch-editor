/**
 * The exact canonical content of one native object definition.
 *
 * This module is deliberately small and side-effect free: the editor's
 * Three-free evaluation cache reads it on the Visitor preview path, where the
 * F4 planning barrel must not be reachable. It imports only definition types,
 * never the planner surface.
 *
 * Equal keys mean equal definitions because the key is the canonical text
 * itself, never a hash. Two independent copies have different keys because
 * their ids differ.
 */
import type { ObjectComponent, ObjectDefinition } from './object-definition';
import type { ObjectLinearRepeat } from './object-definition-parametric';
import type { SceneFormSource, Vec3 } from './scene';

/** Canonical JSON text: sorted object keys, deterministic array order. */
export function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
	if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record).sort();
	return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

const vec3 = (value: Vec3): Vec3 => [value[0], value[1], value[2]];

function componentContent(component: ObjectComponent): unknown {
	return {
		id: component.id,
		name: component.name,
		position: vec3(component.position),
		rotation: vec3(component.rotation),
		leaf: {
			kind: component.leaf.kind,
			form: component.leaf.form,
			materialId: component.leaf.materialId,
			castShadow: component.leaf.castShadow,
			receiveShadow: component.leaf.receiveShadow,
		},
	};
}

function repeatContent(repeat: ObjectLinearRepeat): unknown {
	return {
		id: repeat.id,
		name: repeat.name,
		template: {
			rotation: vec3(repeat.template.rotation),
			leaf: {
				kind: repeat.template.leaf.kind,
				form: repeat.template.leaf.form,
				materialId: repeat.template.leaf.materialId,
				castShadow: repeat.template.leaf.castShadow,
				receiveShadow: repeat.template.leaf.receiveShadow,
			},
		},
		origin: vec3(repeat.origin),
		axis: repeat.axis,
		spacing: repeat.spacing,
		members: repeat.members.map((member) => ({ id: member.id, suppressed: member.suppressed })),
	};
}

/** The tree's geometry source only: a repeat's allocation cursor is not shape. */
export function geometrySourceKey(form: SceneFormSource): string {
	return canonicalJson({ generator: form.generator, scale: form.scale });
}

export function objectDefinitionContentKey(definition: ObjectDefinition): string {
	return canonicalJson({
		components: definition.components.map(componentContent),
		parameters: definition.parameters ?? [],
		bindings: definition.bindings ?? [],
		repeats: (definition.repeats ?? []).map(repeatContent),
	});
}
