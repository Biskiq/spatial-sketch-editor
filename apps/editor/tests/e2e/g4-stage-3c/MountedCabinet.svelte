<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { T } from '@threlte/core';
	import type { PerspectiveCamera } from 'three';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import { CALIBRATED_RESPONSE, type DisplayResponse } from '$lib/render/presentation/reproduction';
	import type { CausticStageSource } from '$lib/render/g4/publication-binding';
	import CabinetProbe from './CabinetProbe.svelte';

	let {
		layout,
		host,
		caustic = undefined,
		probeKey,
	}: {
		layout: CompiledLayoutGeometry;
		host: 'stage' | 'preview';
		caustic?: CausticStageSource;
		probeKey: 'g4Stage' | 'g4Preview';
	} = $props();

	let response = $state<DisplayResponse>(CALIBRATED_RESPONSE);
	export function expose(ev: number | null) {
		response = ev === null ? CALIBRATED_RESPONSE : { kind: 'spatial-v1', exposureEV: ev };
	}

	const resources = provideRenderResources({ spatialSkylight: true });
	onDestroy(resources.dispose);

	let view: PerspectiveCamera | undefined;
	function setCamera(value: PerspectiveCamera) {
		view = value;
		value.position.set(1.35, 1.75, 2.55);
		value.lookAt(1.35, 0.3, 0.65);
		value.updateMatrixWorld();
		value.updateProjectionMatrix();
	}

	const hasCaustic = untrack(() => caustic !== undefined);
</script>

<div class="pane" data-host={host}>
	<CanvasHost surface={host} renderMode="always" {response} inkLayer={4}>
		{#snippet children()}
			<WorldReflectionScope {layout} sky={null} {caustic}>
				<T.PerspectiveCamera makeDefault fov={38} near={0.05} far={100} oncreate={setCamera} />
				<CabinetProbe camera={() => view} {host} {probeKey} {hasCaustic} />
			</WorldReflectionScope>
		{/snippet}
	</CanvasHost>
</div>
