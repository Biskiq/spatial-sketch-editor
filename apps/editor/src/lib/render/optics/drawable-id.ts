/**
 * The name a material has in the captured scene: its uuid, unless this view took over a world that
 * another view had captured. Then it is the name that the same surface had there, so everything
 * the worker solved under it still applies.
 */
import type { Material } from 'three';

const taken = new WeakMap<object, string>();

export const drawableIdOf = (material: Pick<Material, 'uuid'>): string =>
	taken.get(material) ?? material.uuid;

export function nameDrawable(material: Pick<Material, 'uuid'>, id: string): void {
	if (id === material.uuid) taken.delete(material);
	else taken.set(material, id);
}
