<script lang="ts">
	/**
	 * The catalogue sample-tile generator's page. Test-only: served by
	 * `vite.material-tiles.config.ts`, never by dev, build or production.
	 *
	 * One inspection host on the product renderer (`CanvasHost`) draws each
	 * catalogue entry with the current sample-tile recipe and its catalogue
	 * framing hint, exactly as the Library would draw a Finish it has no master
	 * for. `scripts/generate-material-tiles.mjs` drives it through
	 * `window.materialInspection`.
	 */
	import { onMount } from 'svelte';
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import type { CanvasRendererState } from '$lib/render/renderer-context';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import { createInspectionHost } from '$lib/render/materials/inspection-host';
	import { INSPECTION_VERSION } from '$lib/render/materials/inspection';
	import { INSPECTION_GEOMETRY_VERSION } from '$lib/render/materials/inspection-geometry';
	import { INSPECTION_LIGHTING_VERSION } from '$lib/render/materials/inspection-lighting';
	import { SAMPLE_TILE_MASTER_SIZE, SAMPLE_TILE_RECIPE } from '$lib/render/materials/sample-tile';
	import { materials } from '$lib/content/materials';
	import { materialThumbnailFraming } from '$lib/content/material-presentation';
	import type { MaterialId } from '$lib/types/materials';

	const resources = provideRenderResources();
	const host = createInspectionHost({ materials: resources.materials, lights: resources.lights });
	let backend = $state<string | null>(null);

	function attach(state: CanvasRendererState | null): void {
		if (state === null || state.renderer === null || state.backend === null) {
			host.detach();
			return;
		}
		host.attach({ renderer: state.renderer, backend: state.backend, viewGeneration: state.viewGeneration });
		backend = state.backend;
		Object.assign(window, {
			materialInspection: {
				versions: {
					inspection: INSPECTION_VERSION,
					lighting: INSPECTION_LIGHTING_VERSION,
					geometry: INSPECTION_GEOMETRY_VERSION,
				},
				sampleTileRecipe: SAMPLE_TILE_RECIPE,
				catalogue: materials.map((material) => material.id),
				async sampleTile(id: MaterialId, size = SAMPLE_TILE_MASTER_SIZE) {
					const result = await host.thumbnail({
						subject: { kind: 'catalogue', id },
						width: size,
						height: size,
						sampleTile: materialThumbnailFraming[id] ?? 'default',
					});
					if (result.status !== 'ready') return result;
					return { status: result.status, key: result.key, png: [...result.png] };
				},
			},
		});
	}

	onMount(() => () => {
		host.dispose();
		resources.dispose();
	});
</script>

<main data-tiles-ready={backend !== null} data-tiles-backend={backend}>
	<CanvasHost surface="preview" renderMode="manual" onRendererState={attach}>
		{#snippet children()}{/snippet}
	</CanvasHost>
</main>

<style>
	main {
		width: 64px;
		height: 64px;
	}
</style>
