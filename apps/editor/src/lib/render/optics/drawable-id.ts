/**
 * The name a material has in the captured scene: its uuid, unless this view took over a world that
 * another view had captured. Then it is the name that the same surface had there, so everything
 * the worker solved under it still applies.
 */
import type { Material } from 'three';

/** One name for every material that draws the same surface. */
type Name = { id: string };
const names = new WeakMap<object, Name>();

export const drawableIdOf = (material: Pick<Material, 'uuid'>): string =>
	names.get(material)?.id ?? material.uuid;

/** Names the surface: whatever shares this material's name follows, drawn at the moment or not. */
export function nameDrawable(material: Pick<Material, 'uuid'>, id: string): void {
	const name = names.get(material);
	if (name) name.id = id;
	else names.set(material, { id });
}

/** `material` is another way to draw the surface of `twin`: they have one name from now on. */
export function shareDrawable(
	material: Pick<Material, 'uuid'>,
	twin: Pick<Material, 'uuid'>,
): void {
	let name = names.get(twin);
	if (!name) names.set(twin, (name = { id: twin.uuid }));
	names.set(material, name);
}
