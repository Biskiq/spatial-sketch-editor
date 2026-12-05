import { evaluateSceneForm } from './form';
import { rigidOriginPosition, rigidTurnRotation, eulerXyzToMatrix } from './scene-planning/rigid';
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
