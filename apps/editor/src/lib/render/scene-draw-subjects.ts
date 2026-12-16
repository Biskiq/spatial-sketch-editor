import { componentForm, objectDefinitionContentKey } from '@portfolio/project-model/scene';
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
		const definitionKey = objectDefinitionContentKey(definition);
		if (evaluated === null)
			return definition.components.map((part) => ({
				entity: componentForm(entity, part),
				component: { rootId: entity.id, id: part.id, definitionKey, memberId: part.id },
			}));
		// Parts retain the repeat/member identity that generated the draw subject. The
		// render identity (rootId + id) stays unchanged; D4 reads the extra fields as
		// plain occurrence metadata, never as a different draw key.
		return evaluated.parts
			.filter((part) => !part.suppressed)
			.map((part) => ({
				entity: componentForm(entity, part.component),
				component: {
					rootId: entity.id,
					id: part.id,
					definitionKey,
					memberId: part.id,
					...(part.repeatId === undefined
						? {}
						: { repeatId: part.repeatId, ordinal: part.ordinal ?? 0 }),
				},
			}));
	});
}
