<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import type { SceneExposureHold, SceneSkySource } from '@portfolio/project-model/units';
	import { provideWorldReflections } from './world-reflection-context.svelte';
	import type { GeographicOpticalProduct } from './geographic-environment';
	import type { SkylightPublication } from './skylight/publication.svelte';
	import type { CausticStageSource } from './g4/publication-binding';

	let {
		layout,
		sky,
		exposureHold,
		previewing = false,
		drawnOnly = false,
		draftSky = null,
		transfer = false,
		publication = undefined,
		caustic = undefined,
		children
	}: {
		layout: CompiledLayoutGeometry;
		sky: SceneSkySource | null;
		exposureHold?: SceneExposureHold;
		/** True while a live sky preview mutates the scene graph; suspends/aborts local capture. */
		previewing?: boolean;
		/** Marks of a gesture lie in the World: the drawn view stays, with all its light. */
		drawnOnly?: boolean;
		/** The product on screen while the Sky is dragged; `sky` stays the accepted one. */
		draftSky?: GeographicOpticalProduct | null;
		/** The editor Stage publishes the accepted local cube to This World inspection. */
		transfer?: boolean;
		/** The environment hand-off, when the owner created the resolved environment. */
		publication?: SkylightPublication;
		/** Opt-in Stage 3c caustic publication; absence keeps ordinary G3/D1. */
		caustic?: CausticStageSource;
		children: Snippet;
	} = $props();

	provideWorldReflections(
		() => layout,
		() => sky,
		{
			transfer: () => transfer,
			exposureHold: () => exposureHold,
			previewing: () => previewing,
			drawnOnly: () => drawnOnly,
			draftSky: () => draftSky,
			// svelte-ignore state_referenced_locally
			publication,
			caustic
		}
	);
</script>

{@render children()}
