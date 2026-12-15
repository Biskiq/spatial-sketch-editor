import { Group, type Mesh } from 'three';
import type { SceneRootRegistration } from './scene-artwork-representation';
import type { SceneRenderItem } from './resources/scene-render-item';

export function createAssemblyDrawRoots(container: Group, register?: SceneRootRegistration) {
	const roots = new Map<string, { group: Group; unregister: (() => void) | null }>();
	return {
		attach(component: NonNullable<SceneRenderItem['component']>, part: Group, mesh: Mesh) {
			mesh.userData.sceneComponentId = component.id;
			if (component.definitionKey !== undefined)
				mesh.userData.sceneRepeatIdentity = {
					definitionKey: component.definitionKey,
					memberId: component.memberId ?? component.id,
					repeatId: component.repeatId ?? null,
					ordinal: component.ordinal ?? null,
					placementId: component.rootId,
				};
			let root = roots.get(component.rootId);
			if (root === undefined) {
				const group = new Group();
				group.name = `SceneAssembly:${component.rootId}`;
				container.add(group);
				root = { group, unregister: register?.(component.rootId, group) ?? null };
				roots.set(component.rootId, root);
			}
			const assembly = root;
			assembly.group.add(part);
			return () => {
				part.removeFromParent();
				if (assembly.group.children.length === 0) {
					assembly.unregister?.();
					assembly.group.removeFromParent();
					roots.delete(component.rootId);
				}
			};
		},
		objectOf: (id: string) => roots.get(id)?.group,
	};
}
