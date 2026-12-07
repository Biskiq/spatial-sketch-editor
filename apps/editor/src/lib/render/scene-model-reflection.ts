/**
 * Receiver admission for the retained model representation. These helpers keep
 * the factory focused on realization while preserving the two rules that need
 * the accepted context: a loaded template's measured extent replaces its
 * authored envelope, and a Room change re-evaluates every retained entry.
 */
import type { Box3 } from 'three';
import type { ReflectionBinding } from './resources/reflection-store';
import type { SceneModelItem } from './resources/scene-render-item';
import { modelReflection } from './scene-item-bounds';
import type { SceneModelContext } from './scene-model-representation';

type ReflectedEntry = {
	readonly item: SceneModelItem;
	loadedBounds: Box3 | null;
	reflection?: ReflectionBinding | null;
};

/** The measured template extent, admitted against the accepted Room now. */
export function applyLoadedReflection(
	entry: ReflectedEntry,
	context: SceneModelContext,
	bounds: Box3,
): ReflectionBinding | null | undefined {
	entry.loadedBounds = bounds;
	return modelReflection(context, entry.item, bounds);
}

/** Re-admit every retained model; the caller restyles the ones that changed. */
export function refreshModelReflections<T extends ReflectedEntry>(
	entries: Iterable<T>,
	context: SceneModelContext,
	apply: (entry: T, reflection: ReflectionBinding | null | undefined) => void,
): number {
	let changed = 0;
	for (const entry of entries) {
		const reflection = modelReflection(context, entry.item, entry.loadedBounds);
		if (entry.reflection === reflection) continue;
		entry.reflection = reflection;
		apply(entry, reflection);
		changed += 1;
	}
	return changed;
}
