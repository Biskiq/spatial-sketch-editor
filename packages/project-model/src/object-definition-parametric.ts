import type { ObjectComponent, ObjectDefinition } from './object-definition';
import type { Vec3 } from './scene';

export const MAX_OBJECT_COMPONENTS = 128;
export const MAX_OBJECT_PARAMETERS = 16;
export const MAX_OBJECT_BINDINGS = 128;
export const MAX_OBJECT_REPEATS = 16;
export const MAX_REPEAT_COUNT = 128;
export const MIN_REPEAT_SPACING_METERS = 0.001;
export const MAX_LEAF_TRIANGLES = 100_000;
export const MAX_EXPANDED_DEFINITION_TRIANGLES = 1_000_000;

export type ObjectLengthParameter = {
	readonly id: string;
	readonly name: string;
	readonly type: 'length';
	readonly value: number;
	readonly min: number;
	readonly max: number;
};

export type ObjectIntegerParameter = {
	readonly id: string;
	readonly name: string;
	readonly type: 'integer';
	readonly value: number;
	readonly min: number;
	readonly max: number;
};

export type ObjectParameter = ObjectLengthParameter | ObjectIntegerParameter;

export type ObjectAffineTerm = {
	readonly parameterId: string;
	readonly coefficient: number;
};

export type ObjectLengthExpression = {
	readonly kind: 'affine-length';
	readonly constant: number;
	readonly terms: readonly ObjectAffineTerm[];
};

export type ObjectIntegerExpression = {
	readonly kind: 'integer-parameter';
	readonly parameterId: string;
};

export type ObjectBindingExpression = ObjectLengthExpression | ObjectIntegerExpression;

export type ObjectComponentPort =
	| 'size-x'
	| 'size-y'
	| 'size-z'
	| 'position-x'
	| 'position-y'
	| 'position-z';

export type ObjectRepeatTemplatePort = 'size-x' | 'size-y' | 'size-z';

export type ObjectRepeatPort = 'origin-x' | 'origin-y' | 'origin-z' | 'spacing' | 'count';

export type ObjectBindingTarget =
	| {
			readonly scope: 'component';
			readonly componentId: string;
			readonly family: 'form';
			readonly port: ObjectComponentPort;
	  }
	| {
			readonly scope: 'repeat-template';
			readonly repeatId: string;
			readonly family: 'form';
			readonly port: ObjectRepeatTemplatePort;
	  }
	| {
			readonly scope: 'repeat';
			readonly repeatId: string;
			readonly port: ObjectRepeatPort;
	  };

export type ObjectBinding = {
	readonly id: string;
	readonly target: ObjectBindingTarget;
	readonly expression: ObjectBindingExpression;
};

export type ObjectRepeatMember = {
	readonly id: string;
	readonly suppressed: boolean;
};

export type ObjectRepeatAxis = 'x' | 'y' | 'z';

export type ObjectLinearRepeat = {
	readonly id: string;
	readonly name: string;
	readonly template: {
		readonly rotation: Vec3;
		readonly leaf: ObjectComponent['leaf'];
	};
	readonly origin: Vec3;
	readonly axis: ObjectRepeatAxis;
	readonly spacing: number;
	readonly members: readonly ObjectRepeatMember[];
};

export type ObjectIdRemap = {
	readonly from: string;
	readonly to: string;
};

export type ObjectDefinitionRemap = {
	readonly components: readonly ObjectIdRemap[];
	readonly parameters?: readonly ObjectIdRemap[];
	readonly bindings?: readonly ObjectIdRemap[];
	readonly repeats?: readonly ObjectIdRemap[];
};

/** Canonical key for a binding target, used to enforce at most one driver per port. */
export function bindingTargetKey(target: ObjectBindingTarget): string {
	switch (target.scope) {
		case 'component':
			return `component:${target.componentId}:${target.family}:${target.port}`;
		case 'repeat-template':
			return `repeat-template:${target.repeatId}:${target.family}:${target.port}`;
		case 'repeat':
			return `repeat:${target.repeatId}:${target.port}`;
	}
}

/** Every member identity in an object definition: literal parts and repeat member records. */
export function allObjectDefinitionMemberIds(definition: ObjectDefinition): readonly string[] {
	const ids = definition.components.map((component) => component.id);
	for (const repeat of definition.repeats ?? []) {
		for (const member of repeat.members) {
			ids.push(member.id);
		}
	}
	return ids;
}

/** Normalize optional parametric arrays so empty collections have one canonical spelling. */
export function normalizeObjectDefinition(definition: ObjectDefinition): ObjectDefinition {
	const parameters = definition.parameters ?? [];
	const bindings = definition.bindings ?? [];
	const repeats = definition.repeats ?? [];
	return {
		components: definition.components,
		...(parameters.length > 0 ? { parameters } : {}),
		...(bindings.length > 0 ? { bindings } : {}),
		...(repeats.length > 0 ? { repeats } : {}),
	};
}

function buildStrictIdMap(
	expectedIds: readonly string[],
	pairs: readonly ObjectIdRemap[],
	label: string,
):
	| { readonly kind: 'ok'; readonly map: ReadonlyMap<string, string> }
	| { readonly kind: 'refused'; readonly code: string; readonly message: string } {
	if (pairs.length !== expectedIds.length) {
		return {
			kind: 'refused',
			code: 'invalid-remap',
			message: `Capture exactly one destination id for every ${label}.`,
		};
	}
	const sources = new Set<string>();
	const destinations = new Set<string>();
	const map = new Map<string, string>();
	for (const pair of pairs) {
		if (sources.has(pair.from) || destinations.has(pair.to)) {
			return {
				kind: 'refused',
				code: 'invalid-remap',
				message: `${label} identities must be remapped once each and uniquely.`,
			};
		}
		sources.add(pair.from);
		destinations.add(pair.to);
		map.set(pair.from, pair.to);
	}
	if (expectedIds.some((id) => !sources.has(id))) {
		return {
			kind: 'refused',
			code: 'invalid-remap',
			message: `The remap must name every ${label} in the definition.`,
		};
	}
	if ([...destinations].some((id) => sources.has(id))) {
		return {
			kind: 'refused',
			code: 'invalid-remap',
			message: `Every ${label} identity must change, not move to another existing one.`,
		};
	}
	return { kind: 'ok', map };
}

function remapTarget(
	target: ObjectBindingTarget,
	componentMap: ReadonlyMap<string, string>,
	repeatMap: ReadonlyMap<string, string>,
): ObjectBindingTarget {
	switch (target.scope) {
		case 'component':
			return { ...target, componentId: componentMap.get(target.componentId)! };
		case 'repeat-template':
		case 'repeat':
			return { ...target, repeatId: repeatMap.get(target.repeatId)! };
	}
}

function remapExpression(
	expression: ObjectBindingExpression,
	parameterMap: ReadonlyMap<string, string>,
): ObjectBindingExpression {
	if (expression.kind === 'integer-parameter') {
		return { kind: 'integer-parameter', parameterId: parameterMap.get(expression.parameterId)! };
	}
	const terms = expression.terms
		.map((term) => ({
			parameterId: parameterMap.get(term.parameterId)!,
			coefficient: term.coefficient,
		}))
		.sort((left, right) =>
			left.parameterId < right.parameterId ? -1 : left.parameterId > right.parameterId ? 1 : 0,
		);
	return { kind: 'affine-length', constant: expression.constant, terms };
}

/**
 * Re-identify every part, repeat member, parameter, binding and repeat from an
 * explicit, complete remap.
 */
export function remapObjectDefinition(
	definition: ObjectDefinition,
	remap: ObjectDefinitionRemap,
):
	| {
			readonly kind: 'remapped';
			readonly definition: ObjectDefinition;
			readonly componentMapping: ReadonlyMap<string, string>;
			readonly parameterMapping: ReadonlyMap<string, string>;
			readonly bindingMapping: ReadonlyMap<string, string>;
			readonly repeatMapping: ReadonlyMap<string, string>;
	  }
	| { readonly kind: 'refused'; readonly code: string; readonly message: string } {
	const memberIds = allObjectDefinitionMemberIds(definition);
	const parameterIds = (definition.parameters ?? []).map((p) => p.id);
	const bindingIds = (definition.bindings ?? []).map((b) => b.id);
	const repeatIds = (definition.repeats ?? []).map((r) => r.id);

	const comp = buildStrictIdMap(memberIds, remap.components, 'part');
	if (comp.kind === 'refused') return comp;
	const param = buildStrictIdMap(parameterIds, remap.parameters ?? [], 'parameter');
	if (param.kind === 'refused') return param;
	const bind = buildStrictIdMap(bindingIds, remap.bindings ?? [], 'binding');
	if (bind.kind === 'refused') return bind;
	const rep = buildStrictIdMap(repeatIds, remap.repeats ?? [], 'repeat');
	if (rep.kind === 'refused') return rep;

	const nextComponents = definition.components.map((component) => ({
		...component,
		id: comp.map.get(component.id)!,
	}));
	const nextParameters = (definition.parameters ?? []).map((parameter) => ({
		...parameter,
		id: param.map.get(parameter.id)!,
	}));
	const nextRepeats = (definition.repeats ?? []).map((repeat) => ({
		...repeat,
		id: rep.map.get(repeat.id)!,
		members: repeat.members.map((member) => ({
			...member,
			id: comp.map.get(member.id)!,
		})),
	}));
	const nextBindings = (definition.bindings ?? []).map((binding) => ({
		id: bind.map.get(binding.id)!,
		target: remapTarget(binding.target, comp.map, rep.map),
		expression: remapExpression(binding.expression, param.map),
	}));

	return {
		kind: 'remapped',
		definition: normalizeObjectDefinition({
			components: nextComponents,
			parameters: nextParameters,
			bindings: nextBindings,
			repeats: nextRepeats,
		}),
		componentMapping: comp.map,
		parameterMapping: param.map,
		bindingMapping: bind.map,
		repeatMapping: rep.map,
	};
}
