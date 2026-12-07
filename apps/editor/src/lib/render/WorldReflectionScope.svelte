<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import type { SceneSky } from '@portfolio/project-model/units';
	import { provideWorldReflections } from './world-reflection-context.svelte';

	let {
		layout,
		sky,
		transfer = false,
		children
	}: {
		layout: CompiledLayoutGeometry;
		sky: SceneSky | null;
		/** The editor Stage publishes the accepted local cube to This World inspection. */
		transfer?: boolean;
		children: Snippet;
	} = $props();

	provideWorldReflections(
		() => layout,
		() => sky,
		{ transfer: () => transfer }
	);
</script>

{@render children()}
