<script lang="ts">
	import { onDestroy } from 'svelte';
	import { T } from '@threlte/core';
	import type { PerspectiveCamera } from 'three';
	import type { UnitRuntimeReady } from '@portfolio/project-model/units';
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import VisitorLayoutShell from '$lib/visitor/VisitorLayoutShell.svelte';
	import VisitorEntities from '$lib/visitor/VisitorEntities.svelte';
	import HallProbe from './HallProbe.svelte';

	let { runtime, camera }: {
		runtime: UnitRuntimeReady;
		camera: { position: [number, number, number]; target: [number, number, number]; fov: number };
	} = $props();
	// As the visitor preview: D1 diffuse transport, which installs the weather product.
	const resources = provideRenderResources({ spatialSkylight: true });
	onDestroy(resources.dispose);
	const scene = $derived(runtime.runtimeScene);
	const sky = $derived(scene.environment?.sky ?? null);
	let view: PerspectiveCamera | undefined;
	function setCamera(value: PerspectiveCamera) {
		view = value;
		value.position.set(...camera.position);
		value.lookAt(...camera.target);
	}
</script>

<CanvasHost surface="preview" renderMode="always">
	{#snippet children()}
		<WorldReflectionScope layout={runtime.geometry} {sky}>
			<T.PerspectiveCamera makeDefault fov={camera.fov} near={0.1} far={2000} oncreate={setCamera} />
			<WorldEnvironment {sky} fog={scene.fog} bounds={runtime.geometry.bounds} />
			<VisitorLayoutShell geometry={runtime.geometry} {scene} />
			<VisitorEntities {scene} modelUrls={new Map()} />
			<HallProbe camera={() => view} />
		</WorldReflectionScope>
	{/snippet}
</CanvasHost>
