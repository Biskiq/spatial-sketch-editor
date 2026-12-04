<script lang="ts">
	import { onDestroy } from 'svelte';
	import { T } from '@threlte/core';
	import type { PerspectiveCamera } from 'three';
	import {
		skyFromPreset,
		type SceneSky,
		type UnitRuntimeReady,
	} from '@portfolio/project-model/units';
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
	import {
		createProjectTextureScope,
		type ProjectTexturePin,
	} from '$lib/render/resources/project-texture-scope';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import VisitorLayoutShell from '$lib/visitor/VisitorLayoutShell.svelte';
	import VisitorEntities from '$lib/visitor/VisitorEntities.svelte';
	import Probe from '../p5-reflection/MountedWorldRead.svelte';

	let {
		runtime,
		camera,
		sky,
		projectId,
		pins,
	}: {
		runtime: UnitRuntimeReady;
		camera: { position: [number, number, number]; target: [number, number, number]; fov: number };
		sky: SceneSky;
		projectId: string;
		pins: ReadonlyMap<string, ProjectTexturePin>;
	} = $props();

	const resources = provideRenderResources();
	const textureScope = createProjectTextureScope({
		scopeId: `prepared:${projectId}`,
		pins: () => pins,
		load: async (assetId, signal) => {
			const res = await fetch(
				`/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}/content`,
				{ signal },
			);
			if (!res.ok) throw new Error(`Asset ${assetId} failed: ${res.status}`);
			return {
				bytes: new Uint8Array(await res.arrayBuffer()),
				mime: res.headers.get('content-type') ?? 'image/png',
			};
		},
	});
	onDestroy(() => {
		textureScope.dispose();
		resources.dispose();
	});

	const resolvedSky = sky ?? skyFromPreset('overcast', 0);

	function setCamera(value: PerspectiveCamera) {
		value.position.set(...camera.position);
		value.lookAt(...camera.target);
	}
</script>

<CanvasHost surface="preview" renderMode="always">
	{#snippet children()}
		<WorldReflectionScope layout={runtime.geometry} sky={resolvedSky}>
			<T.PerspectiveCamera
				makeDefault
				fov={camera.fov}
				near={0.03}
				far={200}
				oncreate={setCamera}
			/>
			<WorldEnvironment sky={resolvedSky} bounds={runtime.geometry.bounds} />
			<VisitorLayoutShell
				geometry={runtime.geometry}
				scene={runtime.runtimeScene}
				{textureScope}
			/>
			<VisitorEntities
				scene={runtime.runtimeScene}
				modelUrls={new Map()}
				{textureScope}
			/>
			<Probe route={0} />
		</WorldReflectionScope>
	{/snippet}
</CanvasHost>
