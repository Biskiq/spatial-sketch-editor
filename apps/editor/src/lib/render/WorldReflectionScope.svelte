<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import type { SceneExposureHold, SceneSkySource } from '@portfolio/project-model/units';
	import { provideWorldReflections } from './world-reflection-context.svelte';
	import type { SkylightPublication } from './skylight/publication.svelte';

	let {
		layout,
		sky,
		exposureHold,
		previewing = false,
		transfer = false,
		publication = undefined,
		children
	}: {
		layout: CompiledLayoutGeometry;
		sky: SceneSkySource | null;
		exposureHold?: SceneExposureHold;
		/** True while a live sky preview mutates the scene graph; suspends/aborts local capture. */
		previewing?: boolean;
		/** The editor Stage publishes the accepted local cube to This World inspection. */
		transfer?: boolean;
		/** The environment hand-off, when the owner created the resolved environment. */
		publication?: SkylightPublication;
		children: Snippet;
	} = $props();

	provideWorldReflections(
		() => layout,
		() => sky,
		{
			transfer: () => transfer,
			exposureHold: () => exposureHold,
			previewing: () => previewing,
			// svelte-ignore state_referenced_locally
			publication
		}
	);
</script>

{@render children()}
