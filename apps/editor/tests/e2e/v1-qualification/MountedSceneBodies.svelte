<script lang="ts">
	import { Canvas } from '@threlte/core';
	import { onDestroy, type ComponentProps } from 'svelte';
	import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
	import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
	import SceneBodies from './SceneBodies.svelte';

	let { ready }: ComponentProps<typeof SceneBodies> = $props();
	const { geometry } = compileWallFirstLayoutGeometry(createEmptyWallFirstLayoutDocument());
	const resources = provideRenderResources();
	onDestroy(resources.dispose);
</script>

<div style="width:32px;height:32px">
	<Canvas renderMode="manual">
		<WorldReflectionScope layout={geometry} sky={null}>
			<SceneBodies {ready} />
		</WorldReflectionScope>
	</Canvas>
</div>
