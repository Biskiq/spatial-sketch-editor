<script lang="ts">
	import { onDestroy } from 'svelte';
	import { T } from '@threlte/core';
	import type { PerspectiveCamera } from 'three';
	import { VISITOR_CAMERA_PROJECTION } from '@portfolio/camera-core/camera';
	import { physicalGroundDatum } from '@portfolio/layout-core/geometry';
	import {
		skyFromPreset,
		type SceneSky,
		type UnitRuntimeReady,
	} from '@portfolio/project-model/units';
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
	import { createArtworkScope } from '$lib/render/artwork/artwork-scope';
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

	let inFlight = 0;
	let completedTextures = 0;
	let completedArtworks = 0;
	const publishReadiness = () => {
		(window as Window & { __P10_PREPARED_ASSETS__?: unknown }).__P10_PREPARED_ASSETS__ = {
			inFlight,
			completedTextures,
			completedArtworks,
		};
	};
	publishReadiness();

	const resources = provideRenderResources();
	const textureScope = createProjectTextureScope({
		scopeId: `prepared:${projectId}`,
		pins: () => pins,
		load: async (assetId, signal) => {
			inFlight += 1;
			publishReadiness();
			try {
				const res = await fetch(
					`/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}/content`,
					{ signal },
				);
				if (!res.ok) throw new Error(`Asset ${assetId} failed: ${res.status}`);
				const bytes = new Uint8Array(await res.arrayBuffer());
				completedTextures += 1;
				return {
					bytes,
					mime: res.headers.get('content-type') ?? 'image/png',
				};
			} finally {
				inFlight -= 1;
				publishReadiness();
			}
		},
	});
	const artworkScope = createArtworkScope(async (image, signal) => {
		inFlight += 1;
		publishReadiness();
		try {
			const res = await fetch(
				`/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(image.assetId)}/content`,
				{ signal },
			);
			if (!res.ok) throw new Error(`Artwork ${image.assetId} failed: ${res.status}`);
			const bytes = new Uint8Array(await res.arrayBuffer());
			completedArtworks += 1;
			return {
				bytes,
				mime: res.headers.get('content-type') ?? 'image/png',
			};
		} finally {
			inFlight -= 1;
			publishReadiness();
		}
	});
	onDestroy(() => {
		artworkScope.dispose();
		textureScope.dispose();
		resources.dispose();
	});

	const resolvedSky = sky ?? skyFromPreset('overcast', 0);

	function setCamera(value: PerspectiveCamera) {
		value.position.set(...camera.position);
		value.lookAt(...camera.target);
		value.updateProjectionMatrix();
	}
</script>

<CanvasHost surface="preview" renderMode="always" placeholder="#e9ebe6">
	{#snippet children()}
		<WorldReflectionScope layout={runtime.geometry} sky={resolvedSky}>
			<T.PerspectiveCamera
				makeDefault
				fov={camera.fov}
				near={VISITOR_CAMERA_PROJECTION.near}
				far={VISITOR_CAMERA_PROJECTION.far}
				oncreate={setCamera}
			/>
			<WorldEnvironment
				sky={resolvedSky}
				bounds={runtime.geometry.bounds ?? null}
				groundY={physicalGroundDatum(runtime.geometry)}
			/>
			<VisitorLayoutShell
				geometry={runtime.geometry}
				scene={runtime.runtimeScene}
				{textureScope}
				treatment={runtime.runtimeScene.environment?.treatment}
			/>
			<VisitorEntities
				scene={runtime.runtimeScene}
				modelUrls={new Map()}
				{textureScope}
				{artworkScope}
			/>
			<Probe route={0} />
		</WorldReflectionScope>
	{/snippet}
</CanvasHost>
