<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import type { SceneExposureHold, SceneSkySource } from '@portfolio/project-model/units';
	import { provideWorldReflections } from './world-reflection-context.svelte';

	let {
		layout,
		sky,
		exposureHold,
		transfer = false,
		children
	}: {
		layout: CompiledLayoutGeometry;
		sky: SceneSkySource | null;
		exposureHold?: SceneExposureHold;
		/** The editor Stage publishes the accepted local cube to This World inspection. */
		transfer?: boolean;
		children: Snippet;
	} = $props();

	provideWorldReflections(
		() => layout,
		() => sky,
		{ transfer: () => transfer, exposureHold: () => exposureHold }
	);
</script>

{@render children()}
