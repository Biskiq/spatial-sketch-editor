/**
 * Re-resolve retained Scene items against a changed accepted Room. The item
 * material is reacquired only when the binding identity changes; the model
 * representation owns its own loaded-extent refresh.
 */
import type { ReflectionBinding } from './resources/reflection-store';
import type { RetainedItem, SceneEntityRepresentationOptions } from './scene-entity-representation';
import type { SceneModelRepresentation } from './scene-model-representation';

export function refreshEntityReflections(args: {
	readonly retained: Map<string, RetainedItem>;
	readonly options: SceneEntityRepresentationOptions;
	readonly models: Pick<SceneModelRepresentation, 'refreshReflection'>;
	readonly reflectionFor: (
		item: RetainedItem['item'],
		at: SceneEntityRepresentationOptions['reflectionAt'],
		layout:
			| ReturnType<NonNullable<SceneEntityRepresentationOptions['reflectionLayout']>>
			| undefined,
	) => ReflectionBinding | null | undefined;
	readonly apply: (entry: RetainedItem, reflection: ReflectionBinding | null | undefined) => void;
}): number {
	const layout = args.options.reflectionLayout?.();
	let changed = 0;
	for (const entry of args.retained.values()) {
		const reflection = args.reflectionFor(entry.item, args.options.reflectionAt, layout);
		if (entry.reflection === reflection) continue;
		args.apply(entry, reflection);
		args.options.onReflectionBound?.(entry.item.id);
		changed += 1;
	}
	changed += args.models.refreshReflection({
		reflectionLayout: layout,
		reflectionAt: args.options.reflectionAt,
		support: args.options.modelSupport?.() ?? null,
		urls: args.options.modelUrls?.() ?? null,
		scope: args.options.scope?.() ?? null,
	});
	return changed;
}
