<script lang="ts">
	/**
	 * The court on the production Stage binding: the compiled Layout drawn by the
	 * runtime Layout shell (the layer the Preview draws), the World optical scope
	 * and the D1 display bank. `withdraw()` is diagnostic only: it removes the bank
	 * to show LF5's direct sky alone at the same pose and gain.
	 */
	import { onMount } from 'svelte';
	import { T, useThrelte } from '@threlte/core';
	import { physicalGroundDatum } from '@portfolio/layout-core/geometry';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import { provideWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import VisitorLayoutShell from '$lib/visitor/VisitorLayoutShell.svelte';
	import { courtGeometry, HOLD, POSE, SKY } from './fixture';

	const geometry = courtGeometry();
	const resources = provideRenderResources({ spatialSkylight: true });
	const optics = provideWorldReflections(() => geometry, () => SKY);
	const { invalidate, camera } = useThrelte();
	const owner = useCanvasRendererState();

	onMount(() => {
		camera.current.position.set(...POSE.eye);
		camera.current.lookAt(...POSE.target);
		Object.assign(window, {
			d1v: {
				backend: () => owner.backend,
				stats: optics.skylightStats,
				exposure: () => owner.renderer?.toneMappingExposure ?? null,
				withdraw() {
					resources.skylight!.installDisplay(null);
					invalidate();
				},
				redraw: () =>
					new Promise<void>((done) => {
						invalidate();
						requestAnimationFrame(() => requestAnimationFrame(() => done()));
					}),
			},
		});
		invalidate();
	});
</script>

<T.PerspectiveCamera makeDefault position={POSE.eye} fov={POSE.fov} near={0.05} far={2000} />
<WorldEnvironment sky={SKY} exposureHold={HOLD} bounds={geometry.bounds ?? null} groundY={physicalGroundDatum(geometry)} />
<VisitorLayoutShell {geometry} />
