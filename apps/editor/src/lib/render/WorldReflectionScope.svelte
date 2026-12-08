<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import type { SceneExposureHold, SceneSkySource } from '@portfolio/project-model/units';
	import { provideWorldReflections } from './world-reflection-context.svelte';

	let {
		layout,
		sky,
		exposureHold,
		previewing = false,
		transfer = false,
		children
	}: {
		layout: CompiledLayoutGeometry;
		sky: SceneSkySource | null;
		exposureHold?: SceneExposureHold;
		/** True while a live sky preview mutates the scene graph; suspends/aborts local capture. */
		previewing?: boolean;
		/** The editor Stage publishes the accepted local cube to This World inspection. */
		transfer?: boolean;
		children: Snippet;
	} = $props();

	provideWorldReflections(
		() => layout,
		() => sky,
		{ transfer: () => transfer, exposureHold: () => exposureHold, previewing: () => previewing }
	);
</script>

{@render children()}
