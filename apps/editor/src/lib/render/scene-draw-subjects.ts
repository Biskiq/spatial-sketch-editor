import { componentForm, evaluateObjectDefinition } from '@portfolio/project-model/scene';
import type { RuntimeScene, SceneEntity } from '@portfolio/project-model/scene';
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
		const evaluated = evaluateObjectDefinition(definition);
		const parts =
			evaluated.kind === 'evaluated' ? evaluated.activeComponents : definition.components;
		return parts.map((part) => ({
			entity: componentForm(entity, part),
			component: { rootId: entity.id, id: part.id },
		}));
	});
}
