<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import type { SceneSky } from '@portfolio/project-model/units';
	import { provideWorldReflections } from './world-reflection-context.svelte';

	let { layout, sky, children }: {
		layout: CompiledLayoutGeometry;
		sky: SceneSky | null;
		children: Snippet;
	} = $props();

	provideWorldReflections(() => layout, () => sky);
</script>

{@render children()}
