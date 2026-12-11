import type { Object3D } from 'three';
import { renderIdentityOf, type RenderIdentity } from '../render-identity';

export type OpticalIdentity =
	| RenderIdentity
	| { readonly kind: 'scene-entity'; readonly id: string };

/** Scene already registers its retained roots by authored ID. Keep this tag off the Layout pick path. */
const sceneRoots = new WeakMap<Object3D, string>();

export function registerOpticalEntity(root: Object3D, id: string) {
	sceneRoots.set(root, id);
}

export function opticalIdentityOf(root: Object3D): OpticalIdentity | null {
	const sceneId = sceneRoots.get(root);
	return sceneId === undefined ? renderIdentityOf(root) : { kind: 'scene-entity', id: sceneId };
}

const provisionalGeometry = new WeakSet<Object3D>();

export function registerOpticalStandIn(root: Object3D) {
	provisionalGeometry.add(root);
}

export function hasOpticalStandIn(object: Object3D): boolean {
	for (let item: Object3D | null = object; item; item = item.parent)
		if (provisionalGeometry.has(item)) return true;
	return false;
}
