<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { T } from '@threlte/core';
	import type { PerspectiveCamera } from 'three';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import { CALIBRATED_RESPONSE, type DisplayResponse } from '$lib/render/presentation/reproduction';
	import type { CausticStageRequest, CausticStageSource } from '$lib/render/g4/publication-binding';
	import CabinetProbe from './CabinetProbe.svelte';

	let {
		layout,
		host,
		caustic = undefined,
		setScopeRequest = undefined,
		getScopeStats = undefined,
		probeKey,
	}: {
		layout: CompiledLayoutGeometry;
		host: 'stage' | 'preview';
		caustic?: CausticStageSource;
		setScopeRequest?: (next: CausticStageRequest | null) => void;
		getScopeStats?: () => {
			surface: string;
			reads: number;
			nonNullReads: number;
			hasRequest: boolean;
		};
		probeKey: 'g4Stage' | 'g4Preview' | 'g4PreviewCaustic';
	} = $props();

	let response = $state<DisplayResponse>(CALIBRATED_RESPONSE);
	// Paused during controlled DiffuseHost-closed captures so WorldReflectionScope's
	// own provideG3Stage overlay never double-draws or fights CabinetProbe's stage.
	// Unpaused (false) during the live <WorldReflectionScope {caustic}> seam witness.
	let scopePaused = $state(true);

	export function expose(ev: number | null) {
		response = ev === null ? CALIBRATED_RESPONSE : { kind: 'spatial-v1', exposureEV: ev };
	}

	const resources = provideRenderResources({ spatialSkylight: true });
	onDestroy(resources.dispose);

	let view: PerspectiveCamera | undefined;
	function setCamera(value: PerspectiveCamera) {
		view = value;
		value.position.set(1.9, 1.85, 3.15);
		value.lookAt(0.9, 0.3, 0.75);
		value.updateMatrixWorld();
		value.updateProjectionMatrix();
	}

	const hasCaustic = untrack(() => caustic !== undefined);
</script>

<div class="pane" data-host={host} data-probe={probeKey}>
	<CanvasHost surface={host} renderMode="always" {response} inkLayer={4}>
		{#snippet children()}
			<WorldReflectionScope {layout} sky={null} previewing={scopePaused} {caustic}>
				<T.PerspectiveCamera makeDefault fov={42} near={0.05} far={100} oncreate={setCamera} />
				<CabinetProbe
					camera={() => view}
					{host}
					{probeKey}
					{hasCaustic}
					setScopePaused={(paused) => (scopePaused = paused)}
					{setScopeRequest}
					{getScopeStats}
				/>
			</WorldReflectionScope>
		{/snippet}
	</CanvasHost>
</div>
