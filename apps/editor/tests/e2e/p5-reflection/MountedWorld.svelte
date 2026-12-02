<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import { T } from '@threlte/core';
	import type { PerspectiveCamera } from 'three';
	import { skyFromPreset, type SceneSky, type UnitRuntimeReady } from '@portfolio/project-model/units';
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import VisitorLayoutShell from '$lib/visitor/VisitorLayoutShell.svelte';
	import VisitorEntities from '$lib/visitor/VisitorEntities.svelte';
	import Probe from './MountedWorldRead.svelte';

	let { runtime, camera, modelUrls }: {
		runtime: UnitRuntimeReady;
		camera: { position: [number, number, number]; target: [number, number, number]; fov: number };
		modelUrls: ReadonlyMap<string, string>;
	} = $props();
	const resources = provideRenderResources();
	onDestroy(resources.dispose);
	let route = $state(0);
	const accepted = skyFromPreset('golden-hour', 0);
	let sky = $state.raw<SceneSky>(accepted);
	let shown = $state.raw<SceneSky>(accepted);
	Object.assign(window, {
		async p5ReplaceRoute() {
			route++;
			await tick();
			route++;
			await tick();
		},
		p5EditSky(action: 'preview' | 'cancel' | 'commit' | 'reopen') {
			if (action === 'preview') shown = { ...sky, time: 23 };
			if (action === 'cancel') shown = sky;
			if (action === 'commit') sky = shown;
			if (action === 'reopen') shown = sky = JSON.parse(JSON.stringify(sky)) as SceneSky;
		}
	});
	function setCamera(value: PerspectiveCamera) {
		value.position.set(...camera.position);
		value.lookAt(...camera.target);
	}
</script>

{#key route}
<CanvasHost surface="preview" renderMode="always">
	{#snippet children()}
		<WorldReflectionScope layout={runtime.geometry} {sky}>
			<T.PerspectiveCamera makeDefault fov={camera.fov} near={0.03} far={200} oncreate={setCamera} />
			<WorldEnvironment sky={shown} bounds={runtime.geometry.bounds} />
			<VisitorLayoutShell geometry={runtime.geometry} scene={runtime.runtimeScene} />
			<VisitorEntities scene={runtime.runtimeScene} {modelUrls} />
			<Probe {route} />
		</WorldReflectionScope>
	{/snippet}
</CanvasHost>
{/key}
