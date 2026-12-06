import { evaluateSceneForm } from './form';
import { rigidOriginPosition, rigidTurnRotation, eulerXyzToMatrix } from './scene-rigid';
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

export type ObjectDefinition = { components: readonly ObjectComponent[] };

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

export function objectDefinitionBounds(definition: ObjectDefinition) {
	const min: Vec3 = [Infinity, Infinity, Infinity];
	const max: Vec3 = [-Infinity, -Infinity, -Infinity];
	for (const component of definition.components) {
		const { positions } = evaluateSceneForm(component.leaf.form);
		const rotation = eulerXyzToMatrix(component.rotation);
		for (let i = 0; i < positions.length; i += 3) {
			for (const axis of [0, 1, 2] as const) {
				const row = rotation[axis];
				const coordinate =
					component.position[axis] +
					row[0] * positions[i]! +
					row[1] * positions[i + 1]! +
					row[2] * positions[i + 2]!;
				min[axis] = Math.min(min[axis], coordinate);
				max[axis] = Math.max(max[axis], coordinate);
			}
		}
	}
	return { min, max };
}
