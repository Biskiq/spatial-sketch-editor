import { componentForm } from '@portfolio/project-model/scene';
import type { RuntimeScene, SceneEntity } from '@portfolio/project-model/scene';
import { evaluatedDefinitionOf } from '$lib/content/definition-evaluation';
import type { SceneRenderItem } from './resources/scene-render-item';

type DrawSubject = {
	entity: SceneEntity;
	component: NonNullable<SceneRenderItem['component']> | null;
};

export function sceneDrawSubjects(
	scene: RuntimeScene,
	onUnrepresented?: (id: string) => void,
): DrawSubject[] {
	return scene.entities.flatMap<DrawSubject>((entity) => {
		if (entity.kind !== 'assembly') return [{ entity, component: null }];
		const definition = scene.objectDefinitions?.get(entity.id);
		if (definition === undefined) {
			onUnrepresented?.(entity.id);
			return [];
		}
		// Two placed occurrences of equal content share one evaluation; a source
		// edit misses by exact content, never by an ordinal or a hash.
		const evaluated = evaluatedDefinitionOf(definition);
		const parts = evaluated === null ? definition.components : evaluated.activeComponents;
		return parts.map((part) => ({
			entity: componentForm(entity, part),
			component: { rootId: entity.id, id: part.id },
		}));
	});
}
