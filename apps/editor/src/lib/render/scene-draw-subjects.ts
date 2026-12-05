import { componentForm } from '@portfolio/project-model/scene';
import type { RuntimeScene, SceneEntity } from '@portfolio/project-model/scene';
import type { SceneRenderItem } from './resources/scene-render-item';

type DrawSubject = {
	entity: SceneEntity;
	component: NonNullable<SceneRenderItem['component']> | null;
};

export function sceneDrawSubjects(scene: RuntimeScene): DrawSubject[] {
	return scene.entities.flatMap<DrawSubject>((entity) => {
		if (entity.kind !== 'assembly') return [{ entity, component: null }];
		return (scene.objectDefinitions?.get(entity.id)?.components ?? []).map((part) => ({
			entity: componentForm(entity, part),
			component: { rootId: entity.id, id: part.id },
		}));
	});
}
