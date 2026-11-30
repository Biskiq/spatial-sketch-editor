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
	import { INSPECTION_THUMBNAIL_SIZE, INSPECTION_VERSION } from '$lib/render/materials/inspection';
	import { INSPECTION_GEOMETRY_VERSION } from '$lib/render/materials/inspection-geometry';
	import { INSPECTION_LIGHTING_VERSION } from '$lib/render/materials/inspection-lighting';
	import {
		SAMPLE_TILE_MASTER_SIZE,
		SAMPLE_TILE_RECIPE,
		type SampleTileFraming,
	} from '$lib/render/materials/sample-tile';
	import { materials } from '$lib/content/materials';
	import { materialThumbnailFraming } from '$lib/content/material-presentation';
	import type { MaterialId } from '$lib/types/materials';
	import type { InspectionDraft } from '$lib/render/materials/inspection-subject';
	import type { Recipe } from '@portfolio/project-model/materials';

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
				/**
				 * E7's 192 px engineering reference: the inspection rig's sphere, no
				 * sample-tile framing, at the versioned reference size. Its key and rig
				 * are unchanged from the original generator.
				 */
				async engineeringTile(id: MaterialId) {
					const result = await host.thumbnail({
						subject: { kind: 'catalogue', id },
						width: INSPECTION_THUMBNAIL_SIZE,
						height: INSPECTION_THUMBNAIL_SIZE,
					});
					if (result.status !== 'ready') return result;
					return { status: result.status, key: result.key, png: [...result.png] };
				},
				/** `framing` overrides the catalogue hint (size qualification of imported-style windows). */
				async sampleTile(
					id: MaterialId,
					size = SAMPLE_TILE_MASTER_SIZE,
					framing?: SampleTileFraming,
				) {
					const result = await host.thumbnail({
						subject: { kind: 'catalogue', id },
						width: size,
						height: size,
						sampleTile: framing ?? materialThumbnailFraming[id] ?? 'default',
					});
					if (result.status !== 'ready') return result;
					return { status: result.status, key: result.key, png: [...result.png] };
				},
				/**
				 * An imported-style draft (colour and normal images, metric tile,
				 * default framing), for the private-thumbnail size qualification.
				 */
				async draftTile(
					images: { color: number[]; normal: number[]; mime: string },
					tileMeters: number,
					size = SAMPLE_TILE_MASTER_SIZE,
				) {
					const source = async (values: number[]) => {
						const bytes = new Uint8Array(values);
						const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
						const hash = `sha256-${[...digest].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
						return { hash, mime: images.mime, length: bytes.length, read: async () => bytes };
					};
					const color = await source(images.color);
					const normal = await source(images.normal);
					const draft: InspectionDraft = {
						name: 'Detailed import',
						recipeHash: color.hash,
						recipe: {
							profile: 'pbr-metallic-roughness/v1',
							color: '#ffffff',
							roughness: 0.8,
							metalness: 0,
							occlusionStrength: 1,
							normalScale: 1,
							mapping: {
								kind: 'target',
								metric: { tileMeters: [tileMeters, tileMeters], rotation: 0, offset: [0, 0] },
							},
							maps: {
								color: { image: color.hash },
								normal: { image: normal.hash, convention: '+Y' },
							},
						} as Recipe,
						sources: new Map([color, normal].map((entry) => [entry.hash, entry])),
					};
					const result = await host.thumbnail({
						subject: { kind: 'draft', draft },
						width: size,
						height: size,
						sampleTile: 'default',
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
