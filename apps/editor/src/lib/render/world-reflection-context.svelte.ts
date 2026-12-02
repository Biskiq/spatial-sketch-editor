import { useThrelte } from '@threlte/core';
import { getContext, onDestroy, setContext, untrack } from 'svelte';
import { tryUseCanvasRendererState } from './renderer-context';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import type { SceneSky } from '@portfolio/project-model/units';
import { worldReflectionRequest } from './materials/world-reflection-pmrem';
import { createReflectionStore } from './resources/reflection-store';
import {
	reflectionAt,
	reflectionForSurface,
	worldReflectionSources,
	type ReflectionAnchor,
} from './world-reflection';

const KEY = Symbol('World reflections');

export function provideWorldReflections(
	layout: () => CompiledLayoutGeometry,
	sky: () => SceneSky | null,
) {
	const { invalidate } = useThrelte();
	const renderer = tryUseCanvasRendererState()?.renderer ?? null;
	let revision = $state(0);
	const store = createReflectionStore(() => {
		revision = untrack(() => revision) + 1;
		invalidate();
	});
	const handles = { interior: store.createHandle(), exterior: store.createHandle() };
	const acceptedSky = $derived(sky());
	const sources = $derived(worldReflectionSources(acceptedSky));
	$effect(() => {
		const accepted = sources;
		const key = accepted === null ? undefined : JSON.stringify(acceptedSky);
		for (const choice of ['interior', 'exterior'] as const) {
			handles[choice].request(
				accepted === null || renderer === null
					? null
					: worldReflectionRequest(renderer, accepted[choice], key),
			);
		}
	});

	const reflections = {
		forSurface(surface: LayoutSurfaceRef, geometry = layout()) {
			const category = reflectionForSurface(geometry, surface);
			return category === null ? null : handles[category].binding;
		},
		at(anchor: ReflectionAnchor, geometry = layout()) {
			const category = reflectionAt(geometry, anchor);
			return category === null ? null : handles[category].binding;
		},
		get revision() {
			return revision;
		},
		readLayout: layout,
		settled: store.settled,
		stats: store.stats,
	};
	onDestroy(store.dispose);
	return setContext(KEY, reflections);
}

export function useWorldReflections() {
	return getContext<ReturnType<typeof provideWorldReflections> | undefined>(KEY);
}
