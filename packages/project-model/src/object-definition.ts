import {
	evaluateObjectDefinition,
	type EvaluatedObjectDefinition,
	type EvaluatedObjectFailure,
	type EvaluatedObjectPart,
	type ObjectDefinitionEvaluation,
} from './object-definition-evaluate';
import type {
	ObjectBinding,
	ObjectLinearRepeat,
	ObjectParameter,
} from './object-definition-parametric';
import { rigidOriginPosition, rigidTurnRotation } from './scene-rigid';
import type { SceneFormEntity, Vec3 } from './scene';
import type { ProjectEnvelope, TypedResource } from './units/types';

export const OBJECT_DEFINITION_KIND = 'object-definition';
export const OBJECT_DEFINITION_CAPABILITY = { id: 'scene.object-definition', version: '1' };
export const MAX_OBJECT_COMPONENTS = 128;

export type SceneAssemblyEntity = {
	kind: 'assembly';
	id: string;
	name: string;
	position: Vec3;
	rotation: Vec3;
	scale?: never;
	definitionId: string;
	definitionRevision: string;
};

export type ObjectComponent = {
	id: string;
	name: string;
	position: Vec3;
	rotation: Vec3;
	leaf: Pick<SceneFormEntity, 'form' | 'materialId' | 'castShadow' | 'receiveShadow'> & {
		kind: 'form';
	};
};

export type ObjectDefinition = {
	components: readonly ObjectComponent[];
	parameters?: readonly ObjectParameter[];
	bindings?: readonly ObjectBinding[];
	repeats?: readonly ObjectLinearRepeat[];
};

/**
 * One explicit internal-reference remap: an old part identity and the fresh
 * identity its use takes in the destination. Names, order and equal geometry
 * never supply this mapping; the caller captures both sides before planning.
 */
export type ObjectComponentRemap = {
	readonly from: string;
	readonly to: string;
};

/**
 * Re-identify every part from an explicit, complete remap.
 *
 * The source identities and the destination identities must each be unique, and
 * the pairs must name every part exactly once. A malformed remap refuses as a
 * whole rather than leaving one part under an inherited identity.
 */
export function remapObjectDefinitionComponents(
	definition: ObjectDefinition,
	remap: readonly ObjectComponentRemap[],
):
	| {
			readonly kind: 'remapped';
			readonly definition: ObjectDefinition;
			readonly mapping: ReadonlyMap<string, string>;
	  }
	| { readonly kind: 'refused'; readonly code: string; readonly message: string } {
	if (remap.length !== definition.components.length) {
		return {
			kind: 'refused',
			code: 'invalid-remap',
			message: 'Capture exactly one destination id for every part.',
		};
	}
	const sources = new Set<string>();
	const destinations = new Set<string>();
	const mapping = new Map<string, string>();
	for (const pair of remap) {
		if (sources.has(pair.from) || destinations.has(pair.to)) {
			return {
				kind: 'refused',
				code: 'invalid-remap',
				message: 'Part identities must be remapped once each and uniquely.',
			};
		}
		sources.add(pair.from);
		destinations.add(pair.to);
		mapping.set(pair.from, pair.to);
	}
	if (definition.components.some((component) => !sources.has(component.id))) {
		return {
			kind: 'refused',
			code: 'invalid-remap',
			message: 'The remap must name every part in the definition.',
		};
	}
	// A destination that equals any source identity would leave one part under
	// another part's old identity. Every part must be re-identified.
	if ([...destinations].some((identity) => sources.has(identity))) {
		return {
			kind: 'refused',
			code: 'invalid-remap',
			message: 'Every part identity must change, not move to another part.',
		};
	}
	return {
		kind: 'remapped',
		definition: {
			components: definition.components.map((component) => ({
				...component,
				id: mapping.get(component.id)!,
			})),
		},
		mapping,
	};
}

export function objectDefinitionOf(
	envelope: ProjectEnvelope,
	root: SceneAssemblyEntity,
): TypedResource | undefined {
	return envelope.units.resources.data.resources.find(
		(resource) =>
			resource.kind === OBJECT_DEFINITION_KIND &&
			resource.id === root.definitionId &&
			resource.contentRevision === root.definitionRevision,
	);
}

/** Component geometry is evaluated by the same native form reader as a standalone body. */
export function componentForm(
	root: SceneAssemblyEntity,
	component: ObjectComponent,
): SceneFormEntity {
	return {
		...component.leaf,
		id: component.id,
		name: component.name,
		position: rigidOriginPosition(component.position, root.position, root.rotation[1]),
		rotation: rigidTurnRotation(component.rotation, root.rotation[1]),
	};
}

export function objectDefinitionBounds(definition: ObjectDefinition): {
	min: Vec3;
	max: Vec3;
} {
	const evaluated = evaluateObjectDefinition(definition);
	if (evaluated.kind === 'evaluated') {
		return { min: [...evaluated.bounds.min], max: [...evaluated.bounds.max] };
	}
	throw new Error(evaluated.message);
}

export { evaluateObjectDefinition };
export type {
	EvaluatedObjectDefinition,
	EvaluatedObjectFailure,
	EvaluatedObjectPart,
	ObjectDefinitionEvaluation,
};
export {
	MAX_EXPANDED_DEFINITION_TRIANGLES,
	MAX_LEAF_TRIANGLES,
	MAX_OBJECT_BINDINGS,
	MAX_OBJECT_PARAMETERS,
	MAX_OBJECT_REPEATS,
	MAX_REPEAT_COUNT,
	MIN_REPEAT_SPACING_METERS,
	allObjectDefinitionMemberIds,
	bindingTargetKey,
	normalizeObjectDefinition,
	remapObjectDefinition,
} from './object-definition-parametric';
export type {
	ObjectAffineTerm,
	ObjectBinding,
	ObjectBindingExpression,
	ObjectBindingTarget,
	ObjectComponentPort,
	ObjectDefinitionRemap,
	ObjectIdRemap,
	ObjectIntegerExpression,
	ObjectIntegerParameter,
	ObjectLengthExpression,
	ObjectLengthParameter,
	ObjectLinearRepeat,
	ObjectParameter,
	ObjectRepeatAxis,
	ObjectRepeatMember,
	ObjectRepeatPort,
	ObjectRepeatTemplatePort,
} from './object-definition-parametric';
